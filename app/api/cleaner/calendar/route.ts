import { NextResponse } from 'next/server'
import { cleanerSession } from '@/lib/cleaner-session'
import { cloudbedsForTenant } from '@/lib/cloudbeds-tenant'
import { calendar } from '@/lib/cloudbeds-ops'
import { localDate } from '@/lib/tz'

export const maxDuration = 60

/** Calendar for cleaning staff: rooms, bookings and blocks — no prices, balances or booking sources. */
export async function GET(request: Request) {
  const s = await cleanerSession()
  if (!s) return NextResponse.json({ error: 'Tu cuenta no está activa. Habla con la oficina.' }, { status: 401 })
  const cb = await cloudbedsForTenant(s.db, s.staff.tenant_id)
  if (!cb) return NextResponse.json({ error: 'Cloudbeds no está conectado' }, { status: 400 })
  const { data: t } = await s.db.from('tenants').select('timezone').eq('id', s.staff.tenant_id).single()
  const tz = (t?.timezone as string) || 'America/Mexico_City'
  const url = new URL(request.url)
  const today = localDate(new Date(), tz)
  const startParam = url.searchParams.get('start') ?? ''
  const start = /^\d{4}-\d{2}-\d{2}$/.test(startParam) ? startParam : today
  const days = Math.min(31, Math.max(7, Number(url.searchParams.get('days')) || 14))
  try {
    const c = await calendar(cb, start, days)
    return NextResponse.json({
      today,
      start: c.start,
      days: c.days,
      roomTypes: c.roomTypes.map((rt) => ({ id: rt.id, name: rt.name, rooms: rt.rooms })),
      bookings: c.bookings.map((b) => ({ reservationID: b.reservationID, guestName: b.guestName, status: b.status, roomID: b.roomID, start: b.start, end: b.end })),
      unassigned: c.unassigned.map((u) => ({ reservationID: u.reservationID, guestName: u.guestName, roomTypeID: u.roomTypeID, start: u.start, end: u.end, status: u.status })),
      blocks: c.blocks.map((b) => ({ roomID: b.roomID, start: b.start, end: b.end, reason: b.reason })),
      myRooms: s.staff.room_ids ?? [],
    })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'No se pudo cargar el calendario' }, { status: 502 })
  }
}
