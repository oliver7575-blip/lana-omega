import { NextResponse } from 'next/server'
import { pmsCaller } from '@/lib/pms-staff'

/**
 * Guest messages waiting for a person: chats where the guest spoke last and Leo has handed over
 * (the conversation is not in Leo's hands), plus chats with an escalation nobody has handled yet.
 * Oldest wait first.
 */
export async function GET() {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const { db, tenantId } = c
  const [{ data: convs }, { data: esc }] = await Promise.all([
    db.from('conversations').select('id, channel, status, guest_id, last_message_at, automated_sender')
      .eq('tenant_id', tenantId).neq('status', 'closed').order('last_message_at', { ascending: false, nullsFirst: false }).limit(150),
    db.from('escalations').select('conversation_id, created_at').eq('tenant_id', tenantId).is('handled_at', null).limit(500),
  ])
  const list = (convs ?? []).filter((x) => !x.automated_sender)
  if (!list.length) return NextResponse.json({ waiting: [] })
  const escAt = new Map<string, string>()
  for (const e of esc ?? []) if (e.conversation_id && !escAt.has(e.conversation_id as string)) escAt.set(e.conversation_id as string, e.created_at as string)

  const ids = list.map((x) => x.id as string)
  const { data: msgs } = await db.from('messages').select('conversation_id, sender_type, content, created_at')
    .in('conversation_id', ids).order('created_at', { ascending: false }).limit(1200)
  const last = new Map<string, { sender_type: string; content: string; created_at: string }>()
  const lastGuest = new Map<string, { content: string; created_at: string }>()
  for (const m of msgs ?? []) {
    const k = m.conversation_id as string
    if (!last.has(k)) last.set(k, m as never)
    if (m.sender_type === 'guest' && !lastGuest.has(k)) lastGuest.set(k, m as never)
  }

  const waiting = list.flatMap((x) => {
    const m = last.get(x.id as string)
    const handed = m?.sender_type === 'guest' && x.status !== 'active'
    const escalated = escAt.has(x.id as string)
    if (!handed && !escalated) return []
    const g = lastGuest.get(x.id as string)
    const since = handed ? m!.created_at : (escAt.get(x.id as string) as string)
    return [{ id: x.id as string, channel: x.channel as string, guestId: (x.guest_id as string | null) ?? null, preview: (g?.content ?? m?.content ?? '').replace(/\s+/g, ' ').slice(0, 140), since, reason: escalated ? 'escalation' : 'handed_over' }]
  })
  const guestIds = [...new Set(waiting.map((w) => w.guestId).filter(Boolean))] as string[]
  const { data: guests } = guestIds.length ? await db.from('guests').select('id, name, phone').in('id', guestIds) : { data: [] }
  const gBy = new Map((guests ?? []).map((g) => [g.id as string, g]))
  waiting.sort((a, b) => a.since.localeCompare(b.since))
  return NextResponse.json({
    waiting: waiting.slice(0, 8).map((w) => ({ ...w, name: (gBy.get(w.guestId ?? '')?.name as string | undefined) ?? (gBy.get(w.guestId ?? '')?.phone as string | undefined) ?? 'Guest' })),
    total: waiting.length,
  })
}
