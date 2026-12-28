import { isIgnoredSender } from './ignored-senders'
import { emailSource, guestForEmail, logEmailMessage } from './email-thread'
import { isAirbnbSender, readAirbnbChat } from './airbnb-chat'
import { ImapFlow } from 'imapflow'
import { importSentFolder } from './email-sent-folder'
import { simpleParser } from 'mailparser'
import { createServiceClient } from './supabase/service'
import { decryptCredentials, type EncryptedPayload } from './crypto'
import { handleArrivalEmail, type ArrivalInfo } from './arrival-email'
import { storeAttachments } from './email-attachments'
import { alertStaffOfComplaint } from './email-alerts'
import { loadMailboxes, readState, writeState, type Mailbox } from './email-accounts'
import { answerGeneralEmail, canReplyToAddress, REPLY_TENANT_COLUMNS, type ReplyMail, type ReplyTenant } from './email-reply'

/**
 * Reads the hotel's inbox (read-only: nothing is moved, deleted or marked as
 * read), sorts each new email with Claude, and files reviews and inquiries.
 * Automated mail (booking confirmations, cancellations, system notices,
 * newsletters) is recognised and kept out of the lists.
 */

const SORT_MODEL = 'claude-haiku-4-5-20251001'
const FIRST_RUN_DAYS = 3
const MAX_PER_RUN = 15

export type EmailCategory = 'review' | 'inquiry' | 'reservation' | 'billing' | 'job' | 'sales' | 'other' | 'automated'

interface Sorted {
  category: EmailCategory
  summary: string
  arrival?: ArrivalInfo | null
  complaint?: boolean
  /** The guest reports something broken / not working in their room, or asks for something to be brought or done there. */
  roomRequest?: boolean
  /** The guest's name as written in the message (Airbnb / Booking.com relays: the guest, not the platform). */
  guestName?: string | null
  /** A room number or name the guest gave ("room 15", "habitación 4"). */
  room?: string | null
  review?: {
    platform?: string | null
    guest_name?: string | null
    rating?: number | null
    rating_scale?: number | null
    sentiment?: 'positive' | 'neutral' | 'negative' | null
    review_text?: string | null
  } | null
}

export interface PollResult {
  tenantId: string
  fetched: number
  filed: number
  error?: string
}

/** Reads every mailbox of the hotel (the main one and the extra ones). */
/** With nobody looking at the Email page a mailbox is only read this often (the cron runs more often than that). */
const IDLE_MINUTES = 14
/** The Email page sends a heartbeat about every minute while it is open and visible. */
const PRESENT_SECONDS = 150

export async function pollInbox(tenantId: string, opts: { force?: boolean } = {}): Promise<PollResult> {
  const db = createServiceClient()
  const boxes = await loadMailboxes(db, tenantId)
  if (!boxes.length) return { tenantId, fetched: 0, filed: 0, error: 'Email not connected' }
  const total: PollResult = { tenantId, fetched: 0, filed: 0 }
  const errors: string[] = []
  const { data: seen } = await db.from('panel_presence').select('seen_at').eq('tenant_id', tenantId).maybeSingle()
  const present = !!seen && Date.now() - new Date(seen.seen_at as string).getTime() < PRESENT_SECONDS * 1000
  for (const mb of boxes) {
    if (!opts.force && !present) {
      const st = await readState(db, tenantId, mb)
      if (st?.last_polled_at && Date.now() - new Date(st.last_polled_at).getTime() < IDLE_MINUTES * 60_000) continue
    }
    const r = await pollMailbox(tenantId, mb, new Set(boxes.map((b) => b.address)))
    total.fetched += r.fetched
    total.filed += r.filed
    if (r.error) errors.push(`${mb.address}: ${r.error}`)
  }
  if (errors.length) total.error = errors.join(' | ')
  return total
}

async function pollMailbox(tenantId: string, mb: Mailbox, ownAddresses: Set<string>): Promise<PollResult> {
  const db = createServiceClient()
  if (!mb.imapHost || !mb.user) return { tenantId, fetched: 0, filed: 0, error: 'Email host or username missing' }
  const boxAddr = mb.id ? mb.address : null // null = the main mailbox
  const state = await readState(db, tenantId, mb)
  const client = new ImapFlow({ host: mb.imapHost, port: 993, secure: true, auth: { user: mb.user, pass: mb.pass }, logger: false })

  let fetched = 0
  let filed = 0
  try {
    await client.connect()
    const lock = await client.getMailboxLock('INBOX', { readOnly: true })
    try {
      const mailbox = client.mailbox as { uidValidity?: bigint | number; uidNext?: number }
      const uidValidity = Number(mailbox.uidValidity ?? 0)
      const newestUid = Math.max(0, Number(mailbox.uidNext ?? 1) - 1)
      const resetCursor = !state || Number(state.uid_validity ?? 0) !== uidValidity
      let uids: number[]
      if (resetCursor) {
        const since = new Date(Date.now() - FIRST_RUN_DAYS * 86_400_000)
        uids = ((await client.search({ since }, { uid: true })) || []) as number[]
      } else {
        uids = ((await client.search({ uid: `${Number(state.last_uid) + 1}:*` }, { uid: true })) || []) as number[]
        uids = uids.filter((u) => u > Number(state.last_uid))
      }
      uids.sort((a, b) => a - b)
      const batch = uids.slice(0, MAX_PER_RUN)
      let lastUid = resetCursor ? 0 : Number(state?.last_uid ?? 0)

      const started = Date.now()
      let tenantRow: ReplyTenant | null | undefined
      for (const uid of batch) {
        // Stay inside the function's time limit; the rest is picked up on the next run.
        if (Date.now() - started > 20_000) break
        // BODY.PEEK — reading doesn't mark the email as read.
        const msg = await client.fetchOne(String(uid), { source: true, internalDate: true }, { uid: true })
        lastUid = Math.max(lastUid, uid)
        if (!msg || !msg.source) continue
        fetched++
        const parsed = await simpleParser(msg.source)
        const messageId = parsed.messageId ?? `uid-${uidValidity}-${uid}`
        const from = parsed.from?.value?.[0]
        const fromEmail = (from?.address ?? '').toLowerCase()
        if (fromEmail && ownAddresses.has(fromEmail)) continue // our own sent mail (from any of the hotel's mailboxes)
        const subject = parsed.subject ?? '(no subject)'
        const text = (parsed.text ?? htmlToText(typeof parsed.html === 'string' ? parsed.html : '') ?? '').trim()
        const receivedAt = (parsed.date ?? (msg.internalDate instanceof Date ? msg.internalDate : new Date())).toISOString()

        const { data: dup } = await db.from('inbound_emails').select('id').eq('tenant_id', tenantId).eq('message_id', messageId).maybeSingle()
        if (dup) continue

        const replyTo = parsed.replyTo?.value?.[0]?.address ?? null
        // Blacklisted sender (Settings → Ignored senders): not stored, shown or answered.
        if (await isIgnoredSender(db, tenantId, { email: fromEmail }) || (replyTo && (await isIgnoredSender(db, tenantId, { email: replyTo })))) continue
        // A sender someone moved to Spam before: straight to Spam — not sorted, answered or shown in the inbox.
        if (fromEmail) {
          const { data: spammer } = await db.from('inbound_emails').select('id').eq('tenant_id', tenantId).eq('from_email', fromEmail).eq('folder', 'spam').limit(1).maybeSingle()
          if (spammer) {
            await db.from('inbound_emails').insert({
              tenant_id: tenantId, mailbox: boxAddr, message_id: messageId, imap_uid: uid, from_email: fromEmail, from_name: from?.name || null,
              subject, body_text: text.slice(0, 20_000), received_at: receivedAt, category: 'other', summary: null, status: 'done',
              folder: 'spam', attachments_checked: true,
            })
            continue
          }
        }
        // Plain bulk mail (newsletters, mailing lists) is filed as Automated without asking the AI.
        // Never for OTA guest relays (Booking.com / Airbnb / Expedia), which can carry list headers but are real guests.
        const sorted = isPlainBulk(fromEmail, parsed.headers)
          ? { category: 'automated' as EmailCategory, summary: subject.slice(0, 140) }
          : await sortEmail(fromEmail, from?.name ?? '', subject, text, parsed.headers)
        // No address to reply to at all (no sender, or a no-reply/mailer address with no other reply-to) —
        // there's nothing a person could do by email either, so it's handled from the start.
        const noWayToReply = !canReplyToAddress(replyTo || fromEmail)
        const { data: row } = await db
          .from('inbound_emails')
          .insert({
            tenant_id: tenantId,
            mailbox: boxAddr,
            message_id: messageId,
            imap_uid: uid,
            from_email: fromEmail || null,
            from_name: from?.name || null,
            subject,
            body_text: text.slice(0, 20_000),
            received_at: receivedAt,
            category: sorted.category,
            summary: sorted.summary,
            status: sorted.category === 'automated' || noWayToReply ? 'done' : 'new',
          })
          .select('id')
          .single()
        if (row && sorted.category !== 'automated') {
          filed++
          await storeAttachments(db, tenantId, row.id as string, parsed)
        } else if (row) {
          await db.from('inbound_emails').update({ attachments_checked: true }).eq('id', row.id)
        }
        // An Airbnb chat always goes into the guest's conversation, also when it needs no answer ("Thank you!") or was sorted as Automated.
        const airbnbChat = row && isAirbnbSender(fromEmail) ? readAirbnbChat({ subject, body: text, receivedAt }) : null
        if (airbnbChat) {
          const g = await guestForEmail(db, tenantId, { fromEmail, replyTo, fromName: from?.name, subject, body: text, receivedAt })
          if (g) await logEmailMessage(db, tenantId, g.guestId, 'guest', { address: replyTo || fromEmail, source: 'Airbnb', subject, text, at: receivedAt })
        }
        // Guest emails: save an arrival time if they gave one, and answer them when the knowledge base covers it.
        // (handleArrivalEmail/answerGeneralEmail each re-check the reply address themselves and degrade
        // gracefully — e.g. an arrival time still gets saved to Cloudbeds even with no way to email back.)
        if (row && ['inquiry', 'reservation', 'other'].includes(sorted.category)) {
          const precedence = String(parsed.headers.get('precedence') ?? '').toLowerCase()
          const autoSubmitted = String(parsed.headers.get('auto-submitted') ?? 'no').toLowerCase()
          const mail: ReplyMail = {
            id: row.id as string,
            fromEmail,
            fromName: from?.name ?? '',
            replyTo,
            messageId,
            references: Array.isArray(parsed.references) ? parsed.references.join(' ') : parsed.references ?? null,
            subject,
            bodyText: text,
            auto: autoSubmitted !== 'no' || ['bulk', 'junk', 'list'].includes(precedence),
          }
          // Show the guest's email in their thread in the panel (relayed Booking.com messages included; Airbnb chats are saved above).
          if (!airbnbChat && !mail.auto && !/^(no-?reply|automated|noreply)@/i.test(fromEmail)) {
            const g = await guestForEmail(db, tenantId, { fromEmail, replyTo, fromName: from?.name, subject, body: text })
            if (g) await logEmailMessage(db, tenantId, g.guestId, 'guest', { address: replyTo || fromEmail, source: emailSource(fromEmail), subject, text, at: receivedAt })
          }
          // A request about the room (something broken, a plunger, water…) is never an arrival-time email, and an
          // arrival time only counts when the guest actually wrote that time — the sorter has invented one before.
          const arrivalTime = !sorted.roomRequest && sorted.arrival?.time && timeWrittenIn(text, sorted.arrival.time) ? sorted.arrival : null
          if (sorted.arrival?.time && !arrivalTime) console.warn('[email-inbox] ignored an arrival time that is not in the email', sorted.arrival.time, row.id)
          let handledAsRoomRequest = false
          if (arrivalTime) {
            await handleArrivalEmail(tenantId, mail, arrivalTime)
          } else {
            tenantRow ??= (await db.from('tenants').select(REPLY_TENANT_COLUMNS).eq('id', tenantId).single<ReplyTenant>()).data
            if (tenantRow) {
              const out = await answerGeneralEmail(db, tenantId, tenantRow, mail, text, sorted.category, { guestName: sorted.guestName, room: sorted.room, roomRequest: sorted.roomRequest })
              handledAsRoomRequest = Boolean(out?.alerted && (out.staffCategory === 'maintenance' || out.staffCategory === 'cleaning'))
            }
          }
          // A maintenance / cleaning request that already went to the team (as a task or an alert) isn't sent again as a complaint.
          if (sorted.complaint && !mail.auto && !handledAsRoomRequest) {
            tenantRow ??= (await db.from('tenants').select(REPLY_TENANT_COLUMNS).eq('id', tenantId).single<ReplyTenant>()).data
            if (tenantRow) {
              const number = text.match(/confirmation number:?\s*(\d{6,})/i)?.[1] ?? null
              const { data: cur } = await db.from('inbound_emails').select('action, action_detail, reply_status').eq('id', row.id).maybeSingle()
              const note = await alertStaffOfComplaint(db, tenantId, tenantRow, mail, { guestName: from?.name, summary: sorted.summary, bookingNumber: number, replied: cur?.reply_status === 'sent' })
              await db.from('inbound_emails').update({ action: cur?.action ?? 'complaint_alerted', action_detail: [cur?.action_detail, note].filter(Boolean).join(' · ') }).eq('id', row.id)
            }
          }
        }
        if (row && sorted.category === 'review') {
          const r = sorted.review ?? {}
          await db.from('reviews').insert({
            tenant_id: tenantId,
            source: 'email',
            platform: r.platform ?? null,
            guest_name: r.guest_name ?? from?.name ?? null,
            rating: typeof r.rating === 'number' ? r.rating : null,
            rating_scale: typeof r.rating_scale === 'number' ? r.rating_scale : null,
            sentiment: r.sentiment ?? null,
            review_text: (r.review_text ?? '').slice(0, 5000) || null,
            summary: sorted.summary,
            email_id: row.id,
            received_at: receivedAt,
          })
        }
      }

      await writeState(db, tenantId, mb, {
        uid_validity: uidValidity,
        // First run with nothing recent: start from the newest email, never from the start of the inbox.
        last_uid: batch.length ? lastUid : resetCursor ? newestUid : Number(state?.last_uid ?? 0),
        last_polled_at: new Date().toISOString(),
        last_error: null,
      })
    } finally {
      lock.release()
    }
    // Mail in the Sent folder (also written in Gmail / webmail) → the panel's Outbox.
    await importSentFolder(db, client, tenantId, mb).catch((e) => console.warn('[email-inbox] Sent folder not read', e instanceof Error ? e.message : e))
    await client.logout()
    return { tenantId, fetched, filed }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    await writeState(db, tenantId, mb, { last_polled_at: new Date().toISOString(), last_error: error.slice(0, 500), last_uid: Number(state?.last_uid ?? 0), uid_validity: state?.uid_validity ?? null })
    try { await client.logout() } catch { /* already closed */ }
    return { tenantId, fetched, filed, error }
  }
}

/**
 * Whether the guest's text really contains the arrival time the sorter read (e.g. "14:00" ← "2 pm", "14h", "a las 2").
 * Stops a made-up time from being written to the reservation.
 */
export function timeWrittenIn(text: string, time: string): boolean {
  const [h, m] = time.split(':').map(Number)
  if (!Number.isFinite(h)) return false
  const h12 = h % 12 === 0 ? 12 : h % 12
  const hours = [...new Set([h, h12])].join('|')
  const mm = String(m).padStart(2, '0')
  const t = text.toLowerCase()
  const patterns = [
    new RegExp(`\\b0?(${hours})[:.h]${mm}\\b`), // 14:00, 2.00, 14h00
    new RegExp(`\\b0?(${hours})(?:[:.]\\d{2})?\\s*(?:am|pm|a\\.\\s?m\\.?|p\\.\\s?m\\.?|h\\b|hrs?\\b|horas?\\b|uhr\\b)`), // 2 pm, 14 h, 14 hrs
    new RegExp(`\\b(?:a las|at|around|about|by|sobre las|tipo|cerca de las|kl\\.?|om)\\s*0?(${hours})\\b`), // a las 2, at 14, kl 14
    /\b(noon|mediod[ií]a|midnight|medianoche)\b/,
  ]
  // Hours written as words ("eight pm", "a las ocho", "kl åtta").
  const words: Record<number, string[]> = {
    1: ['one', 'una', 'ett'], 2: ['two', 'dos', 'två'], 3: ['three', 'tres', 'tre'], 4: ['four', 'cuatro', 'fyra'],
    5: ['five', 'cinco', 'fem'], 6: ['six', 'seis', 'sex'], 7: ['seven', 'siete', 'sju'], 8: ['eight', 'ocho', 'åtta'],
    9: ['nine', 'nueve', 'nio'], 10: ['ten', 'diez', 'tio'], 11: ['eleven', 'once', 'elva'], 12: ['twelve', 'doce', 'tolv'],
  }
  if ((words[h12] ?? []).some((w) => new RegExp(`(?:^|[^a-zåäö])${w}(?:[^a-zåäö]|$)`).test(t))) return true
  return patterns.some((re) => re.test(t))
}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
}

const SORT_PROMPT = `You sort incoming emails for a small boutique hotel. Reply with ONLY a JSON object, no other text:
{"category": "...", "summary": "...", "complaint": true or false, "room_request": true or false, "guest_name": "..." or null, "room": "..." or null, "review": {...} or null, "arrival": {...} or null}

room_request — true when a guest reports something broken or not working at the hotel (toilet, shower, hot water, AC, Wi-Fi, lights, keys, locks, a window…) or asks for something to be brought to or done in their room (a plunger, towels, drinking water, cleaning…). Such an email is never about an arrival time. When true, category is "reservation".
guest_name — the guest's name as written in the message (in Booking.com / Airbnb relays it is the guest shown in the message, never "Airbnb" or "Booking.com"), else null.
room — a room number or name the guest wrote ("room 15", "habitación 4", "#7"), else null. Never guess one.

complaint — true ONLY when a guest (or someone writing about a stay) complains, reports a problem or expresses dissatisfaction that the hotel should act on: a dirty or broken room, noise, a bad experience, rude service, a wrong charge they dispute, something that was promised and not delivered. False for neutral questions, thanks, ordinary requests, and for automated mail. A negative review notification from a platform is "review", not a complaint. When true, "summary" must say in one short English sentence what the problem is.

category — exactly one of:
- "review": a guest review or feedback about a stay, written directly by a guest OR a notification from Booking.com, Airbnb, Google, TripAdvisor, Expedia etc. that a guest left a review / rating.
- "inquiry": a person asking a question (availability, prices, services, directions, groups, events) who is not yet clearly a booked guest.
- "reservation": a PERSON writing about an existing booking (change dates, special request, arrival details, cancellation request written by the guest).
- "billing": invoices, payments, refunds, tax/factura requests, bank or payout questions written by a person or a supplier.
- "job": job applications, CVs, volunteering, artist residency requests.
- "sales": suppliers, marketing agencies, partnership or advertising offers, influencer collaborations.
- "other": anything written by a person that fits none of the above.
- "automated": machine-sent mail that needs no attention: booking confirmations, new/modified/cancelled reservation notices from Cloudbeds/Booking.com/Airbnb/Expedia/channel managers, payment receipts, system alerts, newsletters, promotions, password resets, delivery notices, social media notifications.
A review notification from an OTA is "review", not "automated".

summary — one short sentence in English saying what the email is about and what (if anything) the hotel should do.

arrival — only when the guest's own words say or ask WHEN they will arrive / check in, with a clock time they actually wrote, else null. Never fill in a check-in time, a default time or a time from the platform's boilerplate:
{"confirmation_number": the booking or confirmation number shown in the email (e.g. "Confirmation number: 5503861769", an Airbnb code) or null, "time": "HH:MM" in 24-hour format, "kind": "stated" or "request", "check_in_date": "YYYY-MM-DD" if the email shows the check-in date, else null, "guest_name": the guest's name as written in the email or null, "guest_message": the guest's own message, copied as written (without the booking.com / airbnb boilerplate), max 600 characters}
- kind "stated": the guest says when they will arrive ("we'll arrive around 5 pm", "llegamos a las 8").
- kind "request": the guest asks whether they may check in at a time ("can we check in at 12:00?", "early check-in at 12:00-13:00"). For a time range use the START of the range.
- "5 pm" = "17:00". If the time is vague ("in the afternoon", "late at night") or there is no time, set arrival to null.
Arrival times often appear inside Booking.com / Airbnb relayed guest messages — read the guest's own words.

review — only when category is "review", else null:
{"platform": "booking"|"airbnb"|"google"|"tripadvisor"|"expedia"|"direct"|other lowercase name, "guest_name": string or null, "rating": number or null, "rating_scale": the maximum of that rating (e.g. 10 for Booking, 5 for Airbnb/Google) or null, "sentiment": "positive"|"neutral"|"negative", "review_text": the guest's own words, as written, or null if the email only links to the review}`

function isPlainBulk(fromEmail: string, headers: Map<string, unknown>): boolean {
  if (/(booking\.com|airbnb\.|expedia|vrbo|hotels\.com|agoda)/i.test(fromEmail)) return false
  if (headers.has('in-reply-to')) return false // a reply in a conversation is never bulk
  const precedence = String(headers.get('precedence') ?? '').toLowerCase()
  return headers.has('list-unsubscribe') && (['bulk', 'list', 'junk'].includes(precedence) || headers.has('list-id') || /^(no-?reply|newsletter|news|marketing|info|hello|mailer)/i.test(fromEmail))
}

async function sortEmail(fromEmail: string, fromName: string, subject: string, text: string, headers: Map<string, unknown>): Promise<Sorted> {
  const autoHints = ['list-unsubscribe', 'auto-submitted', 'precedence'].filter((h) => headers.has(h)).join(', ')
  const content = `From: ${fromName} <${fromEmail}>\nSubject: ${subject}${autoHints ? `\nHeaders present: ${autoHints}` : ''}\n\n${text.slice(0, 6000)}`
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: SORT_MODEL, max_tokens: 900, system: SORT_PROMPT, messages: [{ role: 'user', content }] }),
    })
    const data = (await res.json()) as { content?: { type: string; text?: string }[]; error?: { message?: string } }
    if (!res.ok) throw new Error(data.error?.message ?? `HTTP ${res.status}`)
    const raw = (data.content ?? []).map((b) => b.text ?? '').join('').replace(/```json|```/g, '').trim()
    const json = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as Sorted & { room_request?: boolean; guest_name?: string | null; room?: string | null }
    const valid: EmailCategory[] = ['review', 'inquiry', 'reservation', 'billing', 'job', 'sales', 'other', 'automated']
    return {
      category: valid.includes(json.category) ? json.category : 'other',
      summary: String(json.summary ?? '').slice(0, 400),
      review: json.category === 'review' ? json.review ?? null : null,
      complaint: json.complaint === true && !['automated', 'review', 'job', 'sales'].includes(json.category),
      arrival: json.category !== 'automated' && json.category !== 'review' ? json.arrival ?? null : null,
      roomRequest: json.room_request === true && !['automated', 'review', 'job', 'sales'].includes(json.category),
      guestName: typeof json.guest_name === 'string' && json.guest_name.trim() && !/^(airbnb|booking\.?com)$/i.test(json.guest_name.trim()) ? json.guest_name.trim().slice(0, 80) : null,
      room: typeof json.room === 'string' && json.room.trim() ? json.room.trim().slice(0, 30) : null,
    }
  } catch (err) {
    console.error('[email-inbox] sorting failed', err)
    // If sorting fails, keep the email visible rather than hiding it.
    return { category: 'other', summary: 'Could not sort this email automatically.' }
  }
}


/** Emails that arrived before attachments were saved: fetch them again and store what they carried (a few per run). */
export async function backfillAttachments(tenantId: string, max = 4): Promise<number> {
  const db = createServiceClient()
  const { data: rows } = await db
    .from('inbound_emails')
    .select('id, imap_uid, message_id')
    .eq('tenant_id', tenantId)
    .eq('attachments_checked', false)
    .is('mailbox', null) // UIDs are only meaningful in the main mailbox
    .not('imap_uid', 'is', null)
    .order('received_at', { ascending: false })
    .limit(max)
  if (!rows?.length) return 0
  const { data: integ } = await db.from('tenant_integrations').select('status, credentials, config').eq('tenant_id', tenantId).eq('integration_type', 'email').maybeSingle()
  if (integ?.status !== 'connected' || !integ.credentials) return 0
  const config = (integ.config ?? {}) as { smtp_host?: string; smtp_user?: string; imap_host?: string }
  const host = config.imap_host?.trim() || (config.smtp_host ?? '').replace(/^smtp\./i, 'imap.')
  if (!host || !config.smtp_user) return 0
  const { smtp_password } = decryptCredentials<{ smtp_password: string }>(integ.credentials as EncryptedPayload)
  const { data: state } = await db.from('email_poll_state').select('uid_validity').eq('tenant_id', tenantId).maybeSingle()
  const client = new ImapFlow({ host, port: 993, secure: true, auth: { user: config.smtp_user, pass: smtp_password }, logger: false })
  let done = 0
  try {
    await client.connect()
    const lock = await client.getMailboxLock('INBOX', { readOnly: true })
    try {
      const sameBox = Number((client.mailbox as { uidValidity?: bigint | number }).uidValidity ?? 0) === Number(state?.uid_validity ?? -1)
      for (const r of rows) {
        if (!sameBox) { await db.from('inbound_emails').update({ attachments_checked: true }).eq('id', r.id); continue }
        const msg = await client.fetchOne(String(r.imap_uid), { source: true }, { uid: true })
        if (!msg || !msg.source) { await db.from('inbound_emails').update({ attachments_checked: true }).eq('id', r.id); continue }
        const parsed = await simpleParser(msg.source)
        if (parsed.messageId && r.message_id && parsed.messageId !== r.message_id) { await db.from('inbound_emails').update({ attachments_checked: true }).eq('id', r.id); continue }
        await storeAttachments(db, tenantId, r.id as string, parsed)
        done++
      }
    } finally {
      lock.release()
    }
    await client.logout()
  } catch (err) {
    console.error('[email-inbox] attachment backfill failed', err)
    try { await client.logout() } catch { /* already closed */ }
  }
  return done
}
