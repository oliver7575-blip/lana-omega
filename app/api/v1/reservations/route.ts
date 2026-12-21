import { NextResponse } from 'next/server'
import { apiAuth, range } from '@/lib/public-api'

/**
 * GET /api/v1/reservations?from&to[&by=check_in|stay|created][&status=confirmed,checked_in,…]
 * by=check_in (default): arriving in the range · by=stay: staying any night in the range · by=created: booked in the range.
 */
export async function GET(req: Request) {
  const a = await apiAuth(req, 'reservations:read')
  if (a instanceof NextResponse) return a
  const r = range(req)
  if (r instanceof NextResponse) return r
  const u = new URL(req.url)
  const by = u.searchParams.get('by') ?? 'check_in'
  let q = a.db.from('pms_reservations')
    .select('code, status, source, channel_booking_id, check_in, check_out, adults, children, guest_name, guest_email, guest_phone, guest_country, estimated_arrival, total, created_at, pms_rate_plans(kind, name), pms_reservation_rooms(pms_room_types(name), pms_rooms(name))')
    .eq('tenant_id', a.tenantId).order('check_in').limit(2000)
  if (by === 'stay') q = q.lte('check_in', r.to).gt('check_out', r.from)
  else if (by === 'created') q = q.gte('created_at', r.from).lt('created_at', new Date(Date.parse(r.to) + 86400000).toISOString())
  else q = q.gte('check_in', r.from).lte('check_in', r.to)
  const status = u.searchParams.get('status')
  if (status) q = q.in('status', status.split(','))
  const { data, error } = await q
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({
    from: r.from, to: r.to, by, currency: 'MXN',
    reservations: (data ?? []).map((x) => {
      const rooms = (x.pms_reservation_rooms ?? []) as unknown as { pms_room_types: { name: string } | null; pms_rooms: { name: string } | null }[]
      const plan = x.pms_rate_plans as unknown as { kind: string; name: string } | null
      return {
        code: x.code, status: x.status, source: x.source, channel_booking_id: x.channel_booking_id,
        check_in: x.check_in, check_out: x.check_out, adults: x.adults, children: x.children,
        guest: { name: x.guest_name, email: x.guest_email, phone: x.guest_phone, country: x.guest_country },
        estimated_arrival: x.estimated_arrival, rate_plan: plan?.name ?? null,
        rooms: rooms.map((rr) => ({ type: rr.pms_room_types?.name ?? null, room: rr.pms_rooms?.name ?? null })),
        total: x.total, created_at: x.created_at,
      }
    }),
  })
}
