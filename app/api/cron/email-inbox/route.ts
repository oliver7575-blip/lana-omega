import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { pollInbox, backfillAttachments } from '@/lib/email-inbox'
import { runQueuedRelays } from '@/lib/escalation-replies'

export const maxDuration = 60

/** Every 5 minutes: reads each hotel's inbox and sorts new emails into Reviews / Email Inquiries. */
export async function GET(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const db = createServiceClient()
  await runQueuedRelays(db).catch((e) => console.error('[pending-relays]', e))
  const [{ data: integrations }, { data: extra }] = await Promise.all([
    db.from('tenant_integrations').select('tenant_id').eq('integration_type', 'email').eq('status', 'connected'),
    db.from('email_accounts').select('tenant_id').eq('active', true),
  ])
  const tenants = [...new Set([...(integrations ?? []), ...(extra ?? [])].map((i) => i.tenant_id as string))]
  const results = []
  for (const t of tenants) {
    results.push(await pollInbox(t))
    await backfillAttachments(t)
  }
  return NextResponse.json({ results })
}
