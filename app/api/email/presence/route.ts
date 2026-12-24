import { NextResponse } from 'next/server'
import { posCaller } from '@/lib/pos-auth'

/** POST — the Email page says "someone is looking" (about once a minute). While that is fresh, the mailboxes are read at the fast pace. */
export async function POST() {
  const c = await posCaller()
  if ('error' in c) return c.error
  await c.db.from('panel_presence').upsert({ tenant_id: c.tenantId, seen_at: new Date().toISOString() })
  return NextResponse.json({ ok: true })
}
