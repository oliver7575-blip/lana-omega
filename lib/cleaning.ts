import type { SupabaseClient } from '@supabase/supabase-js'
import { roomsToday, getReservationGuestContact, type CB, type RoomStay, type RoomToday } from './cloudbeds-ops'
import { guestContactLodgify, roomsTodayLodgify } from './lodgify-ops'
import type { LodgifyAuth } from './lodgify'
import { staffHomeTenant } from './hotel-group'
import { compareRooms } from './room-order'
import { omegaGuestContact, omegaRoomsToday } from './cleaning-omega'

/** Where a hotel's rooms come from: Cloudbeds (Soirée), Lodgify houses (Lalo) or Omega's own PMS (Escalón). */
export type CleaningSource = CB | { lodgify: LodgifyAuth } | { omega: { tenantId: string } }
const isLodgify = (s: CleaningSource): s is { lodgify: LodgifyAuth } => 'lodgify' in s && !!s.lodgify
const isOmega = (s: CleaningSource): s is { omega: { tenantId: string } } => 'omega' in s && !!s.omega

/**
 * Today's rooms for the board. Lodgify has no check-in / check-out status: the app's own check-ins
 * (local_stay_status) count, and today's departures count as checked out from 11:00 (like Soirée).
 */
async function sourceRoomsToday(db: SupabaseClient, tenantId: string, src: CleaningSource, today: string, tz: string): Promise<RoomToday[]> {
  if (isOmega(src)) return omegaRoomsToday(db, src.omega.tenantId, today)
  if (!isLodgify(src)) return roomsToday(src, today)
  const rooms = await roomsTodayLodgify(src.lodgify, today)
  const ids = rooms.flatMap((r) => [r.arrival, r.stay, r.departure].filter(Boolean).map((x) => x!.reservationID))
  const { data, error } = ids.length
    ? await db.from('local_stay_status').select('reservation_id, checked_in_at, checked_out_at').eq('tenant_id', tenantId).in('reservation_id', ids)
    : { data: [], error: null }
  const st = new Map((error ? [] : data ?? []).map((x) => [String(x.reservation_id), x]))
  const after11 = zonedParts(new Date(), tz).hour >= 11
  for (const r of rooms) {
    if (r.stay) r.stay.status = 'checked_in'
    if (r.arrival && st.get(r.arrival.reservationID)?.checked_in_at) r.arrival.status = 'checked_in'
    if (r.departure) r.departure.status = after11 || st.get(r.departure.reservationID)?.checked_out_at ? 'checked_out' : 'checked_in'
  }
  return rooms
}
import { fromZoned, localDate, zonedParts } from './tz'
import { isPlaceholderPhone, normalizePhone } from './phone'
import { linkedPhoneForReservation } from './reservation-link'
import { loadMessagingContext } from './guest-messages'
import { getMapping, reservationValues, sendMappedTemplate } from './message-templates'
import { htmlToText, renderEmailTemplate, sendTenantEmail } from './email'
import { sendWhatsAppMessage } from './whatsapp-send'
import { ensureConversation, findGuestByPhone, findOrCreateGuest, logLanaMessage } from './guest-records'
import { CONCIERGE_MODEL } from './anthropic'
import { parseEscalationContacts } from './escalation-contacts'

/**
 * Cleaning module (first version).
 *
 * Each room gets three easy markers for today:
 *  - who is in it (vacant / occupied / leaving / arriving / turnover),
 *  - whether it gets cleaned today (check-out clean, stay-over service, or nothing),
 *  - whether it is clean or dirty.
 * Once a room is marked clean, staff can choose "Tell guest it's ready" (the arriving guest, or the guest staying in it).
 */

export type Occupancy = 'vacant' | 'occupied' | 'departing' | 'checked_out' | 'arriving' | 'arrived' | 'turnover'
/** checkout = full clean for a room someone leaves (or an empty room marked dirty); full / half = stay-over cleans. */
export type CleaningNeed = 'checkout' | 'full' | 'half' | 'none'

/**
 * Stay-over schedule (Soirée): a half clean every other day, a full clean (new sheets and towels) every 4th day,
 * counted from the arrival day (day 2 half, day 4 full, day 6 half, day 8 full…).
 */
export function scheduledService(stayStart: string, today: string): 'full' | 'half' | null {
  const day = Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${stayStart.slice(0, 10)}T12:00:00Z`)) / 86400000)
  if (!(day > 0)) return null
  if (day % 4 === 0) return 'full'
  if (day % 2 === 0) return 'half'
  return null
}

export interface CleaningRequest {
  id: string
  /** 'request' = routed through the cleaning team; 'escalation' = an older alert to the cleaning contact only. */
  kind: 'request' | 'escalation'
  room: string | null
  roomId?: string | null
  summary: string
  createdAt: string
  conversationId: string | null
  code?: string
  status?: string
  assignedName?: string | null
  assignedKind?: string | null
  dueAt?: string | null
  lastLog?: string | null
}

export interface BoardRoom {
  id: string
  name: string
  typeName: string
  occupancy: Occupancy
  departure: RoomStay | null
  arrival: RoomStay | null
  stay: RoomStay | null
  need: CleaningNeed
  /** Already cleaned today (only meaningful when need ≠ none). */
  doneToday: boolean
  /** The guest didn't want cleaning today (room ready, no work recorded). */
  declinedToday: boolean
  clean: boolean
  statusAt: string | null
  statusBy: string | null
  serviceToday: boolean
  /** Which day of the stay today is (arrival day = 0), for stay-overs. */
  stayDay: number | null
  /** What the schedule says for today, before any manual change. */
  scheduled: 'full' | 'half' | null
  /** Today's scheduled clean was skipped by hand. */
  skippedToday: boolean
  /** An arriving guest can be checked in: the room is clean and they are not in yet. */
  readyForArrival: boolean
  /** Who "your room is ready" goes to right now: the arriving guest, or the staying guest once today's half/full clean is done. */
  readyGuest: 'arrival' | 'stay' | null
  /** That guest was already told today. */
  notified: boolean
  requests: CleaningRequest[]
  /** Cleaning staff this room is assigned to. */
  cleaners: string[]
}

interface CleaningRow {
  room_id: string
  room_name: string | null
  status: 'dirty' | 'clean'
  status_at: string
  status_by: string | null
  service_date: string | null
  skip_date: string | null
  ready_notified_reservation: string | null
  ready_notified_at: string | null
  declined_date: string | null
  helper_staff_id: string | null
  helper_date: string | null
}

/** "Habitación 3", "hab. 3", "Room 3", "#3" → "3"; "Suite Mar" → "suitemar". */
export function roomKey(v: string | null | undefined): string {
  return String(v ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\b(habitacion|hab|cuarto|room|rm|no|num|numero)\b\.?/g, '')
    .replace(/[^a-z0-9]/g, '')
}

function startOfToday(tz: string): Date {
  const p = zonedParts(new Date(), tz)
  return fromZoned(p.year, p.month, p.day, 0, 0, tz)
}

/** Open guest requests for the cleaning team (towels, toilet paper, cleaning…) from the last 3 days. */
async function openCleaningRequests(db: SupabaseClient, tenantId: string): Promise<CleaningRequest[]> {
  const { data: tenant } = await db.from('tenants').select('escalation_contacts').eq('id', tenantId).single()
  const keys = parseEscalationContacts(tenant?.escalation_contacts)
    .map((c) => c.key)
    .filter((k) => k.includes('clean') || k.includes('limpieza') || k.includes('housekeeping'))
  if (!keys.includes('cleaning')) keys.push('cleaning')
  const { data } = await db
    .from('escalations')
    .select('id, room, summary, created_at, conversation_id')
    .eq('tenant_id', tenantId)
    .in('category', keys)
    .is('handled_at', null)
    .gte('created_at', new Date(Date.now() - 3 * 86400_000).toISOString())
    .order('created_at', { ascending: false })
  // Requests routed through the cleaning team show as requests, not as their escalation too.
  const { data: reqs } = await db
    .from('cleaning_requests')
    .select('id, code, room_id, room_name, summary, created_at, conversation_id, status, assigned_name, assigned_kind, due_at, escalation_id, log')
    .eq('tenant_id', tenantId)
    .in('status', ['pending', 'notified', 'accepted', 'held'])
    .order('created_at', { ascending: false })
  const linked = new Set((reqs ?? []).map((r) => r.escalation_id).filter(Boolean))
  const { data: linkedAll } = await db.from('cleaning_requests').select('escalation_id').eq('tenant_id', tenantId).not('escalation_id', 'is', null).gte('created_at', new Date(Date.now() - 4 * 86400_000).toISOString())
  for (const r of linkedAll ?? []) linked.add(r.escalation_id)
  const routed: CleaningRequest[] = (reqs ?? []).map((r) => {
    const log = (r.log as { text: string }[] | null) ?? []
    return {
      id: r.id as string,
      kind: 'request',
      room: (r.room_name as string | null) ?? null,
      roomId: (r.room_id as string | null) ?? null,
      summary: String(r.summary ?? ''),
      createdAt: r.created_at as string,
      conversationId: (r.conversation_id as string | null) ?? null,
      code: r.code as string,
      status: r.status as string,
      assignedName: (r.assigned_name as string | null) ?? null,
      assignedKind: (r.assigned_kind as string | null) ?? null,
      dueAt: (r.due_at as string | null) ?? null,
      lastLog: log.length ? log[log.length - 1].text : null,
    }
  })
  return [...routed, ...(data ?? []).filter((e) => !linked.has(e.id)).map((e) => ({
    id: e.id as string,
    kind: 'escalation' as const,
    room: (e.room as string | null) ?? null,
    summary: String(e.summary ?? ''),
    createdAt: e.created_at as string,
    conversationId: (e.conversation_id as string | null) ?? null,
  }))]
}

/** Which paid unit a room clean counts as: check-out and 4th-day cleans are full, stay-over cleans half. */
function workKindFor(room: RoomToday, _extraToday: boolean, today: string): 'half' | 'full' {
  if (room.departure) return 'full'
  if (room.stay) return scheduledService(room.stay.start, today) ?? 'half' // extra / requested stay-over clean = half
  return 'full'
}

/** The guest who should hear "your room is ready" for this room today, if any. */
function readyTarget(room: RoomToday, need: CleaningNeed, cleanedToday: boolean): { kind: 'arrival' | 'stay'; stay: RoomStay } | null {
  if (room.arrival && room.arrival.status !== 'checked_in') return { kind: 'arrival', stay: room.arrival }
  if (room.stay && (need === 'half' || need === 'full' || cleanedToday)) return { kind: 'stay', stay: room.stay }
  return null
}

export async function cleaningBoard(db: SupabaseClient, tenantId: string, cb: CleaningSource, tz: string) {
  const today = localDate(new Date(), tz)
  const dayStart = startOfToday(tz).toISOString()
  const home = await staffHomeTenant(db, tenantId)
  const [rooms, { data: rows }, requests, { data: staff }] = await Promise.all([
    sourceRoomsToday(db, tenantId, cb, today, tz),
    db.from('room_cleaning').select('room_id, room_name, status, status_at, status_by, service_date, skip_date, ready_notified_reservation, ready_notified_at, declined_date, helper_staff_id, helper_date').eq('tenant_id', tenantId),
    openCleaningRequests(db, tenantId),
    // The team works for the home hotel (Lalo's houses are cleaned by Soirée's cleaners).
    db.from('cleaning_staff').select('id, name, room_ids, active, clocked_in, clocked_in_at').eq('tenant_id', home),
  ])
  const rec = new Map(((rows ?? []) as CleaningRow[]).map((r) => [r.room_id, r]))
  const matched = new Set<string>()

  const board: BoardRoom[] = rooms.map((room) => {
    const r = rec.get(room.id)
    const cleanedToday = r?.status === 'clean' && r.status_at >= dayStart
    const scheduled = room.stay ? scheduledService(room.stay.start, today) : null
    const skippedToday = r?.skip_date === today
    const extraToday = r?.service_date === today
    const stayDay = room.stay ? Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${room.stay.start.slice(0, 10)}T12:00:00Z`)) / 86400000) : null
    const roomRequests = requests.filter((q) => (q.roomId ? q.roomId === room.id : q.room && roomKey(q.room) === roomKey(room.name)))
    roomRequests.forEach((q) => matched.add(q.id))

    let occupancy: Occupancy = 'vacant'
    if (room.departure && room.arrival) occupancy = 'turnover'
    else if (room.departure) occupancy = room.departure.status === 'checked_out' ? 'checked_out' : 'departing'
    else if (room.arrival) occupancy = room.arrival.status === 'checked_in' ? 'arrived' : 'arriving'
    else if (room.stay) occupancy = 'occupied'

    // What today's cleaning is: check-out day is always a full clean; stay-overs follow the half/full schedule
    // (or an extra half clean added by hand), unless skipped today.
    let need: CleaningNeed = 'none'
    if (room.departure) need = 'checkout'
    else if (room.stay && !skippedToday && (scheduled || extraToday)) need = scheduled ?? 'half'

    // Rooms with a clean due today start the day dirty, until they are marked clean that day.
    let clean = r ? r.status === 'clean' : true
    if (need !== 'none' && !cleanedToday) clean = false

    // Marked dirty by hand on another day: occupied rooms get a half clean, empty / arriving rooms a full clean.
    if (need === 'none' && !clean) need = room.stay ? 'half' : 'checkout'

    const readyForArrival = Boolean(room.arrival && room.arrival.status !== 'checked_in' && clean)
    const target = readyTarget(room, need, cleanedToday)
    const readyGuest: BoardRoom['readyGuest'] = target && clean && (target.kind === 'arrival' || cleanedToday) ? target.kind : null
    const notifiedToday = Boolean(target && r?.ready_notified_reservation === target.stay.reservationID && r.ready_notified_at && r.ready_notified_at >= dayStart)
    return {
      id: room.id,
      name: room.name,
      typeName: room.typeName,
      occupancy,
      departure: room.departure,
      arrival: room.arrival,
      stay: room.stay,
      need,
      doneToday: need !== 'none' && cleanedToday,
      declinedToday: r?.declined_date === today && cleanedToday,
      clean,
      statusAt: r?.status_at ?? null,
      statusBy: r?.status_by ?? null,
      serviceToday: need === 'full' || need === 'half',
      stayDay,
      scheduled,
      skippedToday,
      readyForArrival,
      readyGuest,
      notified: notifiedToday,
      requests: roomRequests,
      // Handed to a helper for today (accepted request) → the helper; otherwise the assigned cleaners.
      cleaners:
        r?.helper_date === today && r.helper_staff_id
          ? (staff ?? []).filter((m) => m.id === r.helper_staff_id).map((m) => `${m.name as string} (hoy)`)
          : (staff ?? []).filter((m) => m.active && ((m.room_ids as string[] | null) ?? []).includes(room.id)).map((m) => m.name as string),
    }
  })

  board.sort((a, b) => compareRooms(a.name, b.name))
  // Work registry for today: units per staff member and type (cleaners are paid per unit).
  const { data: work } = await db
    .from('cleaning_tasks')
    .select('staff_name, kind')
    .eq('tenant_id', tenantId)
    .eq('status', 'done')
    .gte('done_at', dayStart)
  const perStaff = new Map<string, { room_check: number; half: number; full: number; request: number }>()
  const asStaff = await adminCleanerNames(db, tenantId)
  for (const w of work ?? []) {
    const k = asStaff.get(String(w.staff_name ?? '').toLowerCase())?.name ?? String(w.staff_name ?? '—')
    const row = perStaff.get(k) ?? { room_check: 0, half: 0, full: 0, request: 0 }
    row[w.kind as 'room_check' | 'half' | 'full' | 'request']++
    perStaff.set(k, row)
  }
  const { data: openTasks } = await db
    .from('cleaning_tasks')
    .select('id, room_id, room_name, kind, staff_name, created_at')
    .eq('tenant_id', tenantId)
    .eq('status', 'open')
    .order('created_at')

  return {
    today,
    workToday: [...perStaff.entries()].map(([name, c]) => ({ name, ...c })),
    openTasks: openTasks ?? [],
    rooms: board,
    otherRequests: requests.filter((q) => !matched.has(q.id)),
    staff: (staff ?? []).filter((m) => m.active).map((m) => ({ id: m.id as string, name: m.name as string, clockedIn: Boolean(m.clocked_in), clockedInAt: (m.clocked_in_at as string | null) ?? null })),
  }
}

async function logEvent(db: SupabaseClient, tenantId: string, roomId: string, roomName: string, type: string, detail: string) {
  await db.from('room_cleaning_events').insert({ tenant_id: tenantId, room_id: roomId, room_name: roomName, event_type: type, detail })
}

export interface MarkResult {
  ok: boolean
  error?: string
  /** Result of telling the arriving guest, when there was one. */
  guestNotice?: { sent: boolean; skipped?: string; error?: string; guestName?: string; channels?: string[] }
}

/**
 * Panel users who are also cleaning staff (same first name as the cleaner, set in staff_users.full_name): marks and units
 * recorded under their login e-mail count for them as a cleaner, not as a second person.
 */
export async function adminCleanerNames(db: SupabaseClient, tenantId: string): Promise<Map<string, { id: string; name: string }>> {
  const home = await staffHomeTenant(db, tenantId)
  const [{ data: users }, { data: staff }] = await Promise.all([
    db.from('staff_users').select('email, full_name').in('tenant_id', [tenantId, home]),
    db.from('cleaning_staff').select('id, name').eq('tenant_id', home).eq('active', true),
  ])
  const out = new Map<string, { id: string; name: string }>()
  for (const u of users ?? []) {
    const n = String(u.full_name ?? '').trim().toLowerCase()
    const m = n && (staff ?? []).find((x) => String(x.name).trim().toLowerCase() === n)
    if (m && u.email) out.set(String(u.email).toLowerCase(), { id: String(m.id), name: String(m.name) })
  }
  return out
}

/**
 * Sets a room clean or dirty, switches today's stay-over service on/off, or ("notify") tells the guest the room is ready.
 */
export async function updateRoom(args: {
  db: SupabaseClient
  tenantId: string
  cb: CleaningSource
  tz: string
  roomId: string
  action: 'clean' | 'dirty' | 'service_on' | 'service_off' | 'notify' | 'declined'
  by: string
  notify?: boolean
  /** The cleaner doing the work (cleaner page / WhatsApp). Marking a room clean records one paid unit for them. */
  staff?: { id: string; name: string } | null
  /** false = change the room's state only, never touch the work registry. Units are recorded only from the cleaner app or the admin panel. */
  recordUnit?: boolean
}): Promise<MarkResult> {
  const { db, tenantId, cb, tz, roomId, action, by } = args
  // A panel user who is also a cleaner (same name) is that cleaner, not a second person.
  const asCleaner = args.staff ?? (action === 'clean' ? (await adminCleanerNames(db, tenantId)).get(by.toLowerCase()) ?? null : null)
  const today = localDate(new Date(), tz)
  const rooms = await sourceRoomsToday(db, tenantId, cb, today, tz)
  const room = rooms.find((r) => r.id === roomId)
  if (!room) return { ok: false, error: 'Room not found' }

  const { data: existing } = await db.from('room_cleaning').select('*').eq('tenant_id', tenantId).eq('room_id', roomId).maybeSingle()
  const base = { tenant_id: tenantId, room_id: roomId, room_name: room.name }

  if (action === 'service_on' || action === 'service_off') {
    // On: undo a skip, or add an extra half clean on a day the schedule has none. Off: skip today's clean.
    const patch = action === 'service_on' ? { service_date: today, skip_date: null } : { service_date: null, skip_date: today }
    const { error } = await db
      .from('room_cleaning')
      .upsert({ ...base, ...(existing ? {} : { status: 'clean' }), ...patch }, { onConflict: 'tenant_id,room_id' })
    if (error) return { ok: false, error: error.message }
    await logEvent(db, tenantId, roomId, room.name, action, action === 'service_on' ? `Limpieza de estancia hoy (${by})` : `Sin limpieza hoy (${by})`)
    return { ok: true }
  }

  // The guest didn't want cleaning: the room counts as ready today, but NO unit of work is recorded (cleaners are paid per unit).
  if (action === 'declined') {
    const { error } = await db
      .from('room_cleaning')
      .upsert({ ...base, status: 'clean', status_at: new Date().toISOString(), status_by: `${by} (no quiso limpieza)`, declined_date: today }, { onConflict: 'tenant_id,room_id' })
    if (error) return { ok: false, error: error.message }
    await logEvent(db, tenantId, roomId, room.name, 'declined', `No quiso limpieza — ${by}`)
    return { ok: true }
  }

  if (action === 'clean' || action === 'dirty') {
    const dayStart = startOfToday(tz).toISOString()
    const alreadyCleanToday = existing?.status === 'clean' && existing.status_at >= dayStart
    const { error } = await db
      .from('room_cleaning')
      .upsert({ ...base, status: action, status_at: new Date().toISOString(), status_by: by, ...(action === 'clean' ? { declined_date: null } : {}) }, { onConflict: 'tenant_id,room_id' })
    if (error) return { ok: false, error: error.message }
    await logEvent(db, tenantId, roomId, room.name, action === 'clean' ? 'marked_clean' : 'marked_dirty', `${action === 'clean' ? 'Limpia / lista' : 'Sucia'} — ${by}`)
    // Marked dirty again the same day: the clean didn't count, so today's recorded unit(s) for this room are taken back.
    if (action === 'dirty') {
      const { data: removed } = await db
        .from('cleaning_tasks')
        .delete()
        .eq('tenant_id', tenantId)
        .eq('room_id', roomId)
        .eq('status', 'done')
        .neq('kind', 'request')
        .gte('done_at', dayStart)
        .select('id')
      if (removed?.length) await logEvent(db, tenantId, roomId, room.name, 'unit_removed', `Marcada sucia: se quitó la limpieza registrada hoy (${removed.length}) — ${by}`)
    }
    // Work registry: one unit per room cleaned (full on check-out / full days, half on half days and extra cleans).
    if (action === 'clean' && !alreadyCleanToday && args.recordUnit !== false) {
      const kind = workKindFor(room, existing?.service_date === today, today)
      // The same unit (room + type, same day) is never recorded twice: an open task for it is completed instead.
      const { data: same } = await db
        .from('cleaning_tasks')
        .select('id, status')
        .eq('tenant_id', tenantId)
        .eq('room_id', roomId)
        .eq('kind', kind)
        .in('status', ['open', 'done'])
        .or(`created_at.gte.${dayStart},done_at.gte.${dayStart}`)
        .limit(1)
        .maybeSingle()
      if (same?.status === 'open') {
        await db.from('cleaning_tasks').update({ status: 'done', done_at: new Date().toISOString(), done_by: asCleaner?.name ?? by, staff_id: asCleaner?.id ?? null, staff_name: asCleaner?.name ?? by }).eq('id', same.id)
      }
      if (!same) await db.from('cleaning_tasks').insert({
        tenant_id: tenantId,
        staff_id: asCleaner?.id ?? null,
        staff_name: asCleaner?.name ?? by,
        room_id: roomId,
        room_name: room.name,
        kind,
        status: 'done',
        source: 'room_marked',
        done_at: new Date().toISOString(),
        done_by: asCleaner?.name ?? by,
      })
    }
    // Marking clean never messages anyone: the panel then offers "Tell guest it's ready" as a choice.
    return { ok: true }
  }

  // Clean (or "Tell guest it's ready"): tell today's arriving guest, or the staying guest after their half/full clean.
  const startToday = startOfToday(tz).toISOString()
  const cleanedToday = existing?.status === 'clean' && existing.status_at >= startToday
  const serviceDay = Boolean(room.stay && (scheduledService(room.stay.start, today) || existing?.service_date === today))
  const target = readyTarget(room, serviceDay ? 'half' : 'none', cleanedToday)
  if (!target) return { ok: true }
  const notice = await notifyRoomReady(db, tenantId, cb, target.stay, room.name)
  if (notice.sent) {
    await db.from('room_cleaning').update({ ready_notified_reservation: target.stay.reservationID, ready_notified_at: new Date().toISOString() }).eq('tenant_id', tenantId).eq('room_id', roomId)
    await logEvent(db, tenantId, roomId, room.name, 'guest_notified', `Lana avisó a ${target.stay.guestName} que la habitación está lista (${notice.channels.join(' + ')})`)
  }
  return { ok: true, guestNotice: { sent: notice.sent, skipped: notice.skipped, error: notice.error, guestName: target.stay.guestName, channels: notice.channels } }
}

/** Writes "your room is ready" in the language the guest has been using (Spanish if unknown). */
async function composeReadyMessage(db: SupabaseClient, conversationId: string | null, firstName: string, roomName: string): Promise<string> {
  const fallback = `¡Hola${firstName ? ` ${firstName}` : ''}! Tu habitación ${roomName} ya está limpia y lista para tu llegada. ✨\n\nHi${firstName ? ` ${firstName}` : ''}! Your room ${roomName} is clean and ready for you.`
  if (!conversationId) return fallback
  const { data: msgs } = await db
    .from('messages')
    .select('sender_type, content')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'guest')
    .order('created_at', { ascending: false })
    .limit(4)
  if (!msgs?.length) return fallback
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: CONCIERGE_MODEL,
        max_tokens: 200,
        system:
          'You write one short, warm WhatsApp message from a boutique hotel to a guest arriving today, saying their room is clean and ready for check-in. Write it in the language the guest has been writing in (shown below). One or two sentences, one emoji at most, no staff names, no promises about times. Output only the message.',
        messages: [{ role: 'user', content: `Guest first name: ${firstName || '(unknown)'}\nRoom: ${roomName}\n\nThe guest's recent messages:\n${msgs.map((m) => String(m.content ?? '').slice(0, 300)).reverse().join('\n')}` }],
      }),
      signal: AbortSignal.timeout(15000),
    })
    if (!res.ok) return fallback
    const data = (await res.json()) as { content?: { text?: string }[] }
    return (data.content ?? []).map((b) => b.text ?? '').join('').trim() || fallback
  } catch {
    return fallback
  }
}

/**
 * Tells a guest their room is ready, on WhatsApp and by email, like the other automated guest messages:
 *  - WhatsApp: the hotel's approved "Room ready" template (Automations) — works any time. Without a template,
 *    a normal message, which WhatsApp only delivers if the guest wrote in the last 24 hours.
 *  - Email: the "Room ready email" template (Automations), when it is switched on and the booking has an email.
 */
export async function notifyRoomReady(
  db: SupabaseClient,
  tenantId: string,
  cb: CleaningSource,
  stay: RoomStay,
  roomName: string
): Promise<{ sent: boolean; channels: string[]; skipped?: string; error?: string }> {
  const ctx = await loadMessagingContext(tenantId)
  if (!ctx) return { sent: false, channels: [], skipped: 'Hotel not found' }

  let contact: { phone: string | null; email: string | null } = { phone: null, email: null }
  try {
    contact = isOmega(cb)
      ? await omegaGuestContact(db, cb.omega.tenantId, stay.reservationID)
      : isLodgify(cb) ? await guestContactLodgify(cb.lodgify, stay.reservationID) : await getReservationGuestContact(cb, stay.reservationID)
  } catch {
    // Fall back to the number the guest linked by quoting the booking.
  }
  let phone = contact.phone
  if (!phone || isPlaceholderPhone(phone)) phone = await linkedPhoneForReservation(db, tenantId, stay.reservationID)
  if (phone && normalizePhone(phone).length < 8) phone = null

  const firstName = stay.guestName.trim().split(/\s+/)[0] ?? ''
  const known = phone ? await findGuestByPhone(db, tenantId, phone) : null
  const conversationId = known ? await ensureConversation(db, tenantId, known.id as string) : null
  const channels: string[] = []
  const problems: string[] = []
  const logLines: string[] = []

  // ---- WhatsApp ----
  if (!ctx.whatsapp) problems.push('WhatsApp not connected')
  else if (!phone) problems.push('no phone number on the booking')
  else {
    const mapping = getMapping(ctx.messageTemplates, 'room_ready')
    let res: { success: boolean; error?: string }
    let text: string
    if (mapping) {
      const values = { ...reservationValues({ reservationID: stay.reservationID, guestName: stay.guestName, startDate: stay.start, endDate: stay.end }, mapping.language, ctx.tenantName), room: roomName }
      res = await sendMappedTemplate(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, phone, mapping, values)
      text = `[WhatsApp template sent: ${mapping.name} — room ${roomName} ready]`
    } else {
      text = await composeReadyMessage(db, conversationId, firstName, roomName)
      res = await sendWhatsAppMessage(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, phone, text)
    }
    if (res.success) {
      channels.push('WhatsApp')
      logLines.push(text)
    } else {
      const outside24h = /131047|re-engagement|24 hours/i.test(res.error ?? '')
      problems.push(outside24h ? 'WhatsApp needs a "Room ready" template (the guest has not written in 24 hours) — choose one under Automations' : `WhatsApp: ${res.error ?? 'send failed'}`)
    }
  }

  // ---- Email ----
  const { data: tpl } = await db.from('email_templates').select('enabled, subject, body_html').eq('tenant_id', tenantId).eq('purpose', 'room_ready').maybeSingle()
  if (tpl?.enabled && tpl.subject?.trim() && tpl.body_html?.trim()) {
    if (!contact.email) problems.push('no email on the booking')
    else {
      const values = { ...reservationValues({ reservationID: stay.reservationID, guestName: stay.guestName, startDate: stay.start, endDate: stay.end }, 'es_MX', ctx.tenantName), room: roomName }
      const subject = renderEmailTemplate(tpl.subject, values, false)
      const html = renderEmailTemplate(tpl.body_html, values, true)
      const res = await sendTenantEmail(tenantId, contact.email, subject, html)
      if (res.success) {
        channels.push('email')
        logLines.push(`[Email sent to ${contact.email}: ${subject}]\n\n${htmlToText(html).slice(0, 3000)}`)
      } else problems.push(`Email: ${res.error ?? 'send failed'}`)
    }
  }

  if (logLines.length && phone) {
    const guest = known ?? (await findOrCreateGuest(db, tenantId, phone, { name: stay.guestName, email: contact.email ?? undefined }))
    const convId = conversationId ?? (guest ? await ensureConversation(db, tenantId, guest.id as string) : null)
    if (convId) for (const l of logLines) await logLanaMessage(db, tenantId, convId, l)
  }

  if (!channels.length) return { sent: false, channels, error: problems.join('; ') || 'Nothing was sent' }
  return { sent: true, channels, ...(problems.length ? { skipped: problems.join('; ') } : {}) }
}

/** Closes a guest's cleaning request from the Cleaning panel. A routed request tells the guest it's done. */
export async function closeRequest(db: SupabaseClient, tenantId: string, id: string, by: string, kind: 'request' | 'escalation' = 'escalation') {
  if (kind === 'request') {
    const { data } = await db.from('cleaning_requests').select('*').eq('tenant_id', tenantId).eq('id', id).maybeSingle()
    if (!data) return { ok: false, error: 'Request not found' }
    const { completeRequest } = await import('./cleaning-requests')
    await completeRequest(db, data as never, by)
    return { ok: true }
  }
  const { error } = await db
    .from('escalations')
    .update({ handled_at: new Date().toISOString(), handled_by: by, status: 'read' })
    .eq('tenant_id', tenantId)
    .eq('id', id)
  return { ok: !error, error: error?.message }
}

export async function recentCleaningEvents(db: SupabaseClient, tenantId: string) {
  const { data } = await db
    .from('room_cleaning_events')
    .select('id, room_name, event_type, detail, created_at')
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false })
    .limit(20)
  return data ?? []
}
