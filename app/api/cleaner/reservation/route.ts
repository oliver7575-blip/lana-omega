import { NextResponse } from 'next/server'
import { cleanerSession } from '@/lib/cleaner-session'
import { cloudbedsForTenant } from '@/lib/cloudbeds-tenant'
import { getReservationDetail } from '@/lib/cloudbeds-ops'

/** Basic booking details for cleaning staff — guest, dates, rooms, people, arrival time. No amounts, no contact details. */
export async function GET(request: Request) {
  const s = await cleanerSession()
  if (!s) return NextResponse.json({ error: 'Tu cuenta no está activa. Habla con la oficina.' }, { status: 401 })
  const id = new URL(request.url).searchParams.get('id') ?? ''
  if (!/^[A-Za-z0-9-]{3,40}$/.test(id)) return NextResponse.json({ error: 'Reserva no válida' }, { status: 400 })
  const cb = await cloudbedsForTenant(s.db, s.staff.tenant_id)
  if (!cb) return NextResponse.json({ error: 'Cloudbeds no está conectado' }, { status: 400 })
  try {
    const d = await getReservationDetail(cb, id)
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
    return NextResponse.json({ error: e instanceof Error ? e.message : 'No se pudo cargar la reserva' }, { status: 502 })
  }
}
