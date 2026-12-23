'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'

interface Email {
  id: string
  from_email: string | null
  from_name: string | null
  subject: string | null
  body_text: string | null
  received_at: string
  category: string
  summary: string | null
  status: 'new' | 'done'
  action: 'arrival_saved' | 'arrival_not_saved' | 'complaint_alerted' | null
  action_detail: string | null
  reply_text: string | null
  reply_status: 'sent' | 'not_sent' | 'failed' | null
  reply_detail: string | null
  read: boolean
  attachments: { id: string; filename: string; content_type: string | null; size_bytes: number | null }[]
}

const isImage = (t: string | null) => /^image\/(png|jpe?g|gif|webp|avif)$/i.test(t ?? '')
const fmtSize = (n: number | null) => (n == null ? '' : n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

const LABEL: Record<string, string> = {
  inquiry: 'Inquiry',
  reservation: 'Reservation',
  billing: 'Billing',
  job: 'Job application',
  sales: 'Sales / partners',
  other: 'Other',
  automated: 'Automated',
  review: 'Review',
}
const COLOR: Record<string, string> = {
  inquiry: 'bg-sky-500/15 text-sky-200',
  reservation: 'bg-emerald-500/15 text-emerald-200',
  billing: 'bg-amber-500/15 text-amber-200',
  job: 'bg-violet-500/15 text-violet-200',
  sales: 'bg-pink-500/15 text-pink-200',
  other: 'bg-white/10 text-navy/80',
  automated: 'bg-white/5 text-navy/50',
}
const FILTERS = ['all', 'inquiry', 'reservation', 'billing', 'job', 'sales', 'other'] as const

/**
 * The hotel's incoming emails.
 *  mode 'inbox'   → Email: emails that still need a person (not handled). Reply here; a reply marks the email handled.
 *  mode 'handled' → Automatised Email inquiries: emails Lana answered or that were marked handled. Can be marked un-handled.
 */
export default function EmailList({ mode, onSent }: { mode: 'inbox' | 'handled'; onSent?: () => void }) {
  const [emails, setEmails] = useState<Email[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all')
  const view: 'new' | 'done' = mode === 'inbox' ? 'new' : 'done'
  const [replyFor, setReplyFor] = useState<string | null>(null)
  const [draft, setDraft] = useState({ subject: '', body: '', cc: '', signature: true })
  const [sending, setSending] = useState(false)
  const [sendErr, setSendErr] = useState<string | null>(null)
  const [showAutomated, setShowAutomated] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [lastChecked, setLastChecked] = useState<string | null>(null)
  const [lastError, setLastError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkBusy, setBulkBusy] = useState(false)

  const load = useCallback(() => {
    fetch(`/api/email-inquiries${showAutomated ? '?automated=1' : ''}`)
      .then((r) => r.json())
      .then((j) => {
        setEmails(j.emails ?? [])
        setLastChecked(j.lastChecked ?? null)
        setLastError(j.lastError ?? null)
        setLoading(false)
      })
  }, [showAutomated])
  useEffect(() => {
    load()
    const t = setInterval(load, 60_000)
    return () => clearInterval(t)
  }, [load])

  async function patch(id: string, change: { status?: string; category?: string }) {
    setEmails((list) => list.map((e) => (e.id === id ? { ...e, ...change } as Email : e)))
    await fetch('/api/email-inquiries', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ...change }) })
    if (change.category === 'review') load()
  }

  async function ignoreSender(e: Email) {
    if (!e.from_email) return
    if (!confirm(`Ignore ${e.from_email}? Their emails leave the panel and future ones are not saved or answered. You can undo it in Settings → Ignored senders.`)) return
    const res = await fetch('/api/ignored-senders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value: e.from_email, label: e.from_name ?? '' }) })
    if (res.ok) setEmails((list) => list.filter((m) => m.from_email !== e.from_email))
    else alert((await res.json().catch(() => ({}))).error ?? 'Could not ignore this sender')
  }

  async function markRead(ids: string[], read: boolean) {
    if (!ids.length) return
    setEmails((list) => list.map((e) => (ids.includes(e.id) ? { ...e, read } : e)))
    await fetch('/api/item-reads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'email', ids, read }) })
  }

  async function bulkSetStatus(ids: string[], status: 'new' | 'done') {
    if (!ids.length) return
    setBulkBusy(true)
    setEmails((list) => list.map((e) => (ids.includes(e.id) ? { ...e, status } : e)))
    setSelected(new Set())
    await fetch('/api/email-inquiries', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids, status }) })
    setBulkBusy(false)
  }

  function toggleSelected(id: string) {
    setSelected((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const inView = useMemo(() => emails.filter((e) => e.status === view && (e.category !== 'automated' || showAutomated)), [emails, view, showAutomated])
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: inView.length }
    for (const e of inView) c[e.category] = (c[e.category] ?? 0) + 1
    return c
  }, [inView])
  const visible = inView.filter((e) => filter === 'all' || e.category === filter)
  const unreadVisible = visible.filter((e) => !e.read)
  const visibleIds = useMemo(() => visible.map((e) => e.id), [visible])
  const selectedVisible = visibleIds.filter((id) => selected.has(id))
  const allVisibleSelected = visibleIds.length > 0 && selectedVisible.length === visibleIds.length

  useEffect(() => { setSelected(new Set()) }, [filter, showAutomated])

  return (
    <div className="w-full">
      <p className="text-xs text-navy/45">
        {lastChecked ? `Inbox checked ${new Date(lastChecked).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Inbox not checked yet'} · every 5 min
      </p>
      {lastError && <p className="mt-4 rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-300">Couldn't read the inbox: {lastError}</p>}

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`rounded-full border px-3 py-1 text-xs ${filter === f ? 'border-clay bg-clay/15 text-white' : 'border-line text-navy/60 hover:text-navy'}`}
            >
              {f === 'all' ? 'All' : LABEL[f]} {counts[f] ? <span className="ml-0.5 text-navy/50">{counts[f]}</span> : null}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-navy/55">
            <input type="checkbox" checked={showAutomated} onChange={(e) => setShowAutomated(e.target.checked)} className="accent-clay" />
            Show automated
          </label>
          {unreadVisible.length > 0 && (
            <button onClick={() => markRead(unreadVisible.map((e) => e.id), true)} className="rounded-lg border border-line px-3 py-1 text-xs text-navy hover:bg-line/40">
              Mark all as read ({unreadVisible.length})
            </button>
          )}
        </div>
      </div>

      {visible.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-navy/60">
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={allVisibleSelected}
              onChange={(e) => setSelected(e.target.checked ? new Set(visibleIds) : new Set())}
              className="accent-clay"
            />
            Select all {visibleIds.length}
          </label>
          {selectedVisible.length > 0 && (
            <>
              <span>{selectedVisible.length} selected</span>
              {view === 'new' ? (
                <button
                  disabled={bulkBusy}
                  onClick={() => bulkSetStatus(selectedVisible, 'done')}
                  className="rounded-lg border border-line px-3 py-1 text-navy hover:bg-line/40 disabled:opacity-50"
                >
                  Mark handled
                </button>
              ) : (
                <button
                  disabled={bulkBusy}
                  onClick={() => bulkSetStatus(selectedVisible, 'new')}
                  className="rounded-lg border border-line px-3 py-1 text-navy hover:bg-line/40 disabled:opacity-50"
                >
                  Mark un-handled
                </button>
              )}
              <button onClick={() => setSelected(new Set())} className="text-navy/40 hover:text-navy">Clear</button>
            </>
          )}
        </div>
      )}

      {loading && <p className="mt-6 text-sm text-navy/55">Loading…</p>}
      {!loading && visible.length === 0 && <p className="mt-6 text-sm text-navy/55">Nothing here.</p>}

      <div className="mt-4 divide-y divide-line overflow-hidden rounded-xl border border-line">
        {visible.map((e) => {
          const expanded = open === e.id
          const replySubject = e.subject?.toLowerCase().startsWith('re:') ? e.subject : `Re: ${e.subject ?? ''}`
          return (
            <div key={e.id} className="bg-surface/30">
              <div className="flex items-start gap-2 px-2">
                <input
                  type="checkbox"
                  checked={selected.has(e.id)}
                  onChange={() => toggleSelected(e.id)}
                  className="mt-4 shrink-0 accent-clay"
                />
                <button
                  onClick={() => {
                    setOpen(expanded ? null : e.id)
                    if (!expanded && !e.read) markRead([e.id], true)
                  }}
                  className="flex w-full min-w-0 items-start gap-3 px-2 py-3 text-left hover:bg-surface/60"
                >
                  <span title={e.read ? 'Read' : 'Unread'} className={`mt-2 h-2 w-2 shrink-0 rounded-full ${e.read ? 'bg-emerald-400/60' : 'bg-[#ef4d3f]'}`} />
                  <span className={`mt-0.5 shrink-0 rounded-md px-2 py-0.5 text-[11px] ${COLOR[e.category] ?? COLOR.other}`}>{LABEL[e.category] ?? e.category}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <span className={`truncate text-sm text-white ${e.read ? 'font-medium' : 'font-bold'}`}>{e.from_name || e.from_email || 'Unknown sender'}</span>
                      <span className="shrink-0 text-[11px] text-navy/45">{new Date(e.received_at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                    </span>
                    <span className="block truncate text-sm text-navy/85">{e.attachments?.length > 0 && <span title={`${e.attachments.length} attachment(s)`} className="mr-1.5">📎</span>}{e.subject}</span>
                    {e.summary && <span className="mt-0.5 block text-xs text-navy/55">{e.summary}</span>}
                    {e.action && (
                      <span className={`mt-1.5 block rounded-md px-2 py-1 text-xs ${e.action === 'arrival_saved' ? 'bg-emerald-500/10 text-emerald-200' : 'bg-amber-500/10 text-amber-200'}`}>
                        {e.action === 'arrival_saved' ? '✓ ' : '⚠ '}{e.action_detail}
                      </span>
                    )}
                    {e.reply_status && (
                      <span className={`mt-1 block rounded-md px-2 py-1 text-xs ${e.reply_status === 'sent' ? 'bg-emerald-500/10 text-emerald-200' : 'bg-amber-500/10 text-amber-200'}`}>
                        {e.reply_status === 'sent' ? '✉ Lana replied · ' : '✉ Not sent · '}{e.reply_detail}
                      </span>
                    )}
                  </span>
                </button>
              </div>
              {expanded && (
                <div className="border-t border-line px-4 pb-4 pt-3">
                  <p className="text-xs text-navy/50">{e.from_email}</p>
                  {e.reply_text && (
                    <div className="mt-2 rounded-lg border border-line bg-surface/60 p-3">
                      <p className="mb-1 text-[11px] uppercase tracking-wide text-navy/50">{e.reply_status === 'sent' ? 'Reply Lana sent' : 'Suggested reply'}</p>
                      <p className="whitespace-pre-wrap text-sm text-navy/90">{e.reply_text}</p>
                      {e.reply_status !== 'sent' && (
                        <button onClick={() => navigator.clipboard?.writeText(e.reply_text ?? '')} className="mt-2 rounded-md border border-line px-2 py-1 text-xs text-navy hover:bg-line/40">Copy reply</button>
                      )}
                    </div>
                  )}
                  <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/20 p-3 font-sans text-sm text-navy/85">{e.body_text || '(empty)'}</pre>
                  {e.attachments?.length > 0 && (
                    <div className="mt-3">
                      <p className="mb-1.5 text-[11px] uppercase tracking-wide text-navy/50">Attachments ({e.attachments.length})</p>
                      <div className="flex flex-wrap gap-2">
                        {e.attachments.map((a) => (
                          <div key={a.id} className="flex max-w-full items-center gap-2 rounded-lg border border-line bg-surface/60 p-2">
                            {isImage(a.content_type) ? (
                              <a href={`/api/email-inquiries/attachments/${a.id}`} target="_blank" rel="noopener noreferrer">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={`/api/email-inquiries/attachments/${a.id}`} alt={a.filename} className="h-14 w-14 rounded-md object-cover" />
                              </a>
                            ) : (
                              <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md bg-black/20 text-xl">{a.content_type === 'application/pdf' ? '📄' : '📎'}</span>
                            )}
                            <div className="min-w-0">
                              <a href={`/api/email-inquiries/attachments/${a.id}`} target="_blank" rel="noopener noreferrer" className="block max-w-[240px] truncate text-sm font-medium text-white hover:underline">{a.filename}</a>
                              <p className="text-[11px] text-navy/50">{fmtSize(a.size_bytes)}</p>
                              <div className="mt-0.5 flex gap-3 text-xs">
                                <a href={`/api/email-inquiries/attachments/${a.id}`} target="_blank" rel="noopener noreferrer" className="text-sky-300 hover:underline">Open</a>
                                <a href={`/api/email-inquiries/attachments/${a.id}?download=1`} className="text-sky-300 hover:underline">Download</a>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {e.from_email && mode === 'inbox' && (
                      <button
                        onClick={() => { setReplyFor(e.id); setSendErr(null); setDraft({ subject: replySubject ?? '', body: e.reply_status !== 'sent' && e.reply_text ? e.reply_text : '', cc: '', signature: true }) }}
                        className="rounded-lg bg-clay px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
                      >
                        Reply
                      </button>
                    )}
                    <button onClick={() => markRead([e.id], !e.read)} className="rounded-lg border border-line px-3 py-1.5 text-xs text-navy hover:bg-line/40">
                      {e.read ? 'Mark as unread' : 'Mark as read'}
                    </button>
                    <button onClick={() => patch(e.id, { status: e.status === 'new' ? 'done' : 'new' })} className="rounded-lg border border-line px-3 py-1.5 text-xs text-navy hover:bg-line/40">
                      {e.status === 'new' ? 'Mark handled' : 'Mark un-handled'}
                    </button>
                    {e.from_email && (
                      <button onClick={() => ignoreSender(e)} className="rounded-lg border border-line px-3 py-1.5 text-xs text-red-300 hover:bg-line/40">
                        🚫 Ignore sender
                      </button>
                    )}
                    <label className="ml-auto flex items-center gap-1.5 text-xs text-navy/55">
                      Move to
                      <select value={e.category} onChange={(ev) => patch(e.id, { category: ev.target.value })} className="rounded-md border border-line bg-surface px-2 py-1 text-xs text-navy">
                        {Object.keys(LABEL).map((k) => <option key={k} value={k}>{LABEL[k]}</option>)}
                      </select>
                    </label>
                  </div>
                  {replyFor === e.id && (
                    <div className="mt-3 rounded-lg border border-line bg-surface/60 p-3">
                      <p className="text-[11px] uppercase tracking-wide text-navy/50">Reply to {e.from_email}</p>
                      <input value={draft.subject} onChange={(ev) => setDraft({ ...draft, subject: ev.target.value })} className="mt-2 w-full rounded-md border border-line bg-paper px-2 py-1.5 text-sm text-white" placeholder="Subject" />
                      <input value={draft.cc} onChange={(ev) => setDraft({ ...draft, cc: ev.target.value })} className="mt-2 w-full rounded-md border border-line bg-paper px-2 py-1.5 text-sm text-white" placeholder="Cc (optional)" />
                      <textarea value={draft.body} onChange={(ev) => setDraft({ ...draft, body: ev.target.value })} rows={8} className="mt-2 w-full rounded-md border border-line bg-paper px-2 py-1.5 text-sm text-white" placeholder="Your message" />
                      <label className="mt-1 flex items-center gap-2 text-xs text-navy/60"><input type="checkbox" checked={draft.signature} onChange={(ev) => setDraft({ ...draft, signature: ev.target.checked })} /> Add signature (set it under Email → Signature)</label>
                      {sendErr && <p className="mt-1 text-xs text-red-300">{sendErr}</p>}
                      <div className="mt-2 flex gap-2">
                        <button disabled={sending} onClick={async () => {
                          setSending(true); setSendErr(null)
                          const r = await fetch('/api/email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to: e.from_email, cc: draft.cc, subject: draft.subject, body: draft.body, replyToId: e.id, signature: draft.signature }) })
                          const j = await r.json().catch(() => ({}))
                          setSending(false)
                          if (!r.ok) { setSendErr(j.error ?? 'Could not send'); return }
                          setReplyFor(null); setEmails((list) => list.map((m) => (m.id === e.id ? { ...m, status: 'done' } : m))); onSent?.()
                        }} className="rounded-lg bg-clay px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">{sending ? 'Sending…' : 'Send reply'}</button>
                        <button onClick={() => setReplyFor(null)} className="rounded-lg border border-line px-3 py-1.5 text-xs text-navy">Cancel</button>
                      </div>
                      <p className="mt-1 text-[11px] text-navy/45">Sent from the hotel&apos;s email account. After sending, the email moves to Automatised Email inquiries.</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
