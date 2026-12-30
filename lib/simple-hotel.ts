import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * "Simple" hotels (Escalón): no picking rooms, no clocking in. Guest requests are routed by the clock:
 * housekeeping things (towels, soap…) go to the cleaning crew 10:00–16:00 and to maintenance after hours;
 * maintenance problems always go straight to maintenance. When maintenance can't, the guest is told it will
 * be taken care of first thing in the morning.
 */
export const CLEANING_HOURS = { start: '10:00', end: '16:00' }
export const MORNING_START = '10:00'

export function isSimpleSlug(slug: string | null | undefined): boolean {
  return slug === 'escalon'
}

export async function isSimpleHotel(db: SupabaseClient, tenantId: string): Promise<boolean> {
  const { data } = await db.from('tenants').select('slug').eq('id', tenantId).maybeSingle()
  return isSimpleSlug(data?.slug as string | undefined)
}
