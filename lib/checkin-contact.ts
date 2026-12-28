import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizePhone, samePhone } from './phone'

/** Thrown when the reservation system never accepts changes to this booking (Lodgify, for bookings that come from Airbnb). */
export class ReadOnlyBooking extends Error {}

export interface CheckinContact { name: string | null; phone: string | null; email: string | null; country: string | null }

/**
 * What a guest gave in online check-in for a booking the reservation system won't let us change. Null for every
 * other booking: there the reservation itself holds the answers. Never throws, so messages still go out without it.
 */
export async function checkinContact(db: SupabaseClient, tenantId: string, reservationID: string): Promise<CheckinContact | null> {
  const { data, error } = await db
    .from('guest_checkins')
    .select('full_name, phone, email, country')
    .eq('tenant_id', tenantId)
    .eq('reservation_id', reservationID)
    .eq('kept_here', true)
    .maybeSingle()
  if (error) console.error('[checkin] contact read failed', error.message)
  if (!data) return null
  return { name: data.full_name || null, phone: data.phone || null, email: data.email || null, country: data.country || null }
}

/** Bookings whose guest gave this number in online check-in, where only we have it. */
export async function checkinReservationsByPhone(db: SupabaseClient, tenantId: string, phone: string): Promise<string[]> {
  const digits = normalizePhone(phone)
  if (digits.length < 8) return []
  const { data } = await db.from('guest_checkins').select('reservation_id, phone').eq('tenant_id', tenantId).eq('kept_here', true).like('phone', `%${digits.slice(-8)}`)
  return (data ?? []).filter((r) => samePhone(r.phone as string, phone)).map((r) => String(r.reservation_id))
}
