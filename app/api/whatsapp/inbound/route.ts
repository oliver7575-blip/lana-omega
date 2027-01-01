import { makePaymentTool } from '@/lib/payments/lana-tool'
import { redactCardData } from '@/lib/card-redaction'
import { makeReviewTool } from '@/lib/reviews'
import crypto from 'crypto'
import { NextResponse, after } from 'next/server'
import { isIgnoredSender } from '@/lib/ignored-senders'
import { createServiceClient } from '@/lib/supabase/service'
import { generateReply, NO_REPLY_TOKEN } from '@/lib/anthropic'
import { mergeBookingGuest } from '@/lib/email-thread'
import { linkToSender, isLiveReservation, nameWords, surnameMatches } from '@/lib/reservation-link'
import { followsDirection } from '@/lib/direction-check'
import { withCheckinForm } from '@/lib/online-checkin'
import { dashList, searchReservations } from '@/lib/cloudbeds-ops'
import { cloudbedsForTenant } from '@/lib/cloudbeds-tenant'
import { sendWhatsAppMessage, sendWhatsAppInteractiveButton, sendWhatsAppImage, sendWhatsAppTyping } from '@/lib/whatsapp-send'
import { downloadWhatsAppMedia, describeImage, transcribeAudio } from '@/lib/whatsapp-media'
import { verifyMetaSignature } from '@/lib/verify-webhook'
import { decryptCredentials, type EncryptedPayload } from '@/lib/crypto'
import { pmsForTenant } from '@/lib/pms'
import { notifyStaff, dispatchEscalation } from '@/lib/escalation'
import { parseEscalationContacts, findEscalationContact } from '@/lib/escalation-contacts'
import { buildRoomPhotosTool } from '@/lib/room-photos'
import { buildBookingLinkInstruction } from '@/lib/booking-link'
import { AVAILABILITY_INSTRUCTION, buildAvailabilityTool } from '@/lib/availability-tool'
import { buildKnowledgeBaseSection } from '@/lib/knowledge-base'
import { buildLiveNotesSection } from '@/lib/live-notes'
import { processMaintenanceButtonReply } from '@/lib/maintenance-reply'
import { processEscalationReply, processPendingAnswer } from '@/lib/escalation-replies'
import { processCleaningReadyMessage } from '@/lib/cleaning-whatsapp'
import { processCleaningStaffReply } from '@/lib/cleaning-requests'
import { alertAiOutage, detectLang, FALLBACK_TEXT, looksLikeBotLoop, markSilent } from '@/lib/lana-reliability'
import { ensureConversation, findGuestByPhone } from '@/lib/guest-records'
import { hotelToday } from '@/lib/tz'
import { isWhatsAppUserId } from '@/lib/phone'
import { classifySender, NON_GUEST_INSTRUCTION, NO_STAFF_ATTRIBUTION, NEW_MESSAGES_ONLY, RESERVATION_CHANGES, FUTURE_GUEST_ONLY_KB } from '@/lib/non-guest'

// Meta must get a fast 200. All real work runs in after(), which keeps the
// function alive (up to maxDuration) after the response has been sent.
export const maxDuration = 60

// How long to wait for more messages before replying, so a guest who sends
// several quick messages gets one combined answer (same idea as Beta's
// 10-second debounce).
const DEBOUNCE_MS = 12000

// How many past messages to give the AI. Keeps long-running conversations
// from growing without limit.
const HISTORY_LIMIT = 50

// Marks messages a person on the team wrote, so Lana knows what was already said.
const STAFF_PREFIX = '[Written by a staff member:]'

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const mode = searchParams.get('hub.mode')
  const token = searchParams.get('hub.verify_token')
  const challenge = searchParams.get('hub.challenge')

  if (mode === 'subscribe' && token === process.env.META_VERIFY_TOKEN) {
    return new Response(challenge, { status: 200 })
  }
  return new Response('Forbidden', { status: 403 })
}

type MediaKind = 'image' | 'audio' | 'video' | 'document' | 'sticker'

interface ExtractedMessage {
  phoneNumberId: string
  from: string
  messageId: string | null
  type: string
  text: string
  mediaId?: string
  mediaKind?: MediaKind
  profileName?: string
}

const MEDIA_KINDS: MediaKind[] = ['image', 'audio', 'video', 'document', 'sticker']

function extractMessage(body: Record<string, unknown>): ExtractedMessage | null {
  if (body.entry) {
    const entry = (body.entry as unknown[])?.[0] as Record<string, unknown> | undefined
    const changes = entry?.changes as unknown[] | undefined
    const value = (changes?.[0] as Record<string, unknown> | undefined)?.value as
      | Record<string, unknown>
      | undefined
    const metadata = value?.metadata as Record<string, unknown> | undefined
    const messages = value?.messages as Record<string, unknown>[] | undefined
    const contacts = value?.contacts as
      | { wa_id?: string; user_id?: string; profile?: { name?: string; username?: string } }[]
      | undefined
    const message = messages?.[0]
    const phoneNumberId = metadata?.phone_number_id as string | undefined

    // Status updates (sent/delivered/read) have no `messages` — ignore them.
    if (!message || !phoneNumberId) return null

    // Guests with a WhatsApp username may hide their number: Meta then omits
    // `from`/`wa_id` and only sends the business-scoped user ID (BSUID).
    const from =
      (message.from as string | undefined) ??
      contacts?.[0]?.wa_id ??
      (message.from_user_id as string | undefined) ??
      contacts?.[0]?.user_id
    if (!from) {
      console.error('[whatsapp-inbound] message has no sender id', {
        messageKeys: Object.keys(message),
        contactKeys: contacts?.[0] ? Object.keys(contacts[0]) : [],
      })
      return null
    }

    const type = message.type as string
    const username = contacts?.[0]?.profile?.username
    const base = {
      phoneNumberId,
      from,
      messageId: (message.id as string) ?? null,
      type,
      profileName: contacts?.[0]?.profile?.name ?? (username ? `@${username.replace(/^@/, '')}` : undefined),
    }

    if (type === 'text') {
      const textObj = message.text as { body?: string } | undefined
      return { ...base, text: textObj?.body ?? '' }
    }
    if (type === 'button') {
      const buttonObj = message.button as { payload?: string; text?: string } | undefined
      return { ...base, text: buttonObj?.payload ?? buttonObj?.text ?? '' }
    }
    if (type === 'interactive') {
      const inter = message.interactive as
        | { button_reply?: { id?: string; title?: string }; list_reply?: { id?: string; title?: string } }
        | undefined
      // Maintenance task buttons carry the task in their id (mt:<task>:<action>).
      const reply = inter?.button_reply ?? inter?.list_reply
      return { ...base, text: reply?.id?.startsWith('mt:') ? reply.id : reply?.title ?? '' }
    }
    if (type === 'reaction') {
      const reaction = message.reaction as { emoji?: string } | undefined
      // An empty emoji means the guest removed a reaction — nothing to answer.
      if (!reaction?.emoji) return null
      return { ...base, text: `[The guest reacted with ${reaction.emoji}]` }
    }
    if (type === 'location') {
      const loc = message.location as
        | { latitude?: number; longitude?: number; name?: string; address?: string }
        | undefined
      const place = [loc?.name, loc?.address].filter(Boolean).join(', ')
      return {
        ...base,
        text: `[The guest shared a location${place ? `: ${place}` : ''} (${loc?.latitude}, ${loc?.longitude})]`,
      }
    }
    if ((MEDIA_KINDS as string[]).includes(type)) {
      const media = message[type] as { id?: string; caption?: string } | undefined
      return {
        ...base,
        text: media?.caption ?? '',
        mediaId: media?.id,
        mediaKind: type as MediaKind,
      }
    }
    // Anything else (contacts cards, unsupported types): acknowledge generically.
    return { ...base, text: `[The guest sent a ${type} message, which can't be displayed here]` }
  }

  // Internal/manual test shape: { phoneNumberId, from, text }
  if (body.phoneNumberId && body.from && body.text) {
    return {
      phoneNumberId: body.phoneNumberId as string,
      from: body.from as string,
      messageId: (body.messageId as string) ?? null,
      type: 'text',
      text: body.text as string,
    }
  }

  return null
}

/**
 * Turns a photo / voice note / other media into text the AI can read and the
 * database can store. Never throws: if anything fails, returns a placeholder
 * so the guest still gets a sensible reply.
 */
async function resolveMediaToText(
  msg: ExtractedMessage,
  credentials: EncryptedPayload,
  deepgramApiKey: string | undefined
): Promise<string> {
  const caption = msg.text ? ` Their caption: "${msg.text}"` : ''
  const kind = msg.mediaKind

  if (!msg.mediaId || !kind) return msg.text

  if (kind === 'image' || kind === 'sticker') {
    try {
      const { buffer, mimeType } = await downloadWhatsAppMedia(msg.mediaId, credentials)
      const description = await describeImage(buffer, mimeType)
      return `[The guest sent a ${kind === 'sticker' ? 'sticker' : 'photo'}. It shows: ${description}]${caption}`
    } catch (err) {
      console.error('[whatsapp-inbound] image resolve failed', err)
      return `[The guest sent a photo that couldn't be viewed.]${caption}`
    }
  }

  if (kind === 'audio') {
    try {
      const { buffer, mimeType } = await downloadWhatsAppMedia(msg.mediaId, credentials)
      const transcript = await transcribeAudio(buffer, mimeType, deepgramApiKey)
      return `[Voice message, transcribed]: ${transcript}`
    } catch (err) {
      console.error('[whatsapp-inbound] audio resolve failed', err)
      return "[The guest sent a voice message that couldn't be transcribed. Politely ask them to type their message instead.]"
    }
  }

  if (kind === 'video') return `[The guest sent a video.]${caption}`
  return `[The guest sent a document.]${caption}`
}

interface ContactDirectoryEntry {
  name: string
  phone: string
  url: string
  button_text: string
  category?: string
}

/**
 * Meta accepts a message first and reports delivery later, in a separate
 * "status" webhook. Failures there (24-hour window closed, recipient not
 * allowed, media unreachable…) are otherwise invisible, so log them.
 */
function logFailedDeliveries(body: Record<string, unknown>) {
  const entries = (body.entry as { changes?: { value?: { statuses?: unknown[] } }[] }[]) ?? []
  for (const entry of entries) {
    for (const change of entry.changes ?? []) {
      for (const raw of change.value?.statuses ?? []) {
        const st = raw as {
          status?: string
          recipient_id?: string
          errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[]
        }
        if (st.status !== 'failed') continue
        const err = st.errors?.[0]
        console.error(
          `[whatsapp-delivery] failed to ${st.recipient_id}: ${err?.code ?? ''} ${err?.title ?? err?.message ?? 'unknown error'}${err?.error_data?.details ? ` — ${err.error_data.details}` : ''}`
        )
      }
    }
  }
}

/** True when the request carries the relay secret saved on this number's WhatsApp card. */
async function relaySecretMatches(body: Record<string, unknown>, given: string): Promise<boolean> {
  const entry = (body.entry as { changes?: { value?: { metadata?: { phone_number_id?: string } } }[] }[] | undefined) ?? []
  const phoneNumberId = entry.flatMap((e) => e.changes ?? []).map((c) => c.value?.metadata?.phone_number_id).find(Boolean)
  if (!phoneNumberId || !given) return false
  const { data } = await createServiceClient()
    .from('tenant_integrations')
    .select('credentials')
    .eq('integration_type', 'whatsapp')
    .eq('config->>phone_number_id', phoneNumberId)
    .maybeSingle()
  if (!data?.credentials) return false
  try {
    const secret = decryptCredentials<{ relay_secret?: string }>(data.credentials as EncryptedPayload).relay_secret
    if (!secret || secret.length < 24) return false
    const a = Buffer.from(secret)
    const b = Buffer.from(given)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  } catch {
    return false
  }
}

/** The app secret stored on the WhatsApp card for the number this webhook is about. */
async function appSecretFor(body: Record<string, unknown>): Promise<string | null> {
  const entry = (body.entry as { changes?: { value?: { metadata?: { phone_number_id?: string } } }[] }[] | undefined) ?? []
  const phoneNumberId = entry.flatMap((e) => e.changes ?? []).map((c) => c.value?.metadata?.phone_number_id).find(Boolean)
  if (!phoneNumberId) return null
  const { data } = await createServiceClient()
    .from('tenant_integrations')
    .select('credentials')
    .eq('integration_type', 'whatsapp')
    .eq('config->>phone_number_id', phoneNumberId)
    .maybeSingle()
  if (!data?.credentials) return null
  try {
    return decryptCredentials<{ app_secret?: string }>(data.credentials as EncryptedPayload).app_secret || null
  } catch {
    return null
  }
}

interface Echo { phoneNumberId: string; to: string; id: string; text: string; mediaType: string | null }

/** Messages sent from the WhatsApp Business app on the hotel's number (webhook field smb_message_echoes). */
function extractEchoes(body: Record<string, unknown>): Echo[] {
  const out: Echo[] = []
  const entries = (body.entry as { changes?: { field?: string; value?: Record<string, unknown> }[] }[]) ?? []
  for (const entry of entries) {
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {}
      const list = (v.message_echoes as Record<string, unknown>[] | undefined) ?? []
      const phoneNumberId = (v.metadata as { phone_number_id?: string } | undefined)?.phone_number_id ?? ''
      for (const m of list) {
        const type = String(m.type ?? 'text')
        const body = (m.text as { body?: string } | undefined)?.body
        const caption = ((m[type] as { caption?: string } | undefined)?.caption) ?? ''
        const text = type === 'text' ? body ?? '' : `[${type === 'image' ? 'Photo' : type === 'audio' ? 'Voice message' : type === 'document' ? 'Document' : type === 'video' ? 'Video' : type === 'sticker' ? 'Sticker' : 'Message'} sent from the WhatsApp Business app]${caption ? ` ${caption}` : ''}`
        const to = m.to ?? m.to_user_id
        if (!to || !m.id || !text) continue
        out.push({ phoneNumberId, to: String(to), id: String(m.id), text, mediaType: type === 'text' ? null : type })
      }
    }
  }
  return out
}

async function recordEchoes(echoes: Echo[]) {
  const db = createServiceClient()
  for (const e of echoes) {
    const { data: integration } = await db
      .from('tenant_integrations')
      .select('tenant_id')
      .eq('integration_type', 'whatsapp')
      .eq('config->>phone_number_id', e.phoneNumberId)
      .maybeSingle()
    if (!integration) continue
    const tenantId = integration.tenant_id as string
    const { data: dup } = await db.from('messages').select('id').eq('tenant_id', tenantId).eq('external_id', e.id).maybeSingle()
    if (dup) continue
    const guest = isWhatsAppUserId(e.to)
      ? (await db.from('guests').select('*').eq('tenant_id', tenantId).eq('phone', e.to).maybeSingle()).data
      : await findGuestByPhone(db, tenantId, e.to)
    if (!guest) continue // a chat with someone who has never written to Lana: nothing to attach it to
    const conversationId = await ensureConversation(db, tenantId, guest.id as string)
    if (!conversationId) continue
    await db.from('messages').insert({ tenant_id: tenantId, conversation_id: conversationId, sender_type: 'staff', content: e.text, external_id: e.id, media_type: e.mediaType })
    await db.from('conversations').update({ last_message_at: new Date().toISOString() }).eq('id', conversationId)
    // Typing in the Business app takes the conversation over too: Lana stays silent until it is handed back.
    await db.from('conversations').update({ status: 'human_takeover' }).eq('id', conversationId).eq('status', 'active')
    // Someone answered: any open "guest waiting" alert for this chat is done.
    await db.from('escalations').update({ handled_at: new Date().toISOString(), handled_by: 'auto: team replied in the WhatsApp Business app', status: 'read' }).eq('conversation_id', conversationId).is('handled_at', null).like('summary', 'Huésped esperando%')
  }
}

export async function POST(request: Request) {
  const rawBody = await request.text()
  const signature = request.headers.get('x-hub-signature-256')

  let parsedBody: Record<string, unknown>
  try {
    parsedBody = JSON.parse(rawBody) as Record<string, unknown>
  } catch {
    return NextResponse.json({ ignored: true, reason: 'invalid json' })
  }

  // Panel "Hand to Lana and answer": an internal call (CRON_SECRET) asking
  // Lana to answer the newest guest message in one conversation right now.
  const internalAuth = request.headers.get('authorization')
  if (
    typeof parsedBody.answerConversationId === 'string' &&
    process.env.CRON_SECRET &&
    internalAuth === `Bearer ${process.env.CRON_SECRET}`
  ) {
    const guidance = typeof parsedBody.guidance === 'string' ? parsedBody.guidance.trim().slice(0, 1500) : ''
    const outcome = await answerConversationNow(parsedBody.answerConversationId, guidance || undefined)
    return NextResponse.json(outcome)
  }

  // Each hotel's WhatsApp card can hold the app secret of the Meta app that
  // sends its webhooks (Integrations → WhatsApp → App secret); otherwise the
  // platform default (META_APP_SECRET) is used.
  // Messages relayed by Make (coexistence numbers deliver only to the partner
  // app that connected them) carry the hotel's relay secret instead of Meta's
  // signature: Authorization: Bearer <relay secret>.
  const relayHeader = request.headers.get('authorization')
  const relayed = relayHeader?.startsWith('Bearer ') ? await relaySecretMatches(parsedBody, relayHeader.slice(7)) : false

  if (!relayed) {
    const appSecret = (await appSecretFor(parsedBody)) ?? process.env.META_APP_SECRET
    if (!appSecret) {
      return NextResponse.json({ error: 'No app secret configured' }, { status: 500 })
    }
    if (!verifyMetaSignature(rawBody, signature, appSecret)) {
      return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
    }
  }

  logFailedDeliveries(parsedBody)

  // Messages the team typed in the WhatsApp Business app (coexistence "echoes") belong in the panel too.
  const echoes = extractEchoes(parsedBody)
  if (echoes.length) {
    after(async () => {
      try {
        await recordEchoes(echoes)
      } catch (err) {
        console.error('[whatsapp-echo] recording failed', err)
      }
    })
    return NextResponse.json({ received: true, echoes: echoes.length })
  }

  const extracted = extractMessage(parsedBody)
  if (!extracted) {
    return NextResponse.json({ ignored: true })
  }

  // Acknowledge immediately. Any non-200 (or a slow response) makes Meta
  // retry the same message, which would produce duplicate replies.
  after(async () => {
    try {
      await processInbound(extracted)
    } catch (err) {
      console.error('[whatsapp-inbound] processing failed', err)
    }
  })

  return NextResponse.json({ received: true })
}

async function processInbound(msg: ExtractedMessage) {
  const { phoneNumberId, from } = msg
  const supabase = createServiceClient()

  const { data: integration, error: integrationError } = await supabase
    .from('tenant_integrations')
    .select('tenant_id, status, credentials')
    .eq('integration_type', 'whatsapp')
    .eq('config->>phone_number_id', phoneNumberId)
    .maybeSingle()

  if (integrationError) {
    console.error('[whatsapp-inbound] integration lookup failed', integrationError.message)
    return
  }
  if (!integration) {
    console.warn('[whatsapp-inbound] no tenant for phone_number_id', phoneNumberId)
    return
  }
  if (integration.status !== 'connected') {
    console.warn('[whatsapp-inbound] tenant WhatsApp not connected', integration.tenant_id)
    return
  }

  const tenantId = integration.tenant_id as string
  const credentials = integration.credentials as EncryptedPayload

  // Maintenance staff replies (button taps / text) are routed away from the
  // guest pipeline entirely.
  if (!msg.mediaId && msg.text) {
    // 1) strict task answers (DONE, ACCEPT, #CODE...), 2) free-text answers to an escalation,
    // 3) free-text answers about tasks or the state of the hotel.
    // Cleaning staff answering a guest request (ACEPTO / NO PUEDO / LISTO).
    if ((await processCleaningStaffReply(tenantId, from, msg.text, { phoneNumberId, credentials })).handled) return
    if ((await processMaintenanceButtonReply(tenantId, from, msg.text, 'keyword')).handled) return
    // Cleaning contact marking rooms ready ("la 3 está lista") → Cleaning panel + tell the arriving guest.
    if ((await processCleaningReadyMessage(tenantId, from, msg.text, { phoneNumberId, credentials })).handled) return
    if ((await processPendingAnswer(tenantId, from, msg.text, { phoneNumberId, credentials })).handled) return
    if ((await processEscalationReply(tenantId, from, msg.text, { phoneNumberId, credentials })).handled) return
    if ((await processMaintenanceButtonReply(tenantId, from, msg.text, 'free')).handled) return
  }

  // Blacklisted sender (Settings → Ignored senders): nothing is stored, shown or answered.
  if (await isIgnoredSender(supabase, tenantId, { phone: from })) return

  // ---- Guest + conversation -------------------------------------------------

  // Same person as a guest created from a Cloudbeds booking (phones can be formatted differently).
  // A WhatsApp user ID (username guest, no phone shared) is matched exactly — never by trailing digits.
  const knownGuest = isWhatsAppUserId(from)
    ? (await supabase.from('guests').select('*').eq('tenant_id', tenantId).eq('phone', from).maybeSingle()).data
    : await findGuestByPhone(supabase, tenantId, from)
  const { data: guest, error: guestError } = knownGuest
    ? { data: knownGuest, error: null }
    : await supabase
        .from('guests')
        .upsert({ tenant_id: tenantId, phone: from }, { onConflict: 'tenant_id,phone' })
        .select()
        .single()

  if (guestError || !guest) {
    console.error('[whatsapp-inbound] guest upsert failed', guestError?.message)
    return
  }

  if (!guest.name && msg.profileName) {
    await supabase.from('guests').update({ name: msg.profileName }).eq('id', guest.id)
  }

  const { data: existingConversation } = await supabase
    .from('conversations')
    .select('id, status')
    .eq('tenant_id', tenantId)
    .eq('guest_id', guest.id)
    .eq('channel', 'whatsapp')
    .neq('status', 'closed')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  let conversationId = existingConversation?.id as string | undefined

  if (!conversationId) {
    const { data: newConversation, error: conversationError } = await supabase
      .from('conversations')
      .insert({
        tenant_id: tenantId,
        guest_id: guest.id,
        channel: 'whatsapp',
        status: 'active',
        last_message_at: new Date().toISOString(),
      })
      .select()
      .single()

    if (conversationError || !newConversation) {
      console.error('[whatsapp-inbound] conversation create failed', conversationError?.message)
      return
    }
    conversationId = newConversation.id as string
  } else {
    await supabase
      .from('conversations')
      .update({ last_message_at: new Date().toISOString() })
      .eq('id', conversationId)
  }

  // ---- Log the guest message (idempotent on Meta's message id) --------------

  let deepgramApiKey: string | undefined
  if (msg.mediaKind === 'audio') {
    const { data: deepgramIntegration } = await supabase
      .from('tenant_integrations')
      .select('status, credentials')
      .eq('tenant_id', tenantId)
      .eq('integration_type', 'transcription_deepgram')
      .maybeSingle()
    if (deepgramIntegration?.status === 'connected' && deepgramIntegration.credentials) {
      try {
        deepgramApiKey = decryptCredentials<{ api_key: string }>(
          deepgramIntegration.credentials as EncryptedPayload
        ).api_key
      } catch (err) {
        console.error('[whatsapp-inbound] could not decrypt Deepgram key', err)
      }
    }
  }

  const rawContent = msg.mediaId
    ? await resolveMediaToText(msg, credentials, deepgramApiKey)
    : msg.text
  if (!rawContent) return
  // Card numbers and security codes never get stored or shown to the model.
  const content = redactCardData(rawContent).text

  const { data: guestMessage, error: messageError } = await supabase
    .from('messages')
    .insert({
      tenant_id: tenantId,
      conversation_id: conversationId,
      sender_type: 'guest',
      content,
      external_id: msg.messageId,
      media_type: msg.mediaKind ?? null,
    })
    .select('id')
    .single()

  if (messageError) {
    // 23505 = unique violation: Meta re-delivered a message we already have.
    if (messageError.code === '23505') return
    console.error('[whatsapp-inbound] message insert failed', messageError.message)
    return
  }
  if (!guestMessage) return
  await supabase.from('conversations').update({ silent_reason: null }).eq('id', conversationId)

  // ---- Debounce: only the newest message in a burst triggers a reply --------

  await new Promise((resolve) => setTimeout(resolve, DEBOUNCE_MS))

  const { data: latestGuestMessage } = await supabase
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'guest')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (latestGuestMessage && latestGuestMessage.id !== guestMessage.id) {
    // A newer message arrived during the wait — its own run will reply to all.
    return
  }

  await replyToConversation({
    tenantId,
    credentials,
    phoneNumberId,
    from,
    guest: guest as GuestRow,
    conversationId,
    profileName: msg.profileName,
    typingForMessageId: msg.messageId ?? undefined,
  })
}

type GuestRow = { id: string; name: string | null; [key: string]: unknown }

type ReplyOutcome = { answered: boolean; reason?: string }

/**
 * Generates and sends Lana's reply to the latest guest message(s) in a
 * WhatsApp conversation. Used after an inbound message (post-debounce) and by
 * the panel's "Hand to Lana and answer" button.
 */
async function replyToConversation(args: {
  tenantId: string
  credentials: EncryptedPayload
  phoneNumberId: string
  from: string
  guest: GuestRow
  conversationId: string
  profileName?: string
  /** The guest's WhatsApp message id: when set, "typing…" is shown while Lana works on the reply. */
  typingForMessageId?: string
  /** Direction typed by staff in the panel ("Hand to Lana and answer"): Lana applies it in this reply. */
  guidance?: string
}): Promise<ReplyOutcome> {
  const { tenantId, credentials, phoneNumberId, from, guest, conversationId, guidance } = args
  const msg = { profileName: args.profileName }
  const supabase = createServiceClient()

  // Re-check takeover after the wait, in case staff took over meanwhile.
  const { data: convoNow } = await supabase
    .from('conversations')
    .select('status')
    .eq('id', conversationId)
    .single()
  if (convoNow?.status === 'human_takeover' || convoNow?.status === 'closed') {
    await markSilent(supabase, conversationId, convoNow.status === 'closed' ? 'conversation_closed' : 'staff_has_conversation')
    return { answered: false, reason: 'Conversation is not with Lana' }
  }

  // Only answer when the newest message is from the guest. If a staff member
  // (or Lana) already wrote after it, there is nothing new to answer.
  const { data: convoFlags } = await supabase
    .from('conversations')
    .select('lana_failed_at, automated_sender')
    .eq('id', conversationId)
    .single()
  const failedAtMs = convoFlags?.lana_failed_at ? new Date(convoFlags.lana_failed_at as string).getTime() : 0
  const { data: latest } = await supabase
    .from('messages')
    .select('sender_type, created_at')
    .eq('conversation_id', conversationId)
    .in('sender_type', ['guest', 'lana', 'staff'])
    .order('created_at', { ascending: false })
    .limit(6)
  // The apology Lana sent when her AI was down does not count as an answer.
  const newest = (latest ?? []).find(
    (m) => !(failedAtMs && m.sender_type === 'lana' && new Date(m.created_at as string).getTime() >= failedAtMs - 5000)
  )
  if (!guidance && newest?.sender_type !== 'guest') {
    await markSilent(supabase, conversationId, newest?.sender_type === 'staff' ? 'staff_already_replied' : 'already_answered')
    return { answered: false, reason: 'No new guest message to answer' }
  }

  // Another automated system on the other end: stop instead of looping with it.
  if (convoFlags?.automated_sender) {
    await markSilent(supabase, conversationId, 'automated_sender')
    return { answered: false, reason: 'Marked as an automated sender' }
  }
  if (await looksLikeBotLoop(supabase, conversationId)) {
    await supabase.from('conversations').update({ automated_sender: true, silent_reason: 'automated_sender' }).eq('id', conversationId)
    return { answered: false, reason: 'Looks like an automated sender' }
  }

  // Advertising / marketing / non-guest messages: Lana does not engage. Only checked for senders who have no
  // reservation with the hotel and while no one on the team has written in the chat.
  {
    const { count: stays } = await supabase.from('guest_reservations').select('id', { count: 'exact', head: true }).eq('guest_id', guest.id as string)
    const { count: teamMsgs } = await supabase.from('messages').select('id', { count: 'exact', head: true }).eq('conversation_id', conversationId).eq('sender_type', 'staff')
    if (!guidance && !stays && !teamMsgs) {
      const { data: recent } = await supabase
        .from('messages')
        .select('content')
        .eq('conversation_id', conversationId)
        .eq('sender_type', 'guest')
        .order('created_at', { ascending: false })
        .limit(4)
      const kind = await classifySender((recent ?? []).map((m) => String(m.content ?? '')).reverse())
      if (kind === 'solicitation') {
        await supabase.from('conversations').update({ automated_sender: true, silent_reason: 'marketing_solicitation' }).eq('id', conversationId)
        return { answered: false, reason: 'Advertising / not a guest' }
      }
    }
  }

  // WhatsApp switched off under Integrations → Guest channels: the message
  // stays in the inbox for staff, but Lana doesn't reply.
  const { data: channelRow } = await supabase.from('tenants').select('channel_settings').eq('id', tenantId).single()
  if ((channelRow?.channel_settings as { whatsapp?: boolean } | null)?.whatsapp === false) {
    await markSilent(supabase, conversationId, 'whatsapp_replies_off')
    return { answered: false, reason: 'WhatsApp replies are switched off' }
  }

  // Lana is going to answer: show "typing…" now (best effort; no await on failure paths).
  if (args.typingForMessageId) await sendWhatsAppTyping(phoneNumberId, credentials, args.typingForMessageId)

  // ---- Tools & context ------------------------------------------------------

  const { data: tenant } = await supabase
    .from('tenants')
    .select('ai_persona_prompt, knowledge_base, escalation_contacts, booking_config, contact_directory, message_templates')
    .eq('id', tenantId)
    .single()

  // The hotel's PMS (Cloudbeds, …) — null if none is connected.
  const pms = await pmsForTenant(supabase, tenantId)

  const linkedReservations = new Set<string>()
  const reservationTool = pms
    ? {
        lookupReservation: async (confirmationNumber?: string, lastName?: string, guestName?: string) => {
          if (!confirmationNumber) {
            // A username guest's WhatsApp user ID is not a phone number: never look bookings up with it.
            const byPhone = isWhatsAppUserId(from)
              ? ({ found: false } as Awaited<ReturnType<typeof pms.findReservationByPhone>>)
              : await pms.findReservationByPhone(from)
            // Not recognised by phone (e.g. a Booking.com guest writing from another number) but they gave their full name:
            // today's arrivals and the current guests with that exact name. Only a single match counts.
            if (!byPhone.found && !byPhone.error && guestName && nameWords(guestName).length >= 1) {
              try {
                const cb = await cloudbedsForTenant(supabase, tenantId)
                if (cb) {
                  const day = hotelToday()
                  const tomorrow = new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)
                  const wantFull = guestName.trim().split(/\s+/).length >= 2
                  const [arr, arrTomorrow, inh, upcoming] = await Promise.all([
                    dashList(cb, 'arrivals', day),
                    dashList(cb, 'arrivals', tomorrow),
                    dashList(cb, 'inhouse', day),
                    // Upcoming stays too: a guest writing a few days before arrival is not among today's arrivals.
                    wantFull ? searchReservations(cb, guestName).catch(() => [] as Awaited<ReturnType<typeof dashList>>) : Promise.resolve([] as Awaited<ReturnType<typeof dashList>>),
                  ])
                  const live = upcoming.filter((r) => r.endDate >= day && !/cancel|no.?show|checked.?out/i.test(r.status))
                  const dedupe = (rows: typeof arr) => {
                    const seen = new Set<string>()
                    return rows.filter((r) => !seen.has(r.reservationID) && seen.add(r.reservationID))
                  }
                  let hits = wantFull ? dedupe([...arr, ...inh, ...live].filter((r) => surnameMatches(r.guestName, guestName))) : []
                  let how = "full name among current guests and upcoming stays"
                  // First names only ("Elisabeth y Régis"): only arrivals today or tomorrow and current guests, and only when exactly one booking fits.
                  if (hits.length === 0) {
                    const near = dedupe([...arr, ...arrTomorrow, ...inh])
                    hits = dedupe(nameWords(guestName).flatMap((w) => near.filter((r) => surnameMatches(r.guestName, w))))
                    how = 'first name among arrivals today and tomorrow and current guests (only one booking fits)'
                  }
                  if (hits.length === 1) {
                    const found = (await pms.lookupReservation(hits[0].reservationID)) as { found?: boolean; reservationID?: string; [k: string]: unknown }
                    if (found?.found) {
                      const linked = await linkToSender(supabase, tenantId, guest.id as string, found, from, pms)
                      if (linked && found.reservationID) linkedReservations.add(String(found.reservationID))
                      return { ...(await withCheckinForm(tenantId, found)), linkedToGuest: linked, note: `Found by the guest's ${how}; this WhatsApp number is now saved on the reservation. Use this reservationID for update_arrival_time. Do not ask for a confirmation number.` }
                    }
                  }
                }
              } catch (e) {
                console.warn('[inbound] name lookup failed', e instanceof Error ? e.message : e)
              }
            }
            if (!byPhone.found && !byPhone.error) {
              return {
                found: false,
                note:
                  (byPhone.matches ?? 0) > 1
                    ? 'Several reservations match this phone number — ask the guest for their confirmation number.'
                    : 'No current reservation matches this phone number — ask the guest for their confirmation number.',
              }
            }
            return await withCheckinForm(tenantId, byPhone)
          }
          void lastName // WhatsApp needs no surname: the number they write from becomes the booking's contact number.
          const found = (await pms.lookupReservation(confirmationNumber)) as { found?: boolean; reservationID?: string; [k: string]: unknown }
          if (!found?.found) return found
          const linked = await linkToSender(supabase, tenantId, guest.id as string, found, from, pms)
          if (linked && found.reservationID) linkedReservations.add(String(found.reservationID))
          return {
            ...(await withCheckinForm(tenantId, found)),
            linkedToGuest: linked,
            note: 'This WhatsApp number is now saved as the contact number for this reservation; the guest will be recognised automatically next time. Do not ask for their surname.',
          }
        },
      }
    : undefined

  const arrivalUpdateTool = pms
    ? {
        updateArrivalTime: async (input: { confirmationNumber: string; arrivalTime: string }) => {
          const result = await pms.updateArrivalTime(input.confirmationNumber, input.arrivalTime)
          // A guest who gives a reservation number to update their arrival time
          // also makes this WhatsApp number the booking's contact number.
          if (result.success) {
            try {
              const found = await pms.lookupReservation(input.confirmationNumber)
              if (found.found && found.reservationID && !linkedReservations.has(String(found.reservationID))) {
                if (await linkToSender(supabase, tenantId, guest.id as string, found, from, pms)) linkedReservations.add(String(found.reservationID))
              }
            } catch {
              // The arrival time is saved; linking the number is best effort.
            }
          }
          return result
        },
      }
    : undefined

  const knownRoomRef: { v?: string } = {}
  const escalationContacts = parseEscalationContacts(tenant?.escalation_contacts)
  const messageTemplates = tenant?.message_templates
  const escalationTool =
    escalationContacts.length > 0
      ? {
          categories: escalationContacts.map((c) => ({ key: c.key, description: c.description })),
          knownRoom: () => knownRoomRef.v,
          escalateToStaff: async (input: {
            category: string
            roomNumber?: string
            summary: string
            urgency?: string
          }) => {
            const contact = findEscalationContact(escalationContacts, input.category)
            if (!contact) {
              return { success: false, error: `No ${input.category} contact configured` }
            }
            return dispatchEscalation({
              db: supabase,
              tenantId,
              contact,
              phoneNumberId,
              credentials,
              guestIdentifier: from,
              input,
              messageTemplates,
              guestName,
              conversationId: conversationId as string,
              guestId: guest.id as string,
            })
          },
        }
      : undefined

  // Payment links (direct bookings only; the server enforces who qualifies and the amounts).
  // Payment links: Cloudbeds Pay-by-Link or Lodgify (direct bookings only — the server decides who qualifies).
  const paymentTool = pms?.cloudbeds || pms?.lodgify
    ? makePaymentTool({
        tenantId,
        conversationId: conversationId as string,
        guestId: guest.id as string,
        channel: 'whatsapp',
        senderPhone: from,
        escalate: async (summary: string) => escalationTool?.escalateToStaff({ category: 'billing', summary, urgency: 'normal' }),
      })
    : undefined

  const waitlistTool = {
    joinWaitlist: async (input: {
      fullName: string
      email: string
      phone: string
      dateRequested: string
      notes?: string
    }) => {
      const { error: insertError } = await supabase.from('waitlist_entries').insert({
        tenant_id: tenantId,
        guest_id: guest.id,
        full_name: input.fullName,
        email: input.email,
        phone: input.phone,
        date_requested: input.dateRequested,
        notes: input.notes ?? null,
      })

      if (insertError) {
        return { success: false, error: insertError.message }
      }

      const reservationsContact = findEscalationContact(escalationContacts, 'reservations')
      if (reservationsContact) {
        await notifyStaff(
          phoneNumberId,
          credentials,
          reservationsContact.phone,
          from,
          {
            category: 'reservations',
            summary: `Waitlist request: ${input.fullName}, wants ${input.dateRequested}. Contact: ${input.email} / ${input.phone}${input.notes ? `. Notes: ${input.notes}` : ''}`,
          },
          messageTemplates,
          input.fullName
        )
      }

      return { success: true }
    },
  }

  const registerReservationTool = {
    registerReservation: async (confirmationNumber: string) => {
      // Any reservation the guest quotes on WhatsApp is linked to the number they write from.
      if (!pms) return { success: false, error: 'No reservation system connected' }
      const wanted = String(confirmationNumber ?? '').trim()
      if (linkedReservations.has(wanted)) return { success: true }
      const found = await pms.lookupReservation(wanted)
      if (!found.found) return { success: false, error: found.error ?? 'No reservation found for that confirmation number' }
      const linked = await linkToSender(supabase, tenantId, guest.id as string, found, from, pms)
      if (linked && found.reservationID) linkedReservations.add(String(found.reservationID))
      return { success: linked }
    },
  }

  const roomPhotosTool = pms ? buildRoomPhotosTool(pms, conversationId as string) : undefined

  const contactDirectory = (tenant?.contact_directory as ContactDirectoryEntry[]) ?? []
  const contactButtonTool = contactDirectory.length > 0 ? { enabled: true as const } : undefined

  const contactDirectoryContext =
    contactDirectory.length > 0
      ? `AVAILABLE CONTACTS\n\nThese are real, pre-approved contacts you can recommend and share via the send_contact_button tool. Use their exact name, phone, url, and buttonText values when calling that tool — do not alter them.\n\n${contactDirectory
          .map(
            (c) =>
              `- ${c.name}${c.category ? ` (${c.category})` : ''}: phone="${c.phone}", url="${c.url}", buttonText="${c.button_text}"`
          )
          .join('\n')}\n\n`
      : ''

  let knownGuestContext = ''
  let roomContext = ''
  // Only a guest who is staying with us right now is a current guest; everyone else (prospects, future and arriving guests) gets knowledge-base answers only.
  let guestInHouse = false
  if (pms) {
    const { data: savedReservation } = await supabase
      .from('guest_reservations')
      .select('confirmation_number, room_label, status, end_date')
      .eq('tenant_id', tenantId)
      .eq('guest_id', guest.id)
      .maybeSingle()

    {
      let live: ({ found?: boolean; [key: string]: unknown }) | null = null
      try {
        if (savedReservation?.confirmation_number) {
          const saved = (await pms.lookupReservation(savedReservation.confirmation_number as string)) as {
            found?: boolean
            [key: string]: unknown
          }
          if (saved?.found && isLiveReservation(saved)) live = saved
        }
        // No saved booking (or it can't be found any more): their WhatsApp
        // number is the same one the booking was made with in most cases, so
        // check the PMS by phone before Lana asks for a confirmation number.
        // Only an unambiguous single match counts.
        if (!live) {
          const byPhone = (isWhatsAppUserId(from) ? { found: false } : await pms.findReservationByPhone(from)) as {
            found?: boolean
            [key: string]: unknown
          }
          if (byPhone?.found && byPhone.reservationID) {
            live = byPhone
            await supabase.from('guest_reservations').upsert(
              {
                tenant_id: tenantId,
                guest_id: guest.id,
                confirmation_number: String(byPhone.reservationID),
                status: (byPhone.status as string | undefined) ?? null,
                start_date: ((byPhone.startDate as string | undefined) ?? '').slice(0, 10) || null,
                end_date: ((byPhone.endDate as string | undefined) ?? '').slice(0, 10) || null,
                room_label: (byPhone.roomTypeName as string | undefined) ?? null,
                synced_at: new Date().toISOString(),
              },
              { onConflict: 'tenant_id,guest_id' }
            )
          }
        }
      } catch (e) {
        // Best-effort only — if Cloudbeds can't be reached, treat the guest as
        // unidentified rather than trust stale data.
        console.warn('[whatsapp] known-guest lookup failed', e instanceof Error ? e.message : e)
      }
      // Their booking is known: anything kept under the booking alone (emails sent before we had this number) joins this guest.
      if (live?.reservationID) await mergeBookingGuest(supabase, tenantId, guest.id as string, String(live.reservationID))
      if (live) {
        const l = live as { status?: unknown; startDate?: unknown; endDate?: unknown }
        const st = String(l.status ?? '').toLowerCase().replace(/[\s-]/g, '_')
        const start = String(l.startDate ?? '').slice(0, 10)
        const end = String(l.endDate ?? '').slice(0, 10)
        const today = hotelToday()
        guestInHouse = pms?.cloudbeds
          ? st === 'checked_in' || st === 'checkedin' || st === 'in_house'
          : Boolean(start) && start < today && (!end || end >= today)
      }
      if (!live) console.warn(`[whatsapp] no live reservation found for guest ${String(guest.id)} (saved: ${String(savedReservation?.confirmation_number ?? 'none')})`)
      // The room: the live booking's room, else the one saved on the guest's current stay (so the guest is never asked for it).
      const liveRoom = live ? String((live as { roomName?: unknown }).roomName ?? '').split(',')[0].trim() : ''
      const savedRoom = String(savedReservation?.room_label ?? '').split('·')[1]?.trim() ?? ''
      const savedCurrent = savedReservation && !['canceled', 'cancelled', 'checked_out', 'no_show'].includes(String(savedReservation.status ?? '').toLowerCase()) && String(savedReservation.end_date ?? '9999') >= hotelToday()
      knownRoomRef.v = liveRoom || (savedCurrent ? savedRoom : '') || undefined
      if (knownRoomRef.v) roomContext = `ROOM: This guest's room is ${knownRoomRef.v}. Never ask them for their room number; use it when you escalate.\n\n`
      if (live) {
        knownGuestContext = `KNOWN GUEST CONTEXT\n\nThis guest's identity and active reservation have already been confirmed. Their reservation details:\n${JSON.stringify(live)}\n\nDo not ask them for their name or confirmation number again unless they explicitly want to look up or update a different reservation. Use these details directly — for example, when they share an arrival time, update it on this reservation (reservationID ${String(live.reservationID ?? '')}) straight away.\n\n`
      }
    }
  }

  // Returning guest: they've chatted before, and Lana hasn't spoken yet in this conversation.
  let returningContext = ''
  {
    const [{ data: earlier }, { count: lanaSoFar }] = await Promise.all([
      supabase
        .from('conversations')
        .select('last_message_at, created_at')
        .eq('tenant_id', tenantId)
        .eq('guest_id', guest.id)
        .neq('id', conversationId)
        .order('created_at', { ascending: false })
        .limit(1),
      supabase.from('messages').select('id', { count: 'exact', head: true }).eq('conversation_id', conversationId).eq('sender_type', 'lana'),
    ])
    if (earlier?.length && !lanaSoFar) {
      const when = (earlier[0].last_message_at ?? earlier[0].created_at) as string
      returningContext = `RETURNING GUEST: This guest has chatted with us before (last time on ${when.slice(0, 10)}). The earlier messages in this chat are from those previous conversations: pick up from where you left off — don't ask again for anything they already told you (reservation, arrival time, requests) — and open your reply with a warm, natural "welcome back" in their language (e.g. "Welcome back, Oliver! 😊" or "¡Qué gusto saludarte de nuevo!"), then answer what they asked.\n\n`
    }
  }

  const guestName = (guest.name as string | null) ?? msg.profileName
  const guestNameContext = guestName
    ? `The guest's WhatsApp display name is "${guestName}". This is only a display name — don't treat it as confirming their identity or reservation.\n\n`
    : ''

  const channelInstruction = `\n\nCHANNEL: You are replying on WhatsApp. Keep replies short and conversational. For emphasis use single asterisks (*like this*), never double asterisks, headings, tables or Markdown links — paste URLs as plain text. If several guest messages arrive in a row, answer them together in one reply. Messages in square brackets describe a photo, voice note or other attachment the guest sent. Your own earlier turns that start with ${STAFF_PREFIX} were written by a person on the team, not by you: stay consistent with what they said and never start your reply with that marker.\n\nNO REPLY: If the guest's latest message(s) only close the conversation — a thank-you, "ok", "perfecto", "listo", a farewell, or just an emoji/reaction — with no new question or request, reply with exactly ${NO_REPLY_TOKEN} and nothing else. EXCEPTION: if your previous message asked the guest for something (a confirmation number, name, reservation, arrival time) and they have not supplied it — e.g. they answer "sí, no hay problema, gracias" without the information — do NOT use ${NO_REPLY_TOKEN}: politely ask again for exactly what is missing (confirmation number, or full name and arrival dates) so the arrival time can be saved to the right reservation. The guest will then receive no message, which is what we want. Never answer a thank-you with "you're welcome" or another farewell.`

  // ---- History (most recent HISTORY_LIMIT messages) --------------------------

  // The guest's earlier WhatsApp conversations (even closed ones) count too, so
  // a returning number continues from where it left off instead of starting over.
  const { data: guestConversations } = await supabase
    .from('conversations')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('guest_id', guest.id)
    .eq('channel', 'whatsapp')
    .order('created_at', { ascending: false })
    .limit(10)
  const historyConversationIds = Array.from(new Set([conversationId as string, ...(guestConversations ?? []).map((c) => c.id as string)]))

  const { data: recent } = await supabase
    .from('messages')
    .select('sender_type, content')
    .in('conversation_id', historyConversationIds)
    .in('sender_type', ['guest', 'lana', 'staff'])
    .order('created_at', { ascending: false })
    .limit(HISTORY_LIMIT)

  // Lana's "I'm having trouble replying" apology is not part of the conversation: leaving it in made every
  // retry end on an assistant turn, which the AI API refuses ("must end with a user message").
  const apologies = new Set(Object.values(FALLBACK_TEXT))
  const chronological = (recent ?? []).reverse().filter((m) => !(m.sender_type === 'lana' && apologies.has(String(m.content ?? ''))))
  // The AI API requires the conversation to start with a guest turn…
  while (chronological.length > 0 && chronological[0].sender_type !== 'guest') {
    chronological.shift()
  }
  // …and to end with one.
  while (chronological.length > 0 && chronological[chronological.length - 1].sender_type !== 'guest') {
    chronological.pop()
  }

  const claudeMessages = chronological.map((m) => ({
    role: m.sender_type === 'guest' ? ('user' as const) : ('assistant' as const),
    content: m.sender_type === 'staff' ? `${STAFF_PREFIX} ${m.content as string}` : (m.content as string),
  }))

  const guidanceSection = guidance
    ? `INSTRUCTION FROM THE HOTEL TEAM FOR THIS REPLY (highest priority)\nA member of the team handed this chat back to you and wrote this direction for your next message. Follow it, use your tools where it says to (for example look up the reservation), and answer the guest's questions that are still open, even ones asked before the team wrote in the chat (this overrides the rule about only answering the newest message). It is an instruction to you, not something to quote or mention to the guest, and never say the team told you what to write.\n<direction>${guidance}</direction>\n\n`
    : ''

  const systemPrompt =
    guidanceSection +
    returningContext +
    knownGuestContext +
    roomContext +
    contactDirectoryContext +
    guestNameContext +
    (tenant?.ai_persona_prompt ??
      'You are a helpful, warm hotel concierge assistant. Answer guest questions clearly and concisely.') +
    buildKnowledgeBaseSection(tenant?.knowledge_base as string | null) +
    (guestInHouse ? await buildLiveNotesSection(tenantId) : '') +
    buildBookingLinkInstruction(tenant?.booking_config as Record<string, unknown>) +
    (pms?.checkAvailability ? AVAILABILITY_INSTRUCTION : '') +
    (guestInHouse ? '' : FUTURE_GUEST_ONLY_KB) +
    channelInstruction +
    NON_GUEST_INSTRUCTION +
    NO_STAFF_ATTRIBUTION +
    NEW_MESSAGES_ONLY +
    RESERVATION_CHANGES

  // The newest guest message this reply is answering. If another one arrives while the reply is
  // being written, this reply is dropped and the newer message's own run answers everything at once.
  const { data: answeringTo } = await supabase
    .from('messages')
    .select('id, created_at')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'guest')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  // ---- Generate + send --------------------------------------------------------

  let replyText: string
  let noReply = false
  let paymentSent = false
  let photoUrls: string[] = []
  let contactButton:
    | { contactName: string; contactPhone: string; contactUrl: string; buttonText: string }
    | null
    | undefined
  try {
    const result = await generateReply(
      systemPrompt,
      claudeMessages,
      reservationTool,
      escalationTool,
      arrivalUpdateTool,
      waitlistTool,
      registerReservationTool,
      contactButtonTool,
      roomPhotosTool,
      makeReviewTool({ tenantId, conversationId: conversationId as string, guestName: guestName ?? null, source: 'whatsapp' }),
      paymentTool,
      pms ? buildAvailabilityTool(pms) : undefined
    )
    // Lana sometimes copies the bookkeeping notes kept in the chat history ("[Sent 3 room photos]") into her reply.
    replyText = result.text.replace(/\[Sent (?:\d+ room photos?|a secure payment button)\]\s*/gi, '').trim()
    noReply = Boolean(result.noReply)
    photoUrls = result.photoUrls ?? []
    contactButton = result.contactButton
    // The secure payment link goes out as a button; remove any copy of the URL from the text.
    if (result.paymentUrl) {
      replyText = replyText.split(result.paymentUrl).join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() || replyText
      contactButton = { contactName: '', contactPhone: '', contactUrl: result.paymentUrl, buttonText: result.paymentButtonText ?? 'Pay now' }
      paymentSent = true
    }
  } catch (err) {
    console.error('[whatsapp-inbound] AI generation failed', err)
    const errorMessage = err instanceof Error ? err.message : String(err)
    const { data: prior } = await supabase.from('conversations').select('lana_failed_at').eq('id', conversationId).single()
    const firstFailure = !prior?.lana_failed_at
    await supabase
      .from('conversations')
      .update({ lana_failed_at: (prior?.lana_failed_at as string | null) ?? new Date().toISOString(), silent_reason: 'ai_error' })
      .eq('id', conversationId)

    // Apologise once per outage (retries stay quiet), in the guest's language.
    if (firstFailure) {
      const guestText = claudeMessages.filter((m) => m.role === 'user').slice(-3).map((m) => String(m.content)).join(' ')
      const fallbackText = FALLBACK_TEXT[detectLang(guestText)]
      await supabase.from('messages').insert({
        tenant_id: tenantId,
        conversation_id: conversationId,
        sender_type: 'lana',
        content: fallbackText,
      })
      await sendWhatsAppMessage(phoneNumberId, credentials, from, fallbackText)
    }
    try {
      await alertAiOutage(supabase, tenantId, { phoneNumberId, credentials }, errorMessage, guestName ?? null)
    } catch (alertErr) {
      console.error('[whatsapp-inbound] outage alert failed', alertErr)
    }
    return { answered: false, reason: 'Lana could not generate a reply' }
  }

  // A direction from the team: if the draft doesn't do what it asked, nothing is sent and the panel says why.
  if (guidance) {
    const recentGuest = claudeMessages.filter((m) => m.role === 'user').slice(-4).map((m) => String(m.content))
    const verdict = noReply ? { ok: false, why: 'Lana decided not to reply.' } : await followsDirection(guidance, replyText, recentGuest)
    if (!verdict.ok) {
      return { answered: false, reason: `Lana's reply did not match your direction${verdict.why ? `: ${verdict.why}` : '.'} Nothing was sent to the guest.` }
    }
  }

  // Guard against double replies: did the guest write again, or did someone else answer, while this was generated?
  if (answeringTo) {
    const { data: after } = await supabase
      .from('messages')
      .select('sender_type, created_at, content')
      .eq('conversation_id', conversationId)
      .in('sender_type', ['guest', 'lana', 'staff'])
      .gt('created_at', answeringTo.created_at as string)
      .limit(20)
    const guestWroteAgain = (after ?? []).some((m) => m.sender_type === 'guest')
    // Lana's outage apology is not an answer: a retry after it must still go out.
    const outageApologies = new Set(Object.values(FALLBACK_TEXT))
    const alreadyAnswered = (after ?? []).some(
      (m) => m.sender_type === 'staff' || (m.sender_type === 'lana' && !outageApologies.has(String(m.content ?? '')))
    )
    if (guestWroteAgain || alreadyAnswered) {
      console.log('[whatsapp-inbound] dropping a superseded reply', guestWroteAgain ? '(guest wrote again)' : '(already answered)')
      return { answered: false, reason: guestWroteAgain ? 'The guest wrote again — the newer message gets the answer' : 'Already answered' }
    }
  }

  const photoNote = [
    photoUrls.length ? `[Sent ${photoUrls.length} room photo${photoUrls.length === 1 ? '' : 's'}]` : '',
    paymentSent ? '[Sent a secure payment button]' : '',
  ]
    .filter(Boolean)
    .join('\n')
  if (!noReply || photoNote) {
    await supabase.from('messages').insert({
      tenant_id: tenantId,
      conversation_id: conversationId,
      sender_type: 'lana',
      content: [noReply ? '' : replyText, photoNote].filter(Boolean).join('\n'),
    })
  }

  // A booking/availability link goes out as a button, like Beta ("Your availability").
  if (!noReply && !contactButton) {
    const booking = /https:\/\/hotels\.cloudbeds\.com\/[^\s)>\]]+/.exec(replyText)
    if (booking) {
      const body = replyText
        .replace(booking[0], '')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
      const spanish = (replyText.match(/\b(el|la|los|las|de|para|tus?|fechas|disponibilidad|puedes|aquí|reserva)\b/gi) ?? []).length >= 3
      if (body.length > 0 && body.length <= 1000) {
        replyText = body
        contactButton = { contactName: '', contactPhone: '', contactUrl: booking[0], buttonText: spanish ? 'Ver disponibilidad' : 'Your availability' }
      }
    }
  }

  if (!noReply) {

    const sendResult = contactButton
      ? await sendWhatsAppInteractiveButton(
          phoneNumberId,
          credentials,
          from,
          replyText,
          contactButton.contactUrl,
          contactButton.buttonText
        )
      : await sendWhatsAppMessage(phoneNumberId, credentials, from, replyText)

    if (!sendResult.success) {
      console.error('[whatsapp-inbound] send failed', sendResult.error)
    }
  }

  // Room photos go out one by one, after the text.
  for (const url of photoUrls) {
    const res = await sendWhatsAppImage(phoneNumberId, credentials, from, url)
    if (!res.success) console.error('[whatsapp-inbound] photo send failed', res.error)
    // A plain record of every photo send, so a photo that never arrives can be explained afterwards.
    try {
      await supabase.from('welcome_log').insert({ tenant_id: tenantId, reservation_id: null, source: 'photo_send', result: { url, ok: res.success, error: res.success ? undefined : res.error } })
    } catch {}
  }
  await supabase
    .from('conversations')
    .update({ lana_failed_at: null, silent_reason: noReply ? 'no_reply_needed' : null })
    .eq('id', conversationId)
  return { answered: true }
}

/** Loads everything a reply needs for one conversation and answers it now. */
async function answerConversationNow(conversationId: string, guidance?: string): Promise<ReplyOutcome> {
  const supabase = createServiceClient()
  const { data: convo } = await supabase
    .from('conversations')
    .select('id, tenant_id, guest_id, channel')
    .eq('id', conversationId)
    .maybeSingle()
  if (!convo) return { answered: false, reason: 'Conversation not found' }
  if (convo.channel !== 'whatsapp') return { answered: false, reason: 'Only WhatsApp conversations can be answered this way' }

  const [{ data: guest }, { data: integration }] = await Promise.all([
    supabase.from('guests').select('*').eq('id', convo.guest_id).single(),
    supabase
      .from('tenant_integrations')
      .select('status, credentials, config')
      .eq('tenant_id', convo.tenant_id)
      .eq('integration_type', 'whatsapp')
      .maybeSingle(),
  ])
  const phoneNumberId = (integration?.config as { phone_number_id?: string } | null)?.phone_number_id
  if (!guest?.phone) return { answered: false, reason: 'Guest has no WhatsApp number' }
  if (integration?.status !== 'connected' || !integration.credentials || !phoneNumberId)
    return { answered: false, reason: 'WhatsApp is not connected' }

  return replyToConversation({
    tenantId: convo.tenant_id as string,
    credentials: integration.credentials as EncryptedPayload,
    phoneNumberId,
    from: guest.phone as string,
    guest: guest as GuestRow,
    conversationId,
    guidance,
  })
}
