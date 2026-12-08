import { createClient } from './supabase/server'
import { createServiceClient } from './supabase/service'
import type { CleaningStaffRow } from './cleaning-requests'

/**
 * The signed-in cleaner (a cleaner-only login) and a service client for their hotel. Null for anyone else.
 * Everything the cleaner app reads goes through here, filtered to what a cleaner may see.
 */
export async function cleanerSession() {
  const { data: { user } } = await (await createClient()).auth.getUser()
  if (!user || (user.app_metadata as { role?: string })?.role !== 'cleaner') return null
  const db = createServiceClient()
  const { data } = await db.from('cleaning_staff').select('*').eq('auth_uid', user.id).maybeSingle()
  if (!data || !data.active) return null
  return { db, staff: data as CleaningStaffRow }
}
