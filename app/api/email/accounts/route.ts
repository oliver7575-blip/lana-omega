import { NextResponse } from 'next/server'
import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { encryptCredentials } from '@/lib/crypto'
import { ownerOnly } from '@/lib/owner-only'

export const maxDuration = 30

/** Extra mailboxes Lana reads and answers from (e.g. one per Airbnb account). Owner only. */
async function tenantOf() {
  const supabase = await createClient()
  const { data: tenantId } = await supabase.rpc('current_tenant_id')
  return (tenantId as string | null) ?? null
}

export async function GET() {
  const deny = await ownerOnly()
  if (deny) return deny
  const tenantId = await tenantOf()
  if (!tenantId) return NextResponse.json({ error: 'No hotel' }, { status: 404 })
  const { data } = await createServiceClient().from('email_accounts').select('id, address, label, config, last_polled_at, last_error, created_at').eq('tenant_id', tenantId).order('created_at')
  return NextResponse.json({ accounts: data ?? [] })
}

export async function POST(request: Request) {
  const deny = await ownerOnly()
  if (deny) return deny
  const tenantId = await tenantOf()
  if (!tenantId) return NextResponse.json({ error: 'No hotel' }, { status: 404 })
  const b = (await request.json().catch(() => ({}))) as Record<string, string>
  const address = String(b.address ?? '').trim().toLowerCase()
  const password = String(b.password ?? '')
  const smtpHost = String(b.smtp_host ?? '').trim()
  const smtpPort = String(b.smtp_port ?? '').trim() || '465'
  const imapHost = String(b.imap_host ?? '').trim() || smtpHost.replace(/^smtp\./i, 'imap.')
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address) || !password || !smtpHost) {
    return NextResponse.json({ error: 'Enter the email address, its password and the SMTP host.' }, { status: 400 })
  }
  // Check both logins before saving, so a wrong password is caught now and not silently at 3 a.m.
  const imap = new ImapFlow({ host: imapHost, port: 993, secure: true, auth: { user: address, pass: password }, logger: false })
  try { await imap.connect(); await imap.logout() } catch (e) {
    return NextResponse.json({ error: `Could not read this mailbox (IMAP ${imapHost}): ${e instanceof Error ? e.message : 'login failed'}` }, { status: 400 })
  }
  try {
    const port = Number(smtpPort) || 465
    await nodemailer.createTransport({ host: smtpHost, port, secure: port === 465, auth: { user: address, pass: password }, connectionTimeout: 12000 }).verify()
  } catch (e) {
    return NextResponse.json({ error: `Could not send from this mailbox (SMTP ${smtpHost}): ${e instanceof Error ? e.message : 'login failed'}` }, { status: 400 })
  }
  const { error } = await createServiceClient().from('email_accounts').upsert({
    tenant_id: tenantId, address, label: String(b.label ?? '').trim() || null, credentials: encryptCredentials({ smtp_password: password }),
    config: { smtp_host: smtpHost, smtp_port: smtpPort, imap_host: imapHost, from_name: String(b.from_name ?? '').trim() || undefined },
    active: true, last_error: null,
    // A fresh mailbox starts from "now": only the last 3 days are read, like the main mailbox's first run.
    uid_validity: null, last_uid: 0,
  }, { onConflict: 'tenant_id,address' })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}

export async function DELETE(request: Request) {
  const deny = await ownerOnly()
  if (deny) return deny
  const tenantId = await tenantOf()
  if (!tenantId) return NextResponse.json({ error: 'No hotel' }, { status: 404 })
  const id = new URL(request.url).searchParams.get('id') ?? ''
  const { error } = await createServiceClient().from('email_accounts').delete().eq('tenant_id', tenantId).eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
