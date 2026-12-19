/**
 * Cleaning checklists per kind of clean (check-out, full, half). Kept in the hotel's settings
 * (channel_settings.cleaning_checklists). The cleaner app asks the cleaner to tick every item
 * before "Limpia y lista"; the ticked list is logged with the room's cleaning history.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

export type ChecklistKind = 'checkout' | 'full' | 'half'
export type Checklists = Record<ChecklistKind, string[]>
export const EMPTY_CHECKLISTS: Checklists = { checkout: [], full: [], half: [] }

export async function getChecklists(db: SupabaseClient, tenantId: string): Promise<Checklists> {
  const { data } = await db.from('tenants').select('channel_settings').eq('id', tenantId).single()
  const raw = (data?.channel_settings as { cleaning_checklists?: Partial<Checklists> } | null)?.cleaning_checklists ?? {}
  const clean = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim().slice(0, 120)).filter(Boolean).slice(0, 40) : [])
  return { checkout: clean(raw.checkout), full: clean(raw.full), half: clean(raw.half) }
}

export async function saveChecklists(db: SupabaseClient, tenantId: string, next: Checklists): Promise<string | null> {
  const { data } = await db.from('tenants').select('channel_settings').eq('id', tenantId).single()
  const settings = { ...((data?.channel_settings as Record<string, unknown>) ?? {}), cleaning_checklists: next }
  const { error } = await db.from('tenants').update({ channel_settings: settings }).eq('id', tenantId)
  return error ? error.message : null
}
