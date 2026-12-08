import { NextResponse } from 'next/server'
import { cleaningSourceForCaller } from '@/lib/cleaning-caller'
import { createClient } from '@/lib/supabase/server'
import { updateRoom } from '@/lib/cleaning'

export const maxDuration = 60

const ACTIONS = ['clean', 'dirty', 'service_on', 'service_off', 'notify', 'declined'] as const

/** Marks a room clean/dirty, switches today's stay-over service, or re-sends "room ready" to the arriving guest. */
export async function POST(request: Request, { params }: { params: Promise<{ roomId: string }> }) {
  const { roomId } = await params
  const c = await cleaningSourceForCaller()
  if ('error' in c) return c.error
  const db = c.db
  const { data: { user } } = await (await createClient()).auth.getUser()
  const body = (await request.json().catch(() => ({}))) as { action?: string; notify?: boolean }
  const action = ACTIONS.find((a) => a === body.action)
  if (!action) return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  try {
    const result = await updateRoom({ db, tenantId: c.tenantId, cb: c.src, tz: c.tz, roomId, action, by: user?.email ?? 'panel', notify: body.notify })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 })
    return NextResponse.json(result)
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not update the room' }, { status: 502 })
  }
}
