import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { lodgifyForCaller } from '@/lib/lodgify-caller'
import { checkinHotelOf, checkinLink } from '@/lib/online-checkin'
import { createServiceClient } from '@/lib/supabase/service'

/** The signed-in staff member's hotel and its reservation system (Cloudbeds or Lodgify). */
async function caller() {
  const c = await cloudbedsForCaller()
  if (!('error' in c)) return { tenantId: c.tenantId, system: 'Cloudbeds' }
  const l = await lodgifyForCaller()
  return l ? { tenantId: l.tenantId, system: 'Lodgify' } : { error: c.error }
}

/** Has the guest done online check-in? enabled:false for hotels that don't use it. */
export async function GET(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await caller()
  if (!c.tenantId) return NextResponse.json({ enabled: false })
  const db = createServiceClient()
  if (!(await checkinHotelOf(db, c.tenantId))) return NextResponse.json({ enabled: false })
  const { data } = await db.from('guest_checkins').select('completed_at, pms_error, alert_error, full_name, email, phone, country, arrival_time').eq('tenant_id', c.tenantId).eq('reservation_id', id).maybeSingle()
  return NextResponse.json({ enabled: true, system: c.system, completedAt: data?.completed_at ?? null, // What the guest wrote, so staff can enter by hand whatever the reservation system refused.
    unsaved: data?.pms_error ? [data.full_name, data.email, data.phone, data.country, data.arrival_time && `arrival ${data.arrival_time}`].filter(Boolean).join(' · ') : null,
    alertFailed: Boolean(data?.alert_error),
  }, { headers: { 'Cache-Control': 'no-store' } })
}

/** The guest's private check-in link, created if there is none yet. */
export async function POST(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await caller()
  if (!c.tenantId) return c.error
  const url = await checkinLink(c.tenantId, id)
  if (!url) return NextResponse.json({ error: 'Could not create the check-in link.' }, { status: 400 })
  return NextResponse.json({ url })
}
