import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

/** Whether this hotel runs maintenance on a sister hotel's WhatsApp account (e.g. Lalo → Soirée). */
export async function GET() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: staff } = await supabase.from('staff_users').select('tenant_id').eq('auth_uid', user.id).single()
  if (!staff) return NextResponse.json({ shared: false })
  const { data: t } = await supabase.from('tenants').select('maintenance_home_tenant_id').eq('id', staff.tenant_id).maybeSingle()
  const homeId = t?.maintenance_home_tenant_id as string | null
  if (!homeId || homeId === staff.tenant_id) return NextResponse.json({ shared: false })
  const { data: home } = await supabase.from('tenants').select('name').eq('id', homeId).maybeSingle()
  return NextResponse.json({ shared: true, homeName: (home?.name as string) || 'the main hotel' })
}
