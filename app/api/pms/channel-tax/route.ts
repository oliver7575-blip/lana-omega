import { NextResponse } from 'next/server'
import { dbError, forbidReadOnly, pmsCaller } from '@/lib/pms-staff'
import { TAX_CHANNELS, channelTax, type ChannelTax } from '@/lib/pms-channel-tax'

/** Tax handling per booking channel (booking_config.channel_tax). */
export async function GET() {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const { data: t } = await c.db.from('tenants').select('booking_config').eq('id', c.tenantId).single()
  const cfg = (t?.booking_config ?? {}) as Record<string, unknown>
  return NextResponse.json({
    channels: Object.fromEntries(TAX_CHANNELS.map((s) => [s, channelTax(cfg, s)])),
    iva: Number(cfg.tax_iva_pct ?? 16), ish: Number(cfg.tax_ish_pct ?? 3),
  })
}

/** { booking_com: { amounts, ish_by }, airbnb: {…}, … } — only for bookings that arrive from now on. */
export async function PATCH(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const body = (await req.json().catch(() => ({}))) as Record<string, Partial<ChannelTax>>
  const { data: t } = await c.db.from('tenants').select('booking_config').eq('id', c.tenantId).single()
  const cfg = (t?.booking_config ?? {}) as Record<string, unknown>
  const next: Record<string, ChannelTax> = {}
  for (const s of TAX_CHANNELS) {
    const cur = channelTax(cfg, s), v = body[s] ?? {}
    next[s] = {
      amounts: v.amounts === 'net' || v.amounts === 'gross' || v.amounts === 'auto' ? v.amounts : cur.amounts,
      ish_by: v.ish_by === 'channel' || v.ish_by === 'hotel' ? v.ish_by : cur.ish_by,
    }
  }
  const { error } = await c.db.from('tenants').update({ booking_config: { ...cfg, channel_tax: next } }).eq('id', c.tenantId)
  if (error) return dbError(error)
  return NextResponse.json({ channels: next })
}
