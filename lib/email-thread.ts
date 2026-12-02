import type { SupabaseClient } from '@supabase/supabase-js'
import { findOrCreateGuest } from './guest-records'
import { pmsForTenant } from './pms'

type Db = SupabaseClient

/** The placeholder key a booking-only guest (Booking.com / Airbnb: no phone yet) is stored under. */
export const BOOKING_GUEST_PREFIX = 'res:'

const RELAY = /@guest\.(booking|airbnb)\.com$/i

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


/**
 * Only what the guest actually wrote: Booking.com's relay wrapper (reply instructions, booking details, links,
 * legal footer) and the quoted earlier messages / signatures of ordinary emails are cut away, so the thread
 * stays short and readable.
 */
export function guestMessageOnly(raw: string, maxChars = 1500): string {
  const text = raw.replace(/\r/g, '')
  let msg = ''
  // Booking.com relay: the message sits between "<name> said:" / "<name>:" and the Reply / Responder button.
  const relay = text.match(/(?:You have a new message from a guest|Tienes un mensaje nuevo de un cliente)[^\n]*\n\s*\n[^\n]*(?:said|dijo)?:\s*\n\s*\n([\s\S]*?)\n\s*\n\s*(?:Reply|Responder)\s*\n/i)
  if (relay) msg = relay[1]
  if (!msg) {
    msg = text
    // Ordinary emails: stop at the quoted history or a signature.
    const cuts = [
      /^\s*On .{5,200}wrote:\s*$/im,
      /^\s*El .{5,200}escribi[óo]:\s*$/im,
      /^\s*-{2,}\s*(?:Original Message|Mensaje original|Forwarded message)[^\n]*$/im,
      /^\s*_{5,}\s*$/m,
      /^\s*(?:From|De|Von):\s.+\n\s*(?:Sent|Enviado|Date|Fecha):/im,
      /^\s*>/m,
      /^\s*Sent from my (?:iPhone|iPad|Android|Galaxy)[^\n]*$/im,
      /^\s*Enviado desde mi [^\n]*$/im,
      /^\s*Get Outlook for [^\n]*$/im,
    ]
    let end = msg.length
    for (const re of cuts) {
      const m = re.exec(msg)
      if (m && m.index < end) end = m.index
    }
    msg = msg.slice(0, end)
  }
  msg = msg.split('\n').map((l) => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!msg) return raw.replace(/\s+/g, ' ').trim().slice(0, 300)
  return msg.length > maxChars ? `${msg.slice(0, maxChars).trimEnd()}…` : msg
}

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
    // No booking number: only a real address can be matched (relay addresses are per booking and need the number).
    const addr = (m.fromEmail ?? '').trim().toLowerCase()
    if (!addr || RELAY.test(addr)) return null
    const { data: gs } = await db.from('guests').select('id, name').eq('tenant_id', tenantId).ilike('email', addr).limit(2)
    return gs?.length === 1 ? { guestId: gs[0].id as string, name: (gs[0].name as string) ?? null } : null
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
    await db.from('messages').insert({ tenant_id: tenantId, conversation_id: conversationId, sender_type: sender, content: `${head}\n\n${sender === 'guest' ? guestMessageOnly(e.text) : e.text.slice(0, 6000)}`, created_at: at })
    await db.from('conversations').update({ last_message_at: at }).eq('id', conversationId)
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

