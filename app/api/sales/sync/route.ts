import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { cloudbedsForTenant } from '@/lib/cloudbeds-tenant'
import { syncRevenueCloudbeds } from '@/lib/cloudbeds-ops'

export const maxDuration = 60

/**
 * Loads or refreshes the signed-in hotel's sales from Cloudbeds, one slice per call:
 *   POST /api/sales/sync?offset=0  →  { nextOffset } (null when done)
 * The Sales page calls it until it is done.
 */
export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: staff } = await supabase.from('staff_users').select('tenant_id, role').eq('auth_uid', user.id).single()
  if (!staff || staff.role === 'observer') return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const db = createServiceClient()
  const cb = await cloudbedsForTenant(db, staff.tenant_id as string)
  if (!cb) return NextResponse.json({ error: 'Cloudbeds is not connected for this hotel' }, { status: 404 })
  const offset = Math.max(0, Number(new URL(request.url).searchParams.get('offset') ?? 0) || 0)
  try {
    return NextResponse.json(await syncRevenueCloudbeds(cb, staff.tenant_id as string, db, offset, 40))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'sync failed' }, { status: 502 })
  }
}
