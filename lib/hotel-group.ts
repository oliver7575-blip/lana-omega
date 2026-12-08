import type { SupabaseClient } from '@supabase/supabase-js'

export interface GroupHotel { id: string; name: string }

/** The hotels that share staff with this one (sister hotels via maintenance_home_tenant_id): own hotel first. */
export async function hotelGroup(db: SupabaseClient, tenantId: string): Promise<GroupHotel[]> {
  const { data: me } = await db.from('tenants').select('id, name, maintenance_home_tenant_id').eq('id', tenantId).maybeSingle()
  const home = (me?.maintenance_home_tenant_id as string | null) || tenantId
  const { data } = await db.from('tenants').select('id, name').or(`id.eq.${home},maintenance_home_tenant_id.eq.${home}`).order('created_at')
  const list = (data ?? []).map((t) => ({ id: String(t.id), name: String(t.name) }))
  return [...list.filter((h) => h.id === tenantId), ...list.filter((h) => h.id !== tenantId)]
}

/** Which of the group's hotels a staff login may see. No choice saved = all of them. */
export function allowedHotels(group: GroupHotel[], chosen: string[] | null | undefined): GroupHotel[] {
  if (!chosen?.length) return group
  const ok = group.filter((h) => chosen.includes(h.id))
  return ok.length ? ok : group
}

/** Saves a cleaner's hotels on their login (app_metadata.hotels), keeping everything else on it. */
export async function setLoginHotels(db: SupabaseClient, authUid: string, hotels: string[]) {
  const { data } = await db.auth.admin.getUserById(authUid)
  const meta = (data.user?.app_metadata ?? {}) as Record<string, unknown>
  await db.auth.admin.updateUserById(authUid, { app_metadata: { ...meta, hotels } })
}

/** The saved hotels for each login. */
export async function loginHotels(db: SupabaseClient, authUids: string[]): Promise<Record<string, string[] | null>> {
  const out: Record<string, string[] | null> = {}
  await Promise.all(
    authUids.map(async (id) => {
      const { data } = await db.auth.admin.getUserById(id)
      const h = (data.user?.app_metadata as { hotels?: string[] } | undefined)?.hotels
      out[id] = Array.isArray(h) && h.length ? h : null
    })
  )
  return out
}

/** The hotel whose team (cleaning_staff / maintenance_staff) works here: the home hotel for a sister hotel. */
export async function staffHomeTenant(db: SupabaseClient, tenantId: string): Promise<string> {
  const { data } = await db.from('tenants').select('maintenance_home_tenant_id').eq('id', tenantId).maybeSingle()
  return (data?.maintenance_home_tenant_id as string | null) || tenantId
}
