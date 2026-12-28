import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { pushToTenant } from '@/lib/push'
import { assistantName } from '@/lib/assistant-name'

async function caller() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data: staff } = await supabase.from('staff_users').select('tenant_id').eq('auth_uid', user.id).single()
  return staff ? { uid: user.id, tenantId: staff.tenant_id as string } : null
}

/** Saves this device's push subscription. */
export async function POST(request: Request) {
  const c = await caller()
  if (!c) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const b = (await request.json()) as { endpoint?: string; keys?: { p256dh?: string; auth?: string }; test?: boolean }
  if (b.test) {
    const r = await pushToTenant(c.tenantId, { title: await assistantName(createServiceClient(), c.tenantId), body: 'Notifications are working on this device ✓', url: '/inbox', tag: 'test' })
    return NextResponse.json(r)
  }
  if (!b.endpoint || !b.keys?.p256dh || !b.keys?.auth) return NextResponse.json({ error: 'Invalid subscription' }, { status: 400 })
  const db = createServiceClient()
  const { error } = await db.from('push_subscriptions').upsert(
    { tenant_id: c.tenantId, auth_uid: c.uid, endpoint: b.endpoint, p256dh: b.keys.p256dh, auth: b.keys.auth, user_agent: request.headers.get('user-agent')?.slice(0, 200) ?? null },
    { onConflict: 'endpoint' }
  )
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}

/** Removes this device's subscription. */
export async function DELETE(request: Request) {
  const c = await caller()
  if (!c) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { endpoint } = (await request.json()) as { endpoint?: string }
  if (endpoint) await createServiceClient().from('push_subscriptions').delete().eq('endpoint', endpoint).eq('tenant_id', c.tenantId)
  return NextResponse.json({ ok: true })
}
