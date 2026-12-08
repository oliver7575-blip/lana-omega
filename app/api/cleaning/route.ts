import { NextResponse } from 'next/server'
import { cleaningSourceForCaller } from '@/lib/cleaning-caller'
import { cleaningBoard, recentCleaningEvents } from '@/lib/cleaning'

export const maxDuration = 60

/** The Cleaning panel: every room with today's occupancy, cleaning need and clean/dirty marker. */
export async function GET() {
  const c = await cleaningSourceForCaller()
  if ('error' in c) return c.error
  const db = c.db
  try {
    const [board, events] = await Promise.all([cleaningBoard(db, c.tenantId, c.src, c.tz), recentCleaningEvents(db, c.tenantId)])
    return NextResponse.json({ ...board, events, timezone: c.tz })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not load rooms' }, { status: 502 })
  }
}
