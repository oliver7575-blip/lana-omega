import { NextResponse, after } from 'next/server'
import { bookingHotel, todayIn } from '@/lib/booking-engine'
import { quoteStay } from '@/lib/pms-quote'
import { appHost, createStripeCheckout } from '@/lib/payments/backend-omega'
import { bookingBase } from '@/lib/booking-domains'
import { addDaysIso, pushAriSafe } from '@/lib/pms-channex'

export const maxDuration = 60

interface RoomPick { room_type_id: string; rate: string; adults: number; children: number }

/**
 * Public: books a stay from the booking page — one or several rooms (bigger groups). Each room is its
 * own reservation; together they share group_code and ONE Stripe payment. The rooms are held as
 * 'pending_payment' and the guest pays the deposit (deposit nights incl. taxes per room) or, for
 * non-refundable, the full amount. Paid → confirmed (backend-omega). Not paid within 40 min → released.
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
  const name = s('guest_name', 120)
  const email = s('guest_email', 160)
  const phone = s('guest_phone', 40)
  const lang = s('lang', 5) || 'en'
  // rooms: [{ room_type_id, rate, adults, children }] (older single-room form: room_type_id/rate/adults/children)
  const picks: RoomPick[] = (Array.isArray(b.rooms) ? (b.rooms as Record<string, unknown>[]) : [b]).slice(0, 8).map((r) => ({
    room_type_id: String(r.room_type_id ?? '').slice(0, 40),
    rate: String(r.rate ?? '').slice(0, 20),
    adults: Math.max(1, Math.floor(Number(r.adults) || 1)),
    children: Math.max(0, Math.floor(Number(r.children) || 0)),
  }))
  if (!picks.length) return NextResponse.json({ error: 'Choose a room' }, { status: 400 })
  if (!s('guest_country', 60) || !/^\d{2}:\d{2}$/.test(s('arrival', 5)))
    return NextResponse.json({ error: lang === 'es' ? 'Indica tu país y la hora estimada de llegada.' : 'Please enter your country and estimated arrival time.' }, { status: 400 })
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
  if ((mine ?? 0) + picks.length > 8 || (all ?? 0) + picks.length > 20) return NextResponse.json({ error: 'Too many unfinished bookings — please try again later or contact us' }, { status: 429 })

  // Re-check availability, capacity and price on the server (never trust the browser's numbers).
  const q = await quoteStay(db, tenant.id, checkIn, checkOut, { online: true })
  if ('error' in q) return NextResponse.json({ error: q.error }, { status: 400 })
  const perType = new Map<string, number>()
  for (const p of picks) {
    const opt = q.options.find((o) => o.roomTypeId === p.room_type_id)
    const plan = opt?.plans.find((x) => x.kind === p.rate && x.eligible)
    if (!opt || !plan) return NextResponse.json({ error: 'A chosen room or rate is not available for your dates' }, { status: 400 })
    if (opt.problems.length) return NextResponse.json({ error: `Sorry, ${opt.name} is not available for your dates` }, { status: 409 })
    if (p.adults > opt.maxAdults || p.adults + p.children > opt.maxGuests) return NextResponse.json({ error: `${opt.name} fits ${opt.maxGuests} guests` }, { status: 400 })
    perType.set(p.room_type_id, (perType.get(p.room_type_id) ?? 0) + 1)
  }
  for (const [typeId, n] of perType) {
    const opt = q.options.find((o) => o.roomTypeId === typeId)!
    if (n > opt.free) return NextResponse.json({ error: `Sorry, only ${opt.free} ${opt.name} room${opt.free === 1 ? '' : 's'} left for your dates` }, { status: 409 })
  }

  // Create one reservation per room; undo all if any fails.
  const made: { id: string; code: string; total: number; prepay: boolean; depositNights: number }[] = []
  const undo = async (why: string) => {
    for (const m of made) await db.rpc('pms_cancel_reservation', { p_tenant: tenant.id, p_res: m.id, p_by: why })
    if (made.length) after(() => pushAriSafe(tenant.id, checkIn, addDaysIso(checkOut, -1), 'availability', [...perType.keys()]))
  }
  for (const p of picks) {
    const plan = q.options.find((o) => o.roomTypeId === p.room_type_id)!.plans.find((x) => x.kind === p.rate)!
    const { data: created, error } = await db.rpc('pms_create_reservation', {
      p_tenant: tenant.id,
      p: {
        room_type_id: p.room_type_id, check_in: checkIn, check_out: checkOut, rate_plan: p.rate, source: 'direct',
        // A rate plan's own nightly prices (PMS → Rates) — the database alone only knows the Standard price less the discount.
        ...(plan.ownPrice ? { total: String(plan.net) } : {}),
        adults: String(p.adults), children: String(p.children), guest_name: name, guest_email: email, guest_phone: phone,
        guest_country: s('guest_country', 60), estimated_arrival: /^\d{2}:\d{2}$/.test(s('arrival', 5)) ? s('arrival', 5) : '',
        notes: s('notes', 1000), created_by: 'Booking page',
      },
    })
    if (error) {
      await undo('Booking page · group booking failed')
      return NextResponse.json({ error: /free|taken/i.test(error.message) ? 'Sorry, a room was just booked — please search again' : error.message }, { status: 409 })
    }
    const r = created as { id: string; code: string; total: number }
    made.push({ id: r.id, code: r.code, total: Number(r.total), prepay: plan.prepayFull, depositNights: plan.depositNights })
  }
  const groupCode = made[0].code
  await db.from('pms_reservations').update({ status: 'pending_payment', group_code: made.length > 1 ? groupCode : null }).in('id', made.map((m) => m.id))
  if (made.length > 1) {
    await db.from('pms_reservations').update({ notes: `Group booking ${groupCode}: ${made.map((m) => m.code).join(', ')}${s('notes', 900) ? ` · ${s('notes', 900)}` : ''}` }).in('id', made.map((m) => m.id))
  }
  after(() => pushAriSafe(tenant.id, checkIn, addDaysIso(checkOut, -1), 'availability', [...perType.keys()]))

  // Amount due now per room: whole stay for non-refundable, otherwise its deposit nights (incl. taxes).
  const split: { reservationUuid: string; amount: number }[] = []
  for (const m of made) {
    const { data: lines } = await db.from('pms_folio_lines').select('amount, night').eq('reservation_id', m.id).eq('kind', 'room').eq('voided', false).order('night')
    const roomLines = (lines ?? []) as { amount: number }[]
    const due = m.prepay ? m.total : roomLines.slice(0, Math.max(1, m.depositNights)).reduce((t, l) => t + Number(l.amount), 0)
    split.push({ reservationUuid: m.id, amount: Math.round(due * 100) / 100 })
  }
  const dueNow = Math.round(split.reduce((t, x) => t + x.amount, 0) * 100) / 100
  const kind = made.every((m) => m.prepay) ? 'balance' : 'deposit'

  // Back to the hotel's own booking address when the guest booked there.
  const { base } = bookingBase(slug, req.headers.get('host'), appHost())
  const link = await createStripeCheckout(tenant.id, {
    reservationUuid: made[0].id, code: groupCode, amount: dueNow, kind, email, description: `Booking ${groupCode}`, minutes: 35, group: split,
    instantOnly: true, locale: lang === 'es' ? 'es' : 'en',
    successUrl: `${base}/done?session_id={CHECKOUT_SESSION_ID}&lang=${lang}`,
    cancelUrl: `${base}?lang=${lang}&cancelled=${groupCode}`,
  })
  if (!link.ok) {
    console.error('[book] Stripe checkout failed', slug, link.message)
    await undo('Booking page · payment unavailable')
    return NextResponse.json({ error: 'Online payment is not available right now — please contact us to book' }, { status: 503 })
  }

  // Track it like any payment link, so the webhook / checks verify it and the staff see it.
  await db.from('payment_requests').insert({
    tenant_id: tenant.id, reservation_id: groupCode, confirmation_ref: groupCode, guest_name: name, kind, amount: dueNow, currency: 'MXN',
    status: 'link_active', link_id: link.id, link_url: link.url, link_status: 'sent', expires_at: link.expiresAt, paid_before: 0,
    created_by: 'booking_engine', channel: 'web', language: lang,
  })
  return NextResponse.json({ url: link.url, code: groupCode, codes: made.map((m) => m.code), dueNow, total: made.reduce((t, m) => t + m.total, 0) })
}
