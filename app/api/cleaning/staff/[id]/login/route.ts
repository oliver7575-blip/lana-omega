import { NextResponse } from 'next/server'
import { cleaningCaller } from '@/lib/cleaning-auth'
import { createServiceClient } from '@/lib/supabase/service'
import { saveCleanerLogin } from '@/lib/cleaner-account'

/** Creates a cleaner's login (username + password), or sets a new password / username on an existing one. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await cleaningCaller()
  if ('error' in c) return c.error
  // RLS: only staff of this hotel can see this cleaner.
  const { data: row } = await c.supabase.from('cleaning_staff').select('id, tenant_id, auth_uid, username').eq('id', id).maybeSingle()
  if (!row) return NextResponse.json({ error: 'Staff member not found' }, { status: 404 })
  const body = (await request.json().catch(() => ({}))) as { username?: string; password?: string }
  const r = await saveCleanerLogin(createServiceClient(), row as never, body)
  return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: 400 })
}
