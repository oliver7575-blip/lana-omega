import { NextResponse } from 'next/server'
import { dbError, forbidReadOnly, pmsCaller } from '@/lib/pms-staff'

/** Logo printed on PDF reports (tenants.booking_config.report_logo, a small PNG/JPEG data URL). */
export async function GET() {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const { data: t } = await c.db.from('tenants').select('name, booking_config').eq('id', c.tenantId).single()
  const cfg = (t?.booking_config ?? {}) as { report_logo?: string; invoice_issuer?: { name?: string; address?: string } }
  return NextResponse.json({ logo: cfg.report_logo ?? null, name: cfg.invoice_issuer?.name || (t?.name as string) || '', address: cfg.invoice_issuer?.address ?? '' })
}

async function save(c: Exclude<Awaited<ReturnType<typeof pmsCaller>>, NextResponse>, logo: string | null) {
  const { data: t } = await c.db.from('tenants').select('booking_config').eq('id', c.tenantId).single()
  const cfg = { ...((t?.booking_config ?? {}) as Record<string, unknown>) }
  if (logo) cfg.report_logo = logo
  else delete cfg.report_logo
  const { error } = await c.db.from('tenants').update({ booking_config: cfg }).eq('id', c.tenantId)
  return error ? dbError(error) : NextResponse.json({ logo })
}

export async function POST(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const { logo } = (await req.json().catch(() => ({}))) as { logo?: string }
  if (typeof logo !== 'string' || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(logo)) return NextResponse.json({ error: 'Upload a PNG or JPG image.' }, { status: 400 })
  if (logo.length > 400_000) return NextResponse.json({ error: 'That logo is too large — try a smaller image.' }, { status: 400 })
  return save(c, logo)
}

export async function DELETE() {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  return save(c, null)
}
