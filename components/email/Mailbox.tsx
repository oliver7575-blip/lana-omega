'use client'

import { guestMessageOnly, isPlatformRelay, relaySummary } from '@/lib/email-clean'
import { useCallback, useEffect, useMemo, useState } from 'react'
import LiveRefresh from '@/components/LiveRefresh'

type Folder = 'inbox' | 'sent' | 'spam' | 'trash'
interface Att { id: string; filename: string; content_type: string | null; size_bytes: number | null }
interface InMail {
  kind: 'in'; id: string; at: string; folder: string
  from_email: string | null; from_name: string | null; subject: string | null; body_preview: string | null
  category: string; summary: string | null; status: 'new' | 'done'
  action: string | null; action_detail: string | null
  reply_text: string | null; reply_status: 'sent' | 'not_sent' | 'failed' | null; reply_detail: string | null
  read: boolean; attachments: Att[]
  lana_off?: boolean
  mailbox?: string | null
}
interface OutMail {
  kind: 'out'; id: string; at: string; folder: string
  to_email: string; cc: string | null; subject: string; body_preview: string | null
  reply_to_email_id: string | null; sent_by: string | null; status: string; error: string | null; read: true
  mailbox?: string | null
}
type Mail = InMail | OutMail
interface Compose { to: string; cc: string; subject: string; body: string; signature: boolean; replyToId?: string; title: string; from?: string }

const LABEL: Record<string, string> = { inquiry: 'Inquiry', reservation: 'Reservation', billing: 'Billing', job: 'Job application', sales: 'Sales / partners', other: 'Other', automated: 'Automated', review: 'Review' }
const COLOR: Record<string, string> = {
  inquiry: 'bg-sky-500/15 text-sky-200', reservation: 'bg-emerald-500/15 text-emerald-200', billing: 'bg-amber-500/15 text-amber-200',
  job: 'bg-violet-500/15 text-violet-200', sales: 'bg-pink-500/15 text-pink-200', other: 'bg-white/10 text-navy/80', automated: 'bg-white/5 text-navy/50', review: 'bg-white/10 text-navy/80',
}
const FOLDERS: { key: Folder; label: string; icon: string }[] = [
  { key: 'inbox', label: 'Inbox', icon: '📥' },
  { key: 'sent', label: 'Sent', icon: '📤' },
  { key: 'spam', label: 'Spam', icon: '⚠️' },
  { key: 'trash', label: 'Trash', icon: '🗑' },
]
const isImage = (t: string | null) => /^image\/(png|jpe?g|gif|webp|avif)$/i.test(t ?? '')
const fmtSize = (n: number | null) => (n == null ? '' : n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)
const when = (iso: string) => {
  const d = new Date(iso), now = new Date()
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })
}
const key = (m: Mail) => `${m.kind}:${m.id}`
/** Unread = not opened AND still needing someone: an email that was answered or handled never shows as unread. */
const unread = (m: Mail) => m.kind === 'in' && !m.read && m.status !== 'done'
const quote = (m: Mail, body: string) => {
  const who = m.kind === 'in' ? `${m.from_name ? `${m.from_name} ` : ''}<${m.from_email ?? ''}>` : `To ${m.to_email}`
  return `\n\n---------- Forwarded message ----------\nFrom: ${who}\nDate: ${new Date(m.at).toLocaleString()}\nSubject: ${m.subject ?? ''}\n\n${body}`
}

/** Email: Inbox (handled emails stay, marked ✓), Sent, Spam, Trash — with the batch tools of a normal email program. */
export default function Mailbox() {
  const [folder, setFolder] = useState<Folder>('inbox')
  const [items, setItems] = useState<Mail[]>([])
  const [counts, setCounts] = useState({ inbox: 0, spam: 0, trash: 0 })
  const [loading, setLoading] = useState(true)
  const [lastChecked, setLastChecked] = useState<string | null>(null)
  const [lastError, setLastError] = useState<string | null>(null)
  const [account, setAccount] = useState<{ connected: boolean; from: string | null; fromName: string | null } | null>(null)

  const [show, setShow] = useState<'all' | 'needs' | 'handled'>('all')
  const [cat, setCat] = useState('all')
  const [search, setSearch] = useState('')
  const [showAutomated, setShowAutomated] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState<string | null>(null)

  const [bodies, setBodies] = useState<Record<string, string>>({})
  /** Relayed Booking.com / Airbnb mail shows only the guest's message; these are the ones opened in full. */
  const [showFull, setShowFull] = useState<Record<string, boolean>>({})
  /** The full text of one email (the list only has a preview); fetched once, when opened. */
  async function fullBody(m: Mail): Promise<string> {
    const k = key(m)
    if (bodies[k] !== undefined) return bodies[k]
    const r = await fetch(`/api/email/mailbox?item=${m.kind}:${m.id}`).then((x) => x.json()).catch(() => ({ body: m.body_preview ?? '' }))
    const b = String(r.body ?? '')
    setBodies((all) => ({ ...all, [k]: b }))
    return b
  }
  const [extraBoxes, setExtraBoxes] = useState<string[]>([])
  const [extras, setExtras] = useState<{ address: string; label: string | null; lastChecked: string | null; error: string | null }[]>([])
  const [boxFilter, setBoxFilter] = useState('all')
  const [compose, setCompose] = useState<Compose | null>(null)
  const [sending, setSending] = useState(false)
  const [sendErr, setSendErr] = useState<string | null>(null)
  const [sig, setSig] = useState<{ text: string; enabled: boolean } | null>(null)
  const [sigOpen, setSigOpen] = useState(false)
  const [sigMsg, setSigMsg] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/email/mailbox?folder=${folder}${showAutomated ? '&automated=1' : ''}`)
      const j = await r.json()
      setItems(j.items ?? []); setCounts(j.counts ?? { inbox: 0, spam: 0, trash: 0 })
      setExtraBoxes(j.extraMailboxes ?? []); setExtras(j.extras ?? []); setLastChecked(j.lastChecked ?? null); setLastError(j.lastError ?? null)
    } finally { setLoading(false) }
  }, [folder, showAutomated])
  useEffect(() => { setLoading(true); setSelected(new Set()); setOpen(null); load() }, [load])
  useEffect(() => {
    fetch('/api/email').then((r) => r.json()).then((j) => setAccount({ connected: !!j.connected, from: j.from ?? null, fromName: j.fromName ?? null })).catch(() => {})
    fetch('/api/email/signature').then((r) => r.json()).then(setSig).catch(() => {})
  }, [])
  // Tell the server someone is looking, so the mailboxes are read at the fast pace (otherwise every ~15 min).
  useEffect(() => {
    const beat = () => { if (document.visibilityState === 'visible') fetch('/api/email/presence', { method: 'POST' }).catch(() => {}) }
    beat()
    const t = setInterval(beat, 60_000)
    document.addEventListener('visibilitychange', beat)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', beat) }
  }, [])
  const [checking, setChecking] = useState(false)
  async function checkNow() {
    setChecking(true)
    const r = await fetch('/api/email/check', { method: 'POST' }).then((x) => x.json()).catch(() => ({ error: 'Network error' }))
    setChecking(false)
    setFlash(r.error ? `Check finished with a problem: ${r.error}` : r.fetched ? `${r.fetched} new email${r.fetched === 1 ? '' : 's'}` : 'No new emails')
    load()
  }
  // /email?open=in:<id> (from an escalation) opens that email once the list has loaded.
  const [deepLink, setDeepLink] = useState<string | null>(null)
  useEffect(() => { try { setDeepLink(new URLSearchParams(window.location.search).get('open')) } catch {} }, [])
  useEffect(() => {
    if (!deepLink || loading) return
    const m = items.find((x) => key(x) === deepLink)
    if (m) { setOpen(deepLink); fullBody(m); if (m.kind === 'in' && !m.read) markRead([m], true) }
    setDeepLink(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLink, loading, items])
  useEffect(() => { if (!flash) return; const t = setTimeout(() => setFlash(null), 3500); return () => clearTimeout(t) }, [flash])

  const visible = useMemo(() => {
    const s = search.trim().toLowerCase()
    return items.filter((m) => {
      if (boxFilter !== 'all' && (m.mailbox ?? 'main') !== boxFilter) return false
      if (m.kind === 'in' && folder === 'inbox') {
        if (show === 'needs' && m.status !== 'new') return false
        if (show === 'handled' && m.status !== 'done') return false
        if (cat !== 'all' && m.category !== cat) return false
      }
      if (!s) return true
      const hay = m.kind === 'in' ? `${m.from_name} ${m.from_email} ${m.subject} ${m.body_preview}` : `${m.to_email} ${m.cc} ${m.subject} ${m.body_preview}`
      return hay.toLowerCase().includes(s)
    })
  }, [items, folder, show, cat, search, boxFilter])
  const visibleKeys = visible.map(key)
  const sel = visible.filter((m) => selected.has(key(m)))
  const allSel = visibleKeys.length > 0 && sel.length === visibleKeys.length
  const selIn = sel.filter((m): m is InMail => m.kind === 'in')

  async function act(list: Mail[], action: string, extra: Record<string, string> = {}, msg?: string) {
    if (!list.length && action !== 'empty_trash') return
    setBusy(true)
    const r = await fetch('/api/email/mailbox', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: list.map((m) => ({ kind: m.kind, id: m.id })), action, ...extra }) })
    setBusy(false)
    if (!r.ok) { setFlash((await r.json().catch(() => ({}))).error ?? 'Something went wrong'); return }
    setSelected(new Set())
    if (msg) setFlash(msg)
    load()
  }
  async function markRead(list: InMail[], read: boolean) {
    if (!list.length) return
    const ids = list.map((m) => m.id)
    setItems((all) => all.map((m) => (m.kind === 'in' && ids.includes(m.id) ? { ...m, read } : m)))
    setSelected(new Set())
    await fetch('/api/item-reads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'email', ids, read }) })
  }
  async function toggleLana(m: InMail) {
    const sender = (m.from_email ?? '').toLowerCase()
    if (!sender) return
    const off = !m.lana_off
    setItems((all) => all.map((x) => (x.kind === 'in' && (x.from_email ?? '').toLowerCase() === sender ? { ...x, lana_off: off } : x)))
    const r = await fetch('/api/email-inquiries/lana', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ address: sender, off }) })
    if (!r.ok) { setItems((all) => all.map((x) => (x.kind === 'in' && (x.from_email ?? '').toLowerCase() === sender ? { ...x, lana_off: !off } : x))); setFlash('Could not change Lana for this sender') }
    else setFlash(off ? `Lana won't answer ${sender}` : `Lana answers ${sender} again`)
  }
  async function ignoreSender(m: InMail) {
    if (!m.from_email || !confirm(`Ignore ${m.from_email}? Their emails leave the panel and future ones are not saved or answered. You can undo it in Settings → Ignored senders.`)) return
    const r = await fetch('/api/ignored-senders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value: m.from_email, label: m.from_name ?? '' }) })
    if (r.ok) { setFlash(`${m.from_email} ignored`); load() } else setFlash((await r.json().catch(() => ({}))).error ?? 'Could not ignore this sender')
  }

  function reply(m: InMail) {
    setSendErr(null)
    setCompose({ title: `Reply to ${m.from_email}`, to: m.from_email ?? '', cc: '', subject: m.subject?.toLowerCase().startsWith('re:') ? m.subject : `Re: ${m.subject ?? ''}`, body: m.reply_status !== 'sent' && m.reply_text ? m.reply_text : '', signature: true, replyToId: m.id, from: m.mailbox ?? '' })
  }
  async function forward(m: Mail) {
    setSendErr(null)
    const body = await fullBody(m)
    setCompose({ title: 'Forward', to: '', cc: '', subject: m.subject?.toLowerCase().startsWith('fwd:') ? m.subject : `Fwd: ${m.subject ?? ''}`, body: quote(m, body), signature: true })
  }
  async function send() {
    if (!compose) return
    setSending(true); setSendErr(null)
    const r = await fetch('/api/email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(compose) })
    const j = await r.json().catch(() => ({}))
    setSending(false)
    if (!r.ok) { setSendErr(j.error ?? 'Could not send'); return }
    setFlash(`Sent to ${compose.to}`); setCompose(null); load()
  }
  async function saveSig() {
    if (!sig) return
    const r = await fetch('/api/email/signature', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sig) })
    setSigMsg(r.ok ? 'Signature saved' : 'Could not save')
  }

  const btn = 'rounded-lg border border-line px-2.5 py-1 text-xs text-navy hover:bg-line/40 disabled:opacity-50'
  const field = 'w-full rounded-md border border-line bg-paper px-3 py-2 text-sm text-white placeholder:text-navy/40'
  const badge = (n: number) => n > 0 && <span className="ml-auto min-w-[1.25rem] rounded-full bg-[#ef4d3f] px-1.5 text-center text-[11px] font-semibold leading-5 text-white">{n}</span>

  return (
    <div className="w-full">
      {/* New mail shows the moment the server saves it; a slow back-up check covers a dropped connection. */}
      <LiveRefresh tables={['inbound_emails', 'outbound_emails']} onChange={load} pollMs={300000} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold leading-tight tracking-tight text-white">Email</h1>
          <p className="mt-1 text-sm text-navy/55">
            {account?.from ? <b className="text-white">{account.fromName ? `${account.fromName} <${account.from}>` : account.from}</b> : 'The hotel’s email account'}
            {' · '}{lastChecked ? `checked ${new Date(lastChecked).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'not checked yet'} · every 2 min while this page is open
          </p>
          {extras.map((x) => (
            <p key={x.address} className="text-sm text-navy/55">
              <b className="text-white">{x.label ? `${x.label} <${x.address}>` : x.address}</b>{' · '}{x.lastChecked ? `checked ${new Date(x.lastChecked).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'not checked yet'} · every 2 min while this page is open{x.error ? <span className="text-red-300"> · problem: {x.error}</span> : null}
            </p>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button onClick={checkNow} disabled={checking} className="rounded-lg border border-line px-3 py-2 text-sm text-navy hover:bg-white/5 disabled:opacity-50">{checking ? 'Checking…' : '⟳ Check now'}</button>
          <button onClick={() => { setSigOpen(!sigOpen); setSigMsg(null) }} className="rounded-lg border border-line px-3 py-2 text-sm text-navy hover:bg-white/5">Signature</button>
          <button onClick={() => { setSendErr(null); setCompose({ title: 'New email', to: '', cc: '', subject: '', body: '', signature: true }) }} className="esc-primary flex items-center gap-2 rounded-lg bg-clay px-4 py-2 text-sm font-semibold text-white hover:opacity-90">
            <span aria-hidden>✉</span> New email
          </button>
        </div>
      </div>
      {lastError && <p className="mt-3 rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-300">Couldn&apos;t read the inbox: {lastError}</p>}
      {account && !account.connected && <p className="mt-3 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-200">Connect Email (SMTP) under Integrations to send emails.</p>}
      {sigOpen && sig && (
        <div className="mt-4 max-w-2xl rounded-lg border border-line bg-surface/40 p-3">
          <p className="text-sm font-semibold text-white">Email signature</p>
          <p className="text-[12px] text-navy/55">Added under every email sent from here (new emails, replies, forwards). <code>{'{name}'}</code> becomes the name of the person sending.</p>
          <textarea rows={5} className="mt-2 w-full rounded-md border border-line bg-paper px-3 py-2 text-sm text-white" value={sig.text} onChange={(e) => setSig({ ...sig, text: e.target.value })} />
          <label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={sig.enabled} onChange={(e) => setSig({ ...sig, enabled: e.target.checked })} /> Add it to outgoing emails</label>
          <div className="mt-2 flex items-center gap-2"><button onClick={saveSig} className="rounded-lg bg-clay px-3 py-1.5 text-sm text-white">Save signature</button>{sigMsg && <span className="text-[12px] text-navy/60">{sigMsg}</span>}</div>
        </div>
      )}

      <div className="mt-4 flex flex-col gap-4 md:flex-row">
        {/* Folders */}
        <nav className="flex shrink-0 gap-1 overflow-x-auto md:w-44 md:flex-col">
          {FOLDERS.map((f) => (
            <button key={f.key} onClick={() => setFolder(f.key)}
              className={`flex items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-left text-sm ${folder === f.key ? 'esc-nav-on bg-white/[0.06] font-semibold text-white' : 'text-navy/75 hover:bg-white/[0.03]'}`}>
              <span aria-hidden>{f.icon}</span>{f.label}
              {f.key === 'inbox' ? badge(counts.inbox) : f.key === 'spam' ? (counts.spam > 0 && <span className="ml-auto text-[11px] text-navy/50">{counts.spam}</span>) : f.key === 'trash' ? (counts.trash > 0 && <span className="ml-auto text-[11px] text-navy/50">{counts.trash}</span>) : null}
            </button>
          ))}
        </nav>

        <div className="min-w-0 flex-1">
          {/* Compose (new / reply / forward) */}
          {compose && (
            <div className="mb-4 rounded-xl border border-line bg-surface/50 p-3">
              <div className="mb-2 flex items-center justify-between"><p className="text-sm font-semibold text-white">{compose.title}</p><button onClick={() => setCompose(null)} className="text-navy/50 hover:text-navy" aria-label="Close">✕</button></div>
              <div className="space-y-2">
                {extraBoxes.length > 0 && (
                  <select className={field} value={compose.from ?? ''} onChange={(e) => setCompose({ ...compose, from: e.target.value })}>
                    <option value="">From: {account?.from ?? 'main mailbox'}</option>
                    {extraBoxes.map((a) => <option key={a} value={a}>From: {a}</option>)}
                  </select>
                )}
                <input className={field} type="email" placeholder="To" value={compose.to} onChange={(e) => setCompose({ ...compose, to: e.target.value })} autoFocus={!compose.to} />
                <input className={field} placeholder="Cc (optional, separate with commas)" value={compose.cc} onChange={(e) => setCompose({ ...compose, cc: e.target.value })} />
                <input className={field} placeholder="Subject" value={compose.subject} onChange={(e) => setCompose({ ...compose, subject: e.target.value })} />
                <textarea className={field} rows={10} placeholder="Message" value={compose.body} onChange={(e) => setCompose({ ...compose, body: e.target.value })} autoFocus={!!compose.to} />
                {sig?.enabled && sig.text.trim() && (
                  <label className="flex items-center gap-2 text-xs text-navy/60"><input type="checkbox" checked={compose.signature} onChange={(e) => setCompose({ ...compose, signature: e.target.checked })} /> Add signature</label>
                )}
                {sendErr && <p className="text-xs text-red-300">{sendErr}</p>}
                <div className="flex items-center gap-2">
                  <button disabled={sending} onClick={send} className="rounded-lg bg-clay px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50">{sending ? 'Sending…' : 'Send'}</button>
                  <button onClick={() => setCompose(null)} className="rounded-lg border border-line px-3 py-1.5 text-sm text-navy">Discard</button>
                  {compose.replyToId && <span className="text-[11px] text-navy/45">Sending marks the email ✓ handled.</span>}
                </div>
              </div>
            </div>
          )}

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search mail" className="w-48 rounded-lg border border-line bg-paper px-3 py-1.5 text-sm text-white placeholder:text-navy/40" />
            {folder === 'inbox' && (
              <>
                <div className="flex rounded-lg border border-line p-0.5 text-xs">
                  {([['all', 'All'], ['needs', 'Needs attention'], ['handled', 'Handled ✓']] as const).map(([k, l]) => (
                    <button key={k} onClick={() => setShow(k)} className={`rounded-md px-2.5 py-1 ${show === k ? 'bg-surface font-semibold text-white' : 'text-navy/55 hover:text-navy'}`}>{l}</button>
                  ))}
                </div>
                {extras.length > 0 && (
                  <select value={boxFilter} onChange={(e) => setBoxFilter(e.target.value)} className="rounded-lg border border-line bg-surface px-2 py-1.5 text-xs text-navy">
                    <option value="all">All mailboxes</option>
                    <option value="main">{account?.from ?? 'Main mailbox'}</option>
                    {extras.map((x) => <option key={x.address} value={x.address}>{x.label || x.address}</option>)}
                  </select>
                )}
                <select value={cat} onChange={(e) => setCat(e.target.value)} className="rounded-lg border border-line bg-surface px-2 py-1.5 text-xs text-navy">
                  <option value="all">All types</option>
                  {Object.keys(LABEL).filter((k) => k !== 'review' && (k !== 'automated' || showAutomated)).map((k) => <option key={k} value={k}>{LABEL[k]}</option>)}
                </select>
                <label className="flex items-center gap-1.5 text-xs text-navy/55"><input type="checkbox" checked={showAutomated} onChange={(e) => setShowAutomated(e.target.checked)} className="accent-clay" /> Show automated</label>
              </>
            )}
            {folder === 'trash' && <span className="text-[11px] text-navy/45">Emails in Trash are deleted for good after 30 days.</span>}
          </div>

          {/* Batch bar */}
          <div className="mt-3 flex min-h-[34px] flex-wrap items-center gap-2 rounded-lg border border-line bg-surface/30 px-2 py-1.5 text-xs text-navy/70">
            <label className="flex items-center gap-1.5 pr-1">
              <input type="checkbox" checked={allSel} disabled={!visible.length} onChange={(e) => setSelected(e.target.checked ? new Set(visibleKeys) : new Set())} className="accent-clay" />
              {sel.length ? `${sel.length} selected` : `Select all ${visible.length || ''}`}
            </label>
            {sel.length > 0 && (
              <>
                {selIn.length > 0 && folder !== 'trash' && (
                  <>
                    <button className={btn} onClick={() => markRead(selIn, true)}>Mark read</button>
                    <button className={btn} onClick={() => markRead(selIn, false)}>Mark unread</button>
                  </>
                )}
                {folder === 'inbox' && (
                  <>
                    <button className={btn} disabled={busy} onClick={() => act(sel, 'handled', {}, 'Marked handled')}>✓ Mark handled</button>
                    <button className={btn} disabled={busy} onClick={() => act(sel, 'unhandled', {}, 'Marked as needing attention')}>Needs attention</button>
                    <select value="" disabled={busy} onChange={(e) => e.target.value && act(sel, 'category', { category: e.target.value }, `Moved to ${LABEL[e.target.value]}`)} className="rounded-lg border border-line bg-surface px-2 py-1 text-xs text-navy">
                      <option value="">Move to type…</option>
                      {Object.keys(LABEL).map((k) => <option key={k} value={k}>{LABEL[k]}</option>)}
                    </select>
                    <button className={btn} disabled={busy} onClick={() => act(sel, 'spam', {}, 'Moved to Spam — future emails from these senders go to Spam')}>⚠️ Spam</button>
                  </>
                )}
                {folder === 'spam' && <button className={btn} disabled={busy} onClick={() => act(sel, 'notspam', {}, 'Moved back to Inbox')}>Not spam</button>}
                {folder !== 'trash' && <button className={`${btn} text-red-300`} disabled={busy} onClick={() => act(sel, 'trash', {}, 'Moved to Trash')}>🗑 Trash</button>}
                {folder === 'trash' && <button className={btn} disabled={busy} onClick={() => act(sel, 'restore', {}, 'Restored')}>Restore</button>}
                {(folder === 'trash' || folder === 'spam') && (
                  <button className={`${btn} text-red-300`} disabled={busy} onClick={() => confirm(`Delete ${sel.length} email${sel.length === 1 ? '' : 's'} forever? This can't be undone.`) && act(sel, 'delete', {}, 'Deleted forever')}>Delete forever</button>
                )}
                <button onClick={() => setSelected(new Set())} className="text-navy/40 hover:text-navy">Clear</button>
              </>
            )}
            {folder === 'trash' && counts.trash > 0 && !sel.length && (
              <button className={`${btn} ml-auto text-red-300`} disabled={busy} onClick={() => confirm('Empty the Trash? Everything in it is deleted forever.') && act([], 'empty_trash', {}, 'Trash emptied')}>Empty Trash</button>
            )}
            {flash && <span className="ml-auto text-emerald-300">{flash}</span>}
          </div>

          {loading && <p className="mt-6 text-sm text-navy/55">Loading…</p>}
          {!loading && !visible.length && <p className="mt-6 text-sm text-navy/55">{folder === 'inbox' ? 'Nothing here.' : folder === 'sent' ? 'Nothing sent from here yet.' : folder === 'spam' ? 'No spam.' : 'Trash is empty.'}</p>}

          {/* List */}
          <div className="mt-3 divide-y divide-line overflow-hidden rounded-xl border border-line">
            {visible.map((m) => {
              const k = key(m)
              const expanded = open === k
              const handled = m.kind === 'in' && m.status === 'done'
              const needs = m.kind === 'in' && m.status === 'new' && folder === 'inbox'
              return (
                <div key={k} className={`${needs ? 'border-l-[3px] border-l-[#e0a23a]' : 'border-l-[3px] border-l-transparent'} ${handled && folder === 'inbox' ? 'bg-surface/10' : 'bg-surface/30'}`}>
                  <div className="flex items-start gap-2 px-2">
                    <input type="checkbox" checked={selected.has(k)} onChange={() => setSelected((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n })} className="mt-4 shrink-0 accent-clay" aria-label="Select" />
                    <button onClick={() => { setOpen(expanded ? null : k); if (!expanded) fullBody(m); if (!expanded && m.kind === 'in' && !m.read) markRead([m], true) }} className="flex w-full min-w-0 items-start gap-3 px-2 py-3 text-left hover:bg-surface/60">
                      {m.kind === 'in'
                        ? <span title={unread(m) ? 'Unread' : 'Read'} className={`mt-2 h-2 w-2 shrink-0 rounded-full ${unread(m) ? 'bg-[#ef4d3f]' : 'bg-transparent'}`} />
                        : <span className="mt-0.5 shrink-0 text-[13px]" aria-hidden>📤</span>}
                      <span className={`min-w-0 flex-1 ${handled && folder === 'inbox' ? 'opacity-70' : ''}`}>
                        <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                          <span className={`truncate text-sm text-white ${m.kind === 'in' && unread(m) ? 'font-bold' : 'font-medium'}`}>
                            {m.kind === 'in' ? m.from_name || m.from_email || 'Unknown sender' : `To ${m.to_email}${m.cc ? `, cc ${m.cc}` : ''}`}
                          </span>
                          <span className="shrink-0 text-[11px] text-navy/45">{m.mailbox ? <span className="mr-2 rounded bg-white/10 px-1.5 py-0.5" title={m.kind === 'in' ? 'Received at this mailbox' : 'Sent from this mailbox'}>{m.mailbox}</span> : null}{when(m.at)}</span>
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                          {m.kind === 'in' && folder === 'inbox' && (handled
                            ? <span className="rounded-md bg-emerald-500/15 px-1.5 py-px text-[10.5px] font-semibold text-emerald-200">✓ Handled</span>
                            : <span className="rounded-md bg-amber-500/15 px-1.5 py-px text-[10.5px] font-semibold text-amber-200">Needs attention</span>)}
                          {m.kind === 'in' && <span className={`rounded-md px-1.5 py-px text-[10.5px] ${COLOR[m.category] ?? COLOR.other}`}>{LABEL[m.category] ?? m.category}</span>}
                          {m.kind === 'out' && m.status === 'failed' && <span className="rounded-md bg-red-500/15 px-1.5 py-px text-[10.5px] text-red-300">✗ Not sent</span>}
                          {m.kind === 'out' && folder === 'trash' && <span className="rounded-md bg-white/10 px-1.5 py-px text-[10.5px] text-navy/70">Sent mail</span>}
                          <span className="min-w-0 truncate text-sm text-navy/85">{m.kind === 'in' && m.attachments.length > 0 && <span className="mr-1">📎</span>}{m.kind === 'out' && m.reply_to_email_id ? '↩ ' : ''}{m.subject}</span>
                        </span>
                        {m.kind === 'in' && m.summary && <span className="mt-0.5 block truncate text-xs text-navy/55">{m.summary}</span>}
                        {m.kind === 'in' && m.lana_off && <span className="mt-0.5 block text-[11px] text-amber-300">⏸ Lana is off for this sender</span>}
                        {m.kind === 'in' && handled && m.reply_status === 'sent' && <span className="mt-0.5 block truncate text-[11px] text-emerald-300/80">✉ {m.reply_detail ?? 'Answered'}</span>}
                      </span>
                    </button>
                  </div>
                  {expanded && (
                    <div className="border-t border-line px-4 pb-4 pt-3">
                      {m.kind === 'in' ? (
                        <>
                          <p className="text-xs text-navy/50">From {m.from_name ? `${m.from_name} ` : ''}&lt;{m.from_email}&gt; · {new Date(m.at).toLocaleString()}</p>
                          {m.action && <p className={`mt-2 rounded-md px-2 py-1 text-xs ${m.action === 'arrival_saved' ? 'bg-emerald-500/10 text-emerald-200' : 'bg-amber-500/10 text-amber-200'}`}>{m.action === 'arrival_saved' ? '✓ ' : '⚠ '}{m.action_detail}</p>}
                        </>
                      ) : (
                        <p className="text-xs text-navy/50">To {m.to_email}{m.cc ? ` · cc ${m.cc}` : ''} · {new Date(m.at).toLocaleString()} · by {m.sent_by}{m.status === 'failed' ? ` · ✗ not sent: ${m.error}` : ''}</p>
                      )}
                      {(() => {
                        const raw = bodies[key(m)] ?? `${m.body_preview ?? ''}${(m.body_preview ?? '').length >= 300 ? '…' : ''}`
                        const relayed = m.kind === 'in' && isPlatformRelay(m.from_email) && bodies[key(m)] !== undefined
                        const cleaned = relayed && !showFull[key(m)] ? guestMessageOnly(raw, 6000) : raw
                        const trimmed = relayed && cleaned.length < raw.trim().length
                        return (
                          <>
                            {relayed && relaySummary(raw) && <p className="mt-2 text-xs font-medium text-navy/60">{relaySummary(raw)}</p>}
                            <pre className="mt-2 max-h-[70vh] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/20 p-3 font-sans text-sm text-navy/85">{cleaned || '(empty)'}</pre>
                            {relayed && (trimmed || showFull[key(m)]) && (
                              <button onClick={() => setShowFull((f) => ({ ...f, [key(m)]: !f[key(m)] }))} className="mt-1 text-xs text-navy/50 underline hover:text-navy/80">
                                {showFull[key(m)] ? 'Show only the guest\'s message' : 'Show full email'}
                              </button>
                            )}
                          </>
                        )
                      })()}
                      {m.kind === 'in' && (
                        <>
                          {m.reply_text && (
                            <div className="mt-3 rounded-lg border border-line bg-surface/60 p-3">
                              <p className="mb-1 text-[11px] uppercase tracking-wide text-navy/50">{m.reply_status === 'sent' ? `Reply sent · ${m.reply_detail ?? ''}` : 'Suggested reply'}</p>
                              <p className="whitespace-pre-wrap text-sm text-navy/90">{m.reply_text}</p>
                            </div>
                          )}
                        </>
                      )}
                      {m.kind === 'in' && m.attachments.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {m.attachments.map((a) => (
                            <div key={a.id} className="flex max-w-full items-center gap-2 rounded-lg border border-line bg-surface/60 p-2">
                              {isImage(a.content_type)
                                // eslint-disable-next-line @next/next/no-img-element
                                ? <a href={`/api/email-inquiries/attachments/${a.id}`} target="_blank" rel="noopener noreferrer"><img src={`/api/email-inquiries/attachments/${a.id}`} alt={a.filename} className="h-14 w-14 rounded-md object-cover" /></a>
                                : <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md bg-black/20 text-xl">{a.content_type === 'application/pdf' ? '📄' : '📎'}</span>}
                              <div className="min-w-0">
                                <a href={`/api/email-inquiries/attachments/${a.id}`} target="_blank" rel="noopener noreferrer" className="block max-w-[240px] truncate text-sm font-medium text-white hover:underline">{a.filename}</a>
                                <p className="text-[11px] text-navy/50">{fmtSize(a.size_bytes)} · <a href={`/api/email-inquiries/attachments/${a.id}?download=1`} className="text-sky-300 hover:underline">Download</a></p>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {m.kind === 'in' && m.from_email && folder !== 'trash' && <button onClick={() => reply(m)} className="rounded-lg bg-clay px-3 py-1.5 text-xs font-medium text-white hover:opacity-90">↩ Reply</button>}
                        {folder !== 'trash' && <button onClick={() => forward(m)} className={btn}>↪ Forward</button>}
                        {m.kind === 'in' && folder !== 'trash' && <button onClick={() => markRead([m], !m.read)} className={btn}>{m.read ? 'Mark unread' : 'Mark read'}</button>}
                        {m.kind === 'in' && folder === 'inbox' && <button onClick={() => act([m], m.status === 'new' ? 'handled' : 'unhandled')} className={btn}>{m.status === 'new' ? '✓ Mark handled' : 'Needs attention'}</button>}
                        {m.kind === 'in' && folder === 'inbox' && <button onClick={() => act([m], 'spam', {}, 'Moved to Spam')} className={btn}>⚠️ Spam</button>}
                        {folder === 'spam' && <button onClick={() => act([m], 'notspam', {}, 'Moved back to Inbox')} className={btn}>Not spam</button>}
                        {folder !== 'trash' ? <button onClick={() => act([m], 'trash', {}, 'Moved to Trash')} className={`${btn} text-red-300`}>🗑 Trash</button>
                          : <button onClick={() => act([m], 'restore', {}, 'Restored')} className={btn}>Restore</button>}
                        {m.kind === 'in' && m.from_email && folder === 'inbox' && m.lana_off !== undefined && (
                          <button onClick={() => toggleLana(m)} title={m.lana_off ? 'Lana will answer this sender again' : 'Lana stops answering this sender, so you can handle it yourself'} className={`${btn} ${m.lana_off ? 'text-amber-300' : ''}`}>
                            {m.lana_off ? '▶ Turn Lana back on' : '⏸ Turn Lana off for this sender'}
                          </button>
                        )}
                        {m.kind === 'in' && m.from_email && folder === 'inbox' && <button onClick={() => ignoreSender(m)} className={`${btn} text-red-300`}>🚫 Ignore sender</button>}
                        {m.kind === 'in' && folder === 'inbox' && (
                          <select value={m.category} onChange={(e) => act([m], 'category', { category: e.target.value })} className="ml-auto rounded-md border border-line bg-surface px-2 py-1 text-xs text-navy">
                            {Object.keys(LABEL).map((c) => <option key={c} value={c}>{LABEL[c]}</option>)}
                          </select>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
