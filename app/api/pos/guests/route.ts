import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { inHouseGuests } from '@/lib/cloudbeds-pos'
import { posCaller } from '@/lib/pos-auth'
import { omegaInHouseGuests, usesOmegaPms } from '@/lib/pos-omega'

export const maxDuration = 30

/** Guests currently checked in (the only ones a room charge may go to). Omega PMS or Cloudbeds. */
export async function GET() {
  const pc = await posCaller()
  if ('error' in pc) return pc.error
  if (await usesOmegaPms(pc.db, pc.tenantId)) {
    return NextResponse.json({ guests: await omegaInHouseGuests(pc.db, pc.tenantId) })
  }
  const c = await cloudbedsForCaller()
  if ('error' in c) return c.error
  try {
    return NextResponse.json({ guests: await inHouseGuests(c.cb) })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not load guests' }, { status: 502 })
  }
}
