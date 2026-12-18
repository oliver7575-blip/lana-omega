import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'

/** What Observer accounts did: owners and admins only. GET ?email=…&limit=… */
export async function GET(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: me } = await supabase.from('staff_users').select('role').eq('auth_uid', user.id).limit(1)
  if (!me?.[0] || !['owner', 'admin'].includes(me[0].role)) return NextResponse.json({ error: 'Owners and admins only' }, { status: 403 })

  const url = new URL(request.url)
  const email = url.searchParams.get('email')?.trim().toLowerCase()
  const limit = Math.min(Number(url.searchParams.get('limit')) || 300, 1000)
  const db = createServiceClient()
  let q = db.from('observer_activity_log').select('id, created_at, email, kind, method, path, query, ip, user_agent').order('created_at', { ascending: false }).limit(limit)
  if (email) q = q.ilike('email', email)
  const { data, error } = await q
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const { data: emails } = await db.from('observer_activity_log').select('email').limit(2000)
  return NextResponse.json({ rows: data ?? [], observers: Array.from(new Set((emails ?? []).map((r) => r.email).filter(Boolean))) })
}
