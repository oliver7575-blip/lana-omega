import { NextResponse } from 'next/server'
import { posCaller } from '@/lib/pos-auth'
import { pollInbox } from '@/lib/email-inbox'

export const maxDuration = 60

/** POST — "Check now": reads every mailbox of this hotel right away. */
export async function POST() {
  const c = await posCaller()
  if ('error' in c) return c.error
  const r = await pollInbox(c.tenantId, { force: true })
  return NextResponse.json({ ok: !r.error, fetched: r.fetched, error: r.error ?? null })
}
