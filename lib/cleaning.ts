import type { SupabaseClient } from '@supabase/supabase-js'
import { roomsToday, getReservationGuestContact, type CB, type RoomStay } from './cloudbeds-ops'
import { fromZoned, localDate, zonedParts } from './tz'
import { isPlaceholderPhone, normalizePhone } from './phone'
import { linkedPhoneForReservation } from './reservation-link'
import { loadMessagingContext } from './guest-messages'
import { getMapping, reservationValues, sendMappedTemplate } from './message-templates'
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
 * When cleaning staff mark a room clean and a guest arrives in it today, Lana tells that guest the room is ready.
 */

export type Occupancy = 'vacant' | 'occupied' | 'departing' | 'checked_out' | 'arriving' | 'arrived' | 'turnover'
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
  room: string | null
  summary: string
  createdAt: string
  conversationId: string | null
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
  /** The arriving guest was already told their room is ready. */
  notified: boolean
  requests: CleaningRequest[]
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
  return (data ?? []).map((e) => ({
    id: e.id as string,
    room: (e.room as string | null) ?? null,
    summary: String(e.summary ?? ''),
    createdAt: e.created_at as string,
    conversationId: (e.conversation_id as string | null) ?? null,
  }))
}

export async function cleaningBoard(db: SupabaseClient, tenantId: string, cb: CB, tz: string) {
  const today = localDate(new Date(), tz)
  const dayStart = startOfToday(tz).toISOString()
  const [rooms, { data: rows }, requests] = await Promise.all([
    roomsToday(cb, today),
    db.from('room_cleaning').select('room_id, room_name, status, status_at, status_by, service_date, skip_date, ready_notified_reservation').eq('tenant_id', tenantId),
    openCleaningRequests(db, tenantId),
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
    const roomRequests = requests.filter((q) => q.room && roomKey(q.room) === roomKey(room.name))
    roomRequests.forEach((q) => matched.add(q.id))

    let occupancy: Occupancy = 'vacant'
    if (room.departure && room.arrival) occupancy = 'turnover'
    else if (room.departure) occupancy = room.departure.status === 'checked_out' ? 'checked_out' : 'departing'
    else if (room.arrival) occupancy = room.arrival.status === 'checked_in' ? 'arrived' : 'arriving'
    else if (room.stay) occupancy = 'occupied'

    // A room someone leaves today is dirty until it is marked clean today.
    let clean = r ? r.status === 'clean' : true
    if (room.departure && !cleanedToday) clean = false

    let need: CleaningNeed = 'none'
    if (room.departure) need = 'checkout'
    else if (room.arrival && !clean) need = 'checkout'
    else if (room.stay && !skippedToday && (scheduled || extraToday || roomRequests.length > 0)) need = scheduled ?? 'half'
    else if (!clean) need = 'checkout'

    const readyForArrival = Boolean(room.arrival && room.arrival.status !== 'checked_in' && clean)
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
      clean,
      statusAt: r?.status_at ?? null,
      statusBy: r?.status_by ?? null,
      serviceToday: need === 'full' || need === 'half',
      stayDay,
      scheduled,
      skippedToday,
      readyForArrival,
      notified: Boolean(room.arrival && r?.ready_notified_reservation === room.arrival.reservationID),
      requests: roomRequests,
    }
  })

  board.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  return { today, rooms: board, otherRequests: requests.filter((q) => !matched.has(q.id)) }
}

async function logEvent(db: SupabaseClient, tenantId: string, roomId: string, roomName: string, type: string, detail: string) {
  await db.from('room_cleaning_events').insert({ tenant_id: tenantId, room_id: roomId, room_name: roomName, event_type: type, detail })
}

export interface MarkResult {
  ok: boolean
  error?: string
  /** Result of telling the arriving guest, when there was one. */
  guestNotice?: { sent: boolean; skipped?: string; error?: string; guestName?: string }
}

/**
 * Sets a room clean or dirty, or switches today's stay-over service on/off.
 * Marking a room clean tells today's arriving guest it is ready (once per booking), unless notify is false.
 */
export async function updateRoom(args: {
  db: SupabaseClient
  tenantId: string
  cb: CB
  tz: string
  roomId: string
  action: 'clean' | 'dirty' | 'service_on' | 'service_off' | 'notify'
  by: string
  notify?: boolean
}): Promise<MarkResult> {
  const { db, tenantId, cb, tz, roomId, action, by } = args
  const today = localDate(new Date(), tz)
  const rooms = await roomsToday(cb, today)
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

  if (action === 'clean' || action === 'dirty') {
    const { error } = await db
      .from('room_cleaning')
      .upsert({ ...base, status: action, status_at: new Date().toISOString(), status_by: by }, { onConflict: 'tenant_id,room_id' })
    if (error) return { ok: false, error: error.message }
    await logEvent(db, tenantId, roomId, room.name, action === 'clean' ? 'marked_clean' : 'marked_dirty', `${action === 'clean' ? 'Limpia / lista' : 'Sucia'} — ${by}`)
    if (action === 'dirty') return { ok: true }
  }

  // Clean (or a manual "notify" resend): tell today's arriving guest, if any.
  const arrival = room.arrival
  if (!arrival || arrival.status === 'checked_in') return { ok: true }
  if (args.notify === false) return { ok: true, guestNotice: { sent: false, skipped: 'Not sent (switched off)', guestName: arrival.guestName } }
  if (action === 'clean' && existing?.ready_notified_reservation === arrival.reservationID) {
    return { ok: true, guestNotice: { sent: false, skipped: 'Guest was already told', guestName: arrival.guestName } }
  }
  const notice = await notifyRoomReady(db, tenantId, cb, arrival, room.name)
  if (notice.sent) {
    await db.from('room_cleaning').update({ ready_notified_reservation: arrival.reservationID, ready_notified_at: new Date().toISOString() }).eq('tenant_id', tenantId).eq('room_id', roomId)
    await logEvent(db, tenantId, roomId, room.name, 'guest_notified', `Lana avisó a ${arrival.guestName} que la habitación está lista`)
  }
  return { ok: true, guestNotice: { ...notice, guestName: arrival.guestName } }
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
 * Tells an arriving guest their room is ready. Uses the hotel's approved "Room ready" template when one is
 * chosen in Automations (works any time); otherwise a normal WhatsApp message, which WhatsApp only delivers
 * when the guest wrote to us in the last 24 hours.
 */
export async function notifyRoomReady(
  db: SupabaseClient,
  tenantId: string,
  cb: CB,
  arrival: RoomStay,
  roomName: string
): Promise<{ sent: boolean; skipped?: string; error?: string }> {
  const ctx = await loadMessagingContext(tenantId)
  if (!ctx?.whatsapp) return { sent: false, skipped: 'WhatsApp not connected' }

  let phone: string | null = null
  try {
    phone = (await getReservationGuestContact(cb, arrival.reservationID)).phone
  } catch {
    phone = null
  }
  if (!phone || isPlaceholderPhone(phone)) phone = await linkedPhoneForReservation(db, tenantId, arrival.reservationID)
  if (!phone || normalizePhone(phone).length < 8) return { sent: false, skipped: 'No phone number on the booking' }

  const firstName = arrival.guestName.trim().split(/\s+/)[0] ?? ''
  const known = await findGuestByPhone(db, tenantId, phone)
  const conversationId = known ? await ensureConversation(db, tenantId, known.id as string) : null

  const mapping = getMapping(ctx.messageTemplates, 'room_ready')
  let text: string
  let res: { success: boolean; error?: string }
  if (mapping) {
    const values = reservationValues({ reservationID: arrival.reservationID, guestName: arrival.guestName, startDate: arrival.start, endDate: arrival.end, roomTypeName: roomName }, mapping.language, ctx.tenantName)
    res = await sendMappedTemplate(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, phone, mapping, values)
    text = `[WhatsApp template sent: ${mapping.name} — room ${roomName} ready]`
  } else {
    text = await composeReadyMessage(db, conversationId, firstName, roomName)
    res = await sendWhatsAppMessage(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, phone, text)
  }
  if (!res.success) {
    const outside24h = /131047|re-engagement|24 hours/i.test(res.error ?? '')
    return {
      sent: false,
      error: outside24h
        ? "The guest hasn't written in the last 24 hours, so WhatsApp only allows a template. Choose a \"Room ready\" template under Automations."
        : res.error,
    }
  }
  const guest = known ?? (await findOrCreateGuest(db, tenantId, phone, { name: arrival.guestName }))
  const convId = conversationId ?? (guest ? await ensureConversation(db, tenantId, guest.id as string) : null)
  if (convId) await logLanaMessage(db, tenantId, convId, text)
  return { sent: true }
}

/** Closes a guest's cleaning request (the escalation) from the Cleaning panel. */
export async function closeRequest(db: SupabaseClient, tenantId: string, id: string, by: string) {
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
