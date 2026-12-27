import { NextResponse, after } from 'next/server'
import { submitCheckin, type CheckinInput } from '@/lib/online-checkin'

export const maxDuration = 60

/** A guest sends their online check-in. The private token in the address is the only key. */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const text = await request.text()
  if (text.length > 4000) return NextResponse.json({ error: 'invalid' }, { status: 413 })
  let body: CheckinInput
  try { body = JSON.parse(text) as CheckinInput } catch { return NextResponse.json({ error: 'invalid' }, { status: 400 }) }
  const r = await submitCheckin(token, body ?? {})
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  if (r.alert) after(() => r.alert!().catch((e) => console.error('[checkin] late alert failed', e)))
  return NextResponse.json({ ok: true })
}
