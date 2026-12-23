import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { normalizePhone } from '@/lib/phone'
import { createMaintenanceLogin, deleteCleaner, deleteMaintenanceLogin, maintenanceLogins, saveCleanerLogin } from '@/lib/cleaner-account'

/** Roles you can give a new account: Owner and Admin use the panel; Cleaning gets the cleaner page only. */
const PANEL_ROLES = ['owner', 'admin', 'employee', 'observer']

export async function GET() {
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { data: staff, error } = await supabase
    .from('staff_users')
    .select('id, email, full_name, role, phone, created_at')
    .order('created_at', { ascending: true })

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  // Cleaning staff with a login show up here too (role "cleaning").
  const { data: cleaners } = await supabase
    .from('cleaning_staff')
    .select('id, name, username, phone, created_at')
    .not('auth_uid', 'is', null)
    .order('created_at', { ascending: true })

  // Maintenance staff with a login for the staff app (role "maintenance").
  const { data: me } = await supabase.from('staff_users').select('tenant_id').eq('auth_uid', user.id).maybeSingle()
  let maint: { id: string; email: string; full_name: string; role: string; phone: string; created_at: string }[] = []
  if (me?.tenant_id) {
    const db = createServiceClient()
    const logins = await maintenanceLogins(db, me.tenant_id as string).catch(() => [])
    if (logins.length) {
      const { data: rows } = await db.from('maintenance_staff').select('id, name, phone').in('id', logins.map((l) => l.staffId))
      maint = logins.map((l) => {
        const r = (rows ?? []).find((x) => x.id === l.staffId)
        return { id: l.staffId, email: l.username, full_name: String(r?.name ?? ''), role: 'maintenance', phone: String(r?.phone ?? ''), created_at: l.createdAt }
      })
    }
  }

  return NextResponse.json({
    staff: [
      ...(staff ?? []),
      ...(cleaners ?? []).map((c) => ({ id: c.id, email: c.username, full_name: c.name, role: 'cleaning', phone: c.phone, created_at: c.created_at })),
      ...maint,
    ],
  })
}

export async function POST(request: Request) {
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { data: callerRow } = await supabase
    .from('staff_users')
    .select('role, tenant_id')
    .eq('auth_uid', user.id)
    .single()

  if (!callerRow || !['owner', 'admin'].includes(callerRow.role)) {
    return NextResponse.json(
      { error: 'Only owners or admins can invite staff' },
      { status: 403 }
    )
  }

  const body = (await request.json()) as {
    email?: string
    password?: string
    fullName?: string
    role?: string
    phone?: string
    username?: string
    hotelIds?: string[]
  }
  const { email, password, fullName, role } = body

  // Cleaning: a cleaner (Cleaning panel → Cleaning staff) with a username + password for the cleaner page.
  if (role === 'cleaning' || role === 'maintenance') {
    return NextResponse.json({ error: 'Cleaning and maintenance staff are added under Maintenance/Cleaning.' }, { status: 400 })
  }
  if (role === 'cleaning') {
    if (!fullName?.trim()) return NextResponse.json({ error: 'Full name is required' }, { status: 400 })
    const phone = normalizePhone(body.phone)
    if (phone.length < 8) return NextResponse.json({ error: 'Enter the full WhatsApp number including country code, e.g. +52 958 123 4567' }, { status: 400 })
    if (!password || password.length < 6) return NextResponse.json({ error: 'Password must be at least 6 characters' }, { status: 400 })
    const db = createServiceClient()
    const { data: cleaner, error: insertError } = await db
      .from('cleaning_staff')
      .insert({ tenant_id: callerRow.tenant_id, name: fullName.trim(), phone, active: true })
      .select('id, tenant_id, auth_uid, username')
      .single()
    if (insertError || !cleaner) return NextResponse.json({ error: insertError?.message ?? 'Could not add the cleaner' }, { status: 500 })
    const login = await saveCleanerLogin(db, cleaner as never, { username: body.username, password })
    if (!login.ok) {
      await db.from('cleaning_staff').delete().eq('id', cleaner.id)
      return NextResponse.json({ error: login.error }, { status: 400 })
    }
    return NextResponse.json({ staff: { id: cleaner.id, full_name: fullName.trim(), email: login.username, role: 'cleaning' } })
  }

  // Maintenance: a maintenance staff member with a username + password for the staff app.
  if (role === 'maintenance') {
    if (!fullName?.trim()) return NextResponse.json({ error: 'Full name is required' }, { status: 400 })
    const phone = normalizePhone(body.phone)
    if (phone.length < 8) return NextResponse.json({ error: 'Enter the full WhatsApp number including country code, e.g. +52 958 123 4567' }, { status: 400 })
    if (!password) return NextResponse.json({ error: 'Choose a password' }, { status: 400 })
    const r = await createMaintenanceLogin(createServiceClient(), callerRow.tenant_id as string, {
      name: fullName.trim(), phone, username: body.username || fullName.trim().split(' ')[0], password,
    })
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 })
    return NextResponse.json({ staff: { id: r.staffId, full_name: fullName.trim(), email: r.username, role: 'maintenance' } })
  }

  if (!email || !password) {
    return NextResponse.json({ error: 'email and password are required' }, { status: 400 })
  }
  const staffPhone = normalizePhone(body.phone)
  if (staffPhone.length < 8) {
    return NextResponse.json({ error: 'Enter the full phone number including country code, e.g. +52 958 123 4567' }, { status: 400 })
  }

  if (!role || !PANEL_ROLES.includes(role)) {
    return NextResponse.json({ error: 'Choose a role: Owner, Admin, Employee or Observer' }, { status: 400 })
  }
  const finalRole = role
  // Only an Owner can add Owners or Admins; an Admin can add Observers.
  if ((finalRole === 'owner' || finalRole === 'admin') && callerRow.role !== 'owner') {
    return NextResponse.json({ error: 'Only an Owner can add Owners or Admins.' }, { status: 403 })
  }
  if (finalRole === 'observer' && Array.isArray(body.hotelIds) && body.hotelIds.length === 0) {
    return NextResponse.json({ error: 'Choose at least one hotel for the Observer' }, { status: 400 })
  }

  const serviceClient = createServiceClient()

  // Same real gap as signup had: an email already registered anywhere on
  // the platform (another tenant's owner, existing staff elsewhere) would
  // otherwise surface Supabase's raw internal error instead of a clear one.
  const { data: existingStaff } = await serviceClient
    .from('staff_users')
    .select('id')
    .eq('email', email)
    .maybeSingle()

  if (existingStaff) {
    return NextResponse.json(
      { error: 'An account with this email already exists on the platform' },
      { status: 409 }
    )
  }

  const { data: newAuthUser, error: authError } = await serviceClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    // The Observer flag lives on the login itself, so the server can refuse every change before any route runs.
    // Employee is flagged the same way, so the server keeps them out of Maintenance, Cleaning, Shifts and Staff.
    ...(finalRole === 'observer' || finalRole === 'employee' ? { app_metadata: { role: finalRole } } : {}),
  })

  if (authError || !newAuthUser?.user) {
    return NextResponse.json(
      { error: `Failed to create account: ${authError?.message}` },
      { status: 500 }
    )
  }

  const { data: newStaffRow, error: staffError } = await serviceClient
    .from('staff_users')
    .insert({
      tenant_id: callerRow.tenant_id,
      auth_uid: newAuthUser.user.id,
      email,
      full_name: fullName ?? null,
      role: finalRole,
      phone: staffPhone,
    })
    .select()
    .single()

  if (staffError) {
    await serviceClient.auth.admin.deleteUser(newAuthUser.user.id)
    return NextResponse.json(
      { error: `Failed to create staff record: ${staffError.message}` },
      { status: 500 }
    )
  }

  // Observer: one login that can look at every hotel the creator picks (default: all of the creator's hotels).
  // A hotel is a staff_users row with the same login, which is also what makes the hotel switcher and Lalo's Sales appear.
  if (finalRole === 'observer') {
    const { data: mine } = await supabase.rpc('my_tenants')
    const allowed = ((mine ?? []) as { tenant_id: string; role: string }[]).filter((t) => ['owner', 'admin'].includes(t.role)).map((t) => t.tenant_id)
    const wanted = Array.isArray(body.hotelIds) && body.hotelIds.length ? body.hotelIds : allowed
    for (const tenantId of wanted.filter((id) => allowed.includes(id) && id !== callerRow.tenant_id)) {
      await serviceClient.from('staff_users').insert({
        tenant_id: tenantId,
        auth_uid: newAuthUser.user.id,
        email,
        full_name: fullName ?? null,
        role: 'observer',
        phone: staffPhone,
      })
    }
    // Chosen hotels without the creator's current one: the first row was made for the current hotel, so remove it again.
    if (Array.isArray(body.hotelIds) && body.hotelIds.length && !body.hotelIds.includes(callerRow.tenant_id as string)) {
      await serviceClient.from('staff_users').delete().eq('id', newStaffRow.id)
    }
  }

  return NextResponse.json({ staff: newStaffRow })
}

export async function DELETE(request: Request) {
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { data: callerRow } = await supabase
    .from('staff_users')
    .select('id, role, tenant_id')
    .eq('auth_uid', user.id)
    .single()

  if (!callerRow || !['owner', 'admin'].includes(callerRow.role)) {
    return NextResponse.json(
      { error: 'Only owners or admins can remove staff' },
      { status: 403 }
    )
  }

  const { staffId, role: targetKind } = (await request.json()) as { staffId?: string; role?: string }
  if (!staffId) {
    return NextResponse.json({ error: 'staffId is required' }, { status: 400 })
  }

  if (targetKind === 'maintenance') {
    const r = await deleteMaintenanceLogin(createServiceClient(), callerRow.tenant_id as string, staffId)
    return r.ok ? NextResponse.json({ success: true }) : NextResponse.json({ error: r.error }, { status: 400 })
  }
  if (targetKind === 'cleaning') {
    const r = await deleteCleaner(createServiceClient(), staffId, callerRow.tenant_id as string)
    return r.ok ? NextResponse.json({ success: true }) : NextResponse.json({ error: r.error }, { status: 400 })
  }

  if (staffId === callerRow.id) {
    return NextResponse.json({ error: 'You cannot remove your own account' }, { status: 400 })
  }

  const serviceClient = createServiceClient()

  const { data: targetRow, error: fetchError } = await serviceClient
    .from('staff_users')
    .select('id, auth_uid, role, tenant_id')
    .eq('id', staffId)
    .single()

  if (fetchError || !targetRow) {
    return NextResponse.json({ error: 'Staff member not found' }, { status: 404 })
  }

  if (targetRow.tenant_id !== callerRow.tenant_id) {
    return NextResponse.json({ error: 'Staff member not found' }, { status: 404 })
  }

  // Only an Owner can remove Owners or Admins; an Admin can remove Observers.
  if ((targetRow.role === 'owner' || targetRow.role === 'admin') && callerRow.role !== 'owner') {
    return NextResponse.json({ error: 'Only an Owner can remove Owners or Admins.' }, { status: 403 })
  }

  if (targetRow.role === 'owner') {
    const { count } = await serviceClient
      .from('staff_users')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', callerRow.tenant_id)
      .eq('role', 'owner')

    if ((count ?? 0) <= 1) {
      return NextResponse.json(
        { error: 'Cannot remove the last owner of a tenant' },
        { status: 400 }
      )
    }
  }

  const { error: deleteError } = await serviceClient
    .from('staff_users')
    .delete()
    .eq('id', staffId)

  if (deleteError) {
    return NextResponse.json({ error: deleteError.message }, { status: 500 })
  }

  // Only delete the login itself if it no longer belongs to any hotel —
  // one person can work for several hotels.
  const { count: otherHotels } = await serviceClient
    .from('staff_users')
    .select('id', { count: 'exact', head: true })
    .eq('auth_uid', targetRow.auth_uid)
  if (!otherHotels) await serviceClient.auth.admin.deleteUser(targetRow.auth_uid)

  return NextResponse.json({ success: true })
}

/** Change a panel login's role (Owner / Admin / Observer). Owners only. PATCH { staffId, role } */
export async function PATCH(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: callerRow } = await supabase.from('staff_users').select('id, role, tenant_id').eq('auth_uid', user.id).single()
  if (!callerRow || callerRow.role !== 'owner') {
    return NextResponse.json({ error: 'Only an Owner can change roles' }, { status: 403 })
  }

  const { staffId, role } = (await request.json().catch(() => ({}))) as { staffId?: string; role?: string }
  if (!staffId || !role || !PANEL_ROLES.includes(role)) {
    return NextResponse.json({ error: 'Choose Owner, Admin, Employee or Observer' }, { status: 400 })
  }
  if (staffId === callerRow.id) return NextResponse.json({ error: 'You cannot change your own role' }, { status: 400 })

  const db = createServiceClient()
  const { data: target } = await db.from('staff_users').select('id, auth_uid, role, tenant_id').eq('id', staffId).single()
  if (!target || target.tenant_id !== callerRow.tenant_id) return NextResponse.json({ error: 'Staff member not found' }, { status: 404 })
  if (target.role === role) return NextResponse.json({ success: true, unchanged: true })
  if (!PANEL_ROLES.includes(target.role)) return NextResponse.json({ error: 'Cleaning and maintenance logins have no panel role to change' }, { status: 400 })

  if (target.role === 'owner') {
    const { count } = await db.from('staff_users').select('id', { count: 'exact', head: true }).eq('tenant_id', callerRow.tenant_id).eq('role', 'owner')
    if ((count ?? 0) <= 1) return NextResponse.json({ error: 'Cannot change the last owner of a hotel' }, { status: 400 })
  }

  // The same Observer login in other hotels the caller owns changes together (Owner roles only ever change here).
  let ids = [target.id as string]
  if (target.role !== 'owner' && role !== 'owner') {
    const { data: mine } = await supabase.rpc('my_tenants')
    const owned = ((mine ?? []) as { tenant_id: string; role: string }[]).filter((t) => t.role === 'owner').map((t) => t.tenant_id)
    const { data: rows } = await db.from('staff_users').select('id, role, tenant_id').eq('auth_uid', target.auth_uid)
    ids = (rows ?? []).filter((r) => owned.includes(r.tenant_id as string) && PANEL_ROLES.includes(r.role as string) && r.role !== 'owner').map((r) => r.id as string)
    if (!ids.includes(target.id as string)) ids.push(target.id as string)
  }

  const { error: upErr } = await db.from('staff_users').update({ role }).in('id', ids)
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })

  // The read-only flag lives on the login itself: set for Observer, cleared for anything else.
  const { error: metaErr } = await db.auth.admin.updateUserById(target.auth_uid as string, { app_metadata: { role: role === 'observer' || role === 'employee' ? role : null } })
  if (metaErr) return NextResponse.json({ error: `Role saved, but the read-only flag could not be updated: ${metaErr.message}` }, { status: 500 })

  return NextResponse.json({ success: true })
}
