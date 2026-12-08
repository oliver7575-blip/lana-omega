import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { cloudbedsForCaller } from './cloudbeds-caller'
import { lodgifyForCaller } from './lodgify-caller'
import { createClient } from './supabase/server'
import { createServiceClient } from './supabase/service'
import type { CleaningSource } from './cleaning'

/**
 * The Cleaning panel's hotel and where its rooms come from: Cloudbeds rooms (Soirée) or Lodgify houses (Lalo).
 * For a Lodgify hotel the service client is used (scoped to the caller's hotel) so the shared team's names show.
 */
export async function cleaningSourceForCaller(): Promise<
  { tenantId: string; tz: string; src: CleaningSource; db: SupabaseClient } | { error: NextResponse }
> {
  const c = await cloudbedsForCaller()
  if (!('error' in c)) return { tenantId: c.tenantId, tz: c.tz, src: c.cb, db: await createClient() }
  const l = await lodgifyForCaller()
  if (!l) return { error: c.error }
  return { tenantId: l.tenantId, tz: l.tz, src: { lodgify: l.auth }, db: createServiceClient() }
}
