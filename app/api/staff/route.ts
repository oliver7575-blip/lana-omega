import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { normalizePhone } from '@/lib/phone'
import { deleteCleaner, saveCleanerLogin } from '@/lib/cleaner-account'

/** Roles you can give a new account: Owner and Admin use the panel; Cleaning gets the cleaner page only. */
const PANEL_ROLES = ['owner', 'admin']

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

  return NextResponse.json({
    staff: [
      ...(staff ?? []),
      ...(cleaners ?? []).map((c) => ({ id: c.id, email: c.username, full_name: c.name, role: 'cleaning', phone: c.phone, created_at: c.created_at })),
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
  }
  const { email, password, fullName, role } = body

  // Cleaning: a cleaner (Cleaning panel → Cleaning staff) with a username + password for the cleaner page.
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

  if (!email || !password) {
    return NextResponse.json({ error: 'email and password are required' }, { status: 400 })
  }
  const staffPhone = normalizePhone(body.phone)
  if (staffPhone.length < 8) {
    return NextResponse.json({ error: 'Enter the full phone number including country code, e.g. +52 958 123 4567' }, { status: 400 })
  }

  if (!role || !PANEL_ROLES.includes(role)) {
    return NextResponse.json({ error: 'Choose a role: Owner, Admin or Cleaning' }, { status: 400 })
  }
  const finalRole = role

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
