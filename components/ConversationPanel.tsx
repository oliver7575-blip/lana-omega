import Link from 'next/link'
import MobileFold from './MobileFold'
import { requireStaff } from '@/lib/staff-context'
import { displayPhone } from '@/lib/inbox'
import { pmsForTenant } from '@/lib/pms'
import { cloudbedsLinks } from '@/lib/cloudbeds-ops'
import type { ReservationLookupResult } from '@/lib/cloudbeds'
import {
  ArrivalTimeEditor,
  AssignmentSelect,
  QuickActions,
  Composer,
  GuestEditor,
  NotesEditor,
  ReservationLinker,
  ScrollToBottom,
  TakeOverButton,
  TranslateButton,
  TranslationLine,
} from '@/components/ConversationClient'
import LiveRefresh from '@/components/LiveRefresh'
import WhatsAppText from '@/components/WhatsAppText'
import LocalTime from '@/components/LocalTime'

const SENDER: Record<string, string> = { guest: 'Guest', lana: 'Lana', staff: 'Staff' }
const CHANNEL: Record<string, string> = { whatsapp: 'WhatsApp', email: 'Email', instagram: 'Instagram', widget: 'Website chat', ota: 'Booking.com / Airbnb chat' }

export default async function ConversationPanel({ id, embedded = false }: { id: string; embedded?: boolean }) {
  const { supabase, staff } = await requireStaff()

  const { data: conversation } = await supabase
    .from('conversations')
    .select('id, tenant_id, channel, status, guest_id, created_at, assigned_staff_id, notes')
    .eq('id', id)
    .single()

  if (!conversation || !staff) {
    return (
      <div className="p-6">
        <Link href="/inbox" className="text-navy/60 hover:text-navy">← Back to Inbox</Link>
        <p className="mt-6 text-navy/70">Conversation not found.</p>
      </div>
    )
  }

  // Opening a conversation marks it as read for this staff member.
  await supabase.from('conversation_reads').upsert(
    { conversation_id: id, staff_user_id: staff.id, tenant_id: conversation.tenant_id, read_at: new Date().toISOString() },
    { onConflict: 'conversation_id,staff_user_id' }
  )

  const [{ data: guest }, { data: messages }, { data: staffList }, { data: escalations }, { data: saved }] =
    await Promise.all([
      conversation.guest_id
        ? supabase.from('guests').select('id, name, phone, email').eq('id', conversation.guest_id).single()
        : Promise.resolve({ data: null }),
      // Everything with this guest in one thread: WhatsApp, email, Instagram, website chat.
      (async () => {
        const { data: siblings } = conversation.guest_id
          ? await supabase.from('conversations').select('id, channel').eq('guest_id', conversation.guest_id)
          : { data: [{ id, channel: conversation.channel }] }
        const chanById = new Map((siblings ?? [{ id, channel: conversation.channel }]).map((c) => [c.id as string, c.channel as string]))
        const { data } = await supabase
          .from('messages')
          .select('id, sender_type, content, created_at, conversation_id')
          .in('conversation_id', [...chanById.keys()])
          .order('created_at', { ascending: true })
        return { data: (data ?? []).map((m) => ({ ...m, channel: chanById.get(m.conversation_id as string) ?? conversation.channel })) }
      })(),
      supabase.from('staff_users').select('id, full_name, email').order('full_name'),
      (async () => {
        // An escalation raised in any of this guest's threads (WhatsApp, email, …) belongs to the same person.
        const { data: sib } = conversation.guest_id
          ? await supabase.from('conversations').select('id').eq('guest_id', conversation.guest_id)
          : { data: [{ id }] }
        return supabase
          .from('escalations')
          .select('id, category, urgency, summary, status, created_at, handled_at')
          .in('conversation_id', (sib ?? [{ id }]).map((c) => c.id as string))
          .order('created_at', { ascending: false })
      })(),
      conversation.guest_id
        ? supabase.from('guest_reservations').select('confirmation_number').eq('guest_id', conversation.guest_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ])

  // The guest's reservation, live from the hotel's PMS (and cached for the inbox pill).
  let reservation: ReservationLookupResult | null = null
  if (saved?.confirmation_number) {
    const pms = await pmsForTenant(supabase, conversation.tenant_id as string)
    if (pms) {
      try {
        reservation = await pms.lookupReservation(saved.confirmation_number as string)
        if (reservation.found) {
          await supabase
            .from('guest_reservations')
            .update({
              status: reservation.status ?? null,
              start_date: reservation.startDate ?? null,
              end_date: reservation.endDate ?? null,
              room_label: [reservation.roomTypeName, reservation.roomName].filter(Boolean).join(' · ') || null,
              synced_at: new Date().toISOString(),
            })
            .eq('guest_id', conversation.guest_id as string)
        }
      } catch {
        reservation = null
      }
    }
  }

  const openEscalationIds = (escalations ?? []).filter((e) => !(e as { handled_at?: string | null }).handled_at).map((e) => e.id as string)
  let cloudbedsLink: string | null = null
  let openLabel = 'Open in Cloudbeds'
  let omegaPms = false
  if (reservation?.found && saved?.confirmation_number) {
    const pms = await pmsForTenant(supabase, conversation.tenant_id as string)
    if (pms?.cloudbeds) cloudbedsLink = cloudbedsLinks(pms.cloudbeds.propertyId).reservation(String(saved.confirmation_number))
    if (pms?.omega) {
      // Omega PMS: the reservation page has the bill and its own Stripe payment links.
      omegaPms = true
      cloudbedsLink = `/pms/reservations?q=${encodeURIComponent(String(saved.confirmation_number))}`
      openLabel = 'Open reservation'
    }
  }
  const balance = typeof reservation?.balance === 'number' ? reservation.balance : 0

  const name = guest?.name?.trim() || displayPhone(guest?.phone ?? null) || 'Guest'
  // A quick guess whether the guest writes in something other than English: few common English words, or non-English letters.
  const guestText = (messages ?? []).filter((m) => m.sender_type === 'guest').map((m) => String(m.content ?? '')).join(' ').toLowerCase()
  const guestWords = guestText.match(/[\p{L}']+/gu) ?? []
  const englishHits = guestWords.filter((w) => EN_WORDS.has(w)).length
  const foreign = guestWords.length > 0 && (englishHits / guestWords.length < 0.12 || /[ñ¿¡áéíóúàèìòùäöüåøæçß]|[^\u0000-\u024f\s\p{P}\p{S}\p{N}]/u.test(guestText) && englishHits / guestWords.length < 0.2)
  const statusPill =
    conversation.status === 'human_takeover'
      ? { label: 'human takeover', cls: 'bg-purple-500/15 text-purple-300' }
      : conversation.status === 'closed'
        ? { label: 'closed', cls: 'bg-white/10 text-navy/60' }
        : { label: 'new', cls: 'bg-[#1d3a78] text-[#8dacff]' }

  return (
    <div className={`flex min-h-0 flex-col ${embedded ? 'h-full' : 'min-h-[calc(100vh-4rem)] md:h-[calc(100vh-4rem)]'}`}>
      <LiveRefresh tables={['messages', 'conversations', 'escalations']} pollMs={60000} />
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-line px-4 py-2 md:px-8 md:py-4">
        <div className="min-w-0">
          <Link href="/inbox" className={`text-xs text-navy/60 hover:text-navy ${embedded ? 'hidden md:inline lg:hidden' : ''}`}>← Back to Inbox</Link>
          <div className="mt-1 flex flex-wrap items-center gap-2.5">
            <h1 className="truncate font-display text-xl italic text-white md:text-2xl">{name}</h1>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${statusPill.cls}`}>{statusPill.label}</span>
          </div>
          <p className="mt-0.5 text-xs text-navy/55">
            {conversation.channel} · started <LocalTime iso={conversation.created_at as string} opts={{ month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }} />
            {guest?.phone ? ` · ${displayPhone(guest.phone)}` : ''}
          </p>
        </div>
        <div className="flex items-start gap-2">
        {foreign && <div className="mt-1"><TranslateButton conversationId={id} /></div>}
        <TakeOverButton conversationId={id} status={conversation.status as string} channel={conversation.channel as string} />
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[1fr_320px]">
        <section className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 md:px-8 md:py-6">
            {(messages ?? []).map((m) => {
              const mine = m.sender_type !== 'guest'
              return (
                <div key={m.id} className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                  <div
                    className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm leading-relaxed text-navy sm:max-w-[70%] ${
                      m.sender_type === 'guest' ? 'bg-surface' : m.sender_type === 'staff' ? 'bg-clay/15' : 'bg-[#1f2848]'
                    }`}
                  >
                    <WhatsAppText text={(m.content as string) ?? ''} />
                    {m.sender_type === 'guest' && foreign && <TranslationLine id={m.id as string} />}
                  </div>
                  <p className="mt-1 text-[11px] text-navy/45">
                    {SENDER[m.sender_type as string] ?? m.sender_type} · {CHANNEL[(m as { channel?: string }).channel ?? ''] ?? ''} ·{' '}
                    <LocalTime iso={m.created_at as string} opts={{ day: 'numeric', month: 'short' }} /> at{' '}
                    <LocalTime iso={m.created_at as string} opts={{ hour: '2-digit', minute: '2-digit', hour12: false }} />
                    {mine ? ' · ✓' : ''}
                  </p>
                </div>
              )
            })}
            <ScrollToBottom key={(messages ?? []).length} />
          </div>
          {conversation.status !== 'closed' && (() => {
            // How the guest's latest message came in, and whether they have a WhatsApp number to write to.
            const lastGuest = [...(messages ?? [])].reverse().find((m) => m.sender_type === 'guest')
            const ch = (lastGuest as { channel?: string } | undefined)?.channel
            const via = String(lastGuest?.content ?? '').match(/^\[Email from \S+? via ([^:\]]+)/)?.[1]
            const lastLabel = !lastGuest ? null : ch === 'email' ? (via ? `Email · ${via}` : 'Email') : CHANNEL[ch ?? ''] ?? null
            const phone = guest?.phone ?? ''
            const canWhatsApp = Boolean(phone) && !/^(web|ig|res):/.test(phone) && phone.replace(/\D/g, '').length >= 8
            return <Composer conversationId={id} channel={conversation.channel as string} canWhatsApp={canWhatsApp} lastLabel={lastLabel} openEscalationIds={openEscalationIds} />
          })()}
        </section>

        <MobileFold label="Guest, reservation & quick actions">
          <div>
            <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-navy/50">Quick actions</h2>
            <QuickActions
              conversationId={id}
              reservationId={reservation?.found && saved?.confirmation_number && !omegaPms ? String(saved.confirmation_number) : null}
              balance={balance}
              openLink={cloudbedsLink}
              openLabel={openLabel}
              openEscalationIds={openEscalationIds}
            />
          </div>

          <div>
            <h2 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-navy/50">Guest</h2>
            <p className="text-sm font-semibold text-white">{guest?.name || '—'}</p>
            {guest?.phone && <p className="text-sm text-navy/60">{displayPhone(guest.phone)}</p>}
            {guest?.email && <p className="text-sm text-navy/60">{guest.email}</p>}
            {guest && <GuestEditor guestId={guest.id as string} name={guest.name as string | null} email={guest.email as string | null} />}
          </div>

          <div>
            <h2 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-navy/50">Chat assignment</h2>
            <AssignmentSelect
              conversationId={id}
              value={conversation.assigned_staff_id as string | null}
              staff={(staffList ?? []).map((s) => ({ id: s.id as string, label: (s.full_name as string) || (s.email as string) }))}
            />
          </div>

          <div>
            <h2 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-navy/50">Reservations</h2>
            {reservation?.found ? (
              <div className="rounded-xl border border-line px-4 py-3">
                <p className="text-sm font-semibold text-white">
                  {[reservation.roomTypeName, reservation.roomName ? `Room ${reservation.roomName}` : null].filter(Boolean).join(' · ') || 'Reservation'}
                </p>
                <p className="text-xs text-navy/70">
                  {reservation.startDate} → {reservation.endDate}
                </p>
                <p className="text-xs text-navy/55">
                  {(reservation.status ?? '').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())} · #{saved?.confirmation_number}
                </p>
                {typeof reservation.balance === 'number' && reservation.balance > 0 && (
                  <p className="mt-1 text-xs text-red-300">Balance due: {reservation.balance.toLocaleString('en-US')} MXN</p>
                )}
              </div>
            ) : (
              <p className="text-sm text-navy/60">None found.</p>
            )}
            {conversation.guest_id && <ReservationLinker conversationId={id} linked={Boolean(saved?.confirmation_number)} />}
            {reservation?.found && <ArrivalTimeEditor conversationId={id} />}
          </div>

          <div>
            <h2 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-navy/50">Escalations</h2>
            {(escalations ?? []).length === 0 ? (
              <p className="text-sm text-navy/60">None.</p>
            ) : (
              <div className="space-y-3">
                {(escalations ?? []).map((e) => (
                  <Link key={e.id} href="/escalations" className="block rounded-xl border border-line px-3 py-2 hover:bg-white/[0.03]">
                    <p className="text-xs">
                      <span className="text-clay">{e.category}</span>
                      <span className="ml-2 uppercase text-navy/45">{e.urgency}</span>
                    </p>
                    <p className="text-sm text-navy/80">{e.summary}</p>
                  </Link>
                ))}
              </div>
            )}
          </div>

          <div>
            <h2 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-navy/50">Notes</h2>
            <NotesEditor conversationId={id} value={conversation.notes as string | null} />
          </div>
        </MobileFold>
      </div>
    </div>
  )
}

/** Common English words, for guessing whether a guest writes in English. */
const EN_WORDS = new Set(['the', 'a', 'an', 'is', 'are', 'i', 'you', 'we', 'it', 'to', 'of', 'and', 'in', 'for', 'on', 'my', 'me', 'do', 'can', 'what', 'how', 'have', 'with', 'at', 'be', 'this', 'that', 'there', 'please', 'thanks', 'thank', 'hi', 'hello', 'yes', 'no', 'room', 'our', 'will', 'would', 'is', 'from', 'your', 'time', 'where', 'when', 'great', 'ok', 'just', 'so', 'but', 'not', 'if', 'get', 'need'])
