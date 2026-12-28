import { syncEmailEscalations } from '@/lib/email-escalation-sync'
import { NextResponse } from 'next/server'
import { posCaller } from '@/lib/pos-auth'
import { sendTenantEmail } from '@/lib/email'
import { logStaffEmail } from '@/lib/email-thread'

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
const isEmail = (v: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)

/** GET — emails sent from the panel (newest first). */
export async function GET() {
  const c = await posCaller()
  if ('error' in c) return c.error
  const [{ data, error }, { data: smtp }] = await Promise.all([
    c.db.from('outbound_emails').select('id, to_email, cc, subject, body_text, reply_to_email_id, sent_by, status, error, sent_at')
      .eq('tenant_id', c.tenantId).order('sent_at', { ascending: false }).limit(200),
    c.db.from('tenant_integrations').select('status, config').eq('tenant_id', c.tenantId).eq('integration_type', 'email').maybeSingle(),
  ])
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const cfg = (smtp?.config ?? {}) as { from_email?: string; smtp_user?: string; from_name?: string }
  return NextResponse.json({ sent: data ?? [], connected: smtp?.status === 'connected', from: cfg.from_email || cfg.smtp_user || null, fromName: cfg.from_name || null })
}

/**
 * POST { to, cc?, subject, body, replyToId? } — sends from the hotel's connected email account.
 * A reply to an inbox email is threaded (In-Reply-To) and marks that email handled, so it moves to Automatised Email inquiries.
 */
export async function POST(req: Request) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const b = (await req.json().catch(() => ({}))) as { to?: string; cc?: string; subject?: string; body?: string; replyToId?: string; signature?: boolean; from?: string }
  const to = String(b.to ?? '').trim()
  const cc = String(b.cc ?? '').split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)
  const subject = String(b.subject ?? '').trim().slice(0, 300)
  const body = String(b.body ?? '').trim()
  if (!isEmail(to)) return NextResponse.json({ error: 'Enter a valid email address in To' }, { status: 400 })
  if (cc.some((x) => !isEmail(x))) return NextResponse.json({ error: 'One of the Cc addresses is not valid' }, { status: 400 })
  if (!subject || !body) return NextResponse.json({ error: 'Write a subject and a message' }, { status: 400 })

  let reply = null as { id: string; message_id: string | null } | null
  if (b.replyToId) {
    const { data } = await c.db.from('inbound_emails').select('id, message_id').eq('tenant_id', c.tenantId).eq('id', b.replyToId).maybeSingle()
    if (data) reply = { id: data.id as string, message_id: (data.message_id as string | null) ?? null }
  }
  // The hotel's signature ({name} = the person sending), unless switched off for this email.
  let sig = ''
  if (b.signature !== false) {
    const { data: t } = await c.db.from('tenants').select('channel_settings').eq('id', c.tenantId).single()
    const s = ((t?.channel_settings ?? {}) as { email_signature?: { text?: string; enabled?: boolean } }).email_signature
    if (s?.enabled !== false && s?.text?.trim()) {
      const { data: me } = await c.db.from('staff_users').select('full_name').eq('tenant_id', c.tenantId).eq('email', c.email).maybeSingle()
      sig = s.text.trim().replace(/\{name\}/g, (me?.full_name as string | null) || c.email.split('@')[0])
    }
  }
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#222">${esc(body).replace(/\n/g, '<br>')}${sig ? `<br><br><div style="color:#555;border-top:1px solid #ddd;padding-top:8px;margin-top:8px">${esc(sig).replace(/\n/g, '<br>')}</div>` : ''}</div>`
  const textBody = sig ? `${body}\n\n--\n${sig}` : body
  const recipients = [to, ...cc].join(', ')
  const res = await sendTenantEmail(c.tenantId, recipients, subject, html, {
    text: textBody, mailbox: b.from ? String(b.from).toLowerCase() : null, ...(reply?.message_id ? { inReplyTo: reply.message_id, references: reply.message_id } : {}),
  })
  await c.db.from('outbound_emails').insert({
    tenant_id: c.tenantId, to_email: to, cc: cc.join(', ') || null, subject, body_text: textBody, reply_to_email_id: reply?.id ?? null,
    sent_by: c.email, mailbox: res.mailbox ?? null, status: res.success ? 'sent' : 'failed', error: res.success ? null : res.error ?? 'Send failed', message_id: res.messageId ?? null,
  })
  if (!res.success) return NextResponse.json({ error: res.error ?? 'Could not send the email' }, { status: 502 })
  await logStaffEmail(c.db, c.tenantId, { to, subject, text: textBody, answers: { id: reply?.id } })
  if (reply) await c.db.from('inbound_emails').update({ status: 'done', reply_text: body, reply_status: 'sent', reply_detail: `Answered by ${c.email}` }).eq('id', reply.id)
  if (reply) await syncEmailEscalations(c.db, [reply.id as string], 'done', c.email || 'staff').catch(() => {})
  return NextResponse.json({ ok: true })
}
