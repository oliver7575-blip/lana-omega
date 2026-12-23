import nodemailer from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer'
import { appendToSentFolder } from './email-sent-folder'
import { createServiceClient } from './supabase/service'
import { decryptCredentials } from './crypto'

export type EmailPurpose = 'new_reservation' | 'arrival_reminder' | 'arrival_time_reminder' | 'post_stay' | 'room_ready' | 'payment_link'

export const EMAIL_PURPOSES: Record<EmailPurpose, { label: string; help: string }> = {
  new_reservation: {
    label: 'New reservation email',
    help: 'Sent as soon as a new booking arrives from Cloudbeds.',
  },
  arrival_reminder: {
    label: 'Arrival information email',
    help: 'Sent 2 days before check-in (or right away for last-minute bookings).',
  },
  arrival_time_reminder: {
    label: 'Arrival time request email',
    help: 'Sent the day before check-in to guests who have not told us their arrival time.',
  },
  post_stay: {
    label: 'Post-stay feedback email',
    help: 'Sent the day after check-out, only when post-stay messages are on.',
  },
  payment_link: {
    label: 'Payment link email',
    help: 'Sent when staff click "Deposit link" or "Balance link" on a reservation. {{payment_link}} is the link, {{amount}} the amount, {{payment_kind}} Deposit or Balance.',
  },
  room_ready: {
    label: 'Room ready email (cleaning)',
    help: 'Sent when cleaning staff mark a room ready and the guest is told (arriving guests, and staying guests after a half or full clean). {{room}} is the room name.',
  },
}

export const EMAIL_VARIABLES = [
  'guest_first_name',
  'guest_name',
  'check_in',
  'check_out',
  'reservation_id',
  'room_type',
  'property_name',
  'room',
  'payment_kind',
  'amount',
  'payment_link',
] as const

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Fills {{variable}} placeholders. Values are HTML-escaped when html is true. */
export function renderEmailTemplate(
  template: string,
  values: Record<string, string>,
  html: boolean
): string {
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_m, key: string) => {
    const v = values[key] ?? ''
    return html ? escapeHtml(v) : v
  })
}

export function htmlToText(html: string): string {
  return html
    .replace(/\s*\n\s*/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|ul|ol)>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, '$2 ($1)')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    // No stray spaces at the start or end of a line (the source HTML's line breaks between tags left one before every paragraph).
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export async function sendTenantEmail(
  tenantId: string,
  to: string,
  subject: string,
  html: string,
  opts: { text?: string; inReplyTo?: string; references?: string } = {}
): Promise<{ success: boolean; error?: string; messageId?: string }> {
  const supabase = createServiceClient()
  const { data: integration } = await supabase
    .from('tenant_integrations')
    .select('status, credentials, config')
    .eq('tenant_id', tenantId)
    .eq('integration_type', 'email')
    .maybeSingle()

  if (integration?.status !== 'connected' || !integration.credentials) {
    return { success: false, error: 'Email (SMTP) is not connected' }
  }
  const config = (integration.config ?? {}) as {
    smtp_host?: string
    smtp_port?: string
    smtp_user?: string
    from_name?: string
  }
  if (!config.smtp_host || !config.smtp_user) {
    return { success: false, error: 'SMTP host or username missing' }
  }
  const { smtp_password } = decryptCredentials<{ smtp_password: string }>(integration.credentials)
  const port = Number(config.smtp_port) || 465

  try {
    const transporter = nodemailer.createTransport({
      host: config.smtp_host,
      port,
      secure: port === 465,
      auth: { user: config.smtp_user, pass: smtp_password },
      connectionTimeout: 15000,
    })
    const mail = {
      from: config.from_name ? `"${config.from_name}" <${config.smtp_user}>` : config.smtp_user,
      to,
      subject,
      html,
      text: opts.text ?? htmlToText(html),
      // Quoted-printable (the default for long lines) gets hard-wrapped every ~76 characters by relays such as
      // Booking.com's guest chat; base64 keeps each paragraph as one line.
      textEncoding: 'base64' as const,
      ...(opts.inReplyTo ? { inReplyTo: opts.inReplyTo } : {}),
      ...(opts.references ? { references: opts.references } : {}),
      // Lets you tell Omega's emails apart from Beta's (Gmail → Show original).
      headers: { 'X-Sent-By': 'Lana Omega' },
    }
    // Build the message once, send it, and put the very same copy in the mailbox's Sent folder.
    const composed = new MailComposer(mail).compile()
    const raw = await composed.build()
    const messageId = composed.messageId()
    const recipients = to.split(/[,;]/).map((x) => x.trim()).filter(Boolean)
    await transporter.sendMail({ envelope: { from: config.smtp_user, to: recipients }, raw })
    await Promise.race([appendToSentFolder(tenantId, raw), new Promise((r) => setTimeout(r, 8000))]).catch(() => {})
    return { success: true, messageId }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Email send failed' }
  }
}
