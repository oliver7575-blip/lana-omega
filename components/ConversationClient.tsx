'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

export function TakeOverButton({
  conversationId,
  status,
  channel,
}: {
  conversationId: string
  status: string
  channel?: string
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  async function set(next: string) {
    if (next === 'closed' && !confirm('Close this conversation? A new message from this guest starts a fresh one.')) return
    setBusy(true)
    setNote(null)
    await fetch(`/api/conversations/${conversationId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: next }),
    })
    setBusy(false)
    router.refresh()
  }

  async function handAndAnswer() {
    setBusy(true)
    setNote('Lana is answering…')
    const res = await fetch(`/api/conversations/${conversationId}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guidance: '' }),
    })
    const text = await res.text()
    let json: { answered?: boolean; reason?: string; error?: string } = {}
    try {
      json = JSON.parse(text)
    } catch {
      json = { error: `Unexpected response (${res.status})` }
    }
    setBusy(false)
    if (!res.ok) setNote(json.error ?? 'Could not hand back')
    else if (json.answered) setNote(null)
    else setNote(`Handed to Lana. ${json.reason ?? 'Nothing was sent.'}`)
    router.refresh()
  }

  if (status === 'closed') {
    return (
      <button
        disabled={busy}
        onClick={() => set('active')}
        className="rounded-full bg-ink px-5 py-2 text-sm font-medium text-white transition hover:bg-clay disabled:opacity-60"
      >
        Reopen
      </button>
    )
  }

  const takenOver = status === 'human_takeover'
  return (
    <div className="flex items-start gap-4">
      <button onClick={() => set('closed')} disabled={busy} className="mt-2 text-xs text-navy/50 hover:text-navy">
        Close
      </button>
      <div className="flex flex-col items-stretch gap-1.5">
        <button
          disabled={busy}
          onClick={() => set(takenOver ? 'active' : 'human_takeover')}
          className={`rounded-full px-5 py-2 text-sm font-medium text-white transition disabled:opacity-60 ${
            takenOver ? 'bg-purple-500/30 hover:bg-purple-500/40' : 'bg-ink hover:bg-clay'
          }`}
        >
          {takenOver ? 'Hand to Lana' : 'Take over'}
        </button>
        {takenOver && channel === 'whatsapp' && (
          <button
            disabled={busy}
            onClick={handAndAnswer}
            className="rounded-full bg-purple-500/30 px-5 py-2 text-sm font-medium text-white transition hover:bg-purple-500/40 disabled:opacity-60"
          >
            {busy && note ? 'Answering…' : 'Hand to Lana and answer'}
          </button>
        )}
        {note && <p className="max-w-[220px] text-xs text-navy/60">{note}</p>}
      </div>
    </div>
  )
}

/** Keeps the message list scrolled to the newest message. */
export function ScrollToBottom() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'end' })
  }, [])
  return <div ref={ref} />
}

export function Composer({
  conversationId,
  channel,
  canWhatsApp,
  lastLabel,
}: {
  conversationId: string
  channel: string
  /** The guest has a real WhatsApp number. */
  canWhatsApp: boolean
  /** How the guest's latest message came in ("WhatsApp", "Email · Booking.com", …), or null if they haven't written. */
  lastLabel: string | null
}) {
  const router = useRouter()
  const [text, setText] = useState('')
  const [sending, setSending] = useState<null | 'whatsapp' | 'last' | 'lana'>(null)
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<'staff' | 'lana'>('staff')
  const [notice, setNotice] = useState<string | null>(null)
  const canLana = channel === 'whatsapp' && canWhatsApp

  /** Hands the chat back to Lana with the direction typed here; she answers the guest right away. */
  async function sendToLana() {
    if (!text.trim() || sending) return
    setSending('lana')
    setError(null)
    setNotice(null)
    const res = await fetch(`/api/conversations/${conversationId}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guidance: text }),
    })
    const json = await res.json().catch(() => ({} as { answered?: boolean; reason?: string; error?: string }))
    setSending(null)
    if (!res.ok) {
      setError(json.error ?? 'Could not send to Lana')
      return
    }
    if (json.answered) {
      setText('')
      setNotice('Lana has answered the guest.')
    } else {
      // Not sent: keep the direction so it can be changed and sent again.
      setError(json.reason ?? 'Nothing was sent to the guest.')
    }
    router.refresh()
  }

  async function send(via: 'whatsapp' | 'last') {
    if (!text.trim() || sending) return
    setSending(via)
    setError(null)
    const res = await fetch(`/api/conversations/${conversationId}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text, via }),
    })
    const json = await res.json().catch(() => ({}))
    setSending(null)
    if (!res.ok) {
      setError(json.error ?? 'Could not send')
      return
    }
    if (json.deliveryResult && json.deliveryResult.success === false) {
      setError(`Saved, but it wasn't delivered: ${json.deliveryResult.error}`)
    }
    setText('')
    router.refresh()
  }

  const lastIsWhatsApp = lastLabel === 'WhatsApp' || (!lastLabel && channel === 'whatsapp')
  const btn = 'rounded-full px-5 py-2.5 text-sm font-medium transition disabled:opacity-40'
  return (
    <div className="border-t border-line px-5 py-4 md:px-8">
      {canLana && (
        <div className="mb-2 flex gap-1.5 text-xs">
          {(['staff', 'lana'] as const).map((m) => (
            <button
              key={m}
              onClick={() => { setMode(m); setNotice(null) }}
              className={`rounded-full px-3.5 py-1.5 font-medium transition ${mode === m ? (m === 'lana' ? 'bg-purple-500/40 text-white' : 'bg-surface text-navy') : 'text-navy/50 hover:text-navy'}`}
            >
              {m === 'staff' ? 'Reply as staff' : 'Ask Lana to answer'}
            </button>
          ))}
        </div>
      )}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            if (mode === 'lana' && canLana) sendToLana()
            else send(lastLabel || !canWhatsApp ? 'last' : 'whatsapp')
          }
        }}
        rows={2}
        placeholder={mode === 'lana' && canLana ? 'Tell Lana what to do, e.g. “His booking is under Luke Clare, 5–10 Jan. Look it up and answer his check-in question.”' : 'Reply as staff…'}
        className={`min-h-[64px] w-full resize-none rounded-2xl border bg-paper px-4 py-3 text-sm text-navy outline-none placeholder:text-navy/40 focus:border-clay ${mode === 'lana' && canLana ? 'border-purple-500/50' : 'border-line'}`}
      />
      {mode === 'lana' && canLana ? (
        <div className="mt-2 flex flex-wrap items-center justify-end gap-3">
          <p className="text-[11px] text-navy/50">Hands this chat back to Lana. She answers the guest now, following your direction.</p>
          <button
            onClick={sendToLana}
            disabled={!!sending || !text.trim()}
            className={`${btn} bg-purple-500/40 text-white hover:bg-purple-500/60`}
          >
            {sending === 'lana' ? 'Lana is answering…' : 'Send to Lana'}
          </button>
        </div>
      ) : (
        <>
      <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
        <button
          onClick={() => send('whatsapp')}
          disabled={!!sending || !text.trim() || !canWhatsApp}
          title={canWhatsApp ? 'Send as a WhatsApp message' : 'This guest has no WhatsApp number yet'}
          className={`${btn} bg-[#128c4a] text-white hover:bg-[#0f7a40]`}
        >
          {sending === 'whatsapp' ? 'Sending…' : 'Send via WhatsApp'}
        </button>
        {!(lastIsWhatsApp && canWhatsApp) && (
          <button
            onClick={() => send('last')}
            disabled={!!sending || !text.trim()}
            title={!lastLabel && channel === 'email' ? 'Goes to the email address on the reservation' : "Answers the same way the guest's latest message came in"}
            className={`${btn} bg-surface text-navy hover:bg-clay hover:text-white`}
          >
            {sending === 'last' ? 'Sending…' : !lastLabel && channel === 'email' ? 'Send by email' : `Reply to last message${lastLabel ? ` · ${lastLabel}` : ''}`}
          </button>
        )}
      </div>
      {lastIsWhatsApp && canWhatsApp && <p className="mt-1.5 text-right text-[11px] text-navy/45">Their last message was on WhatsApp, so replying goes by WhatsApp.</p>}
        </>
      )}
      {notice && <p className="mt-2 text-right text-xs text-navy/60">{notice}</p>}
      {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
    </div>
  )
}

export function AssignmentSelect({
  conversationId,
  value,
  staff,
}: {
  conversationId: string
  value: string | null
  staff: { id: string; label: string }[]
}) {
  const [current, setCurrent] = useState(value ?? '')
  return (
    <select
      value={current}
      onChange={async (e) => {
        setCurrent(e.target.value)
        await fetch(`/api/conversations/${conversationId}/meta`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assigned_staff_id: e.target.value || null }),
        })
      }}
      className="w-full rounded-md border border-line bg-paper px-2.5 py-1.5 text-sm text-navy outline-none focus:border-clay"
    >
      <option value="">Unassigned</option>
      {staff.map((s) => (
        <option key={s.id} value={s.id}>
          {s.label}
        </option>
      ))}
    </select>
  )
}

export function NotesEditor({ conversationId, value }: { conversationId: string; value: string | null }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(value ?? '')
  const [saved, setSaved] = useState(value ?? '')

  async function save() {
    await fetch(`/api/conversations/${conversationId}/meta`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notes: text }),
    })
    setSaved(text.trim())
    setEditing(false)
  }

  if (!editing) {
    return (
      <button onClick={() => setEditing(true)} className="w-full text-left text-sm text-navy/60 hover:text-navy">
        {saved ? <span className="whitespace-pre-wrap text-navy/85">{saved}</span> : 'None.'}
      </button>
    )
  }
  return (
    <div>
      <textarea
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-navy outline-none focus:border-clay"
      />
      <div className="mt-2 flex gap-3">
        <button onClick={save} className="rounded-full bg-ink px-4 py-1.5 text-sm text-white hover:bg-clay">
          Save
        </button>
        <button onClick={() => { setText(saved); setEditing(false) }} className="text-sm text-navy/60 hover:text-navy">
          Cancel
        </button>
      </div>
    </div>
  )
}

export function GuestEditor({
  guestId,
  name,
  email,
}: {
  guestId: string
  name: string | null
  email: string | null
}) {
  const router = useRouter()
  const [editing, setEditing] = useState(false)
  const [n, setN] = useState(name ?? '')
  const [e, setE] = useState(email ?? '')

  if (!editing) {
    return (
      <button onClick={() => setEditing(true)} className="mt-1 text-xs text-navy/40 hover:text-clay">
        Edit guest
      </button>
    )
  }
  return (
    <div className="mt-2 space-y-2">
      <input value={n} onChange={(ev) => setN(ev.target.value)} placeholder="Name"
        className="w-full rounded-lg border border-line bg-paper px-3 py-1.5 text-navy outline-none focus:border-clay" />
      <input value={e} onChange={(ev) => setE(ev.target.value)} placeholder="Email"
        className="w-full rounded-lg border border-line bg-paper px-3 py-1.5 text-navy outline-none focus:border-clay" />
      <div className="flex gap-3">
        <button
          onClick={async () => {
            await fetch(`/api/guests/${guestId}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: n, email: e }),
            })
            setEditing(false)
            router.refresh()
          }}
          className="rounded-full bg-ink px-4 py-1.5 text-sm text-white hover:bg-clay"
        >
          Save
        </button>
        <button onClick={() => setEditing(false)} className="text-sm text-navy/60 hover:text-navy">
          Cancel
        </button>
      </div>
    </div>
  )
}

export function QuickActions({
  conversationId,
  reservationId,
  balance,
  openLink,
  openEscalationIds,
}: {
  conversationId: string
  reservationId: string | null
  balance: number
  openLink: string | null
  openEscalationIds: string[]
}) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const btn = 'flex w-full items-center gap-2 rounded-lg border border-line px-3 py-2 text-left text-[13px] text-navy/85 transition hover:bg-white/[0.06] disabled:opacity-40'

  async function run(key: string, fn: () => Promise<{ ok: boolean; text: string }>) {
    setBusy(key); setNote(null)
    try { setNote(await fn()) } catch { setNote({ ok: false, text: 'Something went wrong' }) }
    setBusy(null)
    router.refresh()
  }

  const sendLink = () => {
    if (!reservationId) return
    if (!confirm(`Create the payment link for the balance (${balance.toLocaleString('en-US')} MXN) and send it to the guest now?`)) return
    run('pay', async () => {
      const res = await fetch(`/api/cloudbeds/reservation/${reservationId}/payment-link`, { method: 'POST' })
      const j = await res.json().catch(() => ({}))
      return res.ok ? { ok: true, text: 'Payment link sent' } : { ok: false, text: j.error ?? 'Could not create the link' }
    })
  }
  const handled = () => run('handled', async () => {
    const res = await fetch('/api/escalations', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: openEscalationIds, handled: true }) })
    return res.ok ? { ok: true, text: 'Marked as handled' } : { ok: false, text: 'Could not update' }
  })
  const unread = () => run('unread', async () => {
    const res = await fetch('/api/inbox/read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [conversationId], read: false }) })
    return res.ok ? { ok: true, text: 'Marked unread' } : { ok: false, text: 'Could not update' }
  })

  const ignore = () => {
    if (!confirm('Ignore this sender? Their conversation leaves the panel, and their future messages are not saved, shown or answered by Lana. You can undo it in Settings → Ignored senders.')) return
    setBusy('ignore'); setNote(null)
    fetch('/api/ignored-senders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId }) })
      .then(async (res) => {
        const j = await res.json().catch(() => ({}))
        if (res.ok) { router.push('/inbox'); router.refresh() }
        else { setNote({ ok: false, text: j.error ?? 'Could not ignore this sender' }); setBusy(null) }
      })
      .catch(() => { setNote({ ok: false, text: 'Something went wrong' }); setBusy(null) })
  }

  return (
    <div className="space-y-1.5">
      {openEscalationIds.length > 0 && (
        <button className="flex w-full items-center gap-2 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-3 py-2 text-left text-[13px] font-medium text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-40" disabled={busy !== null} onClick={handled}>
          ✓ <span>Mark as handled <span className="font-normal text-emerald-200/70">· clears "Needs me"</span></span>
        </button>
      )}
      {reservationId && balance > 0 && (
        <button className={btn} disabled={busy !== null} onClick={sendLink}>🔗 <span>Send payment link <span className="text-navy/50">· {balance.toLocaleString('en-US')} MXN</span></span></button>
      )}
      {openLink && (
        <a className={btn} href={openLink} target="_blank" rel="noopener noreferrer">↗ <span>Open in Cloudbeds</span></a>
      )}
      <button className={btn} disabled={busy !== null} onClick={unread}>● <span>Mark as unread</span></button>
      <button className={`${btn} !text-red-300`} disabled={busy !== null} onClick={ignore}>🚫 <span>Ignore sender</span></button>
      {note && <p className={`px-1 pt-1 text-xs ${note.ok ? 'text-emerald-300' : 'text-red-300'}`}>{note.text}</p>}
    </div>
  )
}

export function ArrivalTimeEditor({ conversationId }: { conversationId: string }) {
  const [time, setTime] = useState('')
  const [saved, setSaved] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => {
    fetch(`/api/conversations/${conversationId}/arrival-time`, { cache: 'no-store' }).then((r) => r.json()).then((j) => { setTime(j.time ?? ''); setSaved(j.time ?? '') }).catch(() => {})
  }, [conversationId])
  const valid = /^([01]\d|2[0-3]):[0-5]\d$/.test(time)
  async function save() {
    setBusy(true); setMsg(null)
    const res = await fetch(`/api/conversations/${conversationId}/arrival-time`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ time }) })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) return setMsg(j.error ?? 'Could not save')
    setSaved(time); setMsg('Saved')
  }
  return (
    <div className="mt-3">
      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-navy/50">Arrival time</p>
      <div className="flex items-center gap-2">
        <input value={time} onChange={(e) => { setTime(e.target.value); setMsg(null) }} placeholder="HH:MM" maxLength={5} inputMode="numeric"
          style={{ background: '#fff', color: '#111', colorScheme: 'light' }} className="w-24 rounded-lg border border-line px-3 py-1.5 text-sm outline-none focus:border-clay" />
        {valid && time !== saved && (
          <button onClick={save} disabled={busy} className="rounded-full bg-ink px-4 py-1.5 text-sm text-white hover:bg-clay disabled:opacity-50">{busy ? '…' : 'Save'}</button>
        )}
        {msg && <span className="text-xs text-navy/60">{msg}</span>}
      </div>
    </div>
  )
}

export function ReservationLinker({ conversationId, linked }: { conversationId: string; linked: boolean }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [results, setResults] = useState<{ reservationID: string; guestName: string; room: string; status: string; startDate: string; endDate: string }[] | null>(null)

  async function search() {
    if (!q.trim()) return
    setBusy(true)
    setErr(null)
    const res = await fetch(`/api/conversations/${conversationId}/reservation?q=${encodeURIComponent(q)}`)
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) return setErr(j.error ?? 'Search failed')
    setResults(j.results ?? [])
  }
  async function link(reservationId: string) {
    setBusy(true)
    setErr(null)
    const res = await fetch(`/api/conversations/${conversationId}/reservation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reservationId }),
    })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) return setErr(j.error ?? 'Could not link')
    setOpen(false)
    setResults(null)
    setQ('')
    router.refresh()
  }
  async function unlink() {
    if (!confirm('Remove the link between this chat and its reservation?')) return
    await fetch(`/api/conversations/${conversationId}/reservation`, { method: 'DELETE' })
    router.refresh()
  }

  return (
    <div className="mt-2">
      {!open ? (
        <div className="flex gap-3 text-xs">
          <button onClick={() => setOpen(true)} className="text-navy/40 hover:text-clay">
            {linked ? 'Change reservation' : 'Link to a reservation'}
          </button>
          {linked && (
            <button onClick={unlink} className="text-navy/40 hover:text-clay">
              Unlink
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex gap-2">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && search()}
              placeholder="Guest name or reservation number"
              className="min-w-0 flex-1 rounded-lg border border-line bg-paper px-3 py-1.5 text-sm text-navy outline-none focus:border-clay"
            />
            <button onClick={search} disabled={busy} className="rounded-full bg-ink px-4 py-1.5 text-sm text-white hover:bg-clay disabled:opacity-50">
              {busy ? '…' : 'Search'}
            </button>
          </div>
          {err && <p className="text-xs text-red-300">{err}</p>}
          {results && results.length === 0 && <p className="text-xs text-navy/60">No reservations found.</p>}
          {results?.map((r) => (
            <button
              key={r.reservationID}
              onClick={() => link(r.reservationID)}
              disabled={busy}
              className="block w-full rounded-xl border border-line px-3 py-2 text-left hover:bg-white/[0.03] disabled:opacity-50"
            >
              <p className="text-sm font-semibold text-white">{r.guestName || 'Guest'}</p>
              <p className="text-xs text-navy/70">{r.startDate} → {r.endDate} · {r.room}</p>
              <p className="text-xs text-navy/50">{r.status.replace(/_/g, ' ')} · #{r.reservationID}</p>
            </button>
          ))}
          <button onClick={() => { setOpen(false); setResults(null) }} className="text-xs text-navy/40 hover:text-clay">
            Cancel
          </button>
        </div>
      )}
    </div>
  )
}

/** Under an "[Email sent to …]" line: opens the email as the guest received it. */
export function EmailAsSent({ conversationId, messageId }: { conversationId: string; messageId: string }) {
  const [state, setState] = useState<'closed' | 'loading' | 'open' | 'missing'>('closed')
  const [mail, setMail] = useState<{ subject?: string; html?: string | null; text?: string | null } | null>(null)
  async function toggle() {
    if (state === 'open') return setState('closed')
    setState('loading')
    const res = await fetch(`/api/conversations/${conversationId}/email-view?m=${messageId}`)
    const json = await res.json().catch(() => ({}))
    if (res.ok && json.found) {
      setMail(json)
      setState('open')
    } else setState('missing')
  }
  return (
    <div className="mt-2">
      <button onClick={toggle} className="text-xs font-medium text-[#c9b8ff] underline-offset-2 hover:underline">
        {state === 'open' ? 'Hide email' : state === 'loading' ? 'Loading…' : 'View email as the guest saw it'}
      </button>
      {state === 'missing' && <p className="mt-1 text-xs text-navy/50">The original email isn’t available yet (it appears once the mailbox’s Sent folder has been read).</p>}
      {state === 'open' && mail && (
        mail.html ? (
          <iframe
            title="Email as sent"
            sandbox=""
            srcDoc={mail.html}
            className="mt-2 h-[480px] w-full rounded-xl border border-line bg-white"
          />
        ) : (
          <p className="mt-2 whitespace-pre-wrap rounded-xl border border-line bg-paper p-3 text-xs text-navy/70">{mail.text ?? ''}<span className="mt-2 block text-navy/40">Only the plain-text version was saved for this email.</span></p>
        )
      )}
    </div>
  )
}
