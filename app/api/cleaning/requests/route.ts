import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { closeRequest } from '@/lib/cleaning'

/** Marks a guest's cleaning request (towels, toilet paper…) as done. */
export async function POST(request: Request) {
  const db = await createClient()
  const { data: { user } } = await db.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: staff } = await db.from('staff_users').select('tenant_id').eq('auth_uid', user.id).single()
  if (!staff) return NextResponse.json({ error: 'No tenant record found' }, { status: 404 })
  const { id, kind } = (await request.json().catch(() => ({}))) as { id?: string; kind?: 'request' | 'escalation' }
  if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })
  const r = await closeRequest(db, staff.tenant_id as string, id, `${user.email ?? 'staff'} (Cleaning panel)`, kind === 'request' ? 'request' : 'escalation')
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 500 })
}
