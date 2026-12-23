import { NextResponse } from 'next/server'
import { posCaller } from '@/lib/pos-auth'

/** The hotel's email signature (tenants.channel_settings.email_signature), added to emails sent from the panel. */
export async function GET() {
  const c = await posCaller()
  if ('error' in c) return c.error
  const { data } = await c.db.from('tenants').select('channel_settings').eq('id', c.tenantId).single()
  const sig = ((data?.channel_settings ?? {}) as { email_signature?: { text?: string; enabled?: boolean } }).email_signature
  return NextResponse.json({ text: sig?.text ?? '', enabled: sig?.enabled !== false })
}

export async function PUT(req: Request) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const b = (await req.json().catch(() => ({}))) as { text?: string; enabled?: boolean }
  const { data } = await c.db.from('tenants').select('channel_settings').eq('id', c.tenantId).single()
  const cs = { ...((data?.channel_settings as Record<string, unknown>) ?? {}), email_signature: { text: String(b.text ?? '').slice(0, 2000), enabled: b.enabled !== false } }
  const { error } = await c.db.from('tenants').update({ channel_settings: cs }).eq('id', c.tenantId)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
