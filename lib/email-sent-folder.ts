import { logStaffEmail } from './email-thread'
import { ImapFlow } from 'imapflow'
import { simpleParser, type AddressObject } from 'mailparser'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from './supabase/service'
import { mailboxForSend, readState, writeState, type Mailbox } from './email-accounts'

/**
 * Keeps the hotel's mailbox and the panel in step for sent mail:
 *  - every email Omega sends (panel, Lana, templates) is copied into the mailbox's own Sent folder;
 *  - every email in that Sent folder (also ones written in Gmail / webmail) shows in the panel's Outbox.
 */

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
export async function appendToSentFolder(tenantId: string, raw: Buffer, mb?: Mailbox | null): Promise<void> {
  const cfg = mb ?? (await mailboxForSend(createServiceClient(), tenantId, {}))
  if (!cfg || !cfg.imapHost || providerSavesSent(cfg.smtpHost)) return
  const client = new ImapFlow({ host: cfg.imapHost, port: 993, secure: true, auth: { user: cfg.user, pass: cfg.pass }, logger: false })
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
export async function importSentFolder(db: SupabaseClient, client: ImapFlow, tenantId: string, mb: Mailbox): Promise<number> {
  const path = await findSentFolder(client)
  if (!path) return 0
  const state = await readState(db, tenantId, mb)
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
      const { data: have } = await db.from('outbound_emails').select('id, body_html').eq('tenant_id', tenantId).eq('message_id', messageId).maybeSingle()
      const html = typeof p.html === 'string' ? p.html.slice(0, 300_000) : null
      if (have) {
        // Emails saved before the panel kept the HTML: add it, so the conversation can show the email as the guest saw it.
        if (!have.body_html && html) await db.from('outbound_emails').update({ body_html: html }).eq('id', have.id)
        continue
      }
      const to = addrs(p.to), cc = addrs(p.cc)
      const inReplyTo = typeof p.inReplyTo === 'string' ? p.inReplyTo : null
      const { data: orig } = inReplyTo ? await db.from('inbound_emails').select('id').eq('tenant_id', tenantId).eq('message_id', inReplyTo).maybeSingle() : { data: null }
      const byLana = String(p.headers.get('x-sent-by') ?? '').toLowerCase().includes('lana')
      const { error } = await db.from('outbound_emails').insert({
        tenant_id: tenantId, message_id: messageId, to_email: to[0] ?? '(no recipient)', cc: [...to.slice(1), ...cc].join(', ') || null,
        subject: p.subject ?? '(no subject)', body_html: html, body_text: (p.text ?? '').trim().slice(0, 20_000) || '(empty)',
        reply_to_email_id: orig?.id ?? null, sent_by: byLana ? 'Lana (automatic)' : 'Mailbox (sent outside the panel)',
        status: 'sent', sent_at: (p.date ?? new Date()).toISOString(), mailbox: mb.id ? mb.address : null,
      })
      if (!error) added++
      // Written in the mailbox itself: show it in the guest's conversation as well (Lana's own are saved when she sends them).
      if (!error && !byLana && to[0]) await logStaffEmail(db, tenantId, { to: to[0], subject: p.subject ?? '', text: (p.text ?? '').trim(), at: (p.date ?? new Date()).toISOString(), answers: { id: orig?.id as string | undefined } })
    }
    const newest = Math.max(0, Number(box.uidNext ?? 1) - 1)
    await writeState(db, tenantId, mb, { sent_uid_validity: validity, sent_last_uid: uids.length ? last : reset ? newest : Number(state?.sent_last_uid ?? 0) })
  } finally {
    lock.release()
  }
  return added
}
