import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { cleanerSession as staffFor, isPreviewStaff } from '@/lib/cleaner-session'
import { cloudbedsForTenant } from '@/lib/cloudbeds-tenant'
import { cleaningBoard, updateRoom, type CleaningSource } from '@/lib/cleaning'
import { addDays, checkIn, dashList } from '@/lib/cloudbeds-ops'
import { dirtyRoomsForCheckIn } from '@/lib/room-readiness'
import { localDate } from '@/lib/tz'
import { pmsForTenant } from '@/lib/pms'
import { omegaCleanerCheckIn, omegaDashList } from '@/lib/cleaning-omega'
import { getChecklists } from '@/lib/cleaning-checklists'
import type { CB } from '@/lib/cloudbeds-ops'
import { allowedHotels, hotelGroup } from '@/lib/hotel-group'
import type { SupabaseClient } from '@supabase/supabase-js'
import { ACTIVE_STATUSES, acknowledgeTask, claimTask, completeTask as completeMaintTask, loadEngineContext, logEvent, requestHelp, type StaffRow as MaintStaffRow, type TaskRow } from '@/lib/maintenance-engine'
import { COMMON_ISSUES, createCleanerHelpRequest } from '@/lib/maintenance-help'
import { acceptRequest, alreadyTakenText, clockIn, clockOut, completeRequest, type CleaningStaffRow, type RequestRow } from '@/lib/cleaning-requests'
import { addTask, completeTask, dayStartIso, decideTransfer, deleteTask, pickRoom, returnRoom, roomsForCleaner, type TaskKind } from '@/lib/cleaning-tasks'

export const maxDuration = 60

/**
 * The signed-in cleaner's own page: clock in / out, their rooms for today with "clean & ready" and
 * "tell the guest", and the guest requests sent to them (accept / done).
 */
export async function GET(request: Request) {
  const s = await staffFor()
  if (!s) return NextResponse.json({ error: 'Tu cuenta no está activa. Habla con la administración.' }, { status: 401 })
  const { db, staff } = s
  // The hotels this login works at (Soirée / Lalo / both).
  const allowed = allowedHotels(await hotelGroup(db, staff.tenant_id), s.hotels)
  const ownOk = allowed.some((h) => h.id === staff.tenant_id)
  const allowedNames = new Set(allowed.map((h) => h.name))
  const header = {
    hotelLabel: allowed.map((h) => h.name).join('/'), roleLabel: s.role === 'maintenance' ? 'Mantenimiento' : 'Limpieza',
    // Checklists of her own hotel (ticked before «Limpia y lista»).
    checklists: await getChecklists(db, staff.tenant_id),
  }
  // Maintenance login: "Mis tareas" = their maintenance tasks (Hotel hoy falls through below, read-only).
  if (s.role === 'maintenance' && new URL(request.url).searchParams.get('view') !== 'hotel') {
    return NextResponse.json({ ...(await maintenanceFeed(db, staff, allowed.map((h) => h.id))), ...header })
  }
  const [{ data: tenant }, { data: reqs }] = await Promise.all([
    db.from('tenants').select('name, timezone, slug').eq('id', staff.tenant_id).single(),
    // Open requests (anyone working can take them) + the ones she accepted. Taken by someone else → gone.
    db
      .from('cleaning_requests')
      .select('id, code, room_name, summary, status, created_at, assigned_staff_id, info_only')
      .eq('tenant_id', staff.tenant_id)
      .or(`and(status.eq.notified,assigned_staff_id.is.null),and(status.eq.accepted,assigned_staff_id.eq.${staff.id})`)
      .order('created_at'),
  ])
  const tz = (tenant?.timezone as string) || 'America/Mexico_City'
  const simple = isSimple(tenant?.slug as string | undefined)
  const start = dayStartIso(tz)
  // Her tasks (+ Tareas): open, waiting for another cleaner's OK, and today's finished / declined ones.
  // Units recorded by marking a room clean are not listed here (they show on the room).
  const { data: tasks } = await db
    .from('cleaning_tasks')
    .select('id, tenant_id, room_id, room_name, kind, status, created_at, done_at, decided_by, owner_staff_ids, source, note')
    .in('tenant_id', allowed.map((h) => h.id))
    .eq('staff_id', staff.id)
    .in('source', ['added', 'picked'])
    .or(`status.in.(open,pending),done_at.gte.${start},and(status.eq.rejected,created_at.gte.${start})`)
    .order('created_at', { ascending: true })
  // Other cleaners asking to take a task in her rooms.
  const { data: incoming } = await db
    .from('cleaning_tasks')
    .select('id, room_name, kind, staff_name, created_at')
    .in('tenant_id', allowed.map((h) => h.id))
    .eq('status', 'pending')
    .contains('owner_staff_ids', [staff.id])
    .order('created_at')
  const myRooms = await roomsForCleaner(db, staff, tz)
  let allRooms: { id: string; name: string; mine: boolean; owners: string[]; hotelTenantId?: string; hotel?: string }[] = []
  let rooms: unknown[] = []
  let roomsError: string | null = null
  const cb = ownOk ? (await hotelCtx(db, staff, staff.tenant_id)).src : null
  const isHotelView = new URL(request.url).searchParams.get('view') === 'hotel'
  // Works only at the sister hotel(s): Hotel hoy shows just those.
  if (!ownOk && isHotelView) {
    const sisters = await sisterHotels(db, staff.tenant_id, localDate(new Date(), tz), allowed.map((h) => h.id), staff)
    return NextResponse.json({
      hotel: tenant?.name ?? '', hotels: sisters.names, staff: { name: staff.name, clockedIn: staff.clocked_in }, role: s.role, canPick: false, ...header,
      rooms: [], onShift: [], counts: { arrivals: sisters.arrivals.today.length, departures: sisters.departures.today.length },
      arrivals: sisters.arrivals, departures: sisters.departures, houses: sisters.houses,
    })
  }
  if (cb) {
    try {
      const board = await cleaningBoard(db, staff.tenant_id, cb, tz)
      // Only the rooms she works today: assigned to her (Cleaning panel → Cleaning staff), plus rooms handed to her today.
      rooms = board.rooms.filter((r) => myRooms.has(r.id)).map((r) => ({ ...r, picked: !(staff.room_ids ?? []).includes(r.id) }))
      allRooms = board.rooms.map((r) => ({ id: r.id, name: r.name, mine: myRooms.has(r.id), owners: r.cleaners }))
      if (new URL(request.url).searchParams.get('view') === 'hotel') {
        const own = await hotelToday(cb, board, tz, String(tenant?.name ?? ''), myRooms, new Set(staff.room_ids ?? []))
        const sisters = await sisterHotels(db, staff.tenant_id, own.today, allowed.map((h) => h.id), staff)
        const byTime = <T extends { time?: string | null }>(a: T, b: T) => (a.time ?? '99').localeCompare(b.time ?? '99')
        // Only the hotels this login is switched on for.
        const hotelOk = (x: { hotel?: string }) => !x.hotel || allowedNames.has(x.hotel)
        const arrivals = {
          today: [...own.arrivals.today, ...sisters.arrivals.today].filter(hotelOk).sort(byTime),
          tomorrow: [...own.arrivals.tomorrow, ...sisters.arrivals.tomorrow].filter(hotelOk).sort(byTime),
        }
        const departures = {
          today: [...own.departures.today, ...sisters.departures.today].filter(hotelOk),
          tomorrow: [...own.departures.tomorrow, ...sisters.departures.tomorrow].filter(hotelOk),
        }
        return NextResponse.json({
          hotel: tenant?.name ?? '',
          hotels: [String(tenant?.name ?? ''), ...sisters.names],
          staff: { name: staff.name, clockedIn: staff.clocked_in },
          role: s.role,
          ...header,
          // Maintenance staff see the rooms but can't pick or assign them.
          // Escalón (simple mode): no picking — any staff taps any room; no clocking in; guest requests on Hotel hoy.
          canPick: s.role === 'cleaner' && !simple,
          simple,
          ...(simple ? { requests: (reqs ?? []).map(({ assigned_staff_id: _a, ...q }) => q) } : {}),
          houses: sisters.houses,
          ...own,
          arrivals,
          departures,
          counts: { ...own.counts, arrivals: arrivals.today.length, departures: departures.today.length },
        })
      }
    } catch (e) {
      console.error('[cleaner] rooms failed', e)
      roomsError = 'No se pudieron cargar las habitaciones. Intenta de nuevo en un momento.'
    }
  }
  // Sister hotels' houses (Lalo): the ones she took today, and all of them for + Tareas.
  let sisterMine = 0
  for (const h of allowed.filter((x) => x.id !== staff.tenant_id)) {
    try {
      const c = await hotelCtx(db, staff, h.id)
      if (!c.src) continue
      const board = await cleaningBoard(db, h.id, c.src, c.tz)
      const mineS = await roomsForCleaner(db, c.as, c.tz)
      sisterMine += mineS.size
      rooms = [...rooms, ...board.rooms.filter((r) => mineS.has(r.id)).map((r) => ({ ...r, picked: !(staff.room_ids ?? []).includes(r.id), hotelTenantId: h.id, hotel: h.name }))]
      allRooms = [...allRooms, ...board.rooms.map((r) => ({ id: r.id, name: r.name, mine: mineS.has(r.id), owners: r.cleaners, hotelTenantId: h.id, hotel: h.name }))]
    } catch (e) {
      console.error('[cleaner] sister rooms failed', h.name, e)
    }
  }
  return NextResponse.json({
    hotel: tenant?.name ?? '',
    ...header,
    timezone: tz,
    staff: { name: staff.name, clockedIn: staff.clocked_in, clockedInAt: staff.clocked_in_at, hasRooms: myRooms.size + sisterMine > 0 },
    rooms,
    allRooms,
    roomsError,
    // Open ones only while she's clocked in (available to receive requests).
    requests: (reqs ?? []).filter((q) => q.status === 'accepted' || staff.clocked_in || q.info_only).map(({ assigned_staff_id: _a, ...q }) => q),
    // A room request (picked) shows while waiting / declined; once accepted the room itself is on her list.
    tasks: (tasks ?? []).filter((t) => t.source === 'added' || t.status === 'pending' || t.status === 'rejected'),
    helpRequests: incoming ?? [],
  })
}

export async function POST(request: Request) {
  const s = await staffFor()
  if (!s) return NextResponse.json({ error: 'Tu cuenta no está activa. Habla con la administración.' }, { status: 401 })
  if (isPreviewStaff(s.staff)) return NextResponse.json({ error: 'Vista previa: aquí no se guarda nada.' }, { status: 403 })
  const { db, staff } = s
  const body = (await request.json().catch(() => ({}))) as { action?: string; roomId?: string; roomName?: string; requestId?: string; reservationId?: string; kind?: string; taskId?: string; requestedBy?: string; need?: string; clean?: boolean; hotelTenantId?: string; note?: string; checklist?: string }

  {
    const allowedIds = allowedHotels(await hotelGroup(db, staff.tenant_id), s.hotels).map((h) => h.id)
    const target = body.hotelTenantId || staff.tenant_id
    if (!['clock_in', 'clock_out', 'accept', 'done', 'maint', 'task_done', 'task_delete', 'transfer_accept', 'transfer_reject'].includes(body.action ?? '') && !allowedIds.includes(target)) {
      return NextResponse.json({ error: 'No tienes acceso a este hotel.' }, { status: 403 })
    }
  }
  // Maintenance logins: check-in and their own maintenance tasks only (no rooms, no clocking, no guest requests).
  if (s.role === 'maintenance') {
    if (body.action === 'maint' && body.taskId && (body.kind === 'accept' || body.kind === 'help' || body.kind === 'done')) {
      return maintenanceAction(db, staff, body.taskId, body.kind)
    }
    if (body.action !== 'check_in') return NextResponse.json({ error: 'Esta acción no está disponible para mantenimiento.' }, { status: 403 })
  }

  if (body.action === 'clock_in') {
    await clockIn(db, staff)
    return NextResponse.json({ ok: true })
  }
  if (body.action === 'clock_out') {
    await clockOut(db, staff)
    return NextResponse.json({ ok: true })
  }
  if ((body.action === 'clean' || body.action === 'notify' || body.action === 'declined') && body.roomId) {
    // Soirée room or a Lalo house (hotelTenantId).
    const c = await hotelCtx(db, staff, body.hotelTenantId)
    const anyRoom = c.tenantId === staff.tenant_id && (await simpleTenant(db, staff.tenant_id))
    if (anyRoom || (await roomsForCleaner(db, c.as, c.tz)).has(body.roomId)) {
      if (!c.src) return NextResponse.json({ error: 'El sistema de reservas no está conectado' }, { status: 400 })
      const r = await updateRoom({ db, tenantId: c.tenantId, cb: c.src, tz: c.tz, roomId: body.roomId, action: body.action === 'notify' ? 'notify' : body.action === 'declined' ? 'declined' : 'clean', by: staff.name, staff: { id: staff.id, name: staff.name } })
      if (!r.ok) return NextResponse.json({ error: r.error === 'Room not found' ? 'Habitación no encontrada' : 'No se pudo guardar. Intenta de nuevo.' }, { status: 400 })
      if (body.action === 'clean' && body.checklist) {
        await db.from('room_cleaning_events').insert({ tenant_id: c.tenantId, room_id: body.roomId, event_type: 'checklist', detail: `${staff.name}: ${String(body.checklist).slice(0, 300)}` })
      }
      const n = r.guestNotice
      if (body.action === 'notify' && n && !n.sent) return NextResponse.json({ error: `No se pudo avisar al huésped. La administración lo verá en el panel.` }, { status: 400 })
      return NextResponse.json({ ok: true, sent: n?.sent ?? false })
    }
    return NextResponse.json({ error: 'Esta habitación no está asignada a ti' }, { status: 403 })
  }
  // Everyone can check guests in: only today's arrivals, with the same "room still occupied" rule as the panel.
  // Lalo (Lodgify): no check-in in the PMS — the app records it itself.
  if (body.action === 'check_in' && body.reservationId && body.hotelTenantId && body.hotelTenantId !== staff.tenant_id) {
    const { data: me } = await db.from('tenants').select('maintenance_home_tenant_id').eq('id', staff.tenant_id).maybeSingle()
    const home = (me?.maintenance_home_tenant_id as string | null) || staff.tenant_id
    const { data: sis } = await db.from('tenants').select('id, timezone, maintenance_home_tenant_id').eq('id', body.hotelTenantId).maybeSingle()
    if (!sis || (sis.id !== home && sis.maintenance_home_tenant_id !== home)) return NextResponse.json({ error: 'Hotel no encontrado' }, { status: 404 })
    const pms = await pmsForTenant(db, sis.id as string).catch(() => null)
    if (!pms) return NextResponse.json({ error: 'El sistema de reservas no está conectado.' }, { status: 400 })
    const today = localDate(new Date(), (sis.timezone as string) || 'America/Mexico_City')
    const list = await pms.getArrivalsInWindow(today).catch(() => null)
    if (!list?.arrivals?.some((a) => a.reservationID === body.reservationId)) return NextResponse.json({ error: 'Esta reserva no llega hoy.' }, { status: 400 })
    // Same rule as Soirée: no check-in into a house that isn't clean.
    if (pms.lodgify) {
      const board = await cleaningBoard(db, sis.id as string, { lodgify: pms.lodgify }, (sis.timezone as string) || 'America/Mexico_City').catch(() => null)
      const house = board?.rooms.find((r) => r.arrival?.reservationID === body.reservationId)
      if (house && !house.clean) return NextResponse.json({ error: `${house.name} todavía no está limpia. Márcala como «Limpia y lista» antes de hacer el check-in.` }, { status: 409 })
    }
    const { error } = await db
      .from('local_stay_status')
      .upsert({ tenant_id: sis.id, reservation_id: body.reservationId, checked_in_at: new Date().toISOString(), checked_in_by: staff.name }, { onConflict: 'tenant_id,reservation_id' })
    if (error) {
      console.error('[cleaner] local check-in failed', error.message)
      return NextResponse.json({ error: 'No se pudo guardar el check-in. Avisa a la administración.' }, { status: 500 })
    }
    return NextResponse.json({ ok: true })
  }
  if (body.action === 'check_in' && body.reservationId) {
    const own = await hotelCtx(db, staff, staff.tenant_id)
    if (own.src && 'omega' in own.src && own.src.omega) {
      const board = await cleaningBoard(db, staff.tenant_id, own.src, own.tz).catch(() => null)
      const dirtyRooms = (board?.rooms ?? []).filter((r) => !r.clean).map((r) => r.name)
      const err = await omegaCleanerCheckIn(db, staff.tenant_id, body.reservationId, localDate(new Date(), own.tz), dirtyRooms, staff.name)
      return err ? NextResponse.json({ error: err }, { status: 400 }) : NextResponse.json({ ok: true })
    }
    const cb = await cloudbedsForTenant(db, staff.tenant_id)
    if (!cb) return NextResponse.json({ error: 'Cloudbeds no está conectado' }, { status: 400 })
    const { data: t } = await db.from('tenants').select('timezone').eq('id', staff.tenant_id).single()
    const today = localDate(new Date(), (t?.timezone as string) || 'America/Mexico_City')
    const arrivals = await dashList(cb, 'arrivals', today).catch(() => [])
    const a = arrivals.find((x) => x.reservationID === body.reservationId)
    if (!a) return NextResponse.json({ error: 'Esta reserva no llega hoy.' }, { status: 400 })
    if (a.status === 'checked_in') return NextResponse.json({ ok: true })
    if (/unassigned|^—$/.test(a.room)) return NextResponse.json({ error: 'La reserva todavía no tiene habitación asignada. Pide a la administración que la asigne.' }, { status: 400 })
    const dirty = await dirtyRoomsForCheckIn(db, staff.tenant_id, cb, (t?.timezone as string) || 'America/Mexico_City', a.reservationID)
    if (dirty.length) {
      return NextResponse.json({ error: `La habitación #${dirty.join(', #')} todavía no está limpia. Márcala como «Limpia y lista» antes de hacer el check-in.` }, { status: 409 })
    }
    try {
      await checkIn(cb, a.reservationID)
    } catch (e) {
      const m = e instanceof Error ? e.message : ''
      console.error('[cleaner] check-in failed', m)
      const busy = m.match(/Room (.+) still has (.+) checked in/)
      return NextResponse.json(
        { error: busy ? `La habitación ${busy[1]} todavía tiene a ${busy[2]} registrado. Primero hay que hacer su check-out.` : 'Cloudbeds no aceptó el check-in. Avisa a la administración.' },
        { status: 400 }
      )
    }
    return NextResponse.json({ ok: true })
  }
  // + Tareas: a task in ANY room. In another cleaner's room it waits for that cleaner's OK.
  if (body.action === 'maint_help' && body.roomName) {
    const issue = String(body.need ?? '').trim()
    if (!issue) return NextResponse.json({ error: 'Elige o escribe el problema.' }, { status: 400 })
    const known = (COMMON_ISSUES as readonly string[]).includes(issue)
    const r = await createCleanerHelpRequest({ db, hotelTenantId: body.hotelTenantId || staff.tenant_id, roomName: body.roomName, issue: known ? issue : issue.slice(0, 160), requestedBy: staff.name })
    if (!r.ok) return NextResponse.json({ error: r.error ?? 'No se pudo enviar.' }, { status: 400 })
    return NextResponse.json({ ok: true, duplicate: Boolean(r.duplicate), notified: r.notified ?? 0 })
  }
  if (body.action === 'add_task' && body.roomId) {
    const kind = body.kind === 'room_check' || body.kind === 'half' || body.kind === 'full' || body.kind === 'request' ? (body.kind as TaskKind) : null
    if (!kind) return NextResponse.json({ error: 'Elige un tipo de tarea' }, { status: 400 })
    // She must confirm the guest or the office asked for it (recorded for the pay records).
    const requestedBy = kind === 'request' ? 'guest' : body.requestedBy === 'guest' || body.requestedBy === 'office' ? body.requestedBy : null
    if (!requestedBy) return NextResponse.json({ error: 'Confirma quién pidió la tarea: el huésped o la administración.' }, { status: 400 })
    const c = await hotelCtx(db, staff, body.hotelTenantId)
    const r = await addTask(db, c.as, { id: body.roomId, name: body.roomName ?? body.roomId }, kind, c.tz, 'added', requestedBy, typeof body.note === 'string' ? body.note : null)
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 409 })
    return NextResponse.json(r)
  }
  // Task actions run in the hotel the task belongs to (Soirée or Lalo).
  const taskCtx = async () => {
    const { data } = await db.from('cleaning_tasks').select('tenant_id').eq('id', body.taskId!).maybeSingle()
    return hotelCtx(db, staff, (data?.tenant_id as string | undefined) ?? null)
  }
  if ((body.action === 'transfer_accept' || body.action === 'transfer_reject') && body.taskId) {
    const c = await taskCtx()
    const r = await decideTransfer(db, c.as, body.taskId, body.action === 'transfer_accept', c.tz)
    return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 409 })
  }
  // Hotel hoy: take a room from the pot (or ask its cleaner), give a picked room back, delete a task.
  if (body.action === 'pick_room' && body.roomId) {
    const c = await hotelCtx(db, staff, body.hotelTenantId)
    const tz = c.tz
    // Fast path: the button already knows the room (no slow Cloudbeds reload just to save a pick).
    let room: { id: string; name: string; need: 'checkout' | 'full' | 'half' | 'none'; clean: boolean } | undefined
    const need = body.need as string | undefined
    if (body.roomName && need && ['checkout', 'full', 'half', 'none'].includes(need)) {
      room = { id: body.roomId, name: body.roomName, need: need as 'checkout' | 'full' | 'half' | 'none', clean: !!body.clean }
    } else {
      if (!c.src) return NextResponse.json({ error: 'El sistema de reservas no está conectado' }, { status: 400 })
      room = (await cleaningBoard(db, c.tenantId, c.src, tz)).rooms.find((r) => r.id === body.roomId)
    }
    if (!room) return NextResponse.json({ error: 'Habitación no encontrada' }, { status: 404 })
    const r = await pickRoom(db, c.as, room, tz)
    return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: 409 })
  }
  if (body.action === 'return_room' && body.roomId) {
    const c = await hotelCtx(db, staff, body.hotelTenantId)
    const r = await returnRoom(db, c.as, body.roomId, c.tz)
    return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 409 })
  }
  if (body.action === 'task_delete' && body.taskId) {
    const c = await taskCtx()
    const r = await deleteTask(db, c.as, body.taskId, c.tz)
    return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 409 })
  }
  if (body.action === 'task_done' && body.taskId) {
    const c = await taskCtx()
    await completeTask(db, c.as, body.taskId)
    return NextResponse.json({ ok: true })
  }
  if ((body.action === 'accept' || body.action === 'done') && body.requestId) {
    const { data } = await db.from('cleaning_requests').select('*').eq('id', body.requestId).eq('tenant_id', staff.tenant_id).maybeSingle()
    if (!data) return NextResponse.json({ error: 'Solicitud no encontrada' }, { status: 404 })
    const req = data as RequestRow
    if (body.action === 'accept') {
      if (!staff.clocked_in && !req.info_only && !(await simpleTenant(db, staff.tenant_id))) return NextResponse.json({ error: 'Registra tu entrada («Bienvenida a Soiree») para aceptar solicitudes.' }, { status: 409 })
      const r = await acceptRequest(db, req, { id: staff.id, name: staff.name })
      if (!r.ok) return NextResponse.json({ error: alreadyTakenText(r, req.code), taken: true }, { status: 409 })
      return NextResponse.json({ ok: true })
    }
    // Listo: only the person who has it.
    if (req.assigned_staff_id !== staff.id || req.status !== 'accepted') {
      return NextResponse.json({ error: alreadyTakenText({ takenBy: req.assigned_name, status: req.status }, req.code) }, { status: 409 })
    }
    await completeRequest(db, req, staff.name)
    return NextResponse.json({ ok: true })
  }
  return NextResponse.json({ error: 'Acción desconocida' }, { status: 400 })
}

/** "Hotel hoy": the day at a glance for cleaning staff — arrivals (with times), departures, who is in, every room's state. */
async function hotelToday(cb: CleaningSource, board: Awaited<ReturnType<typeof cleaningBoard>>, tz: string, hotelName: string, myRooms: Set<string>, assigned: Set<string> = new Set()) {
  const today = board.today
  const tomorrow = addDays(today, 1)
  // Omega's own PMS (Escalón) or Cloudbeds (Soirée).
  const list = (tab: 'arrivals' | 'departures', day: string) =>
    'omega' in cb && cb.omega
      ? omegaDashList(createServiceClient(), cb.omega.tenantId, tab, day).catch(() => [])
      : dashList(cb as CB, tab, day).catch(() => [])
  const [arrToday, arrTomorrow, depTomorrow] = await Promise.all([
    list('arrivals', today),
    list('arrivals', tomorrow),
    list('departures', tomorrow),
  ])
  const departuresToday = board.rooms
    .filter((r) => r.departure)
    .map((r) => ({ hotel: hotelName, room: r.name, guest: r.departure!.guestName, out: r.departure!.status === 'checked_out', clean: r.clean, doneToday: r.doneToday, statusKnown: true }))
  const departuresTomorrow = depTomorrow.map((d) => ({ hotel: hotelName, room: d.room, guest: d.guestName, out: false, clean: true, doneToday: false, statusKnown: false }))
  const roomByRes = new Map(board.rooms.filter((r) => r.arrival).map((r) => [r.arrival!.reservationID, r]))
  const mapArr = (list: typeof arrToday, isToday: boolean) =>
    list
      .map((a) => {
        const r = isToday ? roomByRes.get(a.reservationID) : undefined
        return {
          hotel: hotelName,
          canCheckIn: true,
          reservationID: a.reservationID,
          room: r?.name ?? a.room,
          roomAssigned: !/unassigned|^—$/.test(a.room),
          guest: a.guestName,
          time: a.arrivalTime,
          in: a.status === 'checked_in',
          ready: isToday ? (r ? r.clean : null) : null,
        }
      })
      .sort((x, y) => (x.time ?? '99').localeCompare(y.time ?? '99'))
  const arrivals = mapArr(arrToday, true)
  const departures = departuresToday
  const rooms = board.rooms.map((r) => ({
    id: r.id,
    name: r.name,
    // Who has the room today (picked / handed over / assigned); empty = in the pot.
    takenBy: r.cleaners,
    mine: myRooms.has(r.id),
    // Taken from the pot today (not a permanently assigned room) — she can give it back with a tap.
    picked: myRooms.has(r.id) && !assigned.has(r.id),
    occupancy: r.occupancy,
    clean: r.clean,
    need: r.need,
    doneToday: r.doneToday,
    cleaners: r.cleaners,
    guest: r.stay?.guestName ?? r.arrival?.guestName ?? r.departure?.guestName ?? null,
  }))
  return {
    today,
    timezone: tz,
    counts: {
      arrivals: arrivals.length,
      departures: departures.length,
      inHouse: board.rooms.filter((r) => r.stay || r.occupancy === 'arrived' || r.occupancy === 'departing').length,
      toClean: board.rooms.filter((r) => (r.need !== 'none' && !r.doneToday) || !r.clean).length,
      clean: board.rooms.filter((r) => r.clean).length,
      total: board.rooms.length,
    },
    arrivals: { today: arrivals, tomorrow: mapArr(arrTomorrow, false) },
    departures: { today: departures, tomorrow: departuresTomorrow },
    rooms,
    onShift: board.staff.filter((m) => m.clockedIn).map((m) => m.name),
  }
}

/**
 * Arrivals and departures of sister hotels that share this hotel's team (e.g. Lalo, on Lodgify, shares Soirée's
 * maintenance team), so cleaning staff see both in one place. Read-only: no check-in, no cleaning state.
 */
async function sisterHotels(db: SupabaseClient, tenantId: string, today: string, allowedIds?: string[], staff?: CleaningStaffRow) {
  const empty = { houses: [] as { hotel: string; hotelTenantId: string; rooms: ReturnType<typeof roomButtons> }[], names: [] as string[], arrivals: { today: [] as SisterArrival[], tomorrow: [] as SisterArrival[] }, departures: { today: [] as SisterDeparture[], tomorrow: [] as SisterDeparture[] } }
  const { data: me } = await db.from('tenants').select('maintenance_home_tenant_id').eq('id', tenantId).maybeSingle()
  const home = (me?.maintenance_home_tenant_id as string | null) || tenantId
  const { data: group } = await db.from('tenants').select('id, name').or(`id.eq.${home},maintenance_home_tenant_id.eq.${home}`)
  const sisters = (group ?? []).filter((t) => t.id !== tenantId && (!allowedIds || allowedIds.includes(String(t.id))))
  if (!sisters.length) return empty
  const tomorrow = addDays(today, 1)
  const out = empty
  for (const t of sisters) {
    const pms = await pmsForTenant(db, t.id as string).catch(() => null)
    if (!pms) continue
    out.names.push(String(t.name))
    // Its houses as room buttons with cleaning state (Lalo's houses are cleaned by this team too).
    let readyOf = new Map<string, boolean>()
    // Lalo's own cleaning board: today's departures with the same clean / pending state as Soirée.
    let boardDeps: SisterDeparture[] | null = null
    if (pms.lodgify && staff) {
      try {
        const c = await hotelCtx(db, staff, String(t.id))
        const board = await cleaningBoard(db, String(t.id), { lodgify: pms.lodgify }, c.tz)
        const mine = await roomsForCleaner(db, c.as, c.tz)
        out.houses.push({ hotel: String(t.name), hotelTenantId: String(t.id), rooms: roomButtons(board, mine, new Set(staff?.room_ids ?? []), String(t.id)) })
        readyOf = new Map(board.rooms.filter((r) => r.arrival).map((r) => [r.arrival!.reservationID, r.clean]))
        boardDeps = board.rooms
          .filter((r) => r.departure)
          .map((r) => ({ hotel: String(t.name), room: r.name, guest: r.departure!.guestName, out: r.departure!.status === 'checked_out', clean: r.clean, doneToday: r.doneToday, statusKnown: true }))
      } catch (e) {
        console.error('[cleaner] sister board failed', t.name, e)
      }
    }
    const [aT, aM, dT, dM] = await Promise.all([
      pms.getArrivalsInWindow(today).catch(() => null),
      pms.getArrivalsInWindow(tomorrow).catch(() => null),
      pms.getDeparturesInWindow(today).catch(() => null),
      pms.getDeparturesInWindow(tomorrow).catch(() => null),
    ])
    const ids = [...(aT?.arrivals ?? []), ...(aM?.arrivals ?? [])].map((a) => a.reservationID)
    const { data: times } = ids.length
      ? await db.from('pms_arrival_times').select('reservation_id, arrival_time').eq('tenant_id', t.id).in('reservation_id', ids)
      : { data: [] }
    const timeOf = new Map((times ?? []).map((x) => [String(x.reservation_id), String(x.arrival_time ?? '').slice(0, 5) || null]))
    // Lodgify has no check-in / check-out status: the app keeps its own (local_stay_status).
    const depIds = [...(dT?.departures ?? []), ...(dM?.departures ?? [])].map((d) => d.reservationID)
    const { data: stays } = await db
      .from('local_stay_status')
      .select('reservation_id, checked_in_at, checked_out_at')
      .eq('tenant_id', t.id)
      .in('reservation_id', [...ids, ...depIds].length ? [...ids, ...depIds] : ['-'])
    const stayOf = new Map((stays ?? []).map((x) => [String(x.reservation_id), x]))
    const { data: tt } = await db.from('tenants').select('timezone').eq('id', t.id).maybeSingle()
    const ttz = (tt?.timezone as string) || 'America/Mexico_City'
    const hourNow = Number(new Intl.DateTimeFormat('en-GB', { timeZone: ttz, hour: '2-digit', hour12: false }).format(new Date()))
    const afterCheckout = localDate(new Date(), ttz) === today && hourNow >= 11
    const live = (s?: string) => !/cancel|declin|no.?show/i.test(s ?? '')
    const roomOf = (r: { roomName?: string; roomTypeName?: string; rooms?: { roomName?: string; roomTypeName?: string }[] }) =>
      r.roomName || r.rooms?.map((x) => x.roomName || x.roomTypeName).filter(Boolean).join(', ') || r.roomTypeName || '—'
    const arr = (list: typeof aT) =>
      (list?.arrivals ?? []).filter((a) => live(a.status)).map((a) => ({
        hotel: String(t.name), hotelTenantId: String(t.id), canCheckIn: true, reservationID: a.reservationID, room: roomOf(a), roomAssigned: true,
        guest: a.guestName ?? '', time: timeOf.get(a.reservationID) ?? null, in: !!stayOf.get(a.reservationID)?.checked_in_at, ready: readyOf.has(a.reservationID) ? readyOf.get(a.reservationID)! : null,
      }))
    const dep = (list: typeof dT) =>
      (list?.departures ?? []).filter((d) => live(d.status)).map((d) => ({
        hotel: String(t.name), room: d.roomTypeName || d.rooms?.map((x) => x.roomName || x.roomTypeName).filter(Boolean).join(', ') || '—',
        guest: d.guestName ?? '', out: !!stayOf.get(d.reservationID)?.checked_out_at, clean: true, doneToday: false, statusKnown: false,
      }))
    out.arrivals.today.push(...arr(aT))
    out.arrivals.tomorrow.push(...arr(aM))
    // Same as Soirée: today's departures count as checked out from 11:00 (hotel time).
    out.departures.today.push(...(boardDeps ?? dep(dT).map((d) => (afterCheckout ? { ...d, out: true } : d))))
    out.departures.tomorrow.push(...dep(dM))
  }
  return out
}
type SisterArrival = { hotel: string; hotelTenantId?: string; canCheckIn: boolean; reservationID: string; room: string; roomAssigned: boolean; guest: string; time: string | null; in: boolean; ready: boolean | null }
type SisterDeparture = { hotel: string; room: string; guest: string; out: boolean; clean: boolean; doneToday: boolean; statusKnown: boolean }

/** "Mis tareas" for a maintenance login: their open maintenance tasks plus what they finished today. */
async function maintenanceFeed(db: SupabaseClient, staff: CleaningStaffRow, hotelIds: string[]) {
  const { data: tenant } = await db.from('tenants').select('name, timezone').eq('id', staff.tenant_id).single()
  const tz = (tenant?.timezone as string) || 'America/Mexico_City'
  const start = dayStartIso(tz)
  const { data } = await db
    .from('maintenance_tasks')
    .select('id, task_code, title, description, location, priority, status, due_at, paused, completed_at, assigned_to, source_tenant_id')
    .eq('tenant_id', staff.tenant_id)
    // Hers, plus help requests from cleaning that nobody has accepted yet (the first to accept gets them).
    .or(`assigned_to.eq.${staff.id},and(assigned_to.is.null,created_by.like.ayuda-limpieza%)`)
    .or(`status.in.(${ACTIVE_STATUSES.join(',')}),completed_at.gte.${start}`)
    .order('due_at', { ascending: true, nullsFirst: false })
  // Only what's due by the end of today (future scheduled tasks stay hidden until their day).
  const endOfDay = Date.parse(start) + 24 * 3600_000
  // Only the hotels this login is switched on for (tasks with no hotel always show).
  const tasks = (data ?? [])
    .filter((t) => t.status !== 'scheduled' || !t.due_at || Date.parse(t.due_at as string) < endOfDay)
    .filter((t) => !t.source_tenant_id || hotelIds.includes(String(t.source_tenant_id)) || t.assigned_to === staff.id)
    .map(({ assigned_to, source_tenant_id: _s, ...t }) => ({ ...t, unassigned: !assigned_to }))
  return {
    role: 'maintenance',
    hotel: tenant?.name ?? '',
    timezone: tz,
    staff: { name: staff.name, clockedIn: false, clockedInAt: null, hasRooms: false },
    maintTasks: tasks,
    rooms: [], allRooms: [], roomsError: null, requests: [], tasks: [], helpRequests: [],
  }
}

/** Acepto / Necesito ayuda / Terminado from the app — same effect as the WhatsApp buttons. */
async function maintenanceAction(db: SupabaseClient, staff: CleaningStaffRow, taskId: string, kind: 'accept' | 'help' | 'done') {
  const ctx = await loadEngineContext(staff.tenant_id, db)
  const { data: t } = await db.from('maintenance_tasks').select('*').eq('tenant_id', staff.tenant_id).eq('id', taskId).maybeSingle()
  const task = t as TaskRow | null
  if (!task || !ACTIVE_STATUSES.includes(task.status as never)) return NextResponse.json({ error: 'Esta tarea ya no está abierta.' }, { status: 409 })
  if (task.assigned_to && task.assigned_to !== staff.id) return NextResponse.json({ error: 'Esta tarea ya fue aceptada por otra persona.' }, { status: 409 })
  if (!task.assigned_to) {
    // Help request from cleaning that nobody has taken yet: the first to accept gets it.
    if (kind !== 'accept') return NextResponse.json({ error: 'Primero acepta la solicitud para tomarla.' }, { status: 409 })
    const { data: me0 } = await db.from('maintenance_staff').select('id, name, phone, active, language, quiet_hours_start, quiet_hours_end, weekly_days_off, unavailable_from, unavailable_until').eq('id', staff.id).single()
    if (!me0 || !(await claimTask(ctx, task, me0 as MaintStaffRow))) return NextResponse.json({ error: 'Esta solicitud ya fue aceptada por otra persona.' }, { status: 409 })
  }
  const label = `${task.task_code} ${kind === 'done' ? 'TERMINADO' : kind === 'accept' ? 'ACEPTO' : 'AYUDA'} (app)`
  if (kind === 'done') await completeMaintTask(ctx, task, { source: 'dashboard', text: label })
  else if (task.paused) return NextResponse.json({ error: `La tarea #${task.task_code} está en pausa por ahora.` }, { status: 409 })
  else if (kind === 'accept') await acknowledgeTask(ctx, task, label)
  else {
    const { data: me } = await db
      .from('maintenance_staff')
      .select('id, name, phone, active, language, quiet_hours_start, quiet_hours_end, weekly_days_off, unavailable_from, unavailable_until')
      .eq('id', staff.id)
      .single()
    await requestHelp(ctx, task, me as MaintStaffRow, label)
  }
  await logEvent(ctx, task.id, 'app_action', `${staff.name}: ${label}`).catch(() => null)
  return NextResponse.json({ ok: true })
}

/**
 * One hotel she works at: its rooms source (Cloudbeds / Lodgify houses), time zone, and "her" as seen from that
 * hotel (same person; tasks and room picks are recorded under that hotel).
 */
async function hotelCtx(db: SupabaseClient, staff: CleaningStaffRow, hotelTenantId?: string | null) {
  const tenantId = hotelTenantId || staff.tenant_id
  const own = tenantId === staff.tenant_id
  const { data: t } = await db.from('tenants').select('name, timezone').eq('id', tenantId).maybeSingle()
  const tz = (t?.timezone as string) || 'America/Mexico_City'
  let src: CleaningSource | null = null
  const pms = await pmsForTenant(db, tenantId).catch(() => null)
  if (pms?.omega) src = { omega: pms.omega }
  else if (own) src = await cloudbedsForTenant(db, tenantId)
  else src = pms?.lodgify ? { lodgify: pms.lodgify } : await cloudbedsForTenant(db, tenantId)
  // Room ids are unique per hotel, so her permanent assignments (Soirée rooms + Lalo houses) carry over as they are.
  const as: CleaningStaffRow = own ? staff : { ...staff, tenant_id: tenantId }
  return { tenantId, name: String(t?.name ?? ''), tz, src, as }
}

/** Room buttons for Hotel hoy (same shape as Soirée's). */
function roomButtons(board: Awaited<ReturnType<typeof cleaningBoard>>, mine: Set<string>, assigned: Set<string>, hotelTenantId?: string) {
  return board.rooms.map((r) => ({
    id: r.id,
    name: r.name,
    takenBy: r.cleaners,
    mine: mine.has(r.id),
    picked: mine.has(r.id) && !assigned.has(r.id),
    occupancy: r.occupancy,
    clean: r.clean,
    need: r.need,
    doneToday: r.doneToday,
    cleaners: r.cleaners,
    guest: r.stay?.guestName ?? r.arrival?.guestName ?? r.departure?.guestName ?? null,
    ...(hotelTenantId ? { hotelTenantId } : {}),
  }))
}

/** Escalón runs the simple cleaner app: every room open to every staff member, no clocking in. */
function isSimple(slug: string | null | undefined) {
  return slug === 'escalon'
}
async function simpleTenant(db: SupabaseClient, tenantId: string) {
  const { data } = await db.from('tenants').select('slug').eq('id', tenantId).maybeSingle()
  return isSimple(data?.slug as string | undefined)
}
