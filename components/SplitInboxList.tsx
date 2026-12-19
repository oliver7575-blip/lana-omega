'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { InboxListRow } from './InboxList'

type Filter = 'all' | 'unread' | 'needs' | 'guests' | 'taken'

const CHANNEL_CLS: Record<string, string> = {
  whatsapp: 'bg-[#1f8a5b]/35 text-[#8be0b4]',
  email: 'bg-[#4678f0]/35 text-[#a9c3ff]',
  instagram: 'bg-[#c2417c]/35 text-[#ffb0d3]',
  widget: 'bg-white/10 text-navy/70',
}
const CHANNEL_LABEL: Record<string, string> = { whatsapp: 'WhatsApp', email: 'Email', instagram: 'Instagram', widget: 'Website', ota: 'Booking.com / Airbnb' }

/** "Needs me" is the same thing as an open escalation: handling one in Escalations (or here) clears the other. */
const needsMe = (r: InboxListRow) => Boolean(r.needsAttention)

/** Left column of the Messages screen: filters, the conversation list, and the one that is open. */
export default function SplitInboxList({ rows, selectedId, q }: { rows: InboxListRow[]; selectedId: string | null; q?: string }) {
  const router = useRouter()
  // Opening Messages lands on "Needs me" when anything there is waiting, otherwise on "All" (decided once, so the list doesn't jump while working).
  const [filter, setFilter] = useState<Filter>(() => (rows.some(needsMe) ? 'needs' : 'all'))
  const [override, setOverride] = useState<Record<string, boolean>>({})
  const [statusOv, setStatusOv] = useState<Record<string, string>>({})
  const taken = (r: InboxListRow) => (r.id in statusOv ? statusOv[r.id] : r.status) === 'human_takeover'
  const isUnread = (r: InboxListRow) => (r.id in override ? override[r.id] : r.unread)

  const counts = {
    all: rows.length,
    unread: rows.filter(isUnread).length,
    needs: rows.filter(needsMe).length,
    guests: rows.filter((r) => r.guestStage).length,
    taken: rows.filter(taken).length,
  }
  const shown = rows.filter((r) => (filter === 'unread' ? isUnread(r) : filter === 'needs' ? needsMe(r) : filter === 'guests' ? Boolean(r.guestStage) : filter === 'taken' ? taken(r) : true))
    .sort((a, b) => (filter === 'guests' ? (a.guestStage === b.guestStage ? 0 : a.guestStage === 'in' ? -1 : 1) : 0))

  async function handBack(id: string) {
    setStatusOv((o) => ({ ...o, [id]: 'active' }))
    const res = await fetch(`/api/conversations/${id}/status`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'active' }) })
    if (!res.ok) setStatusOv((o) => ({ ...o, [id]: 'human_takeover' }))
    else router.refresh()
  }

  async function markAllRead() {
    const ids = rows.filter(isUnread).map((r) => r.id)
    if (!ids.length) return
    setOverride((o) => ({ ...o, ...Object.fromEntries(ids.map((id) => [id, false])) }))
    await fetch('/api/inbox/read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids, read: true }) })
    router.refresh()
  }

  const chip = (key: Filter, label: string, n: number, hot?: boolean) => (
    <button
      key={key}
      onClick={() => setFilter(key)}
      className={`flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] transition ${filter === key ? 'border-white/30 bg-white/15 text-white' : 'border-line text-navy/70 hover:bg-white/[0.05]'}`}
    >
      {label}
      {n > 0 && <span className={`rounded-full px-1.5 text-[10px] leading-4 ${hot ? 'bg-[#ef4d3f] text-white' : 'bg-white/10'}`}>{n}</span>}
    </button>
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      <form method="get" action="/inbox" className="mb-2.5">
        <input
          name="q"
          defaultValue={q ?? ''}
          placeholder="Search guests or messages…"
          className="block w-full rounded-full border border-line bg-surface px-4 py-1.5 text-sm text-navy outline-none placeholder:text-navy/40 focus:border-clay"
        />
      </form>
      <div className="mb-2 flex flex-wrap gap-1">
        {chip('all', 'All', counts.all)}
        {chip('guests', 'Guests', counts.guests)}
        {chip('needs', 'Needs me', counts.needs, true)}
        {chip('taken', 'Taken over', counts.taken)}
        {chip('unread', 'Unread', counts.unread)}
      </div>
      <div className="mb-1 flex items-center justify-between px-1 text-[11px] text-navy/50">
        <span>{q ? `Results for “${q}”` : `${shown.length} conversation${shown.length === 1 ? '' : 's'}`}{q && <> · <Link href="/inbox" className="text-clay hover:underline">clear</Link></>}</span>
        <button onClick={markAllRead} disabled={counts.unread === 0} className="hover:text-navy disabled:opacity-30">Mark all read</button>
      </div>

      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">
        {shown.length === 0 && <p className="px-3 py-8 text-center text-sm text-navy/50">No conversations here.</p>}
        {shown.map((r) => {
          const unread = isUnread(r)
          const sel = r.id === selectedId
          return (
            <div key={r.id}>
            {filter === 'taken' && (
              <button
                onClick={() => handBack(r.id)}
                title="Hand this conversation back to Lana"
                className="mb-0.5 ml-1 flex items-center gap-1.5 rounded-full px-1.5 py-0.5 text-[10.5px] text-[#ff9a8c] hover:bg-white/[0.06]"
              >
                <span className="relative inline-block h-3.5 w-6 rounded-full bg-[#d63a2a]"><span className="absolute left-0.5 top-0.5 h-2.5 w-2.5 rounded-full bg-white" /></span>
                Hand back to Lana
              </button>
            )}
            <Link
              href={`/inbox?c=${r.id}${q ? `&q=${encodeURIComponent(q)}` : ''}`}
              scroll={false}
              onClick={() => { if (unread) setOverride((o) => ({ ...o, [r.id]: false })) }}
              className={`flex items-start gap-2.5 rounded-xl border-l-2 px-3 py-2.5 transition ${taken(r) ? 'border-[#d63a2a]/70' : 'border-transparent'} ${sel ? 'bg-white/[0.11]' : 'hover:bg-white/[0.05]'}`}
            >
              <div className="relative mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-paper font-display text-base italic text-white">
                {r.name ? r.name[0].toUpperCase() : '·'}
                {unread && <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#0e1a3d] bg-[#ef4d3f]" />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    {r.roomNo && <span className="max-w-[45%] shrink-0 truncate rounded-md border border-[#e5382b] bg-white px-1.5 py-px text-[11px] font-bold text-[#e5382b]">{r.roomNo}</span>}
                    <span className={`truncate text-[13.5px] text-white ${unread ? 'font-semibold' : ''}`}>{r.name || r.phone || 'Guest'}</span>
                    {taken(r) && (
                      <svg className="h-3 w-3 shrink-0 text-[#e5503f]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-label="Taken over by staff"><title>Taken over by staff — Lana is not answering</title><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></svg>
                    )}
                  </span>
                  <span className="shrink-0 text-[11px] text-navy/45">{r.ago.replace(' ago', '')}</span>
                </div>
                <p className={`truncate text-[12.5px] ${unread ? 'text-navy' : 'text-navy/60'}`}>{r.preview}</p>
                <div className="mt-1 flex flex-wrap items-center gap-1">
                  <span className={`rounded-full px-2 py-px text-[10px] ${CHANNEL_CLS[r.channel] ?? 'bg-white/10 text-navy/70'}`}>{CHANNEL_LABEL[r.channel] ?? r.channel}</span>
                  {r.needsAttention && <span className="rounded-full bg-[#ef4d3f]/25 px-2 py-px text-[10px] text-[#ffb3ab]">needs me</span>}
                  {r.waitingHours != null && r.waitingHours >= 2 && (
                    <span className={`rounded-full px-2 py-px text-[10px] ${r.waitingHours >= 24 ? 'bg-[#4a1a1a] text-[#ffb3ab]' : 'bg-[#3a2a0c] text-[#ffcf80]'}`}>
                      waiting {r.waitingHours >= 24 ? `${Math.floor(r.waitingHours / 24)}d` : `${Math.floor(r.waitingHours)}h`}
                    </span>
                  )}
                  {r.lanaRetrying && <span className="rounded-full bg-[#3a2a0c] px-2 py-px text-[10px] text-[#ffcf80]">retrying</span>}
                  {r.automated && <span className="rounded-full bg-[#2a2147] px-2 py-px text-[10px] text-[#c9b8ff]">automated</span>}
                </div>
              </div>
            </Link>
            </div>
          )
        })}
      </div>
    </div>
  )
}
