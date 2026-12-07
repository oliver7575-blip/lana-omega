import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { createClient } from '@/lib/supabase/server'
import { cleaningBoard, recentCleaningEvents } from '@/lib/cleaning'

export const maxDuration = 60

/** The Cleaning panel: every room with today's occupancy, cleaning need and clean/dirty marker. */
export async function GET() {
  const c = await cloudbedsForCaller()
  if ('error' in c) return c.error
  const db = await createClient()
  try {
    const [board, events] = await Promise.all([cleaningBoard(db, c.tenantId, c.cb, c.tz), recentCleaningEvents(db, c.tenantId)])
    return NextResponse.json({ ...board, events, timezone: c.tz })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not load rooms' }, { status: 502 })
  }
}
