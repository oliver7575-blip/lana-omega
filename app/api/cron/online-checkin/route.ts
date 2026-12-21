import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { sendTenantEmail } from '@/lib/email'
import { appHost, checkinEmail, checkinUrl, ensureCheckin, guessLanguage } from '@/lib/pms-checkin'

export const maxDuration = 60

/**
 * Daily: for hotels on Omega's own PMS, email the online check-in link to guests arriving within the next 2 days
 * (once per reservation; skipped when already checked in online, or when the hotel email is not connected).
 */
export async function GET(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const db = createServiceClient()
  const { data: hotels } = await db.from('tenant_integrations').select('tenant_id').eq('integration_type', 'pms_omega').eq('status', 'connected')
  const results: Record<string, unknown>[] = []
  for (const h of hotels ?? []) {
    const tenantId = h.tenant_id as string
    const { data: t } = await db.from('tenants').select('name, timezone').eq('id', tenantId).single()
    const tz = (t?.timezone as string) || 'America/Mexico_City'
    const today = new Date().toLocaleDateString('en-CA', { timeZone: tz })
    const until = new Date(Date.parse(`${today}T12:00:00Z`) + 2 * 86400000).toISOString().slice(0, 10)
    const { data: arrivals } = await db.from('pms_reservations')
      .select('id, code, check_in, guest_name, guest_email, guest_country')
      .eq('tenant_id', tenantId).eq('status', 'confirmed').gte('check_in', today).lte('check_in', until)
    let sent = 0, skipped = 0
    for (const r of arrivals ?? []) {
      if (!r.guest_email) { skipped++; continue }
      const ck = await ensureCheckin(db, tenantId, r.id as string)
      if (ck.submitted_at || ck.sent_at) { skipped++; continue }
      const url = checkinUrl(appHost(), ck.token)
      const mail = checkinEmail((t?.name as string) || 'Hotel', r.guest_name as string, r.check_in as string, url, guessLanguage(r.guest_country as string | null))
      const out = await sendTenantEmail(tenantId, r.guest_email as string, mail.subject, mail.html, { text: mail.text })
      if (!out.success) { results.push({ tenantId, code: r.code, error: out.error }); if (/not connected|missing/i.test(out.error ?? '')) break; continue }
      await db.from('pms_checkins').update({ sent_at: new Date().toISOString(), sent_via: 'email' }).eq('id', ck.id)
      await db.from('pms_reservation_events').insert({ tenant_id: tenantId, reservation_id: r.id, event_type: 'checkin_link_sent', detail: `email to ${r.guest_email} (automatic)`, by_whom: 'system' })
      sent++
    }
    results.push({ tenantId, sent, skipped })
  }
  return NextResponse.json({ ok: true, results })
}
