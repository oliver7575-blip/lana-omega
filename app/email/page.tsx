'use client'

import { useCallback, useEffect, useState } from 'react'
import EmailList from '@/components/email/EmailList'

interface Sent { id: string; to_email: string; cc: string | null; subject: string; body_text: string; sent_by: string | null; status: string; error: string | null; sent_at: string; reply_to_email_id: string | null }

/** Email: the inbox of emails that need a person, what was sent from here, and writing a new email. */
export default function EmailPage() {
  const [tab, setTab] = useState<'inbox' | 'sent' | 'new'>('inbox')
  const [sent, setSent] = useState<Sent[] | null>(null)
  const [account, setAccount] = useState<{ connected: boolean; from: string | null; fromName: string | null } | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [f, setF] = useState({ to: '', cc: '', subject: '', body: '', signature: true })
  const [sig, setSig] = useState<{ text: string; enabled: boolean } | null>(null)
  const [sigOpen, setSigOpen] = useState(false)
  const [sigMsg, setSigMsg] = useState<string | null>(null)
  useEffect(() => { fetch('/api/email/signature').then((r) => r.json()).then(setSig).catch(() => {}) }, [])
  async function saveSig() {
    if (!sig) return
    const r = await fetch('/api/email/signature', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sig) })
    setSigMsg(r.ok ? 'Signature saved' : 'Could not save')
  }
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const loadSent = useCallback(() => {
    fetch('/api/email').then((r) => r.json()).then((j) => { setSent(j.sent ?? []); setAccount({ connected: !!j.connected, from: j.from ?? null, fromName: j.fromName ?? null }) }).catch(() => setSent([]))
  }, [])
  useEffect(loadSent, [loadSent])

  async function send(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setMsg(null)
    const r = await fetch('/api/email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(f) })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setMsg({ ok: false, text: j.error ?? 'Could not send' }); return }
    setMsg({ ok: true, text: `Sent to ${f.to}` }); setF({ to: '', cc: '', subject: '', body: '', signature: true }); loadSent()
  }

  const field = 'w-full rounded-md border border-line bg-paper px-3 py-2 text-sm text-white placeholder:text-navy/40'
  return (
    <div className="w-full">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold leading-tight tracking-tight text-white">Email</h1>
          <p className="mt-1 text-sm text-navy/55">
            Emails that need a person, and sending from {account?.from ? <b className="text-white">{account.fromName ? `${account.fromName} <${account.from}>` : account.from}</b> : 'the hotel’s email account'}.
            {' '}Answered or handled emails move to <a href="/email-inquiries" className="underline">Automatised Email inquiries</a>.
          </p>
        </div>
        <div className="flex items-center gap-2">
        <button onClick={() => { setSigOpen(!sigOpen); setSigMsg(null) }} className="rounded-lg border border-line px-3 py-2 text-sm text-navy hover:bg-white/5">Signature</button>
        <button onClick={() => { setTab('new'); setMsg(null) }} className="esc-primary flex items-center gap-2 rounded-lg bg-clay px-4 py-2 text-sm font-semibold text-white hover:opacity-90">
          <span aria-hidden>✉</span> New email
        </button>
        <div className="flex rounded-lg border border-line p-0.5">
          {([['inbox', 'Inbox'], ['sent', 'Sent']] as const).map(([k, l]) => (
            <button key={k} onClick={() => { setTab(k); setMsg(null) }} className={`rounded-md px-3 py-1 text-xs ${tab === k ? 'bg-surface text-white' : 'text-navy/50 hover:text-navy'}`}>{l}</button>
          ))}
        </div>
        </div>
      </div>
      {sigOpen && sig && (
        <div className="mt-4 max-w-2xl rounded-lg border border-line bg-surface/40 p-3">
          <p className="text-sm font-semibold text-white">Email signature</p>
          <p className="text-[12px] text-navy/55">Added under every email sent from here (new emails and replies). <code>{'{name}'}</code> becomes the name of the person sending.</p>
          <textarea rows={5} className="mt-2 w-full rounded-md border border-line bg-paper px-3 py-2 text-sm text-white" value={sig.text} onChange={(e) => setSig({ ...sig, text: e.target.value })}
            placeholder={'{name}\nHotel Escalón · San Agustinillo, Oaxaca\ninfo@escalon.mx · escalon.mx'} />
          <label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={sig.enabled} onChange={(e) => setSig({ ...sig, enabled: e.target.checked })} /> Add it to outgoing emails</label>
          <div className="mt-2 flex items-center gap-2"><button onClick={saveSig} className="rounded-lg bg-clay px-3 py-1.5 text-sm text-white">Save signature</button>{sigMsg && <span className="text-[12px] text-navy/60">{sigMsg}</span>}</div>
        </div>
      )}
      {account && !account.connected && <p className="mt-3 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-200">Connect Email (SMTP) under Integrations to send emails.</p>}

      {tab === 'inbox' && <div className="mt-2"><EmailList mode="inbox" onSent={loadSent} /></div>}

      {tab === 'new' && (
        <form onSubmit={send} className="mt-5 max-w-2xl space-y-2">
          <h2 className="text-[15px] font-semibold text-white">New email</h2>
          <input className={field} type="email" placeholder="To" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
          <input className={field} placeholder="Cc (optional, separate with commas)" value={f.cc} onChange={(e) => setF({ ...f, cc: e.target.value })} />
          <input className={field} placeholder="Subject" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} />
          <textarea className={field} rows={12} placeholder="Message" value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
          {sig?.enabled && sig.text.trim() && (
            <label className="flex items-start gap-2 text-sm text-navy/70">
              <input type="checkbox" className="mt-1" checked={f.signature} onChange={(e) => setF({ ...f, signature: e.target.checked })} />
              <span>Add signature<span className="mt-0.5 block whitespace-pre-wrap text-[12px] text-navy/45">{sig.text}</span></span>
            </label>
          )}
          {msg && <p className={`text-sm ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</p>}
          <button disabled={busy} className="rounded-lg bg-clay px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{busy ? 'Sending…' : 'Send'}</button>
        </form>
      )}

      {tab === 'sent' && (
        <div className="mt-4 divide-y divide-line overflow-hidden rounded-xl border border-line">
          {sent && !sent.length && <p className="p-4 text-sm text-navy/55">Nothing sent from here yet.</p>}
          {(sent ?? []).map((s) => (
            <div key={s.id} className="bg-surface/30">
              <button onClick={() => setOpen(open === s.id ? null : s.id)} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-surface/60">
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="truncate text-sm font-medium text-white">To {s.to_email}{s.cc ? `, cc ${s.cc}` : ''}</span>
                    <span className="shrink-0 text-[11px] text-navy/45">{new Date(s.sent_at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                  </span>
                  <span className="block truncate text-sm text-navy/85">{s.reply_to_email_id ? '↩ ' : ''}{s.subject}</span>
                  <span className="block text-[11px] text-navy/45">{s.sent_by}{s.status === 'failed' ? ` · ✗ not sent: ${s.error}` : ''}</span>
                </span>
              </button>
              {open === s.id && <pre className="mx-4 mb-4 whitespace-pre-wrap break-words rounded-lg bg-black/20 p-3 font-sans text-sm text-navy/85">{s.body_text}</pre>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
