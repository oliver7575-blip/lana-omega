import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { addDays, dashList } from '@/lib/cloudbeds-ops'
import { localDate } from '@/lib/tz'
import { lodgifyForCaller } from '@/lib/lodgify-caller'
import { createServiceClient } from '@/lib/supabase/service'
import { addDays as lAddDays, dashListLodgify } from '@/lib/lodgify-ops'

export const maxDuration = 60

/** ?tab=arrivals|departures|stayovers|inhouse&day=today|tomorrow */
export async function GET(request: Request) {
  const c = await cloudbedsForCaller()
  const url = new URL(request.url)
  const tab = url.searchParams.get('tab') ?? 'arrivals'
  if (!['arrivals', 'departures', 'stayovers', 'inhouse'].includes(tab)) {
    return NextResponse.json({ error: 'Unknown tab' }, { status: 400 })
  }
  if ('error' in c) {
    const l = await lodgifyForCaller()
    if (!l) return c.error
    const today = localDate(new Date(), l.tz)
    const day = url.searchParams.get('day') === 'tomorrow' ? lAddDays(today, 1) : today
    try {
      const rows = await dashListLodgify(l.auth, tab as 'arrivals', day, today)
      // The arrival time a guest gave (Lana, email, panel) is stored by us, not in Lodgify.
      const ids = rows.map((r) => r.reservationID)
      if (ids.length) {
        const { data: ts } = await createServiceClient().from('pms_arrival_times').select('reservation_id, arrival_time').eq('tenant_id', l.tenantId).in('reservation_id', ids)
        const byId = new Map((ts ?? []).map((t) => [String(t.reservation_id), t.arrival_time as string]))
        for (const r of rows) r.arrivalTime = byId.get(r.reservationID) ?? r.arrivalTime
      }
      return NextResponse.json({ day, rows })
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : 'Lodgify error' }, { status: 502 })
    }
  }
  const today = localDate(new Date(), c.tz)
  const day = url.searchParams.get('day') === 'tomorrow' ? addDays(today, 1) : today
  try {
    return NextResponse.json({ day, rows: await dashList(c.cb, tab as 'arrivals', day) })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Cloudbeds error' }, { status: 502 })
  }
}
