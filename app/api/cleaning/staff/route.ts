import { NextResponse } from 'next/server'
import { cleaningCaller } from '@/lib/cleaning-auth'
import { cleanCleaningStaff, type CleaningStaffInput } from '@/lib/cleaning-staff'
import { createServiceClient } from '@/lib/supabase/service'
import { saveCleanerLogin } from '@/lib/cleaner-account'
import { hotelGroup, loginHotels } from '@/lib/hotel-group'

export async function GET() {
  const c = await cleaningCaller()
  if ('error' in c) return c.error
  const { data, error } = await c.supabase.from('cleaning_staff').select('*').order('name')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  // Which hotels each cleaner works at (saved on their login) + the hotels to choose from.
  const db = createServiceClient()
  const ids = (data ?? []).map((s) => s.auth_uid).filter(Boolean) as string[]
  const [hotels, group] = await Promise.all([loginHotels(db, ids), hotelGroup(db, c.tenantId)])
  return NextResponse.json({ staff: (data ?? []).map((s) => ({ ...s, hotels: s.auth_uid ? hotels[s.auth_uid as string] ?? null : null })), hotels: group })
}

export async function POST(request: Request) {
  const c = await cleaningCaller()
  if ('error' in c) return c.error
  const body = (await request.json()) as CleaningStaffInput & { username?: string; password?: string; hotels?: string[] }
  const { values, error } = cleanCleaningStaff(body, false)
  if (error) return NextResponse.json({ error }, { status: 400 })
  // Every cleaner gets a login: the people in this list are the people who sign in at /login.
  if (!body.password || body.password.length < 6) return NextResponse.json({ error: 'Choose a password of at least 6 characters' }, { status: 400 })
  const { data, error: dbError } = await c.supabase.from('cleaning_staff').insert({ tenant_id: c.tenantId, active: true, ...values }).select().single()
  if (dbError || !data) return NextResponse.json({ error: dbError?.message ?? 'Could not add' }, { status: 500 })
  const login = await saveCleanerLogin(createServiceClient(), data as never, { username: body.username || String(values!.name).split(' ')[0], password: body.password, hotels: Array.isArray(body.hotels) ? body.hotels : undefined })
  if (!login.ok) {
    await c.supabase.from('cleaning_staff').delete().eq('id', data.id)
    return NextResponse.json({ error: login.error }, { status: 400 })
  }
  return NextResponse.json({ staff: { ...data, username: login.username } })
}
