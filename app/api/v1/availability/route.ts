import { NextResponse } from 'next/server'
import { apiAuth, err } from '@/lib/public-api'
import { quoteStay } from '@/lib/pms-quote'

/** GET /api/v1/availability?check_in=YYYY-MM-DD&check_out=YYYY-MM-DD — free rooms and prices per room type and rate plan. */
export async function GET(req: Request) {
  const a = await apiAuth(req, 'availability:read')
  if (a instanceof NextResponse) return a
  const u = new URL(req.url)
  const q = await quoteStay(a.db, a.tenantId, u.searchParams.get('check_in') ?? '', u.searchParams.get('check_out') ?? '', { online: true })
  if ('error' in q) return err(400, q.error)
  return NextResponse.json({
    check_in: q.checkIn, check_out: q.checkOut, nights: q.nights, currency: 'MXN', taxes: { iva_pct: q.ivaPct, ish_pct: q.ishPct },
    room_types: q.options.map((o) => ({
      id: o.roomTypeId, name: o.name, max_guests: o.maxGuests, rooms_free: o.free, bookable: o.free > 0 && o.problems.length === 0, notes: o.problems,
      rates: o.plans.filter((p) => p.eligible).map((p) => ({ plan: p.kind, name: p.name, total_before_tax: p.net, total_with_tax: p.total, refundable: p.refundable })),
    })),
  })
}
