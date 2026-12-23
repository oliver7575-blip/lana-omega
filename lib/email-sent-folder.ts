import { ImapFlow } from 'imapflow'
import { simpleParser, type AddressObject } from 'mailparser'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from './supabase/service'
import { decryptCredentials, type EncryptedPayload } from './crypto'

/**
 * Keeps the hotel's mailbox and the panel in step for sent mail:
 *  - every email Omega sends (panel, Lana, templates) is copied into the mailbox's own Sent folder;
 *  - every email in that Sent folder (also ones written in Gmail / webmail) shows in the panel's Outbox.
 */

type ImapCfg = { host: string; user: string; pass: string; smtpHost: string }

async function imapConfig(db: SupabaseClient, tenantId: string): Promise<ImapCfg | null> {
  const { data: integ } = await db.from('tenant_integrations').select('status, credentials, config').eq('tenant_id', tenantId).eq('integration_type', 'email').maybeSingle()
  if (integ?.status !== 'connected' || !integ.credentials) return null
  const config = (integ.config ?? {}) as { smtp_host?: string; smtp_user?: string; imap_host?: string }
  const host = config.imap_host?.trim() || (config.smtp_host ?? '').replace(/^smtp\./i, 'imap.')
  if (!host || !config.smtp_user) return null
  const { smtp_password } = decryptCredentials<{ smtp_password: string }>(integ.credentials as EncryptedPayload)
  return { host, user: config.smtp_user, pass: smtp_password, smtpHost: config.smtp_host ?? '' }
}

/** The mailbox's Sent folder: the one marked \Sent, else the usual names. */
export async function findSentFolder(client: ImapFlow): Promise<string | null> {
  const list = await client.list()
  const marked = list.find((m) => m.specialUse === '\\Sent')
  if (marked) return marked.path
  const named = list.find((m) => /^(inbox[./])?(sent|sent items|sent messages|sent mail|enviados|elementos enviados|correo enviado)$/i.test(m.path))
  return named?.path ?? null
}

/** Gmail and Microsoft save what is sent over their SMTP in Sent by themselves — copying it there again would double it. */
const providerSavesSent = (smtpHost: string) => /gmail|googlemail|office365|outlook|hotmail|live\.com/i.test(smtpHost)

/** Copies one sent email (its raw source) into the mailbox's Sent folder. Best effort: never blocks or fails a send. */
export async function appendToSentFolder(tenantId: string, raw: Buffer): Promise<void> {
  const db = createServiceClient()
  const cfg = await imapConfig(db, tenantId)
  if (!cfg || providerSavesSent(cfg.smtpHost)) return
  const client = new ImapFlow({ host: cfg.host, port: 993, secure: true, auth: { user: cfg.user, pass: cfg.pass }, logger: false })
  try {
    await client.connect()
    const sent = await findSentFolder(client)
    if (sent) await client.append(sent, raw, ['\\Seen'], new Date())
  } catch (err) {
    console.warn('[email] could not copy to Sent folder', err instanceof Error ? err.message : err)
  } finally {
    try { await client.logout() } catch { /* closed */ }
  }
}

const addrs = (a: AddressObject | AddressObject[] | undefined) =>
  (Array.isArray(a) ? a : a ? [a] : []).flatMap((x) => x.value).map((v) => (v.address ?? '').toLowerCase()).filter(Boolean)

/**
 * Reads new mail in the Sent folder into the panel's Outbox (outbound_emails), skipping what is already there.
 * Uses the poller's open connection. First run looks back 14 days.
 */
export async function importSentFolder(db: SupabaseClient, client: ImapFlow, tenantId: string): Promise<number> {
  const path = await findSentFolder(client)
  if (!path) return 0
  const { data: state } = await db.from('email_poll_state').select('sent_uid_validity, sent_last_uid').eq('tenant_id', tenantId).maybeSingle()
  const lock = await client.getMailboxLock(path, { readOnly: true })
  let added = 0
  try {
    const box = client.mailbox as { uidValidity?: bigint | number; uidNext?: number }
    const validity = Number(box.uidValidity ?? 0)
    const reset = !state || Number(state.sent_uid_validity ?? 0) !== validity
    let uids = (reset
      ? ((await client.search({ since: new Date(Date.now() - 14 * 86_400_000) }, { uid: true })) || [])
      : ((await client.search({ uid: `${Number(state.sent_last_uid ?? 0) + 1}:*` }, { uid: true })) || [])) as number[]
    if (!reset) uids = uids.filter((u) => u > Number(state.sent_last_uid ?? 0))
    uids.sort((a, b) => a - b)
    let last = reset ? 0 : Number(state?.sent_last_uid ?? 0)
    const started = Date.now()
    for (const uid of uids.slice(0, 100)) {
      if (Date.now() - started > 15_000) break
      const msg = await client.fetchOne(String(uid), { source: true }, { uid: true })
      last = Math.max(last, uid)
      if (!msg || !msg.source) continue
      const p = await simpleParser(msg.source)
      const messageId = p.messageId ?? `sent-${validity}-${uid}`
      const { data: have } = await db.from('outbound_emails').select('id').eq('tenant_id', tenantId).eq('message_id', messageId).maybeSingle()
      if (have) continue
      const to = addrs(p.to), cc = addrs(p.cc)
      const inReplyTo = typeof p.inReplyTo === 'string' ? p.inReplyTo : null
      const { data: orig } = inReplyTo ? await db.from('inbound_emails').select('id').eq('tenant_id', tenantId).eq('message_id', inReplyTo).maybeSingle() : { data: null }
      const byLana = String(p.headers.get('x-sent-by') ?? '').toLowerCase().includes('lana')
      const { error } = await db.from('outbound_emails').insert({
        tenant_id: tenantId, message_id: messageId, to_email: to[0] ?? '(no recipient)', cc: [...to.slice(1), ...cc].join(', ') || null,
        subject: p.subject ?? '(no subject)', body_text: (p.text ?? '').trim().slice(0, 20_000) || '(empty)',
        reply_to_email_id: orig?.id ?? null, sent_by: byLana ? 'Lana (automatic)' : 'Mailbox (sent outside the panel)',
        status: 'sent', sent_at: (p.date ?? new Date()).toISOString(),
      })
      if (!error) added++
    }
    const newest = Math.max(0, Number(box.uidNext ?? 1) - 1)
    await db.from('email_poll_state').update({ sent_uid_validity: validity, sent_last_uid: uids.length ? last : reset ? newest : Number(state?.sent_last_uid ?? 0) }).eq('tenant_id', tenantId)
  } finally {
    lock.release()
  }
  return added
}
