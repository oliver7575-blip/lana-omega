import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { pmsForTenant } from '@/lib/pms'
import { backfillPhonesCloudbeds } from '@/lib/phone-backfill'
import { localDate } from '@/lib/tz'

export const maxDuration = 60

/** Daily: files guest phone numbers that Cloudbeds holds on the guest profile but not in the reservation list. */
export async function GET(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const db = createServiceClient()
  const { data: tenants } = await db.from('tenants').select('id, timezone')
  const results: Record<string, unknown>[] = []
  for (const t of tenants ?? []) {
    const pms = await pmsForTenant(db, t.id as string)
    if (!pms?.cloudbeds) continue
    try {
      const r = await backfillPhonesCloudbeds(db, t.id as string, pms.cloudbeds, localDate(new Date(), (t.timezone as string) || 'America/Mexico_City'), true)
      results.push({ tenantId: t.id, ...r })
    } catch (e) {
      results.push({ tenantId: t.id, error: e instanceof Error ? e.message : 'failed' })
    }
  }
  return NextResponse.json({ results })
}
