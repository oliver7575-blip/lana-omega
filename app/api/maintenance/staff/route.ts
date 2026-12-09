import { NextResponse } from 'next/server'
import { maintenanceCaller } from '@/lib/maintenance-auth'
import { createServiceClient } from '@/lib/supabase/service'
import { hotelGroup, loginHotels } from '@/lib/hotel-group'
import { maintenanceLogins } from '@/lib/cleaner-account'
import { cleanStaff, type StaffInput } from '@/lib/maintenance-staff'

export async function GET() {
  const c = await maintenanceCaller()
  if ('error' in c) return c.error
  const { data, error } = await c.supabase.from('maintenance_staff').select('*').order('name')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  // Their app logins (username + which hotels they see), so the panel can show / create them.
  const db = createServiceClient()
  const logins = await maintenanceLogins(db, c.tenantId).catch(() => [])
  const [hotels, group] = await Promise.all([loginHotels(db, logins.map((l) => l.authUid)), hotelGroup(db, c.tenantId)])
  const staff = (data ?? []).map((s) => {
    const l = logins.find((x) => x.staffId === s.id)
    return { ...s, username: l?.username ?? null, has_login: Boolean(l), hotels: l ? hotels[l.authUid] ?? null : null }
  })
  return NextResponse.json({ staff, hotels: group })
}

export async function POST(request: Request) {
  const c = await maintenanceCaller()
  if ('error' in c) return c.error
  const { values, error } = cleanStaff((await request.json()) as StaffInput, false)
  if (error) return NextResponse.json({ error }, { status: 400 })
  const { data, error: dbError } = await c.supabase
    .from('maintenance_staff')
    .insert({ tenant_id: c.tenantId, active: true, ...values })
    .select()
    .single()
  if (dbError) return NextResponse.json({ error: dbError.message }, { status: 500 })
  return NextResponse.json({ staff: data })
}
