import { NextResponse, after } from 'next/server'
import { pushAriSafe } from '@/lib/pms-channex'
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

  const [rates, sold] = await Promise.all([
    c.db.from('pms_rates').select('room_type_id, night, price, min_stay, closed, closed_to_arrival, closed_to_departure')
      .eq('tenant_id', c.tenantId).gte('night', from).lte('night', to),
    c.db.from('pms_room_nights').select('room_type_id, night').eq('tenant_id', c.tenantId).gte('night', from).lte('night', to),
  ])
  if (rates.error || sold.error) return dbError(rates.error || sold.error, 500)
  const soldCount: Record<string, number> = {}
  for (const s of sold.data ?? []) soldCount[`${s.room_type_id}|${s.night}`] = (soldCount[`${s.room_type_id}|${s.night}`] ?? 0) + 1
  return NextResponse.json({ from, to, days, rates: rates.data, sold: soldCount })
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
    price?: number | null; min_stay?: number; closed?: boolean; closed_to_arrival?: boolean; closed_to_departure?: boolean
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
      closed: b.closed ?? old.closed ?? false,
      closed_to_arrival: b.closed_to_arrival ?? old.closed_to_arrival ?? false,
      closed_to_departure: b.closed_to_departure ?? old.closed_to_departure ?? false,
      updated_at: new Date().toISOString(),
    }
  }))
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await c.db.from('pms_rates').upsert(rows.slice(i, i + 500), { onConflict: 'room_type_id,night' })
    if (error) return dbError(error)
  }
  after(() => pushAriSafe(c.tenantId, b.from, b.to, 'rates', typeIds))
  return NextResponse.json({ ok: true, updated: rows.length })
}
