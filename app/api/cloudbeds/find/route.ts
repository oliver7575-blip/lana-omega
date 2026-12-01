import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { searchReservations } from '@/lib/cloudbeds-ops'

/** Staff-only, read-only: find Cloudbeds reservations by guest name or number (shows status, dates, rooms). */
export async function GET(request: Request) {
  const c = await cloudbedsForCaller()
  if ('error' in c) return c.error
  const q = new URL(request.url).searchParams.get('q') ?? ''
  try {
    return NextResponse.json({ q, results: await searchReservations(c.cb, q) })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Cloudbeds error' }, { status: 502 })
  }
}
