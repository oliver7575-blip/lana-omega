import crypto from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from './supabase/service'
import { CHECKIN_HOTELS, checkinHotel, type CheckinHotel } from './checkin-hotels'
import { checkinPms, type CheckinBooking } from './checkin-pms'
import { ReadOnlyBooking } from './checkin-contact'
import { DIAL, toInternational } from './countries'
import { isPlaceholderPhone } from './phone'
import { notifyStaff } from './escalation'
import { findEscalationContact, parseEscalationContacts } from './escalation-contacts'
import type { EncryptedPayload } from './crypto'

/**
 * Online check-in: the page a guest opens from a private link (/checkin/<token>) to confirm
 * name, email, mobile, country and arrival time. Answers are kept in guest_checkins and written to the hotel's reservation system.
 */

const MAX_SUBMITS = 10

/** Stored for "later than 11 pm". */
export const VERY_LATE = '23:59'
const LAST_ARRIVAL = '21:00'

/** Which hotel's page this tenant uses, or null if it doesn't use online check-in. */
export async function checkinHotelOf(db: SupabaseClient, tenantId: string): Promise<CheckinHotel | null> {
  const { data } = await db.from('tenants').select('slug').eq('id', tenantId).maybeSingle()
  return checkinHotel(data?.slug)
}

/** The guest's link for a reservation, created the first time it is asked for. Null if the hotel doesn't use it. */
export async function checkinLink(tenantId: string, reservationID: string): Promise<string | null> {
  const db = createServiceClient()
  const hotel = reservationID ? await checkinHotelOf(db, tenantId) : null
  if (!hotel) return null
  await db.from('guest_checkins').upsert(
    { tenant_id: tenantId, reservation_id: reservationID, token: crypto.randomBytes(18).toString('base64url') },
    { onConflict: 'tenant_id,reservation_id', ignoreDuplicates: true }
  )
  const { data } = await db.from('guest_checkins').select('token').eq('tenant_id', tenantId).eq('reservation_id', reservationID).maybeSingle()
  return data?.token ? `${CHECKIN_HOTELS[hotel].base}/checkin/${data.token}` : null
}

export interface CheckinStay {
  startDate: string
  endDate: string
  room: string
  name: string
  email: string
  phone: string
  country: string
  time: string
  completed: boolean
  /** Already checked in: the arrival time no longer matters, the contact details still can change. */
  inHouse: boolean
  /** Booked on Airbnb: email and phone are offered but never required. */
  airbnb: boolean
  /** The Airbnb confirmation code, for the ready-made WhatsApp message Lana recognises the booking by. */
  code: string
}
/** The hotel is known as soon as the link is. */
export type CheckinState = ({ state: 'open'; stay: CheckinStay } | { state: 'invalid' | 'closed' | 'error' }) & { hotel?: CheckinHotel }

interface Row {
  id: string
  tenant_id: string
  reservation_id: string
  completed_at: string | null
  submit_count: number
  full_name: string | null
  email: string | null
  phone: string | null
  country: string | null
  arrival_time: string | null
  previous: unknown
  pms_error: string | null
  kept_here: boolean
}

async function load(token: string) {
  if (!/^[A-Za-z0-9_-]{24}$/.test(token)) return null
  const db = createServiceClient()
  const { data } = await db.from('guest_checkins').select('*').eq('token', token).maybeSingle<Row>()
  const hotel = data ? await checkinHotelOf(db, data.tenant_id) : null
  return data && hotel ? { db, row: data, hotel } : null
}

const isAirbnb = (d: { source: string | null }) => /airbnb/i.test(d.source ?? '')

export async function loadCheckin(token: string): Promise<CheckinState> {
  let hotel: CheckinHotel | undefined
  try {
    const l = await load(token)
    if (!l) return { state: 'invalid' }
    hotel = l.hotel
    const pms = await checkinPms(l.db, l.row.tenant_id)
    if (!pms) return { state: 'error', hotel }
    const d = await pms.read(l.row.reservation_id)
    if (!d.open) return { state: 'closed', hotel }
    const { row } = l
    const done = Boolean(row.completed_at)
    const country = (d.guestCountry ?? '').toUpperCase()
    // The reservation is the truth, so later changes by staff show too. The guest's own answers
    // come first only when the reservation system refused them, and fill in whatever it doesn't have.
    const first = (mine: string | null, theirs: string) => (done && (row.pms_error || row.kept_here) ? mine || theirs : theirs || (done && mine) || '')
    return {
      state: 'open',
      hotel,
      stay: {
        startDate: d.startDate,
        endDate: d.endDate,
        room: [...new Set(d.roomTypes)].join(', '),
        name: first(row.full_name, d.guestName),
        email: first(row.email, d.guestEmail ?? ''),
        phone: first(row.phone, d.guestPhone && !isPlaceholderPhone(d.guestPhone) ? d.guestPhone : ''),
        country: first(row.country, DIAL[country] ? country : ''),
        time: first(row.arrival_time, d.time ?? ''),
        completed: done,
        inHouse: d.inHouse,
        airbnb: isAirbnb(d),
        code: isAirbnb(d) ? airbnbCode(d.code ?? '') : '',
      },
    }
  } catch (err) {
    console.error('[checkin] load failed', err)
    return { state: 'error', hotel }
  }
}

const MISSES_PER_VISITOR = 8
const MISSES_IN_TOTAL = 150

/** "HMABC12345" out of whatever the address or the guest's typing holds, or ''. */
export const airbnbCode = (raw: string) => /HM[A-Z0-9]{8}(?![A-Z0-9])/.exec(raw.toUpperCase())?.[0] ?? ''

/**
 * The check-in token for an Airbnb confirmation code. The code is what opens the booking, so wrong ones are
 * counted per visitor and overall (last hour), and further tries are refused.
 */
export async function airbnbToken(hotel: CheckinHotel, code: string, ip: string): Promise<{ token: string } | { problem: 'not_found' | 'blocked' | 'error' }> {
  try {
    const db = createServiceClient()
    const { data: tenant } = await db.from('tenants').select('id').eq('slug', hotel).maybeSingle()
    if (!tenant) return { problem: 'error' }
    const tenantId = tenant.id as string
    const ipHash = crypto.createHash('sha256').update(`checkin:${ip}`).digest('hex').slice(0, 32)
    const since = new Date(Date.now() - 3600_000).toISOString()
    const [mine, all] = await Promise.all([
      db.from('checkin_misses').select('id', { count: 'exact', head: true }).gte('created_at', since).eq('ip_hash', ipHash),
      db.from('checkin_misses').select('id', { count: 'exact', head: true }).gte('created_at', since),
    ])
    if (mine.error || all.error) return { problem: 'error' }
    if ((mine.count ?? 0) >= MISSES_PER_VISITOR) return { problem: 'blocked' }
    const { data: known } = await db.from('guest_checkins').select('token').eq('tenant_id', tenantId).eq('channel_code', code).maybeSingle()
    if (known?.token) return { token: known.token as string }
    if ((all.count ?? 0) >= MISSES_IN_TOTAL) return { problem: 'blocked' }

    const pms = await checkinPms(db, tenantId)
    if (!pms) return { problem: 'error' }
    const reservationID = await pms.findAirbnb(code)
    if (!reservationID) {
      await db.from('checkin_misses').insert({ ip_hash: ipHash })
      return { problem: 'not_found' }
    }
    // Taken from here, not read again by code: identical reads within one page load return the first (empty) answer.
    const token = (await checkinLink(tenantId, reservationID))?.split('/').pop()
    await db.from('guest_checkins').update({ channel_code: code }).eq('tenant_id', tenantId).eq('reservation_id', reservationID)
    return token ? { token } : { problem: 'error' }
  } catch (err) {
    console.error('[checkin] Airbnb code lookup failed', err)
    return { problem: 'error' }
  }
}

export interface CheckinInput { name?: unknown; email?: unknown; phone?: unknown; country?: unknown; time?: unknown; lang?: unknown }

export async function submitCheckin(token: string, input: CheckinInput): Promise<{ ok: true; alert?: () => Promise<void> } | { ok: false; status: number; error: string }> {
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
  const name = str(input.name, 120)
  const email = str(input.email, 200)
  const country = str(input.country, 2).toUpperCase()
  const phone = toInternational(str(input.phone, 40), country)
  const time = str(input.time, 5)
  if (name.length < 2 || !DIAL[country]) return { ok: false, status: 400, error: 'invalid' }

  const l = await load(token)
  if (!l) return { ok: false, status: 404, error: 'not_found' }
  const { db, row } = l
  if (row.submit_count >= MAX_SUBMITS) return { ok: false, status: 429, error: 'too_many' }

  const pms = await checkinPms(db, row.tenant_id)
  if (!pms) return { ok: false, status: 503, error: 'unavailable' }
  let d: CheckinBooking
  try {
    d = await pms.read(row.reservation_id)
  } catch (err) {
    console.error('[checkin] booking read failed', err)
    return { ok: false, status: 503, error: 'unavailable' }
  }
  if (!d.open) return { ok: false, status: 409, error: 'closed' }
  const inHouse = d.inHouse
  const airbnb = isAirbnb(d)
  // Airbnb guests may leave either one empty, but what they do write has to be usable.
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || (airbnb && !email)
  const phoneOk = phone ? !isPlaceholderPhone(phone) : airbnb && !str(input.phone, 40)
  if (!emailOk || !phoneOk) return { ok: false, status: 400, error: 'invalid' }
  if (!inHouse && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { ok: false, status: 400, error: 'invalid' }

  // Kept here first, so the answers survive even if the reservation system refuses them.
  const { error: saveError } = await db
    .from('guest_checkins')
    .update({
      full_name: name, email: email || null, phone: phone || null, country, ...(inHouse ? {} : { arrival_time: time }),
      language: input.lang === 'es' ? 'es' : 'en',
      completed_at: new Date().toISOString(),
      submit_count: row.submit_count + 1,
      pms_error: null,
      alert_error: null,
      ...(row.previous ? {} : { previous: { name: d.guestName, email: d.guestEmail, phone: d.guestPhone, country: d.guestCountry, time: d.time } }),
    })
    .eq('id', row.id)
  if (saveError) {
    console.error('[checkin] save failed', saveError)
    return { ok: false, status: 500, error: 'unavailable' }
  }

  const problems: string[] = []
  /** The reservation system never takes changes to this booking: not a fault, the details are used from here (lib/checkin-contact.ts). */
  let keptHere = false
  const timeChanged = !inHouse && d.time !== time
  await Promise.all([
    pms.saveGuest(d, { name, country, email, phone }).catch((e) => { if (e instanceof ReadOnlyBooking) keptHere = true; else problems.push(`datos del huésped: ${e instanceof Error ? e.message : e}`) }),
    timeChanged ? pms.saveTime(d.reservationID, time).catch((e) => { problems.push(`hora de llegada: ${e instanceof Error ? e.message : e}`) }) : null,
  ])
  if (keptHere !== Boolean(row.kept_here)) await db.from('guest_checkins').update({ kept_here: keptHere }).eq('id', row.id)
  if (problems.length) {
    console.error(`[checkin] ${pms.label} refused`, row.reservation_id, problems)
    await db.from('guest_checkins').update({ pms_error: problems.join(' · ').slice(0, 500) }).eq('id', row.id)
  }

  // After 9 pm has to be arranged by a person. Alerted once per new time, not every time the form is sent.
  const isLate = !inHouse && (time > LAST_ARRIVAL || time < '06:00') && (timeChanged || !row.completed_at)
  return {
    ok: true,
    alert: isLate
      ? () => alertLateArrival(db, row.tenant_id, row.id, { system: pms.label, name, phone, airbnb, time, id: d.reservationID, start: d.startDate, end: d.endDate, room: d.rooms.join(', ') })
      : undefined,
  }
}

const time0 = (t: string) => (t < '06:00' ? 'de madrugada, después de medianoche' : 'después de las 21:00')

async function alertLateArrival(db: SupabaseClient, tenantId: string, checkinId: string, g: { system: string; name: string; phone: string; airbnb: boolean; time: string; id: string; start: string; end: string; room: string }) {
  const [{ data: tenant }, { data: wa }] = await Promise.all([
    db.from('tenants').select('escalation_contacts, message_templates').eq('id', tenantId).single(),
    db.from('tenant_integrations').select('status, credentials, config').eq('tenant_id', tenantId).eq('integration_type', 'whatsapp').maybeSingle(),
  ])
  const contact = findEscalationContact(parseEscalationContacts(tenant?.escalation_contacts), 'reservations')
  const phoneNumberId = (wa?.config as { phone_number_id?: string } | null)?.phone_number_id
  // One line (WhatsApp template fields can't hold line breaks).
  const summary = [
    `Llegada fuera de horario: ${g.name} llegará ${g.time === VERY_LATE ? 'después de las 23:00' : `a las ${g.time} (${time0(g.time)})`}`,
    `${g.system} #${g.id}`, `${g.start} → ${g.end}`, g.room, g.phone, 'por check-in en línea', g.airbnb && !g.phone ? 'Contactar al huésped por el chat de Airbnb para coordinar' : 'Contactar al huésped para coordinar',
  ].filter(Boolean).join(' · ')
  let delivered = false
  if (contact && wa?.status === 'connected' && wa.credentials && phoneNumberId) {
    const r = await notifyStaff(phoneNumberId, wa.credentials as EncryptedPayload, contact.phone, `Reserva ${g.id}`, { category: 'reservations', summary, urgency: 'normal' }, tenant?.message_templates, g.name)
    delivered = r.success
    if (!r.success) console.error('[checkin] staff alert failed', r.error)
  }
  if (!delivered) {
    // Nobody was told: the reservation window says so.
    await db.from('guest_checkins').update({ alert_error: 'late arrival alert not sent' }).eq('id', checkinId)
    return
  }
  // Not an escalation: hidden from the panel and already handled. It only lets Lana know what the team's reply is about.
  const now = new Date().toISOString()
  await db.from('escalations').insert({ tenant_id: tenantId, conversation_id: null, guest_id: null, category: 'reservations', urgency: 'normal', summary, room: null, delivered, hidden: true, status: 'read', handled_at: now, handled_by: 'auto: online check-in' })
}

/**
 * Adds the guest's online check-in form to a reservation lookup, so Lana can hand over the link when a guest
 * asks for it. Nothing is added for hotels without the form, or when the booking isn't found.
 */
export async function withCheckinForm<T>(tenantId: string, result: T): Promise<T> {
  const r = result as { found?: boolean; reservationID?: string } | null
  if (!r?.found || !r.reservationID) return result
  try {
    const url = await checkinLink(tenantId, String(r.reservationID))
    if (!url) return result
    const { data } = await createServiceClient().from('guest_checkins').select('completed_at').eq('tenant_id', tenantId).eq('reservation_id', String(r.reservationID)).maybeSingle()
    const completed = Boolean(data?.completed_at)
    return {
      ...result,
      onlineCheckin: {
        url,
        completed,
        note: completed
          ? 'The guest has already completed the online check-in form. They can reopen the link to change their details.'
          : 'This guest has an online check-in form (name, email, mobile, country and arrival time, about one minute). Send this exact link when they ask about a check-in form, or when you want their arrival time. It is private to this reservation: send it only to the guest whose booking this is.',
      },
    }
  } catch {
    return result
  }
}
