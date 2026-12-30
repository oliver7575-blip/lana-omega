import { NextResponse } from 'next/server'
import { cleanerSession } from '@/lib/cleaner-session'
import { cloudbedsForTenant } from '@/lib/cloudbeds-tenant'
import { calendar } from '@/lib/cloudbeds-ops'
import { calendarLodgify } from '@/lib/lodgify-ops'
import { pmsForTenant } from '@/lib/pms'
import { allowedHotels, hotelGroup } from '@/lib/hotel-group'
import { localDate } from '@/lib/tz'
import { omegaCalendar, usesOmegaPmsDb } from '@/lib/cleaning-omega'

export const maxDuration = 60

/**
 * Calendar for staff: rooms, bookings and blocks — no prices, balances or booking sources.
 * ?hotel=<id> picks one of the hotels she works at (Soirée on Cloudbeds, Lalo on Lodgify).
 */
export async function GET(request: Request) {
  const s = await cleanerSession()
  if (!s) return NextResponse.json({ error: 'Tu cuenta no está activa. Habla con la administración.' }, { status: 401 })
  const url = new URL(request.url)
  const hotels = allowedHotels(await hotelGroup(s.db, s.staff.tenant_id), s.hotels)
  const hotel = hotels.find((h) => h.id === url.searchParams.get('hotel')) ?? hotels[0]
  const { data: t } = await s.db.from('tenants').select('timezone').eq('id', hotel.id).single()
  const tz = (t?.timezone as string) || 'America/Mexico_City'
  const today = localDate(new Date(), tz)
  const startParam = url.searchParams.get('start') ?? ''
  const start = /^\d{4}-\d{2}-\d{2}$/.test(startParam) ? startParam : today
  const days = Math.min(31, Math.max(7, Number(url.searchParams.get('days')) || 14))
  const own = hotel.id === s.staff.tenant_id
  try {
    let c
    if (await usesOmegaPmsDb(s.db, hotel.id)) {
      c = await omegaCalendar(s.db, hotel.id, start, days)
    } else if (own) {
      const cb = await cloudbedsForTenant(s.db, hotel.id)
      if (!cb) return NextResponse.json({ error: 'Cloudbeds no está conectado' }, { status: 400 })
      c = await calendar(cb, start, days)
    } else {
      const pms = await pmsForTenant(s.db, hotel.id).catch(() => null)
      if (!pms?.lodgify) return NextResponse.json({ error: 'El sistema de reservas no está conectado' }, { status: 400 })
      c = await calendarLodgify(pms.lodgify, start, days, today)
    }
    return NextResponse.json({
      today,
      hotel,
      hotels,
      header: `${hotels.map((h) => h.name).join('/')} · ${s.role === 'maintenance' ? 'Mantenimiento' : 'Limpieza'} · ${s.staff.name.split(' ')[0]}`,
      start: c.start,
      days: c.days,
      roomTypes: c.roomTypes.map((rt) => ({ id: rt.id, name: rt.name, rooms: rt.rooms })),
      bookings: c.bookings.map((b) => ({ reservationID: b.reservationID, guestName: b.guestName, status: b.status, roomID: b.roomID, start: b.start, end: b.end })),
      unassigned: c.unassigned.map((u) => ({ reservationID: u.reservationID, guestName: u.guestName, roomTypeID: u.roomTypeID, start: u.start, end: u.end, status: u.status })),
      blocks: c.blocks.map((b) => ({ roomID: b.roomID, start: b.start, end: b.end, reason: b.reason })),
      myRooms: own ? s.staff.room_ids ?? [] : [],
    })
  } catch {
    return NextResponse.json({ error: 'No se pudo cargar el calendario. Intenta de nuevo en un momento.' }, { status: 502 })
  }
}
