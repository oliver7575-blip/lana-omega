import { NextResponse } from 'next/server'
import { bookingHotel } from '@/lib/booking-engine'
import { pmsForTenant } from '@/lib/pms'
import { paymentBackendFor } from '@/lib/payments/backend'
import { loadPaymentContext, pollPayment, type PaymentRequestRow } from '@/lib/payments/service'

export const maxDuration = 30

/** Public: after Stripe, ?session_id=cs_… → checks the payment and returns the booking's state (no contact details). */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params
  const h = await bookingHotel(slug)
  if (!h) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const sessionId = new URL(req.url).searchParams.get('session_id') ?? ''
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return NextResponse.json({ error: 'Unknown payment' }, { status: 400 })
  const { db, tenant } = h
  const { data: row } = await db.from('payment_requests').select('*').eq('tenant_id', tenant.id).eq('link_id', sessionId).maybeSingle()
  if (!row) return NextResponse.json({ error: 'Unknown payment' }, { status: 404 })

  let current = row as PaymentRequestRow
  const fresh = current.last_checked_at && Date.now() - Date.parse(current.last_checked_at) < 3000
  if (['link_active', 'paid_unverified'].includes(current.status) && !fresh) {
    const be = await paymentBackendFor(await pmsForTenant(db, tenant.id))
    if (be) current = await pollPayment(db, be, await loadPaymentContext(db, tenant.id), current)
  }
  const { data: res } = await db.from('pms_reservations')
    .select('code, status, check_in, check_out, guest_name, total, pms_reservation_rooms(pms_room_types(name)), pms_rate_plans(name, free_cancel_days, prepay_full)')
    .eq('tenant_id', tenant.id).eq('code', current.reservation_id).maybeSingle()
  // Group booking: every room booked together.
  const { data: group } = await db.from('pms_reservations')
    .select('code, status, total, adults, children, pms_reservation_rooms(pms_room_types(name)), pms_rate_plans(name)')
    .eq('tenant_id', tenant.id).eq('group_code', current.reservation_id).order('created_at')
  return NextResponse.json({
    hotel: tenant.name,
    payment: { status: current.status, amount: Number(current.amount) },
    reservation: res ? {
      code: res.code, status: res.status, checkIn: res.check_in, checkOut: res.check_out,
      firstName: String(res.guest_name ?? '').split(/\s+/)[0], total: Number(res.total),
      roomType: (res.pms_reservation_rooms as unknown as { pms_room_types: { name: string } | null }[])?.[0]?.pms_room_types?.name ?? null,
      rate: (res.pms_rate_plans as unknown as { name: string } | null)?.name ?? null,
      rooms: (group ?? []).map((g) => ({
        code: g.code, total: Number(g.total), guests: Number(g.adults) + Number(g.children),
        roomType: (g.pms_reservation_rooms as unknown as { pms_room_types: { name: string } | null }[])?.[0]?.pms_room_types?.name ?? null,
        rate: (g.pms_rate_plans as unknown as { name: string } | null)?.name ?? null,
      })),
      groupTotal: (group ?? []).length > 1 ? (group ?? []).reduce((t, g) => t + Number(g.total), 0) : Number(res.total),
    } : null,
  })
}
