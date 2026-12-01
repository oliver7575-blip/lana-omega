import type { SupabaseClient } from '@supabase/supabase-js'
import { upcomingGuestPhones, type CB } from './cloudbeds-ops'
import { findGuestByPhone, findOrCreateGuest } from './guest-records'
import { mergeBookingGuest } from './email-thread'

export interface BackfillResult {
  upcoming: number
  needingPhone: number
  phoneFound: number
  stillNoPhone: number
  guestsCreated: number
  reservationsLinked: number
  alreadyLinked: number
  keptOtherBooking: number
  errors: string[]
  /** Dry run only: who would be filled (name, source, check-in; never the number). */
  preview?: { reservationID: string; guestName: string; source: string; checkin: string; action: string }[]
}

/**
 * Cloudbeds: bookings from Booking.com / Airbnb often reach us without a phone in the reservation list, yet the guest
 * profile has one. Files that number in the panel (guest + linked reservation) so Lana recognises the guest and
 * automatic messages can reach them. Only fills gaps: never overwrites a number or another saved booking that is still
 * current. Nothing is written back to Cloudbeds.
 */
export async function backfillPhonesCloudbeds(db: SupabaseClient, tenantId: string, cb: CB, today: string, apply: boolean): Promise<BackfillResult> {
  const out: BackfillResult = { upcoming: 0, needingPhone: 0, phoneFound: 0, stillNoPhone: 0, guestsCreated: 0, reservationsLinked: 0, alreadyLinked: 0, keptOtherBooking: 0, errors: [] }
  if (!apply) out.preview = []
  const rows = await upcomingGuestPhones(cb, today)
  out.upcoming = rows.length
  for (const r of rows) {
    if (r.listPhone) continue // reservation list already has it; the normal flows file those
    out.needingPhone++
    const phone = r.profilePhone
    if (!phone) { out.stillNoPhone++; continue }
    out.phoneFound++
    try {
      const existing = await findGuestByPhone(db, tenantId, phone)
      let guestId = existing?.id as string | undefined
      let action = 'link'
      if (!apply) {
        if (!existing) out.guestsCreated++
        const { data: saved } = guestId ? await db.from('guest_reservations').select('confirmation_number, start_date, end_date').eq('tenant_id', tenantId).eq('guest_id', guestId).maybeSingle() : { data: null }
        action = decide(saved, r.reservationID, r.startDate, today)
        tally(out, action)
        out.preview!.push({ reservationID: r.reservationID, guestName: r.guestName, source: r.source, checkin: r.startDate, action: existing ? action : 'new guest + link' })
        continue
      }
      if (!existing) {
        const g = await findOrCreateGuest(db, tenantId, phone, { name: r.guestName, email: r.email ?? undefined })
        if (!g) { out.stillNoPhone++; continue }
        guestId = g.id as string
        out.guestsCreated++
      }
      // A booking-only placeholder guest (from an email) folds into the real one.
      await mergeBookingGuest(db, tenantId, guestId as string, r.reservationID)
      const { data: saved } = await db.from('guest_reservations').select('confirmation_number, start_date, end_date').eq('tenant_id', tenantId).eq('guest_id', guestId as string).maybeSingle()
      action = decide(saved, r.reservationID, r.startDate, today)
      tally(out, action)
      if (action === 'link') {
        await db.from('guest_reservations').upsert(
          { tenant_id: tenantId, guest_id: guestId, confirmation_number: r.reservationID, status: r.status || null, start_date: r.startDate || null, end_date: r.endDate || null, room_label: r.room, synced_at: new Date().toISOString() },
          { onConflict: 'tenant_id,guest_id' }
        )
      }
    } catch (e) {
      out.errors.push(`${r.reservationID}: ${e instanceof Error ? e.message : 'failed'}`)
    }
  }
  return out
}

type Saved = { confirmation_number: unknown; start_date: unknown; end_date: unknown } | null

/** link: save this booking; already: it is saved; keep: the guest has another booking that is current and earlier. */
function decide(saved: Saved, reservationID: string, start: string, today: string): 'link' | 'already' | 'keep' {
  if (!saved) return 'link'
  if (String(saved.confirmation_number) === reservationID) return 'already'
  const savedEnd = String(saved.end_date ?? '').slice(0, 10)
  const savedStart = String(saved.start_date ?? '').slice(0, 10)
  if (!savedEnd || savedEnd < today) return 'link' // stale
  if (start && savedStart && start < savedStart) return 'link' // this one comes first
  return 'keep'
}

function tally(out: BackfillResult, action: 'link' | 'already' | 'keep' | string) {
  if (action === 'link') out.reservationsLinked++
  else if (action === 'already') out.alreadyLinked++
  else out.keptOtherBooking++
}
