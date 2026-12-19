import { NextResponse } from 'next/server'
import { posCaller } from '@/lib/pos-auth'
import { refundBill, reopenBill } from '@/lib/pos-closed'

export const maxDuration = 30

/** A closed table bill: { action: 'refund', line? } or { action: 'reopen' }. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const { id } = await params
  const b = (await req.json().catch(() => ({}))) as { action?: string; line?: number }
  if (b.action === 'refund') {
    const r = await refundBill(c.db, c.tenantId, id, typeof b.line === 'number' ? b.line : undefined, c.email)
    return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.message }, { status: r.status })
  }
  if (b.action === 'reopen') {
    const r = await reopenBill(c.db, c.tenantId, id, c.email)
    return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.message }, { status: r.status })
  }
  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
