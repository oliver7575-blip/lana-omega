import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { hotelToday } from '@/lib/tz'

export const maxDuration = 60

/** Staff-only: reservations whose guest name contains ?name= (any status, stays ending from 30 days ago), with the fields Lana's name lookup uses. */
export async function GET(request: Request) {
  const c = await cloudbedsForCaller()
  if ('error' in c) return c.error
  const q = (new URL(request.url).searchParams.get('name') ?? '').trim().toLowerCase()
  if (!q) return NextResponse.json({ error: 'Add ?name=palomar' }, { status: 400 })
  const from = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)
  const hits: Record<string, unknown>[] = []
  let scanned = 0
  for (let page = 1; page <= 30; page++) {
    const r = await fetch(`https://api.cloudbeds.com/api/v1.3/getReservations?propertyID=${encodeURIComponent(c.cb.propertyId)}&checkOutFrom=${from}&includeAllRooms=true&pageSize=100&pageNumber=${page}`, { headers: { 'x-api-key': c.cb.apiKey }, signal: AbortSignal.timeout(15000) })
    const j = (await r.json()) as { data?: Record<string, unknown>[] }
    const rows = j.data ?? []
    scanned += rows.length
    for (const x of rows) {
      const name = String(x.guestName ?? '')
      if (name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().includes(q)) {
        hits.push({ reservationID: x.reservationID, thirdPartyIdentifier: x.thirdPartyIdentifier, guestName: name, status: x.status, startDate: x.startDate, endDate: x.endDate, source: x.sourceName })
      }
    }
    if (rows.length < 100) break
  }
  return NextResponse.json({ today: hotelToday(), scanned, hits })
}
