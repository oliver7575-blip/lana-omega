import { NextResponse } from 'next/server'
import { cleanerSession } from '@/lib/cleaner-session'
import { cloudbedsForTenant } from '@/lib/cloudbeds-tenant'
import { getReservationDetail } from '@/lib/cloudbeds-ops'
import { reservationDetailLodgify } from '@/lib/lodgify-ops'
import { pmsForTenant } from '@/lib/pms'
import { allowedHotels, hotelGroup } from '@/lib/hotel-group'
import { localDate } from '@/lib/tz'

/** Basic booking details for cleaning staff — guest, dates, rooms, people, arrival time. No amounts, no contact details. */
export async function GET(request: Request) {
  const s = await cleanerSession()
  if (!s) return NextResponse.json({ error: 'Tu cuenta no está activa. Habla con la administración.' }, { status: 401 })
  const id = new URL(request.url).searchParams.get('id') ?? ''
  if (!/^[A-Za-z0-9-]{3,40}$/.test(id)) return NextResponse.json({ error: 'Reserva no válida' }, { status: 400 })
  const hotels = allowedHotels(await hotelGroup(s.db, s.staff.tenant_id), s.hotels)
  const hotel = hotels.find((h) => h.id === new URL(request.url).searchParams.get('hotel')) ?? hotels[0]
  try {
    let d
    if (hotel.id === s.staff.tenant_id) {
      const cb = await cloudbedsForTenant(s.db, hotel.id)
      if (!cb) return NextResponse.json({ error: 'Cloudbeds no está conectado' }, { status: 400 })
      d = await getReservationDetail(cb, id)
    } else {
      const pms = await pmsForTenant(s.db, hotel.id).catch(() => null)
      if (!pms?.lodgify) return NextResponse.json({ error: 'El sistema de reservas no está conectado' }, { status: 400 })
      const { data: t } = await s.db.from('tenants').select('timezone').eq('id', hotel.id).single()
      d = await reservationDetailLodgify(pms.lodgify, id, localDate(new Date(), (t?.timezone as string) || 'America/Mexico_City'))
      const { data: eta } = await s.db.from('pms_arrival_times').select('arrival_time').eq('tenant_id', hotel.id).eq('reservation_id', id).maybeSingle()
      d.estimatedArrivalTime = eta?.arrival_time ? String(eta.arrival_time).slice(0, 5) : null
    }
    const nights = Math.max(0, Math.round((Date.parse(`${d.endDate}T12:00:00Z`) - Date.parse(`${d.startDate}T12:00:00Z`)) / 86400000))
    return NextResponse.json({
      reservation: {
        reservationID: d.reservationID,
        guestName: d.guestName,
        status: d.status,
        startDate: d.startDate,
        endDate: d.endDate,
        nights,
        adults: d.adults,
        children: d.children,
        country: d.guestCountry,
        arrivalTime: d.estimatedArrivalTime,
        rooms: d.rooms.map((r) => ({ name: r.roomName, type: r.roomTypeName })),
        specialRequests: d.specialRequests,
      },
    })
  } catch (e) {
    return NextResponse.json({ error: 'No se pudo cargar la reserva. Intenta de nuevo en un momento.' }, { status: 502 })
  }
}
