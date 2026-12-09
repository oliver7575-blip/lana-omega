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
  input: { username?: string; password?: string; hotels?: string[] }
): Promise<{ ok: true; username: string } | { ok: false; error: string }> {
  const username = cleanUsername(input.username ?? row.username ?? '')
  const password = input.password ?? ''
  if (username.length < 3) return { ok: false, error: 'Username must be at least 3 letters or numbers (no spaces)' }
  if (password && password.length < 6) return { ok: false, error: 'Password must be at least 6 characters' }
  const taken = (m: string) => (/already|registered|exists/i.test(m) ? 'That username is taken — choose another' : m)
  const appMeta = { role: 'cleaner', tenant_id: row.tenant_id, cleaning_staff_id: row.id }

  if (row.auth_uid) {
    // Keep what else is on the login (e.g. which hotels she works at).
    const { data: cur } = await db.auth.admin.getUserById(row.auth_uid)
    const patch: Record<string, unknown> = { app_metadata: { ...(cur.user?.app_metadata ?? {}), ...appMeta, ...(input.hotels ? { hotels: input.hotels } : {}) } }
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
  const { data, error } = await db.auth.admin.createUser({ email: cleanerEmail(username), password, email_confirm: true, app_metadata: { ...appMeta, ...(input.hotels?.length ? { hotels: input.hotels } : {}) } })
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

/**
 * A maintenance login (username + password) for the staff app. Linked to the maintenance staff member by phone
 * when they already exist (Maintenance → Staff), otherwise the staff member is added. The link lives on the login
 * (app_metadata.maintenance_staff_id); the account has no staff_users row, so it can't read hotel data.
 */
export async function createMaintenanceLogin(
  db: SupabaseClient,
  tenantId: string,
  input: { name: string; phone: string; username: string; password: string }
): Promise<{ ok: true; username: string; staffId: string } | { ok: false; error: string }> {
  const username = cleanUsername(input.username)
  if (username.length < 3) return { ok: false, error: 'Username must be at least 3 letters or numbers (no spaces)' }
  if (input.password.length < 6) return { ok: false, error: 'Password must be at least 6 characters' }
  const { data: all } = await db.from('maintenance_staff').select('id, phone').eq('tenant_id', tenantId)
  const digits = (p: string) => p.replace(/\D/g, '').slice(-10)
  let staffId = (all ?? []).find((s) => digits(String(s.phone)) === digits(input.phone))?.id as string | undefined
  let created = false
  if (!staffId) {
    const { data, error } = await db.from('maintenance_staff').insert({ tenant_id: tenantId, name: input.name, phone: input.phone, active: true }).select('id').single()
    if (error || !data) return { ok: false, error: error?.message ?? 'Could not add the maintenance staff member' }
    staffId = data.id as string
    created = true
  }
  if ((await maintenanceLogins(db, tenantId)).some((l) => l.staffId === staffId)) return { ok: false, error: 'This maintenance staff member already has a login' }
  const { data, error } = await db.auth.admin.createUser({
    email: cleanerEmail(username),
    password: input.password,
    email_confirm: true,
    app_metadata: { role: 'maintenance', tenant_id: tenantId, maintenance_staff_id: staffId, username },
  })
  if (error || !data.user) {
    if (created) await db.from('maintenance_staff').delete().eq('id', staffId)
    return { ok: false, error: /already|registered|exists/i.test(error?.message ?? '') ? 'That username is taken — choose another' : error?.message ?? 'Could not create the login' }
  }
  return { ok: true, username, staffId }
}

/** The hotel's maintenance logins. */
export async function maintenanceLogins(db: SupabaseClient, tenantId: string) {
  const out: { authUid: string; staffId: string; username: string; createdAt: string }[] = []
  for (let page = 1; page <= 10; page++) {
    const { data } = await db.auth.admin.listUsers({ page, perPage: 1000 })
    const users = data?.users ?? []
    for (const u of users) {
      const m = (u.app_metadata ?? {}) as { role?: string; tenant_id?: string; maintenance_staff_id?: string; username?: string }
      if (m.role === 'maintenance' && m.tenant_id === tenantId && m.maintenance_staff_id) {
        out.push({ authUid: u.id, staffId: m.maintenance_staff_id, username: m.username ?? '', createdAt: u.created_at })
      }
    }
    if (users.length < 1000) break
  }
  return out
}

/** Removes a maintenance login only — the staff member stays in Maintenance (WhatsApp tasks keep working). */
export async function deleteMaintenanceLogin(db: SupabaseClient, tenantId: string, staffId: string): Promise<{ ok: boolean; error?: string }> {
  const login = (await maintenanceLogins(db, tenantId)).find((l) => l.staffId === staffId)
  if (!login) return { ok: false, error: 'Login not found' }
  const { error } = await db.auth.admin.deleteUser(login.authUid)
  return error ? { ok: false, error: error.message } : { ok: true }
}

/**
 * Creates or updates the login of an EXISTING maintenance staff member (username + password + which hotels they see).
 * The login is maintenance-only (app_metadata.role = 'maintenance'), linked by maintenance_staff_id, no staff_users row.
 */
export async function saveMaintenanceLogin(
  db: SupabaseClient,
  tenantId: string,
  staffId: string,
  input: { username?: string; password?: string; hotels?: string[] }
): Promise<{ ok: true; username: string } | { ok: false; error: string }> {
  const { data: staff } = await db.from('maintenance_staff').select('id, name').eq('id', staffId).eq('tenant_id', tenantId).maybeSingle()
  if (!staff) return { ok: false, error: 'Staff member not found' }
  const existing = (await maintenanceLogins(db, tenantId)).find((l) => l.staffId === staffId)
  const username = cleanUsername(input.username ?? existing?.username ?? '')
  const password = input.password ?? ''
  if (username.length < 3) return { ok: false, error: 'Username must be at least 3 letters or numbers (no spaces)' }
  if (password && password.length < 6) return { ok: false, error: 'Password must be at least 6 characters' }
  const taken = (m: string) => (/already|registered|exists/i.test(m) ? 'That username is taken — choose another' : m)
  const appMeta = { role: 'maintenance', tenant_id: tenantId, maintenance_staff_id: staffId, username }

  if (existing) {
    const { data: cur } = await db.auth.admin.getUserById(existing.authUid)
    const patch: Record<string, unknown> = { app_metadata: { ...(cur.user?.app_metadata ?? {}), ...appMeta, ...(input.hotels ? { hotels: input.hotels } : {}) } }
    if (password) patch.password = password
    if (username !== existing.username) {
      patch.email = cleanerEmail(username)
      patch.email_confirm = true
    }
    const { error } = await db.auth.admin.updateUserById(existing.authUid, patch)
    return error ? { ok: false, error: taken(error.message) } : { ok: true, username }
  }
  if (!password) return { ok: false, error: 'Choose a password' }
  const { error } = await db.auth.admin.createUser({
    email: cleanerEmail(username),
    password,
    email_confirm: true,
    app_metadata: { ...appMeta, ...(input.hotels?.length ? { hotels: input.hotels } : {}) },
  })
  return error ? { ok: false, error: taken(error.message) } : { ok: true, username }
}
