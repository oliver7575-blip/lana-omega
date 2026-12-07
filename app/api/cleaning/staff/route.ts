import { NextResponse } from 'next/server'
import { cleaningCaller } from '@/lib/cleaning-auth'
import { cleanCleaningStaff, type CleaningStaffInput } from '@/lib/cleaning-staff'

export async function GET() {
  const c = await cleaningCaller()
  if ('error' in c) return c.error
  const { data, error } = await c.supabase.from('cleaning_staff').select('*').order('name')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ staff: data ?? [] })
}

export async function POST(request: Request) {
  const c = await cleaningCaller()
  if ('error' in c) return c.error
  const { values, error } = cleanCleaningStaff((await request.json()) as CleaningStaffInput, false)
  if (error) return NextResponse.json({ error }, { status: 400 })
  const { data, error: dbError } = await c.supabase.from('cleaning_staff').insert({ tenant_id: c.tenantId, active: true, ...values }).select().single()
  if (dbError) return NextResponse.json({ error: dbError.message }, { status: 500 })
  return NextResponse.json({ staff: data })
}
