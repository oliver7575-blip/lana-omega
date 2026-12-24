import { NextResponse } from 'next/server'
import { dbError, pmsCaller } from '@/lib/pms-staff'
import { ownerOnly } from '@/lib/owner-only'

/** Top-left of the panel: the hotel's name, its logo, or both (booking_config.panel_logo / panel_logo_mode). Owner only. */
type Mode = 'name' | 'logo' | 'both'

export async function GET() {
  const deny = await ownerOnly()
  if (deny) return deny
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const { data: t } = await c.db.from('tenants').select('booking_config').eq('id', c.tenantId).single()
  const cfg = (t?.booking_config ?? {}) as { panel_logo?: string; panel_logo_mode?: Mode }
  return NextResponse.json({ logo: cfg.panel_logo ?? null, mode: cfg.panel_logo_mode ?? 'name' })
}

export async function POST(req: Request) {
  const deny = await ownerOnly()
  if (deny) return deny
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const body = (await req.json().catch(() => ({}))) as { logo?: string | null; mode?: Mode }
  const { data: t } = await c.db.from('tenants').select('booking_config').eq('id', c.tenantId).single()
  const cfg = { ...((t?.booking_config ?? {}) as Record<string, unknown>) }
  if (body.logo === null) { delete cfg.panel_logo; cfg.panel_logo_mode = 'name' }
  else if (typeof body.logo === 'string') {
    if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(body.logo)) return NextResponse.json({ error: 'Upload a PNG or JPG image.' }, { status: 400 })
    if (body.logo.length > 600_000) return NextResponse.json({ error: 'That logo is too large — try a smaller image.' }, { status: 400 })
    cfg.panel_logo = body.logo
  }
  if (body.mode && ['name', 'logo', 'both'].includes(body.mode)) {
    if (body.mode !== 'name' && !cfg.panel_logo) return NextResponse.json({ error: 'Upload a logo first.' }, { status: 400 })
    cfg.panel_logo_mode = body.mode
  }
  const { error } = await c.db.from('tenants').update({ booking_config: cfg }).eq('id', c.tenantId)
  if (error) return dbError(error)
  return NextResponse.json({ logo: cfg.panel_logo ?? null, mode: cfg.panel_logo_mode ?? 'name' })
}
