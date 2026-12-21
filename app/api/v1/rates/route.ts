import { NextResponse } from 'next/server'
import { apiAuth, range } from '@/lib/public-api'

/** GET /api/v1/rates?from&to — nightly price (before tax), minimum stay and closed flags per room type. */
export async function GET(req: Request) {
  const a = await apiAuth(req, 'rates:read')
  if (a instanceof NextResponse) return a
  const r = range(req)
  if (r instanceof NextResponse) return r
  const [types, rates] = await Promise.all([
    a.db.from('pms_room_types').select('id, name').eq('tenant_id', a.tenantId).eq('active', true).order('sort_order'),
    a.db.from('pms_rates').select('room_type_id, night, price, min_stay, closed, closed_to_arrival, closed_to_departure')
      .eq('tenant_id', a.tenantId).gte('night', r.from).lte('night', r.to).order('night').limit(20000),
  ])
  return NextResponse.json({
    from: r.from, to: r.to, currency: 'MXN', prices: 'before tax',
    room_types: (types.data ?? []).map((t) => ({
      id: t.id, name: t.name,
      nights: (rates.data ?? []).filter((x) => x.room_type_id === t.id).map((x) => ({
        date: x.night, price: x.price, min_stay: x.min_stay, closed: x.closed, closed_to_arrival: x.closed_to_arrival, closed_to_departure: x.closed_to_departure,
      })),
    })),
  })
}
