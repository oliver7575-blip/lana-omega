import { NextResponse } from 'next/server'
import { cleaningCaller } from '@/lib/cleaning-auth'
import { cleanCleaningStaff, type CleaningStaffInput } from '@/lib/cleaning-staff'

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await cleaningCaller()
  if ('error' in c) return c.error
  const { values, error } = cleanCleaningStaff((await request.json()) as CleaningStaffInput, true)
  if (error) return NextResponse.json({ error }, { status: 400 })
  const { data, error: dbError } = await c.supabase.from('cleaning_staff').update(values!).eq('id', id).select().single()
  if (dbError) return NextResponse.json({ error: dbError.message }, { status: 500 })
  return NextResponse.json({ staff: data })
}

export async function DELETE(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await cleaningCaller()
  if ('error' in c) return c.error
  const { error } = await c.supabase.from('cleaning_staff').delete().eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
