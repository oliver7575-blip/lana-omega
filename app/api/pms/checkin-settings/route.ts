import { NextResponse } from 'next/server'
import { pmsCaller } from '@/lib/pms-staff'
import { rulesFrom } from '@/lib/pms-checkin'

/** House rules the guest accepts on the online check-in page (booking_config.checkin_rules, English + Spanish). */
export async function GET() {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const { data } = await c.db.from('tenants').select('booking_config').eq('id', c.tenantId).single()
  return NextResponse.json({ rules: rulesFrom(data?.booking_config as Record<string, unknown> | null) })
}

export async function PATCH(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  if (c.readOnly) return NextResponse.json({ error: 'Read-only access' }, { status: 403 })
  const b = (await req.json().catch(() => ({}))) as { en?: string; es?: string }
  const { data } = await c.db.from('tenants').select('booking_config').eq('id', c.tenantId).single()
  const cfg = { ...((data?.booking_config as Record<string, unknown>) ?? {}), checkin_rules: { en: String(b.en ?? '').slice(0, 4000), es: String(b.es ?? '').slice(0, 4000) } }
  const { error } = await c.db.from('tenants').update({ booking_config: cfg }).eq('id', c.tenantId)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ rules: rulesFrom(cfg) })
}
