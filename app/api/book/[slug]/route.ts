import { NextResponse } from 'next/server'
import { bookingHotel, friendlyProblem, todayIn } from '@/lib/booking-engine'
import { quoteStay } from '@/lib/pms-quote'

/** Public: hotel name, and for ?check_in&check_out&adults&children the room types guests can book. */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params
  const h = await bookingHotel(slug)
  if (!h) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const url = new URL(req.url)
  const checkIn = url.searchParams.get('check_in')
  const checkOut = url.searchParams.get('check_out')
  const hotel = { name: h.tenant.name, today: todayIn(h.tenant.timezone) }
  if (!checkIn || !checkOut) return NextResponse.json({ hotel })
  if (checkIn < hotel.today) return NextResponse.json({ hotel, error: 'Check-in cannot be in the past' }, { status: 400 })

  await h.db.rpc('pms_expire_pending', { p_tenant: h.tenant.id, p_minutes: 40 })
  const adults = Math.max(1, Number(url.searchParams.get('adults') || 2))
  const children = Math.max(0, Number(url.searchParams.get('children') || 0))
  const q = await quoteStay(h.db, h.tenant.id, checkIn, checkOut, { online: true })
  if ('error' in q) return NextResponse.json({ hotel, error: q.error }, { status: 400 })

  // Party bigger than any single room → the page lets the guest combine rooms.
  const biggest = Math.max(0, ...q.options.map((o) => o.maxGuests))
  const multiRoom = adults + children > biggest
  const roomsNeeded = biggest > 0 ? Math.ceil((adults + children) / biggest) : 0
  const rooms = q.options
    .filter((o) => multiRoom || (adults <= o.maxAdults && adults + children <= o.maxGuests))
    .map((o) => {
      const problem = o.free <= 0 ? 'Sold out' : friendlyProblem(o.problems)
      return {
        roomTypeId: o.roomTypeId, name: o.name, description: o.description, photos: o.photos, maxGuests: o.maxGuests, maxAdults: o.maxAdults,
        free: problem ? 0 : o.free, available: !problem, reason: problem,
        // Only rates the stay qualifies for; prices only when bookable.
        rates: problem ? [] : o.plans.filter((p) => p.eligible).map((p) => ({
          kind: p.kind, name: p.name, total: p.total, net: p.net,
          refundable: p.refundable, freeCancelDays: p.freeCancelDays, depositNights: p.depositNights, prepayFull: p.prepayFull,
        })),
      }
    })
  return NextResponse.json({ hotel, checkIn: q.checkIn, checkOut: q.checkOut, nights: q.nights, ivaPct: q.ivaPct, ishPct: q.ishPct, multiRoom, roomsNeeded, rooms })
}
