import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { cleanerSession as staffFor } from '@/lib/cleaner-session'
import { cloudbedsForTenant } from '@/lib/cloudbeds-tenant'
import { cleaningBoard, updateRoom } from '@/lib/cleaning'
import { addDays, checkIn, dashList } from '@/lib/cloudbeds-ops'
import { dirtyRoomsForCheckIn } from '@/lib/room-readiness'
import { localDate } from '@/lib/tz'
import { pmsForTenant } from '@/lib/pms'
import type { SupabaseClient } from '@supabase/supabase-js'
import { acceptRequest, clockIn, clockOut, completeRequest, type CleaningStaffRow, type RequestRow } from '@/lib/cleaning-requests'

export const maxDuration = 60

/**
 * The signed-in cleaner's own page: clock in / out, their rooms for today with "clean & ready" and
 * "tell the guest", and the guest requests sent to them (accept / done).
 */
export async function GET(request: Request) {
  const s = await staffFor()
  if (!s) return NextResponse.json({ error: 'Tu cuenta no está activa. Habla con la oficina.' }, { status: 401 })
  const { db, staff } = s
  const [{ data: tenant }, { data: reqs }] = await Promise.all([
    db.from('tenants').select('name, timezone').eq('id', staff.tenant_id).single(),
    db.from('cleaning_requests').select('id, code, room_name, summary, status, created_at').eq('assigned_staff_id', staff.id).in('status', ['notified', 'accepted']).order('created_at'),
  ])
  // Tasks the cleaner added for their own rooms (+ Tareas): open ones, plus today's finished ones.
  const { data: tasks } = await db
    .from('cleaning_tasks')
    .select('id, room_id, room_name, kind, status, created_at, done_at')
    .eq('tenant_id', staff.tenant_id)
    .eq('staff_id', staff.id)
    .or(`status.eq.open,done_at.gte.${new Date(Date.now() - 18 * 3600_000).toISOString()}`)
    .order('created_at', { ascending: true })
  const tz = (tenant?.timezone as string) || 'America/Mexico_City'
  let rooms: unknown[] = []
  let roomsError: string | null = null
  const cb = await cloudbedsForTenant(db, staff.tenant_id)
  if (cb) {
    try {
      const board = await cleaningBoard(db, staff.tenant_id, cb, tz)
      // Only the rooms assigned to this cleaner (Cleaning panel → Cleaning staff).
      const mine = new Set(staff.room_ids ?? [])
      rooms = board.rooms.filter((r) => mine.has(r.id))
      if (new URL(request.url).searchParams.get('view') === 'hotel') {
        const own = await hotelToday(cb, board, tz, String(tenant?.name ?? ''))
        const sisters = await sisterHotels(db, staff.tenant_id, own.today)
        const byTime = <T extends { time?: string | null }>(a: T, b: T) => (a.time ?? '99').localeCompare(b.time ?? '99')
        const arrivals = {
          today: [...own.arrivals.today, ...sisters.arrivals.today].sort(byTime),
          tomorrow: [...own.arrivals.tomorrow, ...sisters.arrivals.tomorrow].sort(byTime),
        }
        const departures = {
          today: [...own.departures.today, ...sisters.departures.today],
          tomorrow: [...own.departures.tomorrow, ...sisters.departures.tomorrow],
        }
        return NextResponse.json({
          hotel: tenant?.name ?? '',
          hotels: [String(tenant?.name ?? ''), ...sisters.names],
          staff: { name: staff.name, clockedIn: staff.clocked_in },
          ...own,
          arrivals,
          departures,
          counts: { ...own.counts, arrivals: arrivals.today.length, departures: departures.today.length },
        })
      }
    } catch (e) {
      roomsError = e instanceof Error ? e.message : 'No se pudieron cargar las habitaciones'
    }
  }
  return NextResponse.json({
    hotel: tenant?.name ?? '',
    timezone: tz,
    staff: { name: staff.name, clockedIn: staff.clocked_in, clockedInAt: staff.clocked_in_at, hasRooms: (staff.room_ids ?? []).length > 0 },
    rooms,
    roomsError,
    requests: reqs ?? [],
    tasks: tasks ?? [],
  })
}

export async function POST(request: Request) {
  const s = await staffFor()
  if (!s) return NextResponse.json({ error: 'Tu cuenta no está activa. Habla con la oficina.' }, { status: 401 })
  const { db, staff } = s
  const body = (await request.json().catch(() => ({}))) as { action?: string; roomId?: string; roomName?: string; requestId?: string; reservationId?: string; kind?: string; taskId?: string }

  if (body.action === 'clock_in') {
    await clockIn(db, staff)
    return NextResponse.json({ ok: true })
  }
  if (body.action === 'clock_out') {
    await clockOut(db, staff)
    return NextResponse.json({ ok: true })
  }
  if ((body.action === 'clean' || body.action === 'notify' || body.action === 'declined') && body.roomId) {
    if ((staff.room_ids ?? []).includes(body.roomId)) {
      const cb = await cloudbedsForTenant(db, staff.tenant_id)
      if (!cb) return NextResponse.json({ error: 'Cloudbeds no está conectado' }, { status: 400 })
      const { data: t } = await db.from('tenants').select('timezone').eq('id', staff.tenant_id).single()
      const r = await updateRoom({ db, tenantId: staff.tenant_id, cb, tz: (t?.timezone as string) || 'America/Mexico_City', roomId: body.roomId, action: body.action === 'notify' ? 'notify' : body.action === 'declined' ? 'declined' : 'clean', by: staff.name, staff: { id: staff.id, name: staff.name } })
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 })
      const n = r.guestNotice
      if (body.action === 'notify' && n && !n.sent) return NextResponse.json({ error: `No se pudo avisar al huésped. La oficina lo verá en el panel.` }, { status: 400 })
      return NextResponse.json({ ok: true, sent: n?.sent ?? false })
    }
    return NextResponse.json({ error: 'Esta habitación no está asignada a ti' }, { status: 403 })
  }
  // Everyone can check guests in: only today's arrivals, with the same "room still occupied" rule as the panel.
  if (body.action === 'check_in' && body.reservationId) {
    const cb = await cloudbedsForTenant(db, staff.tenant_id)
    if (!cb) return NextResponse.json({ error: 'Cloudbeds no está conectado' }, { status: 400 })
    const { data: t } = await db.from('tenants').select('timezone').eq('id', staff.tenant_id).single()
    const today = localDate(new Date(), (t?.timezone as string) || 'America/Mexico_City')
    const arrivals = await dashList(cb, 'arrivals', today).catch(() => [])
    const a = arrivals.find((x) => x.reservationID === body.reservationId)
    if (!a) return NextResponse.json({ error: 'Esta reserva no llega hoy.' }, { status: 400 })
    if (a.status === 'checked_in') return NextResponse.json({ ok: true })
    if (/unassigned|^—$/.test(a.room)) return NextResponse.json({ error: 'La reserva todavía no tiene habitación asignada. Pide a la oficina que la asigne.' }, { status: 400 })
    const dirty = await dirtyRoomsForCheckIn(db, staff.tenant_id, cb, (t?.timezone as string) || 'America/Mexico_City', a.reservationID)
    if (dirty.length) {
      return NextResponse.json({ error: `La habitación #${dirty.join(', #')} todavía no está limpia. Márcala como «Limpia y lista» antes de hacer el check-in.` }, { status: 409 })
    }
    try {
      await checkIn(cb, a.reservationID)
    } catch (e) {
      const m = e instanceof Error ? e.message : ''
      const busy = m.match(/Room (.+) still has (.+) checked in/)
      return NextResponse.json(
        { error: busy ? `La habitación ${busy[1]} todavía tiene a ${busy[2]} registrado. Primero hay que hacer su salida (check-out).` : `No se pudo hacer el check-in: ${m || 'error de Cloudbeds'}` },
        { status: 400 }
      )
    }
    return NextResponse.json({ ok: true })
  }
  // + Tareas: a task the cleaner registers for one of their rooms (e.g. a guest asked for an extra clean).
  if (body.action === 'add_task' && body.roomId) {
    const kind = body.kind === 'room_check' || body.kind === 'half' || body.kind === 'full' ? body.kind : null
    if (!kind) return NextResponse.json({ error: 'Elige un tipo de tarea' }, { status: 400 })
    if (!(staff.room_ids ?? []).includes(body.roomId)) return NextResponse.json({ error: 'Esta habitación no está asignada a ti' }, { status: 403 })
    const { error } = await db.from('cleaning_tasks').insert({
      tenant_id: staff.tenant_id,
      staff_id: staff.id,
      staff_name: staff.name,
      room_id: body.roomId,
      room_name: body.roomName ?? null,
      kind,
    })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    await db.from('room_cleaning_events').insert({ tenant_id: staff.tenant_id, room_id: body.roomId, room_name: body.roomName ?? null, event_type: 'task_added', detail: `${TASK_LABEL[kind]} añadida por ${staff.name}` })
    return NextResponse.json({ ok: true })
  }
  if (body.action === 'task_done' && body.taskId) {
    const { data: task } = await db.from('cleaning_tasks').update({ status: 'done', done_at: new Date().toISOString(), done_by: staff.name }).eq('id', body.taskId).eq('staff_id', staff.id).eq('status', 'open').select('room_id, room_name, kind').maybeSingle()
    if (task) await db.from('room_cleaning_events').insert({ tenant_id: staff.tenant_id, room_id: task.room_id, room_name: task.room_name, event_type: 'task_done', detail: `${TASK_LABEL[task.kind as keyof typeof TASK_LABEL]} hecha — ${staff.name}` })
    return NextResponse.json({ ok: true })
  }
  if ((body.action === 'accept' || body.action === 'done') && body.requestId) {
    const { data } = await db.from('cleaning_requests').select('*').eq('id', body.requestId).eq('assigned_staff_id', staff.id).maybeSingle()
    if (!data) return NextResponse.json({ error: 'Solicitud no encontrada' }, { status: 404 })
    if (body.action === 'accept') await acceptRequest(db, data as RequestRow, staff.name)
    else await completeRequest(db, data as RequestRow, staff.name)
    return NextResponse.json({ ok: true })
  }
  return NextResponse.json({ error: 'Acción desconocida' }, { status: 400 })
}

/** "Hotel hoy": the day at a glance for cleaning staff — arrivals (with times), departures, who is in, every room's state. */
async function hotelToday(cb: NonNullable<Awaited<ReturnType<typeof cloudbedsForTenant>>>, board: Awaited<ReturnType<typeof cleaningBoard>>, tz: string, hotelName: string) {
  const today = board.today
  const tomorrow = addDays(today, 1)
  const [arrToday, arrTomorrow, depTomorrow] = await Promise.all([
    dashList(cb, 'arrivals', today).catch(() => []),
    dashList(cb, 'arrivals', tomorrow).catch(() => []),
    dashList(cb, 'departures', tomorrow).catch(() => []),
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
    name: r.name,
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
async function sisterHotels(db: SupabaseClient, tenantId: string, today: string) {
  const empty = { names: [] as string[], arrivals: { today: [] as SisterArrival[], tomorrow: [] as SisterArrival[] }, departures: { today: [] as SisterDeparture[], tomorrow: [] as SisterDeparture[] } }
  const { data: me } = await db.from('tenants').select('maintenance_home_tenant_id').eq('id', tenantId).maybeSingle()
  const home = (me?.maintenance_home_tenant_id as string | null) || tenantId
  const { data: group } = await db.from('tenants').select('id, name').or(`id.eq.${home},maintenance_home_tenant_id.eq.${home}`)
  const sisters = (group ?? []).filter((t) => t.id !== tenantId)
  if (!sisters.length) return empty
  const tomorrow = addDays(today, 1)
  const out = empty
  for (const t of sisters) {
    const pms = await pmsForTenant(db, t.id as string).catch(() => null)
    if (!pms) continue
    out.names.push(String(t.name))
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
    const live = (s?: string) => !/cancel|declin|no.?show/i.test(s ?? '')
    const roomOf = (r: { roomName?: string; roomTypeName?: string; rooms?: { roomName?: string; roomTypeName?: string }[] }) =>
      r.roomName || r.rooms?.map((x) => x.roomName || x.roomTypeName).filter(Boolean).join(', ') || r.roomTypeName || '—'
    const arr = (list: typeof aT) =>
      (list?.arrivals ?? []).filter((a) => live(a.status)).map((a) => ({
        hotel: String(t.name), canCheckIn: false, reservationID: a.reservationID, room: roomOf(a), roomAssigned: true,
        guest: a.guestName ?? '', time: timeOf.get(a.reservationID) ?? null, in: false, ready: null,
      }))
    const dep = (list: typeof dT) =>
      (list?.departures ?? []).filter((d) => live(d.status)).map((d) => ({
        hotel: String(t.name), room: d.roomTypeName || d.rooms?.map((x) => x.roomName || x.roomTypeName).filter(Boolean).join(', ') || '—',
        guest: d.guestName ?? '', out: false, clean: true, doneToday: false, statusKnown: false,
      }))
    out.arrivals.today.push(...arr(aT))
    out.arrivals.tomorrow.push(...arr(aM))
    out.departures.today.push(...dep(dT))
    out.departures.tomorrow.push(...dep(dM))
  }
  return out
}
type SisterArrival = { hotel: string; canCheckIn: boolean; reservationID: string; room: string; roomAssigned: boolean; guest: string; time: string | null; in: boolean; ready: boolean | null }
type SisterDeparture = { hotel: string; room: string; guest: string; out: boolean; clean: boolean; doneToday: boolean; statusKnown: boolean }

const TASK_LABEL = { room_check: 'Room check', half: 'Media limpieza', full: 'Limpieza completa' } as const
