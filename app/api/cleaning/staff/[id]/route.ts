import { NextResponse } from 'next/server'
import { cleaningCaller } from '@/lib/cleaning-auth'
import { cleanCleaningStaff, type CleaningStaffInput } from '@/lib/cleaning-staff'
import { createServiceClient } from '@/lib/supabase/service'
import { clockIn, clockOut, type CleaningStaffRow } from '@/lib/cleaning-requests'

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await cleaningCaller()
  if ('error' in c) return c.error
  const body = (await request.json()) as CleaningStaffInput & { clock?: 'in' | 'out' }
  // Clock someone in or out from the panel (same as their own page): requests move to / away from them.
  if (body.clock === 'in' || body.clock === 'out') {
    const { data: row } = await c.supabase.from('cleaning_staff').select('*').eq('id', id).single()
    if (!row) return NextResponse.json({ error: 'Staff member not found' }, { status: 404 })
    const db = createServiceClient()
    if (body.clock === 'in') await clockIn(db, row as CleaningStaffRow)
    else await clockOut(db, row as CleaningStaffRow)
    return NextResponse.json({ ok: true })
  }
  const { values, error } = cleanCleaningStaff(body, true)
  if (error) return NextResponse.json({ error }, { status: 400 })
  const { data, error: dbError } = await c.supabase.from('cleaning_staff').update(values!).eq('id', id).select().single()
  if (dbError) return NextResponse.json({ error: dbError.message }, { status: 500 })
  return NextResponse.json({ staff: data })
}

export async function DELETE(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await cleaningCaller()
  if ('error' in c) return c.error
  const { data: row } = await c.supabase.from('cleaning_staff').select('auth_uid').eq('id', id).maybeSingle()
  const { error } = await c.supabase.from('cleaning_staff').delete().eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  // Their login goes too (only ever a cleaner-only account).
  if (row?.auth_uid) {
    const db = createServiceClient()
    const { data: u } = await db.auth.admin.getUserById(row.auth_uid as string)
    if ((u.user?.app_metadata as { role?: string } | undefined)?.role === 'cleaner') await db.auth.admin.deleteUser(row.auth_uid as string)
  }
  return NextResponse.json({ ok: true })
}
