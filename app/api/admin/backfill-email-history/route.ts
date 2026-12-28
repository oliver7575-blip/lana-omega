import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { pmsForTenant } from '@/lib/pms'
import { conversationForBooking, logEmailMessage } from '@/lib/email-thread'

export const maxDuration = 60

/**
 * CRON_SECRET-gated, one-off: puts emails that are in the Outbox but not in the guest's conversation (bookings
 * without a phone used to be skipped) into that conversation, with their original dates.
 *
 *   POST ?tenantId=<uuid>          → only counts what it would add
 *   POST ?tenantId=<uuid>&apply=1  → adds it (safe to repeat: what is there already is skipped)
 *
 * An email is matched to a booking by the automatic send recorded just before it, and only counts if the
 * booking's own email address is the one it went to.
 */
export async function POST(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const q = new URL(request.url).searchParams
  const tenantId = q.get('tenantId')
  if (!tenantId) return NextResponse.json({ error: 'tenantId is required' }, { status: 400 })
  const apply = q.get('apply') === '1'
  const db = createServiceClient()
  const pms = await pmsForTenant(db, tenantId)
  if (!pms) return NextResponse.json({ error: 'No reservation system connected' }, { status: 400 })

  const { data: mails, error } = await db.from('outbound_emails').select('to_email, subject, body_text, sent_at')
    .eq('tenant_id', tenantId).eq('status', 'sent').like('sent_by', 'Lana%').order('sent_at', { ascending: true }).limit(500)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const out = { emails: mails?.length ?? 0, alreadyThere: 0, added: 0, noBooking: 0, timedOut: false }
  const started = Date.now()
  const looked = new Map<string, Awaited<ReturnType<typeof pms.lookupReservation>> | null>()

  for (const m of mails ?? []) {
    if (Date.now() - started > 45_000) { out.timedOut = true; break }
    const at = Date.parse(m.sent_at as string)
    const near = (ms: number) => new Date(at + ms).toISOString()
    const to = String(m.to_email).toLowerCase()
    const { data: logged } = await db.from('messages').select('content').eq('tenant_id', tenantId).neq('sender_type', 'guest')
      .gte('created_at', near(-300_000)).lte('created_at', near(300_000)).like('content', '[Email sent to%')
    if ((logged ?? []).some((x) => String(x.content).toLowerCase().startsWith(`[email sent to ${to}`))) { out.alreadyThere++; continue }

    const { data: sends } = await db.from('sent_reminders').select('reservation_id').eq('tenant_id', tenantId).like('message_type', '%email')
      .gte('sent_at', near(-60_000)).lte('sent_at', near(5_000)).order('sent_at', { ascending: false }).limit(20)
    let hit = null
    for (const id of new Set((sends ?? []).map((s) => String(s.reservation_id)))) {
      if (!looked.has(id)) looked.set(id, await pms.lookupReservation(id).catch(() => null))
      const r = looked.get(id)
      if (r?.found && r.reservationID && r.guestEmail?.toLowerCase() === to) { hit = r; break }
    }
    if (!hit) { out.noBooking++; continue }
    if (apply) {
      const c = await conversationForBooking(db, tenantId, { ...hit, reservationID: hit.reservationID as string })
      if (!c) { out.noBooking++; continue }
      await logEmailMessage(db, tenantId, c.guestId, 'lana', { address: m.to_email as string, subject: m.subject as string, text: String(m.body_text ?? ''), at: m.sent_at as string })
      // The thread keeps its real place in the inbox: the date of its newest message.
      const { data: last } = await db.from('messages').select('created_at').eq('conversation_id', c.conversationId).order('created_at', { ascending: false }).limit(1).maybeSingle()
      if (last) await db.from('conversations').update({ last_message_at: last.created_at }).eq('id', c.conversationId)
    }
    out.added++
  }
  return NextResponse.json({ apply, ...out })
}
