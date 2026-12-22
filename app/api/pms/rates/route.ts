import { NextResponse, after } from 'next/server'
import { flushAri, pushAri, pushAriSafe } from '@/lib/pms-channex'
import { dbError, forbidReadOnly, pmsCaller } from '@/lib/pms-staff'

const DAY = 86400000
const iso = (d: Date) => d.toISOString().slice(0, 10)

/** Nightly prices/restrictions plus units sold, for ?from=YYYY-MM-DD&days=N (max 92). */
export async function GET(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const url = new URL(req.url)
  const from = url.searchParams.get('from') || iso(new Date())
  const days = Math.min(92, Math.max(1, Number(url.searchParams.get('days') || 31)))
  const to = iso(new Date(new Date(from + 'T00:00:00Z').getTime() + (days - 1) * DAY))

  const [rates, sold, planRates] = await Promise.all([
    c.db.from('pms_rates').select('room_type_id, night, price, min_stay, max_stay, rooms_to_sell, closed, closed_to_arrival, closed_to_departure')
      .eq('tenant_id', c.tenantId).gte('night', from).lte('night', to),
    c.db.from('pms_room_nights').select('room_type_id, night').eq('tenant_id', c.tenantId).gte('night', from).lte('night', to),
    c.db.from('pms_plan_rates').select('rate_plan_id, room_type_id, night, price, min_stay, max_stay, closed, closed_to_arrival, closed_to_departure')
      .eq('tenant_id', c.tenantId).gte('night', from).lte('night', to),
  ])
  const { count: held } = await c.db.from('channex_ari_queue').select('id', { count: 'exact', head: true }).eq('tenant_id', c.tenantId)
  if (rates.error || sold.error || planRates.error) return dbError(rates.error || sold.error || planRates.error, 500)
  const soldCount: Record<string, number> = {}
  for (const s of sold.data ?? []) soldCount[`${s.room_type_id}|${s.night}`] = (soldCount[`${s.room_type_id}|${s.night}`] ?? 0) + 1
  return NextResponse.json({ from, to, days, rates: rates.data, plan_rates: planRates.data, sold: soldCount, held: held ?? 0 })
}

/**
 * Bulk update: { room_type_ids: [], from, to, weekdays?: [0-6], price?, min_stay?, closed?,
 * closed_to_arrival?, closed_to_departure? }. Only the given fields change.
 */
export async function POST(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const b = (await req.json().catch(() => ({}))) as {
    room_type_ids?: string[]; from?: string; to?: string; weekdays?: number[]
    price?: number | null; min_stay?: number | null; max_stay?: number | null; closed?: boolean | null; closed_to_arrival?: boolean | null; closed_to_departure?: boolean | null
    /** Set to change one rate plan's own values (null in a field = follow the room type again). */
    rate_plan_id?: string
    /** Rooms of the type to sell that night (a cap under the real free rooms); null = all free rooms. */
    rooms_to_sell?: number | null
    /** Save but don't send to Channex yet. */
    hold?: boolean
    /** { action: 'send' } sends every held change in one call per kind. */
    action?: 'send' | 'full'
  }
  // Full sync: every price, restriction and availability for the next 500 days, in one call per kind.
  if (b.action === 'full') {
    try {
      await c.db.from('channex_ari_queue').delete().eq('tenant_id', c.tenantId) // the full sync covers anything waiting
      const detail = await pushAri(c.tenantId)
      if (detail === 'Channex not set up') return NextResponse.json({ error: 'Channex is not set up for this hotel yet (Integrations → Channels)' }, { status: 400 })
      return NextResponse.json({ ok: true, sent: [detail] })
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 502 })
    }
  }
  if (b.action === 'send') {
    try {
      const sent = await flushAri(c.tenantId)
      return NextResponse.json({ ok: true, sent })
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 502 })
    }
  }
  if (!b.room_type_ids?.length || !b.from || !b.to || b.to < b.from) {
    return NextResponse.json({ error: 'Pick room types and a date range' }, { status: 400 })
  }
  const start = new Date(b.from + 'T00:00:00Z').getTime()
  const end = new Date(b.to + 'T00:00:00Z').getTime()
  if ((end - start) / DAY > 731) return NextResponse.json({ error: 'At most 2 years at a time' }, { status: 400 })
  if (b.price != null && (!(Number(b.price) >= 0) || Number(b.price) > 10_000_000)) {
    return NextResponse.json({ error: 'Invalid price' }, { status: 400 })
  }

  const { data: types } = await c.db.from('pms_room_types').select('id').eq('tenant_id', c.tenantId).in('id', b.room_type_ids)
  const typeIds = (types ?? []).map((t) => t.id as string)
  if (typeIds.length === 0) return NextResponse.json({ error: 'Unknown room types' }, { status: 400 })

  const nights: string[] = []
  for (let t = start; t <= end; t += DAY) {
    const d = new Date(t)
    if (!b.weekdays?.length || b.weekdays.includes(d.getUTCDay())) nights.push(iso(d))
  }

  if ('rooms_to_sell' in b && b.rate_plan_id) {
    return NextResponse.json({ error: 'Rooms to sell is per room type: choose "Room type (all plans)"' }, { status: 400 })
  }
  if (b.rooms_to_sell != null && !(Number.isInteger(Number(b.rooms_to_sell)) && Number(b.rooms_to_sell) >= 0)) {
    return NextResponse.json({ error: 'Rooms to sell must be 0 or more' }, { status: 400 })
  }

  // What changed, in Channex's field names — a delta carries only these (Channex certification).
  const FIELD: Record<string, string> = { price: 'rate', min_stay: 'min_stay_arrival', max_stay: 'max_stay', closed: 'stop_sell', closed_to_arrival: 'closed_to_arrival', closed_to_departure: 'closed_to_departure' }
  const changed = Object.keys(FIELD).filter((k) => k in b && (b as Record<string, unknown>)[k] !== undefined).map((k) => FIELD[k])

  // A rate plan's own price / restrictions.
  if (b.rate_plan_id) {
    const { data: plan } = await c.db.from('pms_rate_plans').select('id').eq('tenant_id', c.tenantId).eq('id', b.rate_plan_id).maybeSingle()
    if (!plan) return NextResponse.json({ error: 'Unknown rate plan' }, { status: 400 })
    const keys = ['price', 'min_stay', 'max_stay', 'closed', 'closed_to_arrival', 'closed_to_departure'] as const
    const given = keys.filter((k) => k in b)
    if (!given.length) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
    const { data: existing } = await c.db.from('pms_plan_rates').select('*').eq('rate_plan_id', plan.id).in('room_type_id', typeIds).gte('night', b.from).lte('night', b.to)
    const byKey = new Map((existing ?? []).map((r) => [`${r.room_type_id}|${r.night}`, r]))
    const rows = typeIds.flatMap((typeId) => nights.map((night) => {
      const old = (byKey.get(`${typeId}|${night}`) ?? {}) as Record<string, unknown>
      const row: Record<string, unknown> = { tenant_id: c.tenantId, rate_plan_id: plan.id, room_type_id: typeId, night, updated_at: new Date().toISOString() }
      for (const k of keys) row[k] = given.includes(k) ? (b as Record<string, unknown>)[k] ?? null : old[k] ?? null
      return row
    }))
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await c.db.from('pms_plan_rates').upsert(rows.slice(i, i + 500), { onConflict: 'rate_plan_id,room_type_id,night' })
      if (error) return dbError(error)
    }
    if (b.hold) await pushAriSafe(c.tenantId, b.from!, b.to!, 'rates', typeIds, [plan.id as string], true, changed)
    else after(() => pushAriSafe(c.tenantId, b.from!, b.to!, 'rates', typeIds, [plan.id as string], false, changed))
    return NextResponse.json({ ok: true, updated: rows.length })
  }

  // Keep the fields not being changed.
  const { data: existing } = await c.db.from('pms_rates').select('*').eq('tenant_id', c.tenantId)
    .in('room_type_id', typeIds).gte('night', b.from).lte('night', b.to)
  const byKey = new Map((existing ?? []).map((r) => [`${r.room_type_id}|${r.night}`, r]))

  const rows = typeIds.flatMap((typeId) => nights.map((night) => {
    const old = byKey.get(`${typeId}|${night}`) ?? {}
    return {
      tenant_id: c.tenantId, room_type_id: typeId, night,
      price: b.price !== undefined ? b.price : old.price ?? null,
      min_stay: b.min_stay ?? old.min_stay ?? 1,
      max_stay: 'max_stay' in b ? (b.max_stay || null) : old.max_stay ?? null,
      closed: b.closed ?? old.closed ?? false,
      closed_to_arrival: b.closed_to_arrival ?? old.closed_to_arrival ?? false,
      closed_to_departure: b.closed_to_departure ?? old.closed_to_departure ?? false,
      rooms_to_sell: 'rooms_to_sell' in b ? (b.rooms_to_sell == null ? null : Number(b.rooms_to_sell)) : old.rooms_to_sell ?? null,
      updated_at: new Date().toISOString(),
    }
  }))
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await c.db.from('pms_rates').upsert(rows.slice(i, i + 500), { onConflict: 'room_type_id,night' })
    if (error) return dbError(error)
  }
  const rateFields = ['price', 'min_stay', 'max_stay', 'closed', 'closed_to_arrival', 'closed_to_departure'].some((k) => k in b && (b as Record<string, unknown>)[k] !== undefined)
  const kind = 'rooms_to_sell' in b ? (rateFields ? 'all' : 'availability') : 'rates'
  if (b.hold) await pushAriSafe(c.tenantId, b.from!, b.to!, kind, typeIds, undefined, true, changed)
  else after(() => pushAriSafe(c.tenantId, b.from!, b.to!, kind, typeIds, undefined, false, changed))
  return NextResponse.json({ ok: true, updated: rows.length })
}
