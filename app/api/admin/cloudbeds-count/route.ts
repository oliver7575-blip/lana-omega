import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { hotelToday } from '@/lib/tz'

export const maxDuration = 60

/** Staff-only: how many reservations Cloudbeds holds in the windows Lana and the panel scan (to compare with their page limits). */
export async function GET() {
  const c = await cloudbedsForCaller()
  if ('error' in c) return c.error
  const today = hotelToday()
  const back120 = new Date(Date.now() - 120 * 864e5).toISOString().slice(0, 10)
  const count = async (q: string) => {
    let n = 0
    for (let page = 1; page <= 60; page++) {
      const r = await fetch(`https://api.cloudbeds.com/api/v1.3/getReservations?propertyID=${encodeURIComponent(c.cb.propertyId)}${q}&pageSize=100&pageNumber=${page}`, { headers: { 'x-api-key': c.cb.apiKey }, signal: AbortSignal.timeout(15000) })
      const j = (await r.json()) as { data?: unknown[] }
      const len = j.data?.length ?? 0
      n += len
      if (len < 100) break
    }
    return n
  }
  const [lookupWindow, fromToday, confirmed] = await Promise.all([
    count(`&checkOutFrom=${back120}`),
    count(`&checkOutFrom=${today}`),
    count('&status=confirmed&includeAllRooms=true'),
  ])
  return NextResponse.json({ today, lookupWindow_checkOutFromLast120Days: lookupWindow, fromToday_phoneLookup: fromToday, confirmedAll_reservationsPage: confirmed, limits: { lookupWindow: 1000, phoneLookup: 1000, reservationsPage: 1000 } })
}
