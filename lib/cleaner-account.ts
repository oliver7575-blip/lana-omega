import type { SupabaseClient } from '@supabase/supabase-js'
import { cleanUsername, cleanerEmail } from './cleaner-login'

/**
 * Creates or updates a cleaner's login (username + password). The account is cleaner-only (app_metadata.role =
 * 'cleaner'): it opens /cleaner and nothing else, and has no staff_users row, so it can't read hotel data.
 * `db` must be the service client.
 */
export async function saveCleanerLogin(
  db: SupabaseClient,
  row: { id: string; tenant_id: string; auth_uid: string | null; username: string | null },
  input: { username?: string; password?: string }
): Promise<{ ok: true; username: string } | { ok: false; error: string }> {
  const username = cleanUsername(input.username ?? row.username ?? '')
  const password = input.password ?? ''
  if (username.length < 3) return { ok: false, error: 'Username must be at least 3 letters or numbers (no spaces)' }
  if (password && password.length < 6) return { ok: false, error: 'Password must be at least 6 characters' }
  const taken = (m: string) => (/already|registered|exists/i.test(m) ? 'That username is taken — choose another' : m)
  const appMeta = { role: 'cleaner', tenant_id: row.tenant_id, cleaning_staff_id: row.id }

  if (row.auth_uid) {
    const patch: Record<string, unknown> = { app_metadata: appMeta }
    if (password) patch.password = password
    if (username !== row.username) {
      patch.email = cleanerEmail(username)
      patch.email_confirm = true
    }
    const { error } = await db.auth.admin.updateUserById(row.auth_uid, patch)
    if (error) return { ok: false, error: taken(error.message) }
    await db.from('cleaning_staff').update({ username }).eq('id', row.id)
    return { ok: true, username }
  }

  if (!password) return { ok: false, error: 'Choose a password' }
  const { data, error } = await db.auth.admin.createUser({ email: cleanerEmail(username), password, email_confirm: true, app_metadata: appMeta })
  if (error || !data.user) return { ok: false, error: taken(error?.message ?? 'Could not create the login') }
  await db.from('cleaning_staff').update({ auth_uid: data.user.id, username }).eq('id', row.id)
  return { ok: true, username }
}

/** Removes a cleaner and their (cleaner-only) login. `db` must be the service client. */
export async function deleteCleaner(db: SupabaseClient, id: string, tenantId: string): Promise<{ ok: boolean; error?: string }> {
  const { data: row } = await db.from('cleaning_staff').select('auth_uid').eq('id', id).eq('tenant_id', tenantId).maybeSingle()
  if (!row) return { ok: false, error: 'Staff member not found' }
  const { error } = await db.from('cleaning_staff').delete().eq('id', id)
  if (error) return { ok: false, error: error.message }
  if (row.auth_uid) {
    const { data: u } = await db.auth.admin.getUserById(row.auth_uid as string)
    if ((u.user?.app_metadata as { role?: string } | undefined)?.role === 'cleaner') await db.auth.admin.deleteUser(row.auth_uid as string)
  }
  return { ok: true }
}
