import { createClient } from './supabase/server'
import { createServiceClient } from './supabase/service'
import type { CleaningStaffRow } from './cleaning-requests'

export type AppRole = 'cleaner' | 'maintenance'

/**
 * The signed-in staff-app user (a cleaner-only or maintenance-only login) and a service client for their hotel.
 * Null for anyone else. Everything the staff app reads goes through here, filtered to what they may see.
 * A maintenance login gets the same shape (no rooms, never clocked in) plus `role: 'maintenance'`.
 */
export async function cleanerSession(): Promise<{ db: ReturnType<typeof createServiceClient>; staff: CleaningStaffRow; role: AppRole; hotels: string[] | null } | null> {
  const { data: { user } } = await (await createClient()).auth.getUser()
  const meta = (user?.app_metadata ?? {}) as { role?: string; maintenance_staff_id?: string; tenant_id?: string; hotels?: string[] }
  // Hotels this login may see (Soirée / Lalo / both). None saved = all of the group.
  const hotels = Array.isArray(meta.hotels) && meta.hotels.length ? meta.hotels : null
  if (!user || (meta.role !== 'cleaner' && meta.role !== 'maintenance')) return null
  const db = createServiceClient()
  if (meta.role === 'maintenance') {
    if (!meta.maintenance_staff_id) return null
    const { data: m } = await db.from('maintenance_staff').select('id, tenant_id, name, phone, active').eq('id', meta.maintenance_staff_id).maybeSingle()
    if (!m || !m.active) return null
    const staff = {
      id: m.id, tenant_id: m.tenant_id, name: m.name, phone: m.phone, active: true, language: 'es',
      work_start: '', work_end: '', weekly_days_off: [], unavailable_from: null, unavailable_until: null,
      room_ids: [], clocked_in: false, clocked_in_at: null, access_token: '',
    } as CleaningStaffRow
    return { db, staff, role: 'maintenance', hotels }
  }
  const { data } = await db.from('cleaning_staff').select('*').eq('auth_uid', user.id).maybeSingle()
  if (!data || !data.active) return null
  return { db, staff: data as CleaningStaffRow, role: 'cleaner', hotels }
}
