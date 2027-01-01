import { messageText } from './message-display'
import type { SupabaseClient } from '@supabase/supabase-js'
import { cloudbedsForCaller } from './cloudbeds-caller'
import { dashList } from './cloudbeds-ops'
import { lodgifyForCaller } from './lodgify-caller'
import { dashListLodgify } from './lodgify-ops'
import { localDate } from './tz'

/** Live in-house rooms from Cloudbeds (checked-out rooms of multi-room stays dropped), cached briefly. */
const liveRoomCache = new Map<string, { at: number; rooms: Map<string, string> }>()
async function liveInHouseRooms(): Promise<{ rooms: Map<string, string>; lodgify: boolean }> {
  try {
    const c = await cloudbedsForCaller()
    if ('error' in c) {
      const l = await lodgifyForCaller()
      if (!l) return { rooms: new Map(), lodgify: false }
      const hit = liveRoomCache.get(l.tenantId)
      if (hit && Date.now() - hit.at < 60_000) return { rooms: hit.rooms, lodgify: true }
      const today = localDate(new Date(), l.tz)
      const rows = await dashListLodgify(l.auth, 'inhouse', today, today)
      const rooms = new Map(rows.filter((r) => r.room && r.room !== '—').map((r) => [r.reservationID, r.room]))
      liveRoomCache.set(l.tenantId, { at: Date.now(), rooms })
      return { rooms, lodgify: true }
    }
    const hit = liveRoomCache.get(c.tenantId)
    if (hit && Date.now() - hit.at < 60_000) return { rooms: hit.rooms, lodgify: false }
    const rows = await dashList(c.cb, 'inhouse', '')
    const rooms = new Map(rows.filter((r) => r.room && !r.room.includes('unassigned')).map((r) => [r.reservationID, r.room]))
    liveRoomCache.set(c.tenantId, { at: Date.now(), rooms })
    return { rooms, lodgify: false }
  } catch {
    return { rooms: new Map(), lodgify: false }
  }
}

/** Conversation ids with activity since this staff member last opened them. */
export async function unreadConversationIds(
  supabase: SupabaseClient,
  staffUserId: string,
  opts: { reservationsOnly?: boolean } = {}
): Promise<string[]> {
  let q = supabase
    .from('conversations')
    .select('id, guest_id, channel, last_message_at')
    .neq('status', 'closed')
    .not('last_message_at', 'is', null)
    .order('last_message_at', { ascending: false })
    .limit(500)
  if (opts.reservationsOnly) {
    const { data: gr } = await supabase.from('guest_reservations').select('guest_id')
    const ids = (gr ?? []).map((r) => r.guest_id as string)
    if (ids.length === 0) return []
    q = q.in('guest_id', ids)
  }
  const { data: convs } = await q
  if (!convs?.length) return []

  const { data: reads } = await supabase
    .from('conversation_reads')
    .select('conversation_id, read_at')
    .eq('staff_user_id', staffUserId)
    .in('conversation_id', convs.map((c) => c.id))
  const readAt = new Map((reads ?? []).map((r) => [r.conversation_id as string, r.read_at as string]))

  const fresh = convs.filter((c) => {
    const r = readAt.get(c.id as string)
    return !r || new Date(c.last_message_at as string) > new Date(r)
  })
  // Email threads also hold every automatic email we send: only what the guest wrote makes one unread.
  const emailIds = fresh.filter((c) => c.channel === 'email').map((c) => c.id as string)
  const wrote = new Set<string>()
  for (let i = 0; i < emailIds.length; i += 100) {
    const { data: rows } = await supabase.from('messages').select('conversation_id, created_at').in('conversation_id', emailIds.slice(i, i + 100)).eq('sender_type', 'guest').order('created_at', { ascending: false }).limit(1000)
    for (const m of rows ?? []) {
      const r = readAt.get(m.conversation_id as string)
      if (!r || new Date(m.created_at as string) > new Date(r)) wrote.add(m.conversation_id as string)
    }
  }

  return fresh
    .filter((c) => c.channel !== 'email' || wrote.has(c.id as string))
    .map((c) => c.id as string)
}

export interface InboxRow {
  id: string
  channel: string
  status: string
  lastMessageAt: string | null
  guestName: string | null
  guestPhone: string | null
  preview: string
  reservationStatus: string | null
  unread: boolean
  /** Hours the guest's last message has gone unanswered (null when answered or Lana's turn). */
  waitingHours: number | null
  lanaRetrying: boolean
  automated: boolean
  /** An escalation for this guest has not been marked handled — the "Needs me" folder. */
  needsAttention: boolean
  /** 'in' = checked in now, 'future' = upcoming reservation, null = neither. */
  guestStage: 'in' | 'future' | null
  /** Room number while the guest is checked in. */
  roomNo: string | null
}

export async function loadInbox(
  supabase: SupabaseClient,
  staffUserId: string,
  opts: { q?: string; reservationsOnly?: boolean }
): Promise<{ rows: InboxRow[]; total: number }> {
  const { data: reservations } = await supabase
    .from('guest_reservations')
    .select('guest_id, status, start_date, end_date, room_label, confirmation_number')
  const resByGuest = new Map((reservations ?? []).map((r) => [r.guest_id as string, (r.status as string) ?? null]))
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date())
  const { rooms: liveRooms, lodgify: isLodgify } = await liveInHouseRooms()
  const stageByGuest = new Map<string, 'in' | 'future'>()
  const roomByGuest = new Map<string, string>()
  for (const r of reservations ?? []) {
    const st = String(r.status ?? '').toLowerCase().replace(/[\s-]/g, '_')
    if (['canceled', 'cancelled', 'no_show', 'noshow', 'checked_out', 'checkedout', 'declined', 'enquiry'].includes(st)) continue
    const a = (r.start_date as string) ?? ''
    const b = (r.end_date as string) ?? ''
    if ((st === 'checked_in' || st === 'checkedin' || a) && a <= today && (!b || b >= today)) {
      stageByGuest.set(r.guest_id as string, 'in')
      const m = String(r.room_label ?? '').split('·')
      const live = liveRooms.get(String(r.confirmation_number ?? ''))
      if (live) roomByGuest.set(r.guest_id as string, live)
      else if (m.length > 1 && m[m.length - 1].trim()) roomByGuest.set(r.guest_id as string, m[m.length - 1].trim())
      else if (isLodgify && String(r.room_label ?? '').trim()) roomByGuest.set(r.guest_id as string, String(r.room_label).trim())
    }
    else if (a && a > today) stageByGuest.set(r.guest_id as string, 'future')
  }

  let guestFilter: string[] | null = null
  if (opts.reservationsOnly) guestFilter = [...resByGuest.keys()]

  const term = opts.q?.trim()
  let messageMatchConvIds: string[] = []
  if (term) {
    const safe = term.replace(/[%,()]/g, ' ')
    const { data: gs } = await supabase
      .from('guests')
      .select('id')
      .or(`name.ilike.%${safe}%,phone.ilike.%${safe}%,email.ilike.%${safe}%`)
    const byGuest = (gs ?? []).map((g) => g.id as string)
    const { data: ms } = await supabase
      .from('messages')
      .select('conversation_id')
      .ilike('content', `%${safe}%`)
      .limit(300)
    messageMatchConvIds = [...new Set((ms ?? []).map((m) => m.conversation_id as string))]
    guestFilter = guestFilter ? guestFilter.filter((id) => byGuest.includes(id)) : byGuest
    if (guestFilter.length === 0 && messageMatchConvIds.length === 0) return { rows: [], total: 0 }
  }

  let q = supabase
    .from('conversations')
    .select('id, channel, status, guest_id, last_message_at, lana_failed_at, automated_sender', { count: 'exact' })
    .neq('status', 'closed')
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .limit(100)
  if (guestFilter && messageMatchConvIds.length) {
    const g = guestFilter.length ? `guest_id.in.(${guestFilter.join(',')}),` : ''
    q = q.or(`${g}id.in.(${messageMatchConvIds.join(',')})`)
  } else if (guestFilter) {
    if (guestFilter.length === 0) return { rows: [], total: 0 }
    q = q.in('guest_id', guestFilter)
  }
  const { data: firstConvs, count } = await q
  let allConvs = firstConvs ?? []
  // The list is capped at the 100 most recent chats; in-house and arriving guests must still be there for the Guests folder.
  if (!guestFilter && !opts.q && stageByGuest.size) {
    const have = new Set(allConvs.map((c) => c.id as string))
    const { data: extra } = await supabase
      .from('conversations')
      .select('id, channel, status, guest_id, last_message_at, lana_failed_at, automated_sender')
      .neq('status', 'closed')
      .in('guest_id', [...stageByGuest.keys()])
    allConvs = [...allConvs, ...(extra ?? []).filter((c) => !have.has(c.id as string))]
    allConvs.sort((a, b) => String(b.last_message_at ?? '').localeCompare(String(a.last_message_at ?? '')))
  }
  // A guest's email thread is shown inside their other conversation, so it gets no row of its own there.
  const withOtherThread = new Set((allConvs ?? []).filter((c) => c.channel !== 'email' && c.guest_id).map((c) => c.guest_id as string))
  const convs = (allConvs ?? []).filter((c) => !(c.channel === 'email' && c.guest_id && withOtherThread.has(c.guest_id as string)))
  if (!convs?.length) return { rows: [], total: 0 }

  const guestIds = [...new Set(convs.map((c) => c.guest_id).filter(Boolean))] as string[]
  // Guests with an escalation nobody has handled yet (raised in any of their threads).
  const attention = new Set<string>()
  {
    const { data: open } = await supabase.from('escalations').select('conversation_id').is('handled_at', null).limit(1000)
    const openConvIds = [...new Set((open ?? []).map((e) => e.conversation_id as string).filter(Boolean))]
    if (openConvIds.length) {
      const { data: oc } = await supabase.from('conversations').select('id, guest_id').in('id', openConvIds)
      for (const c of oc ?? []) attention.add((c.guest_id as string) ?? `conv:${c.id}`)
    }
  }
  const convIds = convs.map((c) => c.id as string)

  const [{ data: guests }, { data: msgs }, unread] = await Promise.all([
    supabase.from('guests').select('id, name, phone').in('id', guestIds.length ? guestIds : ['00000000-0000-0000-0000-000000000000']),
    supabase
      .from('messages')
      .select('conversation_id, sender_type, content, created_at')
      .in('conversation_id', convIds)
      .order('created_at', { ascending: false })
      .limit(1500),
    unreadConversationIds(supabase, staffUserId),
  ])
  const guestById = new Map((guests ?? []).map((g) => [g.id as string, g]))
  const lastMsg = new Map<string, { sender_type: string; content: string }>()
  for (const m of msgs ?? []) {
    if (!lastMsg.has(m.conversation_id as string)) lastMsg.set(m.conversation_id as string, m as never)
  }
  const unreadSet = new Set(unread)

  const rows = convs.map((c) => {
    const g = c.guest_id ? guestById.get(c.guest_id as string) : undefined
    const m = lastMsg.get(c.id as string)
    const who = m ? (m.sender_type === 'lana' ? 'Lana: ' : m.sender_type === 'staff' ? 'Staff: ' : '') : ''
    return {
      id: c.id as string,
      channel: c.channel as string,
      status: c.status as string,
      lastMessageAt: (c.last_message_at as string) ?? null,
      guestName: (g?.name as string) ?? null,
      guestPhone: (g?.phone as string) ?? null,
      preview: m ? who + messageText(m.content).replace(/\s+/g, ' ') : '',
      reservationStatus: c.guest_id ? (resByGuest.get(c.guest_id as string) ?? null) : null,
      unread: unreadSet.has(c.id as string),
      waitingHours:
        m?.sender_type === 'guest' && c.status !== 'active' && c.last_message_at
          ? (Date.now() - new Date(c.last_message_at as string).getTime()) / 3600_000
          : null,
      lanaRetrying: Boolean(c.lana_failed_at) && c.status === 'active' && m?.sender_type !== 'staff',
      automated: Boolean(c.automated_sender),
      needsAttention: attention.has((c.guest_id as string) ?? `conv:${c.id}`),
      guestStage: c.guest_id ? (stageByGuest.get(c.guest_id as string) ?? null) : null,
      roomNo: c.guest_id ? (roomByGuest.get(c.guest_id as string) ?? null) : null,
    }
  })
  return { rows, total: count ?? rows.length }
}

/** "3h ago" style time for the inbox. */
export function timeAgo(iso: string | null): string {
  if (!iso) return ''
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

/** "+525513674153" for display (guest phones are stored as digits). */
export function displayPhone(phone: string | null): string {
  if (!phone) return ''
  if (phone.startsWith('web:')) return 'Website chat'
  if (phone.startsWith('ig:')) return 'Instagram'
  if (phone.startsWith('res:')) return 'Booking guest (no phone yet)'
  return phone.startsWith('+') ? phone : `+${phone.replace(/\D/g, '')}`
}
