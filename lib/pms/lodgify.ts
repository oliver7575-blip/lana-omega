/**
 * Lodgify adapter. Reads come from the Lodgify API (lib/lodgify.ts).
 *
 * Arrival times: Lodgify has no confirmed "estimated arrival time" field
 * (its /checkin endpoint records an actual check-in, which must not be used
 * for an estimate), so Lana's arrival-time updates are saved in Omega's own
 * pms_arrival_times table instead and shown to staff from there.
 */
import {
  findReservationByPhone,
  getArrivalsInWindow,
  getDeparturesInWindow,
  getRecentlyCreatedReservations,
  getRoomTypePhotos,
  lookupReservation,
  testConnection,
  type LodgifyAuth,
} from '../lodgify'
import { availabilityWithPricesLodgify, setContactPhoneLodgify } from '../lodgify-ops'
import { checkinContact, checkinReservationsByPhone } from '../checkin-contact'
import { hotelToday } from '../tz'
import { createServiceClient } from '../supabase/service'
import type { PmsAdapter } from './types'

type Lookup = Awaited<ReturnType<typeof lookupReservation>>

/** A looked-up booking with the contact details the guest gave in online check-in, where Lodgify can't hold them. */
async function withCheckinContact(tenantId: string, r: Lookup): Promise<Lookup> {
  if (!r.found || !r.reservationID) return r
  const given = await checkinContact(createServiceClient(), tenantId, r.reservationID)
  return given ? { ...r, guestPhone: given.phone ?? r.guestPhone, guestEmail: given.email ?? r.guestEmail } : r
}

export function lodgifyAdapter(tenantId: string, auth: LodgifyAuth): PmsAdapter {
  return {
    kind: 'lodgify',
    label: 'Lodgify',
    cacheKey: `lodgify:${tenantId}:${auth.propertyId ?? 'all'}`,
    lodgify: auth,

    lookupReservation: async (confirmationNumber) => withCheckinContact(tenantId, await lookupReservation(auth, confirmationNumber)),
    async findReservationByPhone(phone) {
      const r = await findReservationByPhone(auth, phone)
      if (r.found || r.error || (r.matches ?? 0) > 1) return r
      const ids = await checkinReservationsByPhone(createServiceClient(), tenantId, phone)
      const live = (await Promise.all(ids.slice(0, 5).map((id) => lookupReservation(auth, id)))).filter(
        (x) => x.found && x.status !== 'canceled' && x.status !== 'enquiry' && (x.endDate ?? '') >= hotelToday(),
      )
      if (live.length !== 1) return { found: false, matches: live.length }
      return { ...(await withCheckinContact(tenantId, live[0])), matches: 1 }
    },
    setContactPhone: (confirmationNumber, phone) => setContactPhoneLodgify(auth, confirmationNumber, phone),

    async updateArrivalTime(confirmationNumber, arrivalTime) {
      const lookup = await lookupReservation(auth, confirmationNumber)
      if (!lookup.found) {
        if (lookup.error) {
          return {
            success: false,
            error: `Could not reach the reservation system to verify this: ${lookup.error}. This is not necessarily a problem with the confirmation number.`,
          }
        }
        return { success: false, error: 'No reservation found for that confirmation number' }
      }
      if (!lookup.reservationID) return { success: false, error: 'Reservation found but has no id' }

      const db = createServiceClient()
      const { error } = await db.from('pms_arrival_times').upsert(
        {
          tenant_id: tenantId,
          reservation_id: lookup.reservationID,
          arrival_time: arrivalTime,
          source: 'lana',
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'tenant_id,reservation_id' }
      )
      if (error) return { success: false, error: error.message }
      return { success: true }
    },

    getArrivalsInWindow: (date) => getArrivalsInWindow(auth, date),
    getDeparturesInWindow: (date) => getDeparturesInWindow(auth, date),
    getRecentlyCreatedReservations: (hours) => getRecentlyCreatedReservations(auth, hours),
    getRoomTypePhotos: () => getRoomTypePhotos(auth),
    async checkAvailability(checkIn, checkOut, adults, children) {
      try {
        const nights = Math.max(1, Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / 86_400_000))
        const rows = await availabilityWithPricesLodgify(auth, checkIn, checkOut, adults, children)
        return {
          success: true, checkIn, checkOut, nights, guests: adults + children, currency: 'MXN',
          anyAvailable: rows.length > 0,
          options: rows.map((r) => ({ roomType: r.name, maxGuests: r.maxGuests, unitsFree: 1, pricePerNight: r.perNight, totalForStay: r.total })),
        }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : 'Could not check availability', checkIn, checkOut, nights: 0, guests: adults + children, anyAvailable: false, options: [] }
      }
    },
    testConnection: () => testConnection(auth),
  }
}
