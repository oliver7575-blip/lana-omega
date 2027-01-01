import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizePhone } from './phone'
import { hotelToday } from './tz'
import { mergeBookingGuest } from './email-thread'
import { isWhatsAppUserId } from './phone'

export const nameWords = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 2)

/** True when every word of the surname the guest gave appears in the booking's guest name (accents and case ignored). */
export function surnameMatches(bookingGuestName: string | undefined, lastName: string | undefined): boolean {
  const given = nameWords(lastName ?? '')
  const have = new Set(nameWords(bookingGuestName ?? ''))
  return given.length > 0 && given.every((w) => have.has(w))
}

export function phoneMatches(a: string | undefined | null, b: string | undefined | null): boolean {
  const x = normalizePhone(a).slice(-10)
  const y = normalizePhone(b).slice(-10)
  return x.length >= 8 && x === y
}

type Found = { found?: boolean; reservationID?: string; guestName?: string; guestPhone?: string; status?: string; startDate?: string; endDate?: string; roomTypeName?: string }

/**
 * A guest who quotes a confirmation number only gets that booking saved as theirs when something checks out:
 * the booking's phone is the number they write from, or the surname they gave is on the booking.
 */
export async function linkIfVerified(
  db: SupabaseClient,
  tenantId: string,
  guestId: string,
  result: Found,
  proof: { phone?: string | null; lastName?: string | null }
): Promise<'phone' | 'surname' | null> {
  if (!result?.found || !result.reservationID) return null
  const by = phoneMatches(result.guestPhone, proof.phone) ? 'phone' : surnameMatches(result.guestName, proof.lastName ?? undefined) ? 'surname' : null
  if (!by) return null
  await db.from('guest_reservations').upsert(
    {
      tenant_id: tenantId,
      guest_id: guestId,
      confirmation_number: String(result.reservationID),
      status: result.status ?? null,
      start_date: (result.startDate ?? '').slice(0, 10) || null,
      end_date: (result.endDate ?? '').slice(0, 10) || null,
      room_label: result.roomTypeName ?? null,
      synced_at: new Date().toISOString(),
    },
    { onConflict: 'tenant_id,guest_id' }
  )
  return by
}

/**
 * WhatsApp: the number a guest writes from becomes the contact number of any
 * reservation they quote (Oliver's rule, 30 Nov 2026 — Booking.com no longer
 * shares guest phones). The booking is saved as this guest's, so every later
 * conversation from this number picks it up, and the number is written to the
 * PMS booking when the PMS supports it (Cloudbeds). Lodgify bookings keep the
 * number in guest_reservations only, which automatic messages fall back to.
 */
export async function linkToSender(
  db: SupabaseClient,
  tenantId: string,
  guestId: string,
  result: Found,
  senderPhone: string,
  pms: { setContactPhone?: (confirmationNumber: string, phone: string) => Promise<{ success: boolean; changed?: boolean; error?: string }> } | null
): Promise<boolean> {
  if (!result?.found || !result.reservationID) return false
  const confirmation = String(result.reservationID)
  await db.from('guest_reservations').upsert(
    {
      tenant_id: tenantId,
      guest_id: guestId,
      confirmation_number: confirmation,
      status: result.status ?? null,
      start_date: (result.startDate ?? '').slice(0, 10) || null,
      end_date: (result.endDate ?? '').slice(0, 10) || null,
      room_label: result.roomTypeName ?? null,
      synced_at: new Date().toISOString(),
    },
    { onConflict: 'tenant_id,guest_id' }
  )
  await mergeBookingGuest(db, tenantId, guestId, confirmation)
  // A WhatsApp user ID (username guest who hid their number) is not a phone: don't write it on the booking.
  if (pms?.setContactPhone && !isWhatsAppUserId(senderPhone) && !phoneMatches(result.guestPhone, senderPhone)) {
    try {
      const saved = await pms.setContactPhone(confirmation, senderPhone)
      if (!saved.success) console.warn('[reservation-link] could not save contact phone on booking', confirmation, saved.error)
    } catch (e) {
      console.warn('[reservation-link] contact phone save failed', confirmation, e instanceof Error ? e.message : e)
    }
  }
  return true
}

/**
 * The WhatsApp number linked to a reservation in Lana (newest link wins), for
 * automatic messages when the booking itself has no phone.
 */
export async function linkedPhoneForReservation(db: SupabaseClient, tenantId: string, reservationID: string): Promise<string | null> {
  const { data: links } = await db
    .from('guest_reservations')
    .select('guest_id, synced_at')
    .eq('tenant_id', tenantId)
    .eq('confirmation_number', String(reservationID))
    .order('synced_at', { ascending: false, nullsFirst: false })
    .limit(5)
  for (const l of links ?? []) {
    const { data: g } = await db.from('guests').select('phone').eq('id', l.guest_id).maybeSingle()
    const phone = (g?.phone as string | null) ?? null
    if (phone && normalizePhone(phone).length >= 8) return phone
  }
  return null
}


/**
 * Whether a looked-up booking is one Lana may treat as the guest's own current one: not cancelled, not a no-show,
 * not already checked out, and the stay hasn't ended. An old guest writing again must not get an old booking back.
 */
export function isLiveReservation(r: Record<string, unknown> | null | undefined): boolean {
  if (!r) return false
  const status = String(r.status ?? '').toLowerCase().replace(/[\s-]/g, '_')
  if (['canceled', 'cancelled', 'no_show', 'noshow', 'checked_out', 'checkedout', 'declined', 'enquiry'].includes(status)) return false
  const end = String(r.endDate ?? '').slice(0, 10)
  if (/^\d{4}-\d{2}-\d{2}$/.test(end) && end < hotelToday()) return false
  return true
}
