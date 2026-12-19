import { NextResponse, after } from 'next/server'
import { bookingHotel, todayIn } from '@/lib/booking-engine'
import { quoteStay } from '@/lib/pms-quote'
import { appHost, createStripeCheckout } from '@/lib/payments/backend-omega'
import { pushAriSafe } from '@/lib/pms-channex'

export const maxDuration = 60

/**
 * Public: books a stay from the booking page. The rooms are held as 'pending_payment' and the guest
 * is sent to Stripe for the deposit (1 night incl. taxes) or, for non-refundable, the full amount.
 * Paid → confirmed (backend-omega). Not paid within 40 minutes → released (pms_expire_pending).
 */
export async function POST(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params
  const h = await bookingHotel(slug)
  if (!h) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { db, tenant } = h
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const s = (k: string, max = 200) => String(b[k] ?? '').trim().slice(0, max)

  const checkIn = s('check_in', 10)
  const checkOut = s('check_out', 10)
  const roomTypeId = s('room_type_id', 40)
  const rateKind = s('rate', 20)
  const adults = Math.max(1, Math.floor(Number(b.adults) || 1))
  const children = Math.max(0, Math.floor(Number(b.children) || 0))
  const name = s('guest_name', 120)
  const email = s('guest_email', 160)
  const phone = s('guest_phone', 40)
  const lang = s('lang', 5) || 'en'
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || phone.replace(/\D/g, '').length < 8) {
    return NextResponse.json({ error: 'Please enter your name, a valid email and a phone number' }, { status: 400 })
  }
  if (b.accept_policy !== true) return NextResponse.json({ error: 'Please accept the booking conditions' }, { status: 400 })
  if (checkIn < todayIn(tenant.timezone)) return NextResponse.json({ error: 'Check-in cannot be in the past' }, { status: 400 })

  // Abuse guard: a few unpaid holds per guest, and a ceiling per hotel.
  await db.rpc('pms_expire_pending', { p_tenant: tenant.id, p_minutes: 40 })
  const since = new Date(Date.now() - 3600_000).toISOString()
  const [{ count: mine }, { count: all }] = await Promise.all([
    db.from('pms_reservations').select('id', { count: 'exact', head: true }).eq('tenant_id', tenant.id).eq('status', 'pending_payment').eq('guest_email', email).gte('created_at', since),
    db.from('pms_reservations').select('id', { count: 'exact', head: true }).eq('tenant_id', tenant.id).eq('status', 'pending_payment').gte('created_at', since),
  ])
  if ((mine ?? 0) >= 3 || (all ?? 0) >= 15) return NextResponse.json({ error: 'Too many unfinished bookings — please try again later or contact us' }, { status: 429 })

  // Re-check availability and price on the server (never trust the browser's numbers).
  const q = await quoteStay(db, tenant.id, checkIn, checkOut)
  if ('error' in q) return NextResponse.json({ error: q.error }, { status: 400 })
  const opt = q.options.find((o) => o.roomTypeId === roomTypeId)
  const plan = opt?.plans.find((p) => p.kind === rateKind && p.eligible)
  if (!opt || !plan) return NextResponse.json({ error: 'This room or rate is not available for your dates' }, { status: 400 })
  if (opt.free <= 0 || opt.problems.length) return NextResponse.json({ error: 'Sorry, this room is no longer available for your dates' }, { status: 409 })
  if (adults > opt.maxAdults || adults + children > opt.maxGuests) return NextResponse.json({ error: `This room fits ${opt.maxGuests} guests` }, { status: 400 })

  const { data: created, error } = await db.rpc('pms_create_reservation', {
    p_tenant: tenant.id,
    p: {
      room_type_id: roomTypeId, check_in: checkIn, check_out: checkOut, rate_plan: rateKind, source: 'direct',
      adults: String(adults), children: String(children), guest_name: name, guest_email: email, guest_phone: phone,
      guest_country: s('guest_country', 60), estimated_arrival: /^\d{2}:\d{2}$/.test(s('arrival', 5)) ? s('arrival', 5) : '',
      notes: s('notes', 1000), created_by: 'Booking page',
    },
  })
  if (error) return NextResponse.json({ error: /free|taken/i.test(error.message) ? 'Sorry, this room was just booked — please choose another' : error.message }, { status: 409 })
  const res = created as { id: string; code: string; total: number }
  await db.from('pms_reservations').update({ status: 'pending_payment' }).eq('id', res.id)
  after(() => pushAriSafe(tenant.id, checkIn, checkOut))

  // Amount due now: the whole stay for non-refundable, otherwise the deposit nights (incl. taxes).
  const { data: lines } = await db.from('pms_folio_lines').select('amount, night').eq('reservation_id', res.id).eq('kind', 'room').eq('voided', false).order('night')
  const roomLines = (lines ?? []) as { amount: number }[]
  const dueNow = Math.round((plan.prepayFull ? Number(res.total) : roomLines.slice(0, Math.max(1, plan.depositNights)).reduce((t, l) => t + Number(l.amount), 0)) * 100) / 100
  const kind = plan.prepayFull ? 'balance' : 'deposit'

  const host = appHost()
  const link = await createStripeCheckout(tenant.id, {
    reservationUuid: res.id, code: res.code, amount: dueNow, kind, email, description: `Booking ${res.code}`, minutes: 35,
    successUrl: `https://${host}/book/${slug}/done?session_id={CHECKOUT_SESSION_ID}&lang=${lang}`,
    cancelUrl: `https://${host}/book/${slug}?lang=${lang}&cancelled=${res.code}`,
  })
  if (!link.ok) {
    await db.rpc('pms_cancel_reservation', { p_tenant: tenant.id, p_res: res.id, p_by: 'Booking page · payment unavailable' })
    after(() => pushAriSafe(tenant.id, checkIn, checkOut))
    return NextResponse.json({ error: 'Online payment is not available right now — please contact us to book' }, { status: 503 })
  }

  // Track it like any payment link, so the webhook / checks verify it and the staff see it.
  await db.from('payment_requests').insert({
    tenant_id: tenant.id, reservation_id: res.code, confirmation_ref: res.code, guest_name: name, kind, amount: dueNow, currency: 'MXN',
    status: 'link_active', link_id: link.id, link_url: link.url, link_status: 'sent', expires_at: link.expiresAt, paid_before: 0,
    created_by: 'booking_engine', channel: 'web', language: lang,
  })
  return NextResponse.json({ url: link.url, code: res.code, dueNow, total: res.total })
}
