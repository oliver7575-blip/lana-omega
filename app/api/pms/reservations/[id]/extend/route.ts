import { NextResponse, after } from 'next/server'
import { addDaysIso, pushAriSafe } from '@/lib/pms-channex'
import { syncOtaPayment } from '@/lib/pms-ota-payment'
import { dbError, forbidReadOnly, pmsCaller } from '@/lib/pms-staff'

/**
 * Extend a stay (reservation page → Extend).
 * GET ?until=YYYY-MM-DD → the extra nights with a suggested price each (rate plan price, incl. taxes), and how far
 *   the stay can go in the same room (maxUntil). POST { until, gross: number[] } → adds the nights at those prices.
 */
type Ctx = { params: Promise<{ id: string }> }
const DAY = 86400000
const iso = (t: number) => new Date(t).toISOString().slice(0, 10)
const r2 = (n: number) => Math.round(n * 100) / 100
const HORIZON = 60

async function context(c: Exclude<Awaited<ReturnType<typeof pmsCaller>>, NextResponse>, id: string) {
  const { data: res } = await c.db.from('pms_reservations')
    .select('id, status, source, check_in, check_out, rate_plan_id, pms_reservation_rooms(id, room_type_id, room_id, pms_rooms(name), pms_room_types(name))')
    .eq('tenant_id', c.tenantId).eq('id', id).maybeSingle()
  if (!res) return null
  const rr = (res.pms_reservation_rooms as unknown as { id: string; room_type_id: string; room_id: string | null; pms_rooms: { name: string } | null; pms_room_types: { name: string } | null }[])[0]
  const { data: tenant } = await c.db.from('tenants').select('booking_config').eq('id', c.tenantId).single()
  const cfg = (tenant?.booking_config ?? {}) as Record<string, unknown>
  const iva = Number(cfg.tax_iva_pct ?? 16)
  const ishBy = ((cfg.channel_tax as Record<string, { ish_by?: string }> | undefined)?.[res.source as string]?.ish_by) ?? (res.source === 'airbnb' ? 'channel' : 'hotel')
  const ish = ishBy === 'channel' ? 0 : Number(cfg.tax_ish_pct ?? 3)
  // Same as the bill's tax trigger: walk-ins without taxes.
  const factor = res.source === 'walk_in' ? 0 : (iva + ish) / 100
  return { res, rr, factor }
}

export async function GET(req: Request, ctx: Ctx) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const { id } = await ctx.params
  const x = await context(c, id)
  if (!x) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { res, rr, factor } = x
  if (!['confirmed', 'checked_in'].includes(res.status as string)) return NextResponse.json({ error: 'Only upcoming or current stays can be extended' }, { status: 400 })
  if (!rr) return NextResponse.json({ error: 'No room on this reservation' }, { status: 400 })
  const from = res.check_out as string
  const horizonEnd = iso(Date.parse(from + 'T00:00:00Z') + HORIZON * DAY)

  const [rooms, used, taken, rates, ownRates, plan] = await Promise.all([
    c.db.from('pms_rooms').select('id').eq('tenant_id', c.tenantId).eq('room_type_id', rr.room_type_id).eq('active', true),
    c.db.from('pms_room_nights').select('night').eq('tenant_id', c.tenantId).eq('room_type_id', rr.room_type_id).gte('night', from).lt('night', horizonEnd),
    rr.room_id ? c.db.from('pms_room_assignments').select('night').eq('tenant_id', c.tenantId).eq('room_id', rr.room_id).gte('night', from).lt('night', horizonEnd) : Promise.resolve({ data: [] as { night: string }[] }),
    c.db.from('pms_rates').select('night, price').eq('tenant_id', c.tenantId).eq('room_type_id', rr.room_type_id).gte('night', from).lt('night', horizonEnd),
    res.rate_plan_id ? c.db.from('pms_plan_rates').select('night, price').eq('tenant_id', c.tenantId).eq('room_type_id', rr.room_type_id).eq('rate_plan_id', res.rate_plan_id).gte('night', from).lt('night', horizonEnd) : Promise.resolve({ data: [] as { night: string; price: number | null }[] }),
    res.rate_plan_id ? c.db.from('pms_rate_plans').select('name, discount_pct').eq('id', res.rate_plan_id).maybeSingle() : Promise.resolve({ data: null }),
  ])
  const units = (rooms.data ?? []).length
  const usedOn = new Map<string, number>()
  for (const u of used.data ?? []) usedOn.set(u.night as string, (usedOn.get(u.night as string) ?? 0) + 1)
  const takenOn = new Set((taken.data ?? []).map((t) => t.night as string))
  // How far it can go: up to the first night the room (or, unassigned, the room type) is full.
  let maxUntil = from
  let stop: string | null = null
  for (let t = Date.parse(from + 'T00:00:00Z'); t < Date.parse(horizonEnd + 'T00:00:00Z'); t += DAY) {
    const n = iso(t)
    if ((usedOn.get(n) ?? 0) >= units) { stop = `No ${rr.pms_room_types?.name ?? 'room'} free on ${n}`; break }
    if (takenOn.has(n)) { stop = `${rr.pms_rooms?.name ?? 'The room'} is booked from ${n}`; break }
    maxUntil = iso(t + DAY)
  }

  const u = new URL(req.url).searchParams.get('until')
  const until = u && /^\d{4}-\d{2}-\d{2}$/.test(u) && u > from ? (u > maxUntil ? maxUntil : u) : (maxUntil > from ? iso(Date.parse(from + 'T00:00:00Z') + DAY) : from)
  const base = new Map((rates.data ?? []).map((r) => [r.night as string, r.price as number | null]))
  const own = new Map((ownRates.data ?? []).map((r) => [r.night as string, r.price as number | null]))
  const disc = Number((plan.data as { discount_pct?: number } | null)?.discount_pct ?? 0)
  const nights: { night: string; net: number | null; gross: number | null }[] = []
  for (let t = Date.parse(from + 'T00:00:00Z'); t < Date.parse(until + 'T00:00:00Z'); t += DAY) {
    const n = iso(t)
    const o = own.get(n), b = base.get(n)
    const net = o != null ? Number(o) : b != null ? r2(Number(b) * (1 - disc / 100)) : null
    nights.push({ night: n, net, gross: net == null ? null : r2(net * (1 + factor)) })
  }
  return NextResponse.json({
    from, until, maxUntil, stop, factor, nights,
    room: rr.pms_rooms?.name ?? null, roomType: rr.pms_room_types?.name ?? null,
    plan: (plan.data as { name?: string } | null)?.name ?? null,
  })
}

export async function POST(req: Request, ctx: Ctx) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const { id } = await ctx.params
  const b = (await req.json().catch(() => ({}))) as { until?: string; gross?: unknown[] }
  const x = await context(c, id)
  if (!x) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const until = String(b.until ?? '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) return NextResponse.json({ error: 'Pick the new check-out date' }, { status: 400 })
  const gross = (Array.isArray(b.gross) ? b.gross : []).map(Number)
  if (gross.some((g) => !Number.isFinite(g) || g < 0)) return NextResponse.json({ error: 'Every night needs a price' }, { status: 400 })
  // The bill adds the taxes to each night, so send the price before tax.
  const nets = gross.map((g) => r2(g / (1 + x.factor)))
  const { data, error } = await c.db.rpc('pms_extend_reservation', { p_tenant: c.tenantId, p_res: id, p_check_out: until, p_nets: nets, p_by: c.who })
  if (error) return dbError(error)
  await syncOtaPayment(c.db, c.tenantId, id, c.who)
  const from = x.res.check_out as string
  after(() => pushAriSafe(c.tenantId, from, addDaysIso(until, -1), 'availability', x.rr ? [x.rr.room_type_id] : undefined))
  return NextResponse.json({ ok: true, ...(data as object) })
}
