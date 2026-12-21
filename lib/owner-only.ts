import { NextResponse } from 'next/server'
import { createClient } from './supabase/server'

/**
 * Settings and Integrations are for the hotel's Owner only (not Admins or Observers).
 * Returns a 403 response for anyone else, or null when the caller is an owner.
 */
export async function ownerOnly(): Promise<NextResponse | null> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  // One login can belong to several hotels: check the role in the hotel that is selected now.
  const { data: tenantId } = await supabase.rpc('current_tenant_id')
  const { data: row } = await supabase.from('staff_users').select('role').eq('auth_uid', user.id).eq('tenant_id', tenantId as string).maybeSingle()
  if (row?.role !== 'owner') return NextResponse.json({ error: 'Only an Owner can open Settings and Integrations.' }, { status: 403 })
  return null
}
