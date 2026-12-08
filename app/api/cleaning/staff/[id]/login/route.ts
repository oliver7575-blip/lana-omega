import { NextResponse } from 'next/server'
import { cleaningCaller } from '@/lib/cleaning-auth'
import { createServiceClient } from '@/lib/supabase/service'
import { cleanUsername, cleanerEmail } from '@/lib/cleaner-login'

/**
 * Creates a cleaner's login (username + password), or sets a new password / username on an existing one.
 * The account can only open the cleaner page (/cleaner), never the admin panel.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await cleaningCaller()
  if ('error' in c) return c.error
  // RLS: only staff of this hotel can see this cleaner.
  const { data: row } = await c.supabase.from('cleaning_staff').select('id, tenant_id, auth_uid, username').eq('id', id).maybeSingle()
  if (!row) return NextResponse.json({ error: 'Staff member not found' }, { status: 404 })

  const body = (await request.json().catch(() => ({}))) as { username?: string; password?: string }
  const username = cleanUsername(body.username ?? row.username ?? '')
  const password = body.password ?? ''
  if (username.length < 3) return NextResponse.json({ error: 'Username must be at least 3 letters or numbers (no spaces)' }, { status: 400 })
  if (password && password.length < 6) return NextResponse.json({ error: 'Password must be at least 6 characters' }, { status: 400 })

  const db = createServiceClient()
  const appMeta = { role: 'cleaner', tenant_id: row.tenant_id, cleaning_staff_id: row.id }

  if (row.auth_uid) {
    const patch: Record<string, unknown> = { app_metadata: appMeta }
    if (password) patch.password = password
    if (username !== row.username) patch.email = cleanerEmail(username)
    if (patch.email) patch.email_confirm = true
    const { error } = await db.auth.admin.updateUserById(row.auth_uid as string, patch)
    if (error) return NextResponse.json({ error: /already|registered|exists/i.test(error.message) ? 'That username is taken — choose another' : error.message }, { status: 400 })
    await db.from('cleaning_staff').update({ username }).eq('id', row.id)
    return NextResponse.json({ ok: true, username })
  }

  if (!password) return NextResponse.json({ error: 'Choose a password' }, { status: 400 })
  const { data, error } = await db.auth.admin.createUser({ email: cleanerEmail(username), password, email_confirm: true, app_metadata: appMeta })
  if (error || !data.user) {
    return NextResponse.json({ error: error && /already|registered|exists/i.test(error.message) ? 'That username is taken — choose another' : error?.message ?? 'Could not create the login' }, { status: 400 })
  }
  await db.from('cleaning_staff').update({ auth_uid: data.user.id, username }).eq('id', row.id)
  return NextResponse.json({ ok: true, username })
}
