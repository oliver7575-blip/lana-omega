import type { SupabaseClient } from '@supabase/supabase-js'
import { cloudbedsForTenant } from './cloudbeds-tenant'
import { findAirbnbReservation, getGuestProfile, getReservationDetail, getReservationGuestContact, setArrivalTime, updateGuest, type CB } from './cloudbeds-ops'
import { lookupReservation } from './cloudbeds'
import { checkinBookingLodgify, findAirbnbBookingLodgify, saveCheckinGuestLodgify } from './lodgify-ops'
import type { LodgifyAuth } from './lodgify'
import { pmsForTenant } from './pms'
import { isPlaceholderPhone, samePhone } from './phone'
import { hotelToday } from './tz'

/** A booking as online check-in needs it, whichever system the hotel uses. */
export interface CheckinBooking {
  reservationID: string
  /** Cloudbeds only: the guest profile that holds the contact details. */
  guestID: string | null
  guestName: string
  guestEmail: string | null
  guestPhone: string | null
  guestCountry: string | null
  source: string | null
  /** The channel's own confirmation number. */
  code: string | null
  startDate: string
  endDate: string
  /** Room types, for the guest. */
  roomTypes: string[]
  /** Rooms, for staff. */
  rooms: string[]
  /** "HH:MM", or null when nobody has given one. */
  time: string | null
  /** The link works until the guest has checked out (or the booking was cancelled, or its dates passed without a check-in). */
  open: boolean
  /** Already here: the arrival time no longer matters, the contact details still can change. */
  inHouse: boolean
}

/** What the guest wrote. An empty email or phone (optional for Airbnb guests) leaves the booking's own as it is. */
export interface CheckinGuest { name: string; email?: string; phone?: string; country: string }

export interface CheckinPms {
  /** Shown to staff, e.g. "Cloudbeds". */
  label: string
  read(id: string): Promise<CheckinBooking>
  /** Saves only what the guest changed. Throws with the reason if it wasn't saved. */
  saveGuest(b: CheckinBooking, g: CheckinGuest): Promise<void>
  saveTime(id: string, time: string): Promise<void>
  findAirbnb(code: string): Promise<string | null>
}

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Which of the guest's answers differ from the booking. */
function changes(b: CheckinBooking, g: CheckinGuest): Partial<CheckinGuest> {
  return {
    ...(tidy(g.name).toLowerCase() !== tidy(b.guestName).toLowerCase() ? { name: tidy(g.name) } : {}),
    ...(g.email && g.email.toLowerCase() !== (b.guestEmail ?? '').toLowerCase() ? { email: g.email } : {}),
    ...(g.phone && !samePhone(g.phone, b.guestPhone) ? { phone: g.phone } : {}),
    ...(g.country !== (b.guestCountry ?? '').toUpperCase() ? { country: g.country } : {}),
  }
}

function cloudbedsCheckin(cb: CB): CheckinPms {
  return {
    label: 'Cloudbeds',
    async read(id) {
      const d = await getReservationDetail(cb, id)
      // getReservation leaves out the guest's id on this account; the reservations list has it. Without it nothing can be saved on the guest.
      if (!d.guestID) d.guestID = (await lookupReservation(cb.apiKey, cb.propertyId, id)).guestID ?? null
      if (!d.guestPhone || !d.guestEmail || !d.guestCountry) {
        const c = await getReservationGuestContact(cb, id).catch(() => null)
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
      const s = d.status.toLowerCase()
      const inHouse = s === 'checked_in'
      return {
        reservationID: d.reservationID, guestID: d.guestID ?? null,
        guestName: d.guestName, guestEmail: d.guestEmail ?? null, guestPhone: d.guestPhone ?? null, guestCountry: d.guestCountry ?? null,
        source: d.source ?? null, code: d.confirmationCode ?? null, startDate: d.startDate, endDate: d.endDate,
        roomTypes: d.rooms.map((r) => r.roomTypeName).filter(Boolean),
        rooms: d.rooms.map((r) => r.roomName ?? r.roomTypeName).filter(Boolean),
        time: d.estimatedArrivalTime?.slice(0, 5) || null,
        open: inHouse || !(['canceled', 'cancelled', 'no_show', 'checked_out'].includes(s) || (d.endDate && d.endDate < hotelToday())),
        inHouse,
      }
    },
    async saveGuest(b, g) {
      const c = changes(b, g)
      const fields: Record<string, string> = {}
      if (c.name) {
        const [first, ...rest] = c.name.split(' ')
        fields.guestFirstName = first
        if (rest.length) fields.guestLastName = rest.join(' ')
      }
      if (c.email) fields.guestEmail = c.email
      if (c.phone) { fields.guestPhone = c.phone; fields.guestCellPhone = c.phone }
      if (c.country) fields.guestCountry = c.country
      if (!Object.keys(fields).length) return
      if (!b.guestID) throw new Error('la reserva no tiene perfil de huésped')
      await updateGuest(cb, b.guestID, fields)
    },
    saveTime: async (id, time) => { await setArrivalTime(cb, id, time) },
    findAirbnb: async (code) => (await findAirbnbReservation(cb, code))?.reservationID ?? null,
  }
}

function lodgifyCheckin(db: SupabaseClient, tenantId: string, auth: LodgifyAuth): CheckinPms {
  return {
    label: 'Lodgify',
    async read(id) {
      const [b, { data: at, error }] = await Promise.all([
        checkinBookingLodgify(auth, id),
        db.from('pms_arrival_times').select('arrival_time').eq('tenant_id', tenantId).eq('reservation_id', id).maybeSingle(),
      ])
      if (error) throw new Error(error.message)
      const today = hotelToday()
      return {
        reservationID: b.id, guestID: null,
        guestName: b.name, guestEmail: b.email, guestPhone: b.phone, guestCountry: b.country,
        source: b.source, code: b.code, startDate: b.start, endDate: b.end,
        roomTypes: b.rental ? [b.rental] : [], rooms: b.rental ? [b.rental] : [],
        time: (at?.arrival_time as string | null)?.slice(0, 5) || null,
        open: b.live && b.end >= today,
        // Lodgify doesn't record who has checked in: from the day after arrival the guest counts as here.
        inHouse: b.start < today,
      }
    },
    async saveGuest(b, g) {
      const c = changes(b, g)
      if (Object.keys(c).length) await saveCheckinGuestLodgify(auth, b.reservationID, c)
    },
    // Lodgify has no arrival-time field: kept where the panel, Lana and the staff app read it.
    async saveTime(id, time) {
      const { error } = await db.from('pms_arrival_times').upsert(
        { tenant_id: tenantId, reservation_id: id, arrival_time: time, source: 'online check-in', updated_at: new Date().toISOString() },
        { onConflict: 'tenant_id,reservation_id' },
      )
      if (error) throw new Error(error.message)
    },
    findAirbnb: (code) => findAirbnbBookingLodgify(auth, code),
  }
}

/** The hotel's reservation system, for online check-in. Null if none is connected. */
export async function checkinPms(db: SupabaseClient, tenantId: string): Promise<CheckinPms | null> {
  const cb = await cloudbedsForTenant(db, tenantId)
  if (cb) return cloudbedsCheckin(cb)
  const auth = (await pmsForTenant(db, tenantId))?.lodgify
  return auth ? lodgifyCheckin(db, tenantId, auth) : null
}
