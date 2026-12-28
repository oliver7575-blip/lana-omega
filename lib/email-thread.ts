import type { SupabaseClient } from '@supabase/supabase-js'
import { findOrCreateGuest } from './guest-records'
import { pmsForTenant } from './pms'
import { ensureConversation } from './guest-records'
import { isPlaceholderPhone, isWhatsAppUserId } from './phone'
import { guestMessageOnly, relaySummary } from './email-clean'
import { isAirbnbSender, readAirbnbChat, type AirbnbChat } from './airbnb-chat'
import { findAirbnbBooking, type AirbnbMatch } from './airbnb-match'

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
  m: { fromEmail?: string | null; replyTo?: string | null; fromName?: string | null; subject?: string | null; body?: string | null; bookingNumber?: string | null; receivedAt?: string }
): Promise<{ guestId: string; name: string | null } | null> {
  if (!m.bookingNumber && (isAirbnbSender(m.fromEmail) || isAirbnbSender(m.replyTo))) return guestForAirbnbChat(db, tenantId, m)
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
          if (g) await mergeBookingGuest(db, tenantId, g.id as string, resId)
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

/** The key of someone who writes on Airbnb without a booking we can find: the same person, stay and hotel give the same key. */
const airbnbGuestKey = (c: AirbnbChat, receivedAt?: string) => `${BOOKING_GUEST_PREFIX}airbnb-${c.name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')}-${c.start && c.end ? `${c.start}-${c.end}` : `seen-${(receivedAt ?? new Date().toISOString()).slice(0, 7)}`}`

/**
 * Whose Airbnb chat it is. Airbnb's emails have no booking number, so the booking is found by the guest's name and dates.
 * Without a single sure answer the chat gets its own conversation, which joins the booking's as soon as it can be told.
 */
export async function guestForAirbnbChat(
  db: Db,
  tenantId: string,
  m: { fromEmail?: string | null; replyTo?: string | null; subject?: string | null; body?: string | null; receivedAt?: string },
  known?: AirbnbMatch
): Promise<{ guestId: string; name: string | null } | null> {
  try {
    const chat = readAirbnbChat({ subject: m.subject, body: m.body, receivedAt: m.receivedAt })
    const code = `${m.subject ?? ''}\n${m.body ?? ''}`.match(/\b(HM[A-Z0-9]{8})\b/)?.[1]
    if (code) {
      const g = await guestForEmail(db, tenantId, { bookingNumber: code, fromName: chat?.name })
      if (g) { if (chat) await joinAirbnbGuest(db, tenantId, airbnbGuestKey(chat, m.receivedAt), g.guestId); return g }
    }
    if (!chat) return null
    let match = known
    if (!match) {
      const pms = await pmsForTenant(db, tenantId)
      match = pms ? await findAirbnbBooking(pms, chat) : undefined
    }
    if (match?.reservationID) {
      const g = await guestForEmail(db, tenantId, { bookingNumber: match.reservationID, fromName: chat.name })
      if (g) { await joinAirbnbGuest(db, tenantId, airbnbGuestKey(chat, m.receivedAt), g.guestId); return g }
    }
    const { data: g } = await db.from('guests').upsert({ tenant_id: tenantId, phone: airbnbGuestKey(chat, m.receivedAt), name: chat.name }, { onConflict: 'tenant_id,phone' }).select('id, name').single()
    return g ? { guestId: g.id as string, name: (g.name as string) ?? null } : null
  } catch (e) {
    console.warn('[email-thread] could not match the Airbnb chat to a guest', e instanceof Error ? e.message : e)
    return null
  }
}

/** Moves a chat that had its own conversation into the guest it turned out to belong to. */
async function joinAirbnbGuest(db: Db, tenantId: string, key: string, realGuestId: string): Promise<void> {
  const { data: g } = await db.from('guests').select('id').eq('tenant_id', tenantId).eq('phone', key).maybeSingle()
  if (g && g.id !== realGuestId) await moveGuest(db, g.id as string, realGuestId)
}

/** Everything of one guest goes to another, and the first one is removed. Their two email threads become one. */
async function moveGuest(db: Db, fromId: string, toId: string): Promise<void> {
  const { data: from } = await db.from('conversations').select('id, last_message_at').eq('guest_id', fromId).eq('channel', 'email').neq('status', 'closed').order('created_at', { ascending: false }).limit(1).maybeSingle()
  const { data: to } = await db.from('conversations').select('id, last_message_at').eq('guest_id', toId).eq('channel', 'email').neq('status', 'closed').order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (from && to) {
    let moved = true
    for (const t of ['messages', 'escalations', 'maintenance_tasks', 'cleaning_requests', 'payment_requests', 'reviews']) {
      const { error } = await db.from(t).update({ conversation_id: to.id }).eq('conversation_id', from.id)
      if (error) { moved = false; console.warn('[email-thread] could not move', t, error.message) }
    }
    const last = [from.last_message_at, to.last_message_at].filter(Boolean).sort((a, b) => Date.parse(a as string) - Date.parse(b as string)).pop()
    if (last) await db.from('conversations').update({ last_message_at: last }).eq('id', to.id)
    // Only an emptied thread is removed: deleting it would take any message left in it along.
    if (moved) await db.from('conversations').delete().eq('id', from.id)
  }
  for (const t of ['conversations', 'escalations', 'payment_requests', 'maintenance_tasks', 'cleaning_requests']) await db.from(t).update({ guest_id: toId }).eq('guest_id', fromId)
  await db.from('guest_reservations').delete().eq('guest_id', fromId)
  await db.from('guests').delete().eq('id', fromId)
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
  e: { address: string; source?: string; subject?: string | null; text: string; at?: string; /** Adding an old email: other threads stay where they are. */ past?: boolean }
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
    if (sender === 'guest' && !e.past) await db.from('conversations').update({ last_message_at: at }).eq('tenant_id', tenantId).eq('guest_id', guestId).neq('id', conversationId).neq('status', 'closed')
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
      await moveGuest(db, g.id as string, realGuestId)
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

/**
 * The guest an email of ours went to. Airbnb's reply addresses say nothing about whose chat it is, so there the guest's
 * own email that is being answered tells it.
 */
export async function guestForSentEmail(db: Db, tenantId: string, e: { to: string; subject?: string | null; answers?: { id?: string | null; messageId?: string | null } }): Promise<{ guestId: string; name: string | null } | null> {
  if (isAirbnbSender(e.to)) {
    const by = e.answers?.id ? (['id', e.answers.id] as const) : e.answers?.messageId ? (['message_id', e.answers.messageId] as const) : null
    if (!by) return null
    const { data: o } = await db.from('inbound_emails').select('from_email, subject, body_text, received_at').eq('tenant_id', tenantId).eq(by[0], by[1]).maybeSingle()
    return o ? guestForEmail(db, tenantId, { fromEmail: o.from_email as string, subject: o.subject as string, body: o.body_text as string, receivedAt: o.received_at as string }) : null
  }
  return guestForEmail(db, tenantId, { fromEmail: e.to, replyTo: e.to, subject: e.subject })
}

/** Saves an email staff wrote (Email section, or straight from the mailbox) in the thread of the guest it went to, if it went to one. */
export async function logStaffEmail(db: Db, tenantId: string, e: { to: string; subject: string; text: string; at?: string; answers?: { id?: string | null; messageId?: string | null } }): Promise<void> {
  const g = await guestForSentEmail(db, tenantId, { to: e.to, answers: e.answers })
  if (g) await logEmailMessage(db, tenantId, g.guestId, 'staff', { address: e.to, subject: e.subject, text: e.text, at: e.at })
}
