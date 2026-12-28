import type { SupabaseClient } from '@supabase/supabase-js'

/** The AI assistant's name per hotel: Escalón's is Leo, the others' is Lana. */
const cache = new Map<string, string>()

export async function assistantName(db: SupabaseClient, tenantId: string): Promise<string> {
  const hit = cache.get(tenantId)
  if (hit) return hit
  let name = 'Lana'
  try {
    const { data } = await db.from('tenants').select('slug').eq('id', tenantId).maybeSingle()
    if ((data as { slug?: string } | null)?.slug === 'escalon') name = 'Leo'
  } catch {}
  cache.set(tenantId, name)
  return name
}

/** Swaps "Lana" for the hotel's assistant name in a text (staff alerts, notes, AI instructions). */
export function withAssistantName(text: string, name: string): string {
  return name === 'Lana' ? text : text.replace(/\bLana\b/g, name).replace(/\bLANA\b/g, name.toUpperCase())
}
