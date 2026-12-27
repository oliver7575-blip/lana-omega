import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { checkinEnabled, checkinLink } from '@/lib/online-checkin'
import { createServiceClient } from '@/lib/supabase/service'

/** Has the guest done online check-in? enabled:false for hotels that don't use it. */
export async function GET(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await cloudbedsForCaller()
  if ('error' in c) return NextResponse.json({ enabled: false })
  const db = createServiceClient()
  if (!(await checkinEnabled(db, c.tenantId))) return NextResponse.json({ enabled: false })
  const { data } = await db.from('guest_checkins').select('completed_at, pms_error').eq('tenant_id', c.tenantId).eq('reservation_id', id).maybeSingle()
  return NextResponse.json({ enabled: true, completedAt: data?.completed_at ?? null, problem: data?.pms_error ?? null }, { headers: { 'Cache-Control': 'no-store' } })
}

/** The guest's private check-in link, created if there is none yet. */
export async function POST(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await cloudbedsForCaller()
  if ('error' in c) return c.error
  const url = await checkinLink(c.tenantId, id)
  if (!url) return NextResponse.json({ error: 'Could not create the check-in link.' }, { status: 400 })
  return NextResponse.json({ url })
}
