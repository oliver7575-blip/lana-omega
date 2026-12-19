/**
 * Lana in the OTA chat (Booking.com, Airbnb, Expedia) through Channex Messages.
 *
 * In:  Channex "message" webhook (send_data: true) → the guest's message is filed in an "ota"
 *      conversation for that booking → Lana answers in the same chat (unless staff took over or
 *      the channel is switched off).
 * Out: sendOtaMessage() — used by Lana, by staff replying in the panel, and by the welcome
 *      written when a new OTA booking arrives.
 *
 * Docs: https://docs.channex.io/api-v.1-documentation/messages-collection
 * Needs the Channex "Messages" app installed on the property (otherwise Channex answers 403).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from './supabase/service'
import { channex } from './channex'
import { channexFor, logChannex } from './pms-channex'
import { generateReply, NO_REPLY_TOKEN } from './anthropic'
import { findOrCreateGuest } from './guest-records'
import { BOOKING_GUEST_PREFIX } from './email-thread'
import { pmsForTenant } from './pms'
import { dispatchEscalation } from './escalation'
import { parseEscalationContacts, findEscalationContact } from './escalation-contacts'
import { buildKnowledgeBaseSection } from './knowledge-base'
import { buildBookingLinkInstruction } from './booking-link'
import { profileContextForReservation } from './guest-profiles'
import { AVAILABILITY_INSTRUCTION, buildAvailabilityTool } from './availability-tool'
import { RESERVATION_CHANGES } from './non-guest'
import { isPlaceholderPhone } from './phone'
import type { EncryptedPayload } from './crypto'

type DB = SupabaseClient

const DEBOUNCE_MS = 8000
const HISTORY_LIMIT = 40

/** The "message" webhook payload (Channex docs, webhook collection). */
export interface ChannexMessagePayload {
  id?: string
  message?: string | null
  sender?: 'guest' | 'property' | 'system' | string
  booking_id?: string | null
  message_thread_id?: string | null
  property_id?: string
  attachments?: string[] | null
  have_attachment?: boolean
  ota_message_id?: string | null
  meta?: Record<string, unknown> | null
}

interface ThreadRow {
  id: string
  thread_id: string
  booking_id: string | null
  provider: string | null
  reservation_id: string | null
  guest_id: string | null
  conversation_id: string | null
}

interface ResRow {
  id: string
  code: string
  status: string
  source: string
  check_in: string
  check_out: string
  guest_name: string
  guest_phone: string | null
  guest_email: string | null
  guest_country: string | null
  channel_booking_id: string | null
}

const RES_COLS = 'id, code, status, source, check_in, check_out, guest_name, guest_phone, guest_email, guest_country, channel_booking_id'

export function providerLabel(provider: string | null | undefined, source?: string | null): string {
  const p = `${provider ?? ''} ${source ?? ''}`.toLowerCase()
  if (p.includes('airbnb')) return 'Airbnb'
  if (p.includes('booking')) return 'Booking.com'
  if (p.includes('expedia')) return 'Expedia'
  return 'the booking platform'
}

/** The Omega reservation(s) for a Channex booking id (multi-room bookings are stored as "<id>", "<id>:2"…). */
async function reservationForBooking(db: DB, tenantId: string, bookingId: string | null | undefined): Promise<ResRow | null> {
  if (!bookingId) return null
  const { data } = await db
    .from('pms_reservations')
    .select(RES_COLS)
    .eq('tenant_id', tenantId)
    .like('channex_booking_id', `${bookingId}%`)
    .order('check_in', { ascending: true })
  const rows = (data ?? []) as ResRow[]
  return rows.find((r) => r.status !== 'cancelled') ?? rows[0] ?? null
}

/** Finds or records the thread; looks up the provider once from Channex. */
async function ensureThread(db: DB, tenantId: string, threadId: string, bookingId: string | null): Promise<ThreadRow> {
  const { data: existing } = await db.from('pms_channex_threads').select('*').eq('tenant_id', tenantId).eq('thread_id', threadId).maybeSingle()
  if (existing) {
    if (bookingId && !existing.booking_id) {
      await db.from('pms_channex_threads').update({ booking_id: bookingId, updated_at: new Date().toISOString() }).eq('id', existing.id)
      existing.booking_id = bookingId
    }
    return existing as ThreadRow
  }
  let provider: string | null = null
  const cx = await channexFor(db, tenantId)
  if (cx) {
    try {
      const t = await channex<{ data?: { attributes?: { provider?: string } } }>(cx.conn, `/message_threads/${threadId}`)
      provider = t.data?.attributes?.provider ?? null
    } catch {
      /* provider is only a label */
    }
  }
  // The welcome was sent before Channex had a thread id: adopt that placeholder row (keeps its conversation).
  if (bookingId) {
    const { data: pending } = await db.from('pms_channex_threads').select('id').eq('tenant_id', tenantId).eq('thread_id', `pending:${bookingId}`).maybeSingle()
    if (pending) {
      const { data } = await db
        .from('pms_channex_threads')
        .update({ thread_id: threadId, provider, updated_at: new Date().toISOString() })
        .eq('id', pending.id)
        .select('*')
        .single()
      if (data) return data as ThreadRow
    }
  }
  const { data } = await db
    .from('pms_channex_threads')
    .upsert({ tenant_id: tenantId, thread_id: threadId, booking_id: bookingId, provider }, { onConflict: 'tenant_id,thread_id' })
    .select('*')
    .single()
  return data as ThreadRow
}

/** The guest for a thread: their real (phone) guest if the booking has one, else a booking placeholder. */
async function guestForThread(db: DB, tenantId: string, thread: ThreadRow, res: ResRow | null, fallbackName: string | null) {
  if (thread.guest_id) {
    const { data } = await db.from('guests').select('id, name').eq('id', thread.guest_id).maybeSingle()
    if (data) return data as { id: string; name: string | null }
  }
  if (res?.guest_phone && !isPlaceholderPhone(res.guest_phone)) {
    const g = await findOrCreateGuest(db, tenantId, res.guest_phone, { name: res.guest_name, email: res.guest_email ?? undefined })
    if (g) return { id: g.id as string, name: (g.name as string | null) ?? res.guest_name }
  }
  // Same placeholder key the email flow uses, so a later WhatsApp number merges into it.
  const key = res ? `${BOOKING_GUEST_PREFIX}${res.code}` : `ota:${thread.thread_id}`
  const { data } = await db
    .from('guests')
    .upsert({ tenant_id: tenantId, phone: key, name: res?.guest_name ?? fallbackName, email: res?.guest_email ?? null }, { onConflict: 'tenant_id,phone' })
    .select('id, name')
    .single()
  return data as { id: string; name: string | null }
}

async function conversationForThread(db: DB, tenantId: string, thread: ThreadRow, guestId: string): Promise<string | null> {
  if (thread.conversation_id) {
    const { data } = await db.from('conversations').select('id, status').eq('id', thread.conversation_id).maybeSingle()
    if (data && data.status !== 'closed') return data.id as string
  }
  const { data: created } = await db
    .from('conversations')
    .insert({ tenant_id: tenantId, guest_id: guestId, channel: 'ota', status: 'active', last_message_at: new Date().toISOString() })
    .select('id')
    .single()
  return (created?.id as string) ?? null
}

/** Ties thread ↔ reservation ↔ guest ↔ conversation together and saves the booking against the guest. */
async function linkThread(db: DB, tenantId: string, thread: ThreadRow, res: ResRow | null, guestId: string, conversationId: string) {
  await db
    .from('pms_channex_threads')
    .update({ reservation_id: res?.id ?? thread.reservation_id, guest_id: guestId, conversation_id: conversationId, updated_at: new Date().toISOString() })
    .eq('id', thread.id)
  if (res) {
    await db.from('guest_reservations').upsert(
      { tenant_id: tenantId, guest_id: guestId, confirmation_number: res.code, status: res.status, start_date: res.check_in, end_date: res.check_out, synced_at: new Date().toISOString() },
      { onConflict: 'tenant_id,guest_id' }
    )
  }
}

/* ------------------------------------------------------------------ sending */

/**
 * Sends a text into the OTA chat. Uses the thread when known (works for Airbnb inquiries too),
 * otherwise the booking (Channex opens the thread). Returns the Channex message id.
 */
export async function sendOtaMessage(
  tenantId: string,
  to: { threadId?: string | null; bookingId?: string | null },
  text: string
): Promise<{ success: boolean; messageId?: string; error?: string }> {
  const db = createServiceClient()
  const cx = await channexFor(db, tenantId)
  if (!cx) return { success: false, error: 'Channex is not connected' }
  const path = to.threadId ? `/message_threads/${to.threadId}/messages` : to.bookingId ? `/bookings/${to.bookingId}/messages` : null
  if (!path) return { success: false, error: 'No chat to send to' }
  try {
    const res = await channex<{ data?: { id?: string; attributes?: { id?: string } } }>(cx.conn, path, {
      method: 'POST',
      body: JSON.stringify({ message: { message: plainText(text) } }),
    })
    return { success: true, messageId: res.data?.id ?? res.data?.attributes?.id }
  } catch (e) {
    const error = (e as Error).message
    await logChannex(db, tenantId, 'message', false, `Send failed: ${error}`)
    return { success: false, error: /\b403\b/.test(error) ? 'Channex refused (403): install the Messages app on the property in Channex.' : error }
  }
}

/** OTA chats show plain text only. */
function plainText(t: string): string {
  return t
    .replace(/\*\*?([^*]+)\*\*?/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1: $2')
    .replace(/^#+\s*/gm, '')
    .trim()
}

/** Staff reply from the panel in an "ota" conversation. */
export async function sendStaffOtaReply(tenantId: string, conversationId: string, text: string, messageRowId?: string) {
  const db = createServiceClient()
  const { data: thread } = await db.from('pms_channex_threads').select('thread_id, booking_id').eq('tenant_id', tenantId).eq('conversation_id', conversationId).maybeSingle()
  if (!thread) return { success: false, error: 'No Booking.com / Airbnb chat is linked to this conversation' }
  const sent = await sendOtaMessage(tenantId, { threadId: thread.thread_id as string, bookingId: thread.booking_id as string | null }, text)
  // Remember Channex's id so the webhook echo of our own message isn't filed twice.
  if (sent.success && sent.messageId && messageRowId) await db.from('messages').update({ external_id: `cx:${sent.messageId}` }).eq('id', messageRowId)
  return sent
}

/* ------------------------------------------------------------------ inbound */

export async function handleChannexMessage(tenantId: string, p: ChannexMessagePayload): Promise<void> {
  const db = createServiceClient()
  if (!p?.message_thread_id || !p.id) return
  const externalId = `cx:${p.id}`

  const thread = await ensureThread(db, tenantId, p.message_thread_id, p.booking_id ?? null)
  const res = await reservationForBooking(db, tenantId, thread.booking_id)
  const inquiryName = typeof p.meta?.guest_name === 'string' ? (p.meta.guest_name as string) : null
  const guest = await guestForThread(db, tenantId, thread, res, inquiryName)
  if (!guest?.id) return
  const conversationId = await conversationForThread(db, tenantId, thread, guest.id)
  if (!conversationId) return
  await linkThread(db, tenantId, thread, res, guest.id, conversationId)

  const label = providerLabel(thread.provider, res?.source)
  const text = (p.message ?? '').trim() || (p.have_attachment || p.attachments?.length ? '[The guest sent an attachment — open it in the platform]' : '')
  if (!text) return

  // Messages the hotel wrote in the OTA extranet itself (not through Omega) are shown as staff messages.
  if (p.sender === 'property' || p.sender === 'system') {
    if (p.sender === 'system') return
    const { error } = await db.from('messages').insert({ tenant_id: tenantId, conversation_id: conversationId, sender_type: 'staff', content: `[Written in ${label}]\n\n${text}`, external_id: externalId })
    if (!error) await db.from('conversations').update({ last_message_at: new Date().toISOString() }).eq('id', conversationId)
    return
  }

  const { data: guestMessage, error: insertError } = await db
    .from('messages')
    .insert({ tenant_id: tenantId, conversation_id: conversationId, sender_type: 'guest', content: text, external_id: externalId })
    .select('id')
    .single()
  if (insertError) {
    if (insertError.code === '23505') return // Channex re-delivered a message we already have
    throw insertError
  }
  await db.from('conversations').update({ last_message_at: new Date().toISOString() }).eq('id', conversationId)

  // Several quick messages get one reply.
  await new Promise((r) => setTimeout(r, DEBOUNCE_MS))
  const { data: latest } = await db
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'guest')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (latest && latest.id !== guestMessage.id) return

  const [{ data: convoNow }, { data: tenant }] = await Promise.all([
    db.from('conversations').select('status').eq('id', conversationId).single(),
    db.from('tenants').select('ai_persona_prompt, knowledge_base, escalation_contacts, booking_config, message_templates, channel_settings').eq('id', tenantId).single(),
  ])
  if (convoNow?.status === 'human_takeover' || convoNow?.status === 'closed') return
  if ((tenant?.channel_settings as { ota?: boolean } | null)?.ota === false) return

  const reply = await lanaReply(db, tenantId, tenant as TenantRow, { conversationId, guestId: guest.id, guestName: guest.name, res, label })
  if (!reply) return

  const sent = await sendOtaMessage(tenantId, { threadId: thread.thread_id, bookingId: thread.booking_id }, reply)
  await db.from('messages').insert({
    tenant_id: tenantId,
    conversation_id: conversationId,
    sender_type: 'lana',
    content: sent.success ? reply : `${reply}\n\n[Not delivered to ${label}: ${sent.error ?? 'error'}]`,
    external_id: sent.messageId ? `cx:${sent.messageId}` : null,
  })
  await db.from('conversations').update({ last_message_at: new Date().toISOString() }).eq('id', conversationId)
}

interface TenantRow {
  ai_persona_prompt: string | null
  knowledge_base: string | null
  escalation_contacts: unknown
  booking_config: Record<string, unknown> | null
  message_templates: unknown
  channel_settings: Record<string, unknown> | null
}

function otaChannelInstruction(label: string): string {
  return `\n\nCHANNEL: You are replying inside the ${label} chat for this guest's booking. Plain text only — no asterisks, Markdown, headings or tables. Keep replies short. If several guest messages arrive in a row, answer them together.

${label.toUpperCase()} RULES (strict): ${label} blocks contact details in its chat. Never write phone numbers, WhatsApp numbers or links, email addresses, social media handles or links to other websites, and never ask the guest for theirs or suggest continuing the conversation outside ${label}. Everything happens in this chat. Payments for this booking are handled by ${label}: never ask for or mention a payment, deposit or balance. The booking-link instruction above applies only to NEW bookings for other dates — for those, tell the guest to book on ${label} or ask the team.

NO REPLY: If the guest's latest message(s) only close the conversation — a thank-you, "ok", a farewell, or just an emoji — with no new question, reply with exactly ${NO_REPLY_TOKEN} and nothing else.`
}

function bookingContext(res: ResRow | null, label: string): string {
  if (!res) return `This guest wrote through ${label} without a confirmed booking yet (an inquiry). Answer from the knowledge base and help them book.\n\n`
  return `This conversation belongs to the guest's ${label} booking: confirmation number ${res.code}${res.channel_booking_id ? ` (${label} number ${res.channel_booking_id})` : ''}, guest ${res.guest_name}, ${res.check_in} → ${res.check_out}, status ${res.status}. The guest is already identified — never ask them for a confirmation number.\n\n`
}

async function lanaReply(
  db: DB,
  tenantId: string,
  tenant: TenantRow,
  c: { conversationId: string; guestId: string; guestName: string | null; res: ResRow | null; label: string }
): Promise<string | null> {
  const pms = await pmsForTenant(db, tenantId)
  const { data: wa } = await db
    .from('tenant_integrations')
    .select('status, credentials, config')
    .eq('tenant_id', tenantId)
    .eq('integration_type', 'whatsapp')
    .maybeSingle()
  const waPhoneId = (wa?.config as { phone_number_id?: string } | null)?.phone_number_id
  const contacts = parseEscalationContacts(tenant?.escalation_contacts)

  const reservationTool = pms
    ? {
        lookupReservation: async (confirmationNumber?: string) => {
          const number = confirmationNumber || c.res?.code
          if (!number) return { found: false, note: 'No booking on this chat yet.' }
          return pms.lookupReservation(number)
        },
      }
    : undefined

  const escalationTool =
    contacts.length && wa?.status === 'connected' && wa.credentials && waPhoneId
      ? {
          categories: contacts.map((x) => ({ key: x.key, description: x.description })),
          escalateToStaff: async (input: { category: string; roomNumber?: string; summary: string; urgency?: string }) => {
            const contact = findEscalationContact(contacts, input.category)
            if (!contact) return { success: false, error: `No ${input.category} contact configured` }
            return dispatchEscalation({
              db,
              tenantId,
              contact,
              phoneNumberId: waPhoneId,
              credentials: wa.credentials as EncryptedPayload,
              guestIdentifier: `${c.label} ${c.res?.code ?? ''}`.trim(),
              input,
              messageTemplates: tenant?.message_templates,
              guestName: c.guestName,
              conversationId: c.conversationId,
              guestId: c.guestId,
            })
          },
        }
      : undefined

  const arrivalUpdateTool =
    pms && c.res
      ? {
          updateArrivalTime: async (input: { confirmationNumber: string; arrivalTime: string }) =>
            pms.updateArrivalTime(c.res!.code, input.arrivalTime),
        }
      : undefined

  const { data: recent } = await db
    .from('messages')
    .select('sender_type, content')
    .eq('conversation_id', c.conversationId)
    .in('sender_type', ['guest', 'lana', 'staff'])
    .order('created_at', { ascending: false })
    .limit(HISTORY_LIMIT)
  const history = (recent ?? []).reverse().map((m) => ({
    role: m.sender_type === 'guest' ? ('user' as const) : ('assistant' as const),
    content: m.sender_type === 'staff' ? `[Written by the team] ${m.content}` : (m.content as string),
  }))
  while (history.length && history[0].role !== 'user') history.shift()
  if (!history.length) return null

  const systemPrompt =
    bookingContext(c.res, c.label) +
    (tenant?.ai_persona_prompt ?? 'You are a helpful, warm hotel concierge assistant.') +
    buildKnowledgeBaseSection(tenant?.knowledge_base) +
    (await profileContextForReservation(db, tenantId, c.res?.id).catch(() => '')) +
    buildBookingLinkInstruction(tenant?.booking_config ?? {}) +
    (pms?.checkAvailability ? AVAILABILITY_INSTRUCTION : '') +
    otaChannelInstruction(c.label) +
    RESERVATION_CHANGES

  try {
    const result = await generateReply(
      systemPrompt,
      history,
      reservationTool,
      escalationTool,
      arrivalUpdateTool,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      pms ? buildAvailabilityTool(pms) : undefined
    )
    if (result.noReply) return null
    const text = plainText(result.text ?? '')
    return text || null
  } catch (err) {
    await logChannex(db, tenantId, 'message', false, `Lana could not reply: ${err instanceof Error ? err.message : 'error'}`)
    return null
  }
}

/* ------------------------------------------------------------------ welcome */

/**
 * After a NEW OTA booking arrives from Channex: Lana writes a short welcome into that booking's
 * chat (OTA guests usually have no usable phone, so this replaces the WhatsApp welcome).
 * Once per booking (sent_reminders 'new_reservation'). Off with channel_settings.ota or .ota_welcome = false.
 */
export async function sendOtaWelcome(tenantId: string, reservationId: string): Promise<string> {
  const db = createServiceClient()
  const { data: tenant } = await db
    .from('tenants')
    .select('name, ai_persona_prompt, knowledge_base, channel_settings')
    .eq('id', tenantId)
    .single()
  const settings = (tenant?.channel_settings ?? {}) as { ota?: boolean; ota_welcome?: boolean }
  if (settings.ota === false || settings.ota_welcome === false) return 'off'

  const { data: r } = await db.from('pms_reservations').select(`${RES_COLS}, channex_booking_id`).eq('tenant_id', tenantId).eq('id', reservationId).maybeSingle()
  const res = r as (ResRow & { channex_booking_id: string | null }) | null
  if (!res?.channex_booking_id || res.status === 'cancelled') return 'not an active OTA booking'
  if (res.check_out < new Date().toISOString().slice(0, 10)) return 'stay is over'
  const bookingId = res.channex_booking_id.split(':')[0]

  const { error: claimed } = await db.from('sent_reminders').insert({ tenant_id: tenantId, reservation_id: res.code, message_type: 'new_reservation' })
  if (claimed) return 'already sent'

  const label = providerLabel(null, res.source)
  const spanish = /^(mx|es|ar|co|cl|pe|uy|ve|ec|bo|py|gt|hn|sv|ni|cr|pa|do|cu|pr)$/i.test(res.guest_country ?? '')
  const prompt =
    (tenant?.ai_persona_prompt ?? 'You are a warm, helpful hotel concierge.') +
    buildKnowledgeBaseSection(tenant?.knowledge_base as string | null) +
    `\n\nTASK: Write the welcome message for a new ${label} booking, sent inside the ${label} chat. Guest: ${res.guest_name}. Stay: ${res.check_in} → ${res.check_out}. ` +
    `Write in ${spanish ? 'Spanish' : 'English'}. Greet by first name, thank them for booking ${tenant?.name ?? 'with us'}, give the check-in time if the knowledge base has it, and say they can write here with any questions before or during the stay. ` +
    `3–5 short sentences, plain text, at most one emoji. Never include phone numbers, WhatsApp, email addresses or links (${label} blocks them), never mention payment. Do not ask questions. Output ONLY the message text.`

  let text = ''
  try {
    const out = await generateReply(prompt, [{ role: 'user', content: 'Write the welcome message now.' }])
    text = plainText(out.text ?? '')
  } catch (e) {
    text = ''
    await logChannex(db, tenantId, 'message', false, `Welcome for ${res.code} not written: ${(e as Error).message}`)
  }
  if (!text) {
    await db.from('sent_reminders').delete().eq('tenant_id', tenantId).eq('reservation_id', res.code).eq('message_type', 'new_reservation')
    return 'no text'
  }

  const sent = await sendOtaMessage(tenantId, { bookingId }, text)
  if (!sent.success) {
    await db.from('sent_reminders').delete().eq('tenant_id', tenantId).eq('reservation_id', res.code).eq('message_type', 'new_reservation')
    return `send failed: ${sent.error}`
  }

  // Show the welcome in the panel: same guest / conversation the guest's replies will land in.
  const thread: ThreadRow = { id: '', thread_id: '', booking_id: bookingId, provider: null, reservation_id: res.id, guest_id: null, conversation_id: null }
  const guest = await guestForThread(db, tenantId, thread, res, res.guest_name)
  if (guest?.id) {
    const { data: conv } = await db
      .from('conversations')
      .insert({ tenant_id: tenantId, guest_id: guest.id, channel: 'ota', status: 'active', last_message_at: new Date().toISOString() })
      .select('id')
      .single()
    if (conv?.id) {
      await db.from('messages').insert({ tenant_id: tenantId, conversation_id: conv.id, sender_type: 'lana', content: text, external_id: sent.messageId ? `cx:${sent.messageId}` : null })
      // The first guest reply carries the thread id: it is matched to this conversation by booking.
      await db.from('pms_channex_threads').upsert(
        { tenant_id: tenantId, thread_id: `pending:${bookingId}`, booking_id: bookingId, reservation_id: res.id, guest_id: guest.id, conversation_id: conv.id, welcome_sent_at: new Date().toISOString() },
        { onConflict: 'tenant_id,thread_id' }
      )
    }
  }
  await logChannex(db, tenantId, 'message', true, `Welcome sent in ${label} chat for ${res.code}`)
  return 'sent'
}
