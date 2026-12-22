import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'

/** Switch Lana off (or back on) for one email conversation, i.e. one sender address. POST { address, off } */
export async function POST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: staff } = await supabase.from('staff_users').select('tenant_id, email, full_name').eq('auth_uid', user.id).single()
  if (!staff) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { address, off } = (await request.json().catch(() => ({}))) as { address?: string; off?: boolean }
  const a = (address ?? '').trim().toLowerCase()
  if (!a || !a.includes('@')) return NextResponse.json({ error: 'Missing email address' }, { status: 400 })

  const db = createServiceClient()
  if (off) {
    const { error } = await db.from('email_lana_off').upsert({ tenant_id: staff.tenant_id, address: a, created_by: (staff.full_name as string) || (staff.email as string) }, { onConflict: 'tenant_id,address' })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  } else {
    const { error } = await db.from('email_lana_off').delete().eq('tenant_id', staff.tenant_id).eq('address', a)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }
  return NextResponse.json({ ok: true, off: !!off })
}
