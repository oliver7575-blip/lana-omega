import type { SupabaseClient } from '@supabase/supabase-js'
import { findOrCreateGuest } from './guest-records'
import { pmsForTenant } from './pms'
import { ensureConversation } from './guest-records'
import { isPlaceholderPhone, isWhatsAppUserId } from './phone'
import { guestMessageOnly, relaySummary } from './email-clean'

type Db = SupabaseClient

/** The placeholder key a booking-only guest (Booking.com / Airbnb: no phone yet) is stored under. */
export const BOOKING_GUEST_PREFIX = 'res:'

/** A booking number found in a guest email: Booking.com relay address / text, Lodgify subject, Airbnb code. */
export function bookingNumberFromEmail(m: { fromEmail?: string | null; replyTo?: string | null; subject?: string | null; body?: string | null }): string | null {
  for (const a of [m.replyTo, m.fromEmail]) {
    const hit = (a ?? '').match(/^(\d{8,})-[^@]*@guest\.booking\.com$/i)
    if (hit) return hit[1]
  }
  const text = `${m.subject ?? ''}\n${m.body ?? ''}`
  const labelled = text.match(/(?:confirmation (?:number|code)|n[úu]mero de confirmaci[óo]n|c[óo]digo de confirmaci[óo]n|reservation (?:number|code))\s*[:#]?\s*([A-Z0-9]{6,})/i)
  if (labelled) return labelled[1]
  const lodgify = (m.subject ?? '').match(/#B?(\d{6,})/)
  if (lodgify) return lodgify[1]
  const airbnb = text.match(/\b(H[A-Z0-9]{9})\b/)
  return airbnb ? airbnb[1] : null
}


export { guestMessageOnly, isPlatformRelay } from './email-clean'

/** Which source an email came from, for the label in the thread. */
export function emailSource(from: string | null | undefined): string {
  const a = (from ?? '').toLowerCase()
  if (a.endsWith('@guest.booking.com')) return 'Booking.com'
  if (a.endsWith('@guest.airbnb.com') || a.includes('airbnb.com')) return 'Airbnb'
  if (a.includes('lodgify')) return 'Lodgify'
  return 'Email'
}

/** The guest an email belongs to, found through its booking number or the sender's address. Null if it can't be told. */
export async function guestForEmail(
  db: Db,
  tenantId: string,
  m: { fromEmail?: string | null; replyTo?: string | null; fromName?: string | null; subject?: string | null; body?: string | null; bookingNumber?: string | null }
): Promise<{ guestId: string; name: string | null } | null> {
  try {
    const number = m.bookingNumber || bookingNumberFromEmail(m)
    if (number) {
      const pms = await pmsForTenant(db, tenantId)
      const found = pms ? await pms.lookupReservation(number).catch(() => null) : null
      const resId = found?.found && found.reservationID ? String(found.reservationID) : null
      const ids = [...new Set([number, resId].filter(Boolean) as string[])]
      // 1. A guest already linked to that booking (they have written to Lana).
      const { data: links } = await db.from('guest_reservations').select('guest_id').eq('tenant_id', tenantId).in('confirmation_number', ids).order('synced_at', { ascending: false, nullsFirst: false }).limit(5)
      for (const l of links ?? []) {
        const { data: g } = await db.from('guests').select('id, name, phone').eq('id', l.guest_id).maybeSingle()
        // Prefer a real (WhatsApp) guest over a booking placeholder.
        if (g && !String(g.phone).startsWith(BOOKING_GUEST_PREFIX)) return { guestId: g.id as string, name: (g.name as string) ?? null }
      }
      if (found?.found && resId) {
        // 2. The booking has a real phone number.
        if (found.guestPhone) {
          const g = await findOrCreateGuest(db, tenantId, found.guestPhone, { name: found.guestName, email: found.guestEmail })
          if (g) return { guestId: g.id as string, name: (g.name as string) ?? found.guestName ?? null }
        }
        // 3. Booking only: a placeholder guest that a later WhatsApp number can be merged into.
        const { data: g } = await db
          .from('guests')
          .upsert({ tenant_id: tenantId, phone: `${BOOKING_GUEST_PREFIX}${resId}`, name: found.guestName ?? m.fromName ?? null, email: found.guestEmail ?? null }, { onConflict: 'tenant_id,phone' })
          .select('id, name')
          .single()
        if (g) {
          await db.from('guest_reservations').upsert(
            { tenant_id: tenantId, guest_id: g.id, confirmation_number: resId, status: found.status ?? null, start_date: (found.startDate ?? '').slice(0, 10) || null, end_date: (found.endDate ?? '').slice(0, 10) || null, room_label: found.roomTypeName ?? null, synced_at: new Date().toISOString() },
            { onConflict: 'tenant_id,guest_id' }
          )
          return { guestId: g.id as string, name: (g.name as string) ?? null }
        }
      }
      return null
    }
    // No booking number: match the address.
    const addr = (m.fromEmail ?? '').trim().toLowerCase()
    if (!addr) return null
    // A relay address without its number still belongs to one booking, so an exact match is that guest.
    // The same address on several bookings is the same person: their newest one.
    const { data: gs } = await db.from('guests').select('id, name').eq('tenant_id', tenantId).ilike('email', addr.replace(/[%_\\]/g, '\\$&')).order('created_at', { ascending: false }).limit(1)
    return gs?.length ? { guestId: gs[0].id as string, name: (gs[0].name as string) ?? null } : null
  } catch (e) {
    console.warn('[email-thread] could not match the email to a guest', e instanceof Error ? e.message : e)
    return null
  }
}

/** The guest's email conversation, created if needed. */
export async function ensureEmailConversation(db: Db, tenantId: string, guestId: string): Promise<string | null> {
  const { data: open } = await db.from('conversations').select('id').eq('tenant_id', tenantId).eq('guest_id', guestId).eq('channel', 'email').neq('status', 'closed').order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (open?.id) return open.id as string
  const { data: created } = await db.from('conversations').insert({ tenant_id: tenantId, guest_id: guestId, channel: 'email', status: 'active', last_message_at: new Date().toISOString() }).select('id').single()
  return (created?.id as string) ?? null
}

/** Puts one email into the guest's thread in the panel: from the guest ('guest') or sent by Lana/staff ('lana'/'staff'). */
export async function logEmailMessage(
  db: Db,
  tenantId: string,
  guestId: string,
  sender: 'guest' | 'lana' | 'staff',
  e: { address: string; source?: string; subject?: string | null; text: string; at?: string }
): Promise<void> {
  try {
    const conversationId = await ensureEmailConversation(db, tenantId, guestId)
    if (!conversationId) return
    const head = sender === 'guest' ? `[Email from ${e.address}${e.source && e.source !== 'Email' ? ` via ${e.source}` : ''}${e.subject ? `: ${e.subject}` : ''}]` : `[Email sent to ${e.address}${e.subject ? `: ${e.subject}` : ''}]`
    const at = e.at ?? new Date().toISOString()
    await db.from('messages').insert({ tenant_id: tenantId, conversation_id: conversationId, sender_type: sender, content: `${head}\n${sender === 'guest' && relaySummary(e.text) ? `Reservation: ${relaySummary(e.text)}\n` : ''}\n${sender === 'guest' ? guestMessageOnly(e.text) : e.text.slice(0, 6000)}`, created_at: at })
    // An older email added afterwards doesn't move the thread back in time.
    await db.from('conversations').update({ last_message_at: at }).eq('id', conversationId).or(`last_message_at.is.null,last_message_at.lt."${at}"`)
    // A guest email also brings the guest's other (WhatsApp) thread to the top of the inbox as unread.
    if (sender === 'guest') await db.from('conversations').update({ last_message_at: at }).eq('tenant_id', tenantId).eq('guest_id', guestId).neq('id', conversationId).neq('status', 'closed')
  } catch (err) {
    console.warn('[email-thread] could not save the email in the conversation', err instanceof Error ? err.message : err)
  }
}

/**
 * A guest who had only a booking (placeholder) now has a real WhatsApp number: move the booking-only guest's
 * conversations to the real guest and remove the placeholder, so everything sits in one thread.
 */
export async function mergeBookingGuest(db: Db, tenantId: string, realGuestId: string, confirmationNumber: string): Promise<void> {
  try {
    const { data: links } = await db.from('guest_reservations').select('guest_id').eq('tenant_id', tenantId).eq('confirmation_number', confirmationNumber)
    for (const l of links ?? []) {
      if (l.guest_id === realGuestId) continue
      const { data: g } = await db.from('guests').select('id, phone').eq('id', l.guest_id).maybeSingle()
      if (!g || !String(g.phone).startsWith(BOOKING_GUEST_PREFIX)) continue
      await db.from('conversations').update({ guest_id: realGuestId }).eq('guest_id', g.id)
      await db.from('escalations').update({ guest_id: realGuestId }).eq('guest_id', g.id)
      await db.from('payment_requests').update({ guest_id: realGuestId }).eq('guest_id', g.id)
      await db.from('guest_reservations').delete().eq('guest_id', g.id)
      await db.from('guests').delete().eq('id', g.id)
    }
  } catch (err) {
    console.warn('[email-thread] could not merge the booking guest', err instanceof Error ? err.message : err)
  }
}

export interface BookingRef {
  reservationID: string
  guestName?: string | null
  guestPhone?: string | null
  guestEmail?: string | null
  startDate?: string | null
  endDate?: string | null
  roomTypeName?: string | null
  status?: string | null
}

/**
 * Where a booking's messages are kept, created if needed: the guest's WhatsApp conversation when a number is known,
 * otherwise an email conversation under the booking itself, which joins the WhatsApp one once the guest's number is known.
 */
export async function conversationForBooking(db: Db, tenantId: string, b: BookingRef): Promise<{ guestId: string; conversationId: string; channel: 'whatsapp' | 'email' } | null> {
  const hasNumber = (p: string | null | undefined) => isWhatsAppUserId(p) || !isPlaceholderPhone(p)
  const done = async (guestId: string, whatsapp: boolean) => {
    const conversationId = whatsapp ? await ensureConversation(db, tenantId, guestId) : await ensureEmailConversation(db, tenantId, guestId)
    return conversationId ? { guestId, conversationId, channel: whatsapp ? ('whatsapp' as const) : ('email' as const) } : null
  }
  if (b.guestPhone && hasNumber(b.guestPhone)) {
    const g = await findOrCreateGuest(db, tenantId, b.guestPhone, { name: b.guestName ?? undefined, email: b.guestEmail ?? undefined })
    if (g) {
      await mergeBookingGuest(db, tenantId, g.id as string, b.reservationID)
      return done(g.id as string, true)
    }
  }
  // Someone who already wrote to us about this booking, before a booking-only guest.
  const { data: links } = await db.from('guest_reservations').select('guest_id').eq('tenant_id', tenantId).eq('confirmation_number', b.reservationID).order('synced_at', { ascending: false, nullsFirst: false }).limit(5)
  for (const l of links ?? []) {
    const { data: g } = await db.from('guests').select('id, phone').eq('id', l.guest_id).maybeSingle()
    if (g && !String(g.phone).startsWith(BOOKING_GUEST_PREFIX)) return done(g.id as string, hasNumber(g.phone as string))
  }
  const { data: g } = await db
    .from('guests')
    .upsert({ tenant_id: tenantId, phone: `${BOOKING_GUEST_PREFIX}${b.reservationID}`, ...(b.guestName ? { name: b.guestName } : {}), ...(b.guestEmail ? { email: b.guestEmail } : {}) }, { onConflict: 'tenant_id,phone' })
    .select('id')
    .single()
  if (!g) return null
  await db.from('guest_reservations').upsert(
    {
      tenant_id: tenantId, guest_id: g.id, confirmation_number: b.reservationID, synced_at: new Date().toISOString(),
      ...(b.status ? { status: b.status } : {}), ...(b.startDate ? { start_date: b.startDate.slice(0, 10) } : {}), ...(b.endDate ? { end_date: b.endDate.slice(0, 10) } : {}), ...(b.roomTypeName ? { room_label: b.roomTypeName } : {}),
    },
    { onConflict: 'tenant_id,guest_id' }
  )
  return done(g.id as string, false)
}

/** Saves an email staff wrote (Email section, or straight from the mailbox) in the thread of the guest it went to, if it went to one. */
export async function logStaffEmail(db: Db, tenantId: string, e: { to: string; subject: string; text: string; at?: string }): Promise<void> {
  const g = await guestForEmail(db, tenantId, { fromEmail: e.to, replyTo: e.to })
  if (g) await logEmailMessage(db, tenantId, g.guestId, 'staff', { address: e.to, subject: e.subject, text: e.text, at: e.at })
}
