import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { pmsForTenant } from '@/lib/pms'
import { readAirbnbChat, type AirbnbChat } from '@/lib/airbnb-chat'
import { findAirbnbBooking, type AirbnbMatch } from '@/lib/airbnb-match'
import { ensureEmailConversation, guestForAirbnbChat, logEmailMessage } from '@/lib/email-thread'

export const maxDuration = 60

type Mail = { id: string; from_email: string; subject: string; body_text: string; received_at: string; reply_text: string | null; reply_status: string | null; reply_detail: string | null; follow_up_at: string | null }

/**
 * CRON_SECRET-gated, one-off: puts the Airbnb chat emails received so far, and what was answered to them by email, into
 * the guests' conversations with their original dates.
 *
 *   POST ?tenantId=<uuid>          → only says what it would do
 *   POST ?tenantId=<uuid>&apply=1  → does it (safe to repeat: what is there already is skipped)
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
  const started = Date.now()

  const { data, error } = await db.from('inbound_emails').select('id, from_email, subject, body_text, received_at, reply_text, reply_status, reply_detail, follow_up_at')
    .eq('tenant_id', tenantId).like('from_email', '%airbnb.com').neq('folder', 'spam').order('received_at', { ascending: true }).limit(1000)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const out = { emails: data?.length ?? 0, notChats: 0, chats: 0, alreadyThere: 0, added: 0, answersAdded: 0, timedOut: false }
  const groups = new Map<string, { chat: AirbnbChat; mails: Mail[] }>()
  for (const m of (data ?? []) as Mail[]) {
    const chat = readAirbnbChat({ subject: m.subject, body: m.body_text, receivedAt: m.received_at })
    if (!chat) { out.notChats++; continue }
    out.chats++
    const key = [chat.name, chat.start, chat.end].join('|')
    const g = groups.get(key)
    if (g) { g.mails.push(m); if (chat.kind === 'reservation') g.chat = chat } else groups.set(key, { chat, mails: [m] })
  }

  const list = [...groups.values()]
  const matches: AirbnbMatch[] = []
  for (let i = 0; i < list.length && Date.now() - started < 35_000; i += 4) {
    matches.push(...(await Promise.all(list.slice(i, i + 4).map((g) => findAirbnbBooking(pms, g.chat)))))
  }
  const people = list.slice(0, matches.length).map((g, i) => ({ name: g.chat.name, dates: `${g.chat.start} → ${g.chat.end}`, kind: g.chat.kind, emails: g.mails.length, booking: matches[i].reservationID, how: 'by' in matches[i] ? (matches[i] as { by: string }).by : (matches[i] as { why: string }).why }))
  if (matches.length < list.length) out.timedOut = true

  const { data: staff } = apply ? await db.from('staff_users').select('id').eq('tenant_id', tenantId) : { data: null }
  for (let i = 0; apply && i < matches.length; i++) {
    if (Date.now() - started > 50_000) { out.timedOut = true; break }
    const { mails } = list[i]
    const match = matches[i]
    // Not answered by the reservation system just now: left for the next run rather than filed apart.
    if (!match.reservationID && 'why' in match && match.why === 'lookup failed') { out.timedOut = true; continue }
    const { data: there } = await db.from('messages').select('created_at').eq('tenant_id', tenantId).eq('sender_type', 'guest').like('content', '[Email from%via Airbnb%').in('created_at', mails.map((m) => m.received_at))
    const have = new Set((there ?? []).map((x) => Date.parse(x.created_at as string)))
    const todo = mails.filter((m) => !have.has(Date.parse(m.received_at)))
    out.alreadyThere += mails.length - todo.length
    if (!todo.length) continue
    const g = await guestForAirbnbChat(db, tenantId, { fromEmail: todo[0].from_email, subject: todo[0].subject, body: todo[0].body_text, receivedAt: todo[0].received_at }, match)
    const conv = g ? await ensureEmailConversation(db, tenantId, g.guestId) : null
    if (!g || !conv) continue
    // Who had seen everything in this thread before: for them the old messages added now aren't new.
    const { data: lastGuest } = await db.from('messages').select('created_at').eq('conversation_id', conv).eq('sender_type', 'guest').order('created_at', { ascending: false }).limit(1).maybeSingle()
    const { data: reads } = await db.from('conversation_reads').select('staff_user_id, read_at').eq('conversation_id', conv)
    const seen = (staff ?? []).filter((s) => !lastGuest || (reads ?? []).some((r) => r.staff_user_id === s.id && Date.parse(r.read_at as string) >= Date.parse(lastGuest.created_at as string)))

    const address = (m: Mail) => m.reply_detail?.match(/[^\s@]+@reply\.airbnb\.com/i)?.[0].toLowerCase()
    const latest = mails.map(address).filter(Boolean).pop()
    for (const m of todo) {
      await logEmailMessage(db, tenantId, g.guestId, 'guest', { address: address(m) ?? latest ?? m.from_email, source: 'Airbnb', subject: m.subject, text: m.body_text, at: m.received_at, past: true })
      out.added++
      if (m.reply_status !== 'sent' || !m.reply_text || /^Covered by/.test(m.reply_detail ?? '')) continue
      const { data: sent } = await db.from('outbound_emails').select('sent_at').eq('tenant_id', tenantId).eq('reply_to_email_id', m.id).eq('status', 'sent').order('sent_at', { ascending: false }).limit(1).maybeSingle()
      const at = (sent?.sent_at as string) ?? m.follow_up_at ?? new Date(Date.parse(m.received_at) + 120_000).toISOString()
      await logEmailMessage(db, tenantId, g.guestId, /^Answered by/.test(m.reply_detail ?? '') ? 'staff' : 'lana', { address: address(m) ?? latest ?? m.from_email, subject: m.subject, text: m.reply_text, at, past: true })
      out.answersAdded++
    }
    // The thread keeps its real place in the inbox: the date of its newest message.
    const { data: last } = await db.from('messages').select('created_at').eq('conversation_id', conv).order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (last) await db.from('conversations').update({ last_message_at: last.created_at }).eq('id', conv)
    if (seen.length) await db.from('conversation_reads').upsert(seen.map((s) => ({ conversation_id: conv, staff_user_id: s.id, tenant_id: tenantId, read_at: new Date().toISOString() })), { onConflict: 'conversation_id,staff_user_id' })
  }
  return NextResponse.json({ apply, ...out, matched: people.filter((p) => p.booking).length, unmatched: people.filter((p) => !p.booking).length, people })
}
