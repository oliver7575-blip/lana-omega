import crypto from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from './supabase/service'
import { cloudbedsForTenant } from './cloudbeds-tenant'
import { findAirbnbReservation, getGuestProfile, getReservationDetail, getReservationGuestContact, setArrivalTime, updateGuest, type CB } from './cloudbeds-ops'
import { lookupReservation } from './cloudbeds'
import { DIAL, toInternational } from './countries'
import { isPlaceholderPhone, samePhone } from './phone'
import { hotelToday } from './tz'
import { notifyStaff } from './escalation'
import { findEscalationContact, parseEscalationContacts } from './escalation-contacts'
import type { EncryptedPayload } from './crypto'

/**
 * Online check-in: the page a guest opens from a private link (/checkin/<token>) to confirm
 * name, email, mobile, country and arrival time. Answers are kept in guest_checkins and written to Cloudbeds.
 */

/** Hotels that use it. The page carries Soirée's own look and texts, so a new hotel needs its own first. */
const HOTELS = ['soiree']
const BASE_URL = 'https://admin.soiree.mx'
const MAX_SUBMITS = 10

/** Stored for "later than 11 pm". */
export const VERY_LATE = '23:59'
const LAST_ARRIVAL = '21:00'

export async function checkinEnabled(db: SupabaseClient, tenantId: string): Promise<boolean> {
  const { data } = await db.from('tenants').select('slug').eq('id', tenantId).maybeSingle()
  return HOTELS.includes(String(data?.slug ?? ''))
}

/** The guest's link for a reservation, created the first time it is asked for. Null if the hotel doesn't use it. */
export async function checkinLink(tenantId: string, reservationID: string): Promise<string | null> {
  const db = createServiceClient()
  if (!reservationID || !(await checkinEnabled(db, tenantId))) return null
  await db.from('guest_checkins').upsert(
    { tenant_id: tenantId, reservation_id: reservationID, token: crypto.randomBytes(18).toString('base64url') },
    { onConflict: 'tenant_id,reservation_id', ignoreDuplicates: true }
  )
  const { data } = await db.from('guest_checkins').select('token').eq('tenant_id', tenantId).eq('reservation_id', reservationID).maybeSingle()
  return data?.token ? `${BASE_URL}/checkin/${data.token}` : null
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
  /** Booked on Airbnb, which doesn't let hosts ask for email or phone: those are neither shown nor asked for. */
  airbnb: boolean
  /** The Airbnb confirmation code, for the ready-made WhatsApp message Lana recognises the booking by. */
  code: string
}
export type CheckinState = { state: 'open'; stay: CheckinStay } | { state: 'invalid' | 'closed' | 'error' }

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
}

async function load(token: string) {
  if (!/^[A-Za-z0-9_-]{24}$/.test(token)) return null
  const db = createServiceClient()
  const { data } = await db.from('guest_checkins').select('*').eq('token', token).maybeSingle<Row>()
  if (!data || !(await checkinEnabled(db, data.tenant_id))) return null
  return { db, row: data }
}

async function booking(cb: CB, reservationID: string) {
  const d = await getReservationDetail(cb, reservationID)
  // getReservation leaves out the guest's id on this account; the reservations list has it. Without it nothing can be saved on the guest.
  if (!d.guestID) d.guestID = (await lookupReservation(cb.apiKey, cb.propertyId, reservationID)).guestID ?? null
  if (!d.guestPhone || !d.guestEmail || !d.guestCountry) {
    const c = await getReservationGuestContact(cb, reservationID).catch(() => null)
    d.guestPhone ??= c?.phone ?? null
    d.guestEmail ??= c?.email ?? null
    d.guestCountry ??= c?.country ?? null
  }
  // Some bookings carry the contact details only on the guest's profile. A stand-in number counts as none.
  const noPhone = !d.guestPhone || isPlaceholderPhone(d.guestPhone)
  if (d.guestID && (noPhone || !d.guestEmail || !d.guestCountry)) {
    const p = await getGuestProfile(cb, d.guestID).catch(() => ({}) as Record<string, unknown>)
    const pick = (...keys: string[]) => keys.map((k) => (typeof p[k] === 'string' ? (p[k] as string).trim() : ''))
    if (noPhone) d.guestPhone = pick('guestCellPhone', 'guestPhone', 'cellPhone', 'phone', 'guestHomePhone', 'homePhone').find((x) => x && !isPlaceholderPhone(x)) ?? d.guestPhone
    d.guestEmail ??= pick('guestEmail', 'email').find(Boolean) ?? null
    d.guestCountry ??= pick('guestCountry', 'country').find(Boolean) ?? null
  }
  return d
}

/** The link works until the guest has checked out (or the booking was cancelled, or its dates passed without a check-in). */
function stateOf(d: { status: string; endDate: string }): 'open' | 'closed' {
  const s = d.status.toLowerCase()
  if (s === 'checked_in') return 'open'
  return ['canceled', 'cancelled', 'no_show', 'checked_out'].includes(s) || (d.endDate && d.endDate < hotelToday()) ? 'closed' : 'open'
}
const isAirbnb = (d: { source: string | null }) => /airbnb/i.test(d.source ?? '')
const isInHouse = (d: { status: string }) => d.status.toLowerCase() === 'checked_in'

export async function loadCheckin(token: string): Promise<CheckinState> {
  try {
    const l = await load(token)
    if (!l) return { state: 'invalid' }
    const cb = await cloudbedsForTenant(l.db, l.row.tenant_id)
    if (!cb) return { state: 'error' }
    const d = await booking(cb, l.row.reservation_id)
    const state = stateOf(d)
    if (state !== 'open') return { state }
    const { row } = l
    const done = Boolean(row.completed_at)
    const country = (d.guestCountry ?? '').toUpperCase()
    // The reservation is the truth, so later changes by staff show too. The guest's own answers
    // come first only when Cloudbeds refused them, and fill in whatever it doesn't have.
    const first = (mine: string | null, theirs: string) => (done && row.pms_error ? mine || theirs : theirs || (done && mine) || '')
    return {
      state: 'open',
      stay: {
        startDate: d.startDate,
        endDate: d.endDate,
        room: [...new Set(d.rooms.map((r) => r.roomTypeName).filter(Boolean))].join(', '),
        name: first(row.full_name, d.guestName),
        email: isAirbnb(d) ? '' : first(row.email, d.guestEmail ?? ''),
        phone: isAirbnb(d) ? '' : first(row.phone, d.guestPhone && !isPlaceholderPhone(d.guestPhone) ? d.guestPhone : ''),
        country: first(row.country, DIAL[country] ? country : ''),
        time: first(row.arrival_time, d.estimatedArrivalTime?.slice(0, 5) ?? ''),
        completed: done,
        inHouse: isInHouse(d),
        airbnb: isAirbnb(d),
        code: isAirbnb(d) ? airbnbCode(d.confirmationCode ?? '') : '',
      },
    }
  } catch (err) {
    console.error('[checkin] load failed', err)
    return { state: 'error' }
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
export async function airbnbToken(code: string, ip: string): Promise<{ token: string } | { problem: 'not_found' | 'blocked' | 'error' }> {
  try {
    const db = createServiceClient()
    const { data: tenant } = await db.from('tenants').select('id').eq('slug', HOTELS[0]).maybeSingle()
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

    const cb = await cloudbedsForTenant(db, tenantId)
    if (!cb) return { problem: 'error' }
    const hit = await findAirbnbReservation(cb, code)
    if (!hit) {
      await db.from('checkin_misses').insert({ ip_hash: ipHash })
      return { problem: 'not_found' }
    }
    // Taken from here, not read again by code: identical reads within one page load return the first (empty) answer.
    const token = (await checkinLink(tenantId, hit.reservationID))?.split('/').pop()
    await db.from('guest_checkins').update({ channel_code: code }).eq('tenant_id', tenantId).eq('reservation_id', hit.reservationID)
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

  const cb = await cloudbedsForTenant(db, row.tenant_id)
  if (!cb) return { ok: false, status: 503, error: 'unavailable' }
  let d: Awaited<ReturnType<typeof booking>>
  try {
    d = await booking(cb, row.reservation_id)
  } catch (err) {
    console.error('[checkin] booking read failed', err)
    return { ok: false, status: 503, error: 'unavailable' }
  }
  if (stateOf(d) !== 'open') return { ok: false, status: 409, error: 'closed' }
  const inHouse = isInHouse(d)
  const airbnb = isAirbnb(d)
  if (!airbnb && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !phone || isPlaceholderPhone(phone))) return { ok: false, status: 400, error: 'invalid' }
  if (!inHouse && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { ok: false, status: 400, error: 'invalid' }

  // Kept here first, so the answers survive even if Cloudbeds refuses them.
  const { error: saveError } = await db
    .from('guest_checkins')
    .update({
      full_name: name, ...(airbnb ? {} : { email, phone }), country, ...(inHouse ? {} : { arrival_time: time }),
      language: input.lang === 'es' ? 'es' : 'en',
      completed_at: new Date().toISOString(),
      submit_count: row.submit_count + 1,
      pms_error: null,
      alert_error: null,
      ...(row.previous ? {} : { previous: { name: d.guestName, email: d.guestEmail, phone: d.guestPhone, country: d.guestCountry, time: d.estimatedArrivalTime } }),
    })
    .eq('id', row.id)
  if (saveError) {
    console.error('[checkin] save failed', saveError)
    return { ok: false, status: 500, error: 'unavailable' }
  }

  // Only what the guest changed goes to Cloudbeds.
  const fields: Record<string, string> = {}
  if (name.toLowerCase() !== d.guestName.replace(/\s+/g, ' ').trim().toLowerCase()) {
    const [first, ...rest] = name.split(' ')
    fields.guestFirstName = first
    if (rest.length) fields.guestLastName = rest.join(' ')
  }
  if (!airbnb && email.toLowerCase() !== (d.guestEmail ?? '').toLowerCase()) fields.guestEmail = email
  if (!airbnb && !samePhone(phone, d.guestPhone)) { fields.guestPhone = phone; fields.guestCellPhone = phone }
  if (country !== (d.guestCountry ?? '').toUpperCase()) fields.guestCountry = country

  const problems: string[] = []
  const timeChanged = !inHouse && d.estimatedArrivalTime?.slice(0, 5) !== time
  await Promise.all([
    Object.keys(fields).length === 0
      ? null
      : d.guestID
        ? updateGuest(cb, d.guestID, fields).catch((e) => { problems.push(`datos del huésped: ${e instanceof Error ? e.message : e}`) })
        : problems.push('datos del huésped: la reserva no tiene perfil de huésped'),
    timeChanged ? setArrivalTime(cb, d.reservationID, time).catch((e) => { problems.push(`hora de llegada: ${e instanceof Error ? e.message : e}`) }) : null,
  ])
  if (problems.length) {
    console.error('[checkin] Cloudbeds refused', row.reservation_id, problems)
    await db.from('guest_checkins').update({ pms_error: problems.join(' · ').slice(0, 500) }).eq('id', row.id)
  }

  // After 9 pm has to be arranged by a person. Alerted once per new time, not every time the form is sent.
  const isLate = !inHouse && (time > LAST_ARRIVAL || time < '06:00') && (timeChanged || !row.completed_at)
  return {
    ok: true,
    alert: isLate
      ? () => alertLateArrival(db, row.tenant_id, row.id, { name, phone: airbnb ? '' : phone, airbnb, time, id: d.reservationID, start: d.startDate, end: d.endDate, room: d.rooms.map((r) => r.roomName ?? r.roomTypeName).filter(Boolean).join(', ') })
      : undefined,
  }
}

const time0 = (t: string) => (t < '06:00' ? 'de madrugada, después de medianoche' : 'después de las 21:00')

async function alertLateArrival(db: SupabaseClient, tenantId: string, checkinId: string, g: { name: string; phone: string; airbnb: boolean; time: string; id: string; start: string; end: string; room: string }) {
  const [{ data: tenant }, { data: wa }] = await Promise.all([
    db.from('tenants').select('escalation_contacts, message_templates').eq('id', tenantId).single(),
    db.from('tenant_integrations').select('status, credentials, config').eq('tenant_id', tenantId).eq('integration_type', 'whatsapp').maybeSingle(),
  ])
  const contact = findEscalationContact(parseEscalationContacts(tenant?.escalation_contacts), 'reservations')
  const phoneNumberId = (wa?.config as { phone_number_id?: string } | null)?.phone_number_id
  // One line (WhatsApp template fields can't hold line breaks).
  const summary = [
    `Llegada fuera de horario: ${g.name} llegará ${g.time === VERY_LATE ? 'después de las 23:00' : `a las ${g.time} (${time0(g.time)})`}`,
    `Cloudbeds #${g.id}`, `${g.start} → ${g.end}`, g.room, g.phone, 'por check-in en línea', g.airbnb ? 'Contactar al huésped por el chat de Airbnb para coordinar' : 'Contactar al huésped para coordinar',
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
