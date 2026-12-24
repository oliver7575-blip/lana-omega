import type { SupabaseClient } from '@supabase/supabase-js'
import { decryptCredentials, type EncryptedPayload } from './crypto'

/**
 * A hotel can have several mailboxes Lana reads and answers from (e.g. one per Airbnb account in Lodgify).
 * The first one is the Email integration (id null, the "main" mailbox); the others are rows of email_accounts.
 * An email stores which mailbox it came into (inbound_emails.mailbox = address; null = main), and replies go out from it.
 */
export interface Mailbox {
  id: string | null
  address: string
  label: string
  imapHost: string
  smtpHost: string
  smtpPort: number
  user: string
  pass: string
  fromName?: string
}

export interface MailboxState {
  uid_validity: number | null
  last_uid: number | null
  sent_uid_validity: number | null
  sent_last_uid: number | null
  last_polled_at: string | null
}

const imapFor = (c: { smtp_host?: string; imap_host?: string }) => c.imap_host?.trim() || (c.smtp_host ?? '').replace(/^smtp\./i, 'imap.')

export async function loadMailboxes(db: SupabaseClient, tenantId: string): Promise<Mailbox[]> {
  const out: Mailbox[] = []
  const { data: integ } = await db.from('tenant_integrations').select('status, credentials, config').eq('tenant_id', tenantId).eq('integration_type', 'email').maybeSingle()
  if (integ?.status === 'connected' && integ.credentials) {
    const c = (integ.config ?? {}) as { smtp_host?: string; smtp_port?: string; smtp_user?: string; imap_host?: string; from_name?: string }
    try {
      const { smtp_password } = decryptCredentials<{ smtp_password: string }>(integ.credentials as EncryptedPayload)
      if (c.smtp_user && (imapFor(c) || c.smtp_host)) {
        out.push({ id: null, address: c.smtp_user.toLowerCase(), label: 'Main mailbox', imapHost: imapFor(c), smtpHost: c.smtp_host ?? '', smtpPort: Number(c.smtp_port) || 465, user: c.smtp_user, pass: smtp_password, fromName: c.from_name })
      }
    } catch (e) { console.error('[email-accounts] main mailbox credentials unreadable', e) }
  }
  const { data: rows } = await db.from('email_accounts').select('id, address, label, credentials, config').eq('tenant_id', tenantId).eq('active', true).order('created_at')
  for (const r of rows ?? []) {
    const c = (r.config ?? {}) as { smtp_host?: string; smtp_port?: string; imap_host?: string; from_name?: string }
    try {
      const { smtp_password } = decryptCredentials<{ smtp_password: string }>(r.credentials as EncryptedPayload)
      out.push({ id: r.id as string, address: String(r.address).toLowerCase(), label: (r.label as string) || String(r.address), imapHost: imapFor(c), smtpHost: c.smtp_host ?? '', smtpPort: Number(c.smtp_port) || 465, user: String(r.address), pass: smtp_password, fromName: c.from_name })
    } catch (e) { console.error('[email-accounts] credentials unreadable for', r.address, e) }
  }
  return out
}

/** The mailbox an email came into / should be answered from; the main one when unknown. */
export async function mailboxForSend(db: SupabaseClient, tenantId: string, opts: { mailbox?: string | null; inReplyTo?: string | null }): Promise<Mailbox | null> {
  const all = await loadMailboxes(db, tenantId)
  let address = opts.mailbox?.toLowerCase() ?? null
  if (!address && opts.inReplyTo) {
    const { data } = await db.from('inbound_emails').select('mailbox').eq('tenant_id', tenantId).eq('message_id', opts.inReplyTo).maybeSingle()
    address = (data?.mailbox as string | null)?.toLowerCase() ?? null
  }
  return (address ? all.find((m) => m.address === address) : null) ?? all.find((m) => m.id === null) ?? all[0] ?? null
}

export async function readState(db: SupabaseClient, tenantId: string, mb: Mailbox): Promise<MailboxState | null> {
  const cols = 'uid_validity, last_uid, sent_uid_validity, sent_last_uid, last_polled_at'
  const q = mb.id ? db.from('email_accounts').select(cols).eq('id', mb.id) : db.from('email_poll_state').select(cols).eq('tenant_id', tenantId)
  const { data } = await q.maybeSingle()
  return (data as MailboxState | null) ?? null
}

/** Saves poll progress. The main mailbox keeps its row in email_poll_state; the others use their own row. */
export async function writeState(db: SupabaseClient, tenantId: string, mb: Mailbox, patch: Record<string, unknown>): Promise<void> {
  if (mb.id) await db.from('email_accounts').update(patch).eq('id', mb.id)
  else await db.from('email_poll_state').upsert({ tenant_id: tenantId, ...patch })
}
