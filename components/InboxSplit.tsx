import Link from 'next/link'
import { requireStaff } from '@/lib/staff-context'
import { displayPhone, loadInbox, timeAgo } from '@/lib/inbox'
import LiveRefresh from './LiveRefresh'
import SplitInboxList from './SplitInboxList'
import ConversationPanel from './ConversationPanel'

const INTEGRATION_LABELS: Record<string, string> = {
  whatsapp: 'WhatsApp',
  pms_cloudbeds: 'Cloudbeds',
  pms_lodgify: 'Lodgify',
  instagram: 'Instagram',
  email: 'Email',
  transcription_deepgram: 'Voice notes (Deepgram)',
  costs_anthropic: 'Claude costs',
}

/** Messages: conversation list · open conversation · guest panel with quick actions, all on one screen. */
export default async function InboxSplit({ q, c }: { q?: string; c?: string }) {
  const { supabase, staff } = await requireStaff()
  if (!staff) return <p className="p-10 text-navy/70">Signed in, but no hotel is linked to this account.</p>

  // Opening a conversation marks it read, before the list is loaded so its dot clears straight away.
  if (c) {
    const { data: conv } = await supabase.from('conversations').select('tenant_id').eq('id', c).maybeSingle()
    if (conv) {
      await supabase.from('conversation_reads').upsert(
        { conversation_id: c, staff_user_id: staff.id, tenant_id: conv.tenant_id, read_at: new Date().toISOString() },
        { onConflict: 'conversation_id,staff_user_id' }
      )
    }
  }

  const [{ rows }, { data: failing }] = await Promise.all([
    loadInbox(supabase, staff.id, { q }),
    supabase.from('tenant_integrations').select('integration_type').eq('status', 'connected').eq('last_check_ok', false),
  ])

  return (
    <main className="flex h-[calc(100dvh-4rem)] min-h-[480px] flex-col">
      <LiveRefresh tables={['messages', 'conversations']} pollMs={60000} />
      {(failing ?? []).length > 0 && (
        <div className="mb-3 shrink-0 rounded-xl border border-red-400/30 bg-red-400/10 px-4 py-2 text-sm text-red-200">
          ⚠ Connection problem: {(failing ?? []).map((f) => INTEGRATION_LABELS[f.integration_type] ?? f.integration_type).join(', ')} failed its last check.{' '}
          <Link href="/integrations" className="underline">Review integrations</Link>
        </div>
      )}
      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[320px_1fr]">
        <section className={`${c ? 'hidden lg:block' : ''} min-h-0`}>
          <SplitInboxList
            rows={rows.map((r) => ({
              id: r.id,
              name: r.guestName?.trim() || '',
              channel: r.channel,
              reservationStatus: r.reservationStatus ?? null,
              phone: r.guestPhone ? displayPhone(r.guestPhone) : null,
              preview: r.preview,
              status: r.status,
              unread: r.unread,
              ago: timeAgo(r.lastMessageAt),
              waitingHours: r.waitingHours,
              lanaRetrying: r.lanaRetrying,
              automated: r.automated,
              needsAttention: r.needsAttention,
              guestStage: r.guestStage,
              roomNo: r.roomNo,
            }))}
            selectedId={c ?? null}
            q={q}
          />
        </section>
        <section className={`${c ? '' : 'hidden lg:flex'} min-h-0 min-w-0 overflow-hidden rounded-2xl border border-line bg-surface max-lg:rounded-lg`}>
          {c ? (
            <div key={c} className="h-full min-w-0 flex-1"><ConversationPanel id={c} embedded /></div>
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-navy/50">Pick a conversation to read and reply.</div>
          )}
        </section>
      </div>
    </main>
  )
}
