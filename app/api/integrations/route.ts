import { ownerOnly } from '@/lib/owner-only'
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

export async function GET() {
  const notOwner = await ownerOnly()
  if (notOwner) return notOwner
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { data, error } = await supabase
    .from('tenant_integrations')
    .select('integration_type, status, config, connected_at, last_checked_at, last_check_ok, last_error')

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ integrations: data })
}
