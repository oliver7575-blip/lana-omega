import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { cloudbedsForCaller } from './cloudbeds-caller'
import { lodgifyForCaller } from './lodgify-caller'
import { createClient } from './supabase/server'
import { createServiceClient } from './supabase/service'
import type { CleaningSource } from './cleaning'
import { usesOmegaPmsDb } from './cleaning-omega'

/**
 * The Cleaning panel's hotel and where its rooms come from: Omega PMS rooms (Escalón), Cloudbeds rooms (Soirée) or Lodgify houses (Lalo).
 * For a Lodgify hotel the service client is used (scoped to the caller's hotel) so the shared team's names show.
 */
export async function cleaningSourceForCaller(): Promise<
  { tenantId: string; tz: string; src: CleaningSource; db: SupabaseClient } | { error: NextResponse }
> {
  // Omega's own PMS (Escalón): rooms and stays come from the hotel's own tables.
  const supabase = await createClient()
  const { data: tenantId } = await supabase.rpc('current_tenant_id')
  if (tenantId) {
    const svc = createServiceClient()
    if (await usesOmegaPmsDb(svc, tenantId as string)) {
      const { data: t } = await svc.from('tenants').select('timezone').eq('id', tenantId as string).single()
      return { tenantId: tenantId as string, tz: (t?.timezone as string) || 'America/Mexico_City', src: { omega: { tenantId: tenantId as string } }, db: svc }
    }
  }
  const c = await cloudbedsForCaller()
  if (!('error' in c)) return { tenantId: c.tenantId, tz: c.tz, src: c.cb, db: supabase }
  const l = await lodgifyForCaller()
  if (!l) return { error: c.error }
  return { tenantId: l.tenantId, tz: l.tz, src: { lodgify: l.auth }, db: createServiceClient() }
}
