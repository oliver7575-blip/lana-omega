'use client'

import { useState } from 'react'

const C = { panel: 'var(--pos-panel)', line: 'rgba(var(--pos-line-rgb),0.16)', olive: 'var(--pos-accent)', oliveHi: 'var(--pos-accent-hi)', cream: 'var(--pos-text)', mute: 'var(--pos-mute)', ink: 'var(--pos-on-accent)' }

/** After a bill is paid (or from Closed bills): email the receipt to the guest. */
export default function ReceiptPrompt({ tabId, label, amount, onClose }: { tabId: string; label: string; amount: number; onClose: () => void }) {
  const [email, setEmail] = useState('')
  const [lang, setLang] = useState<'es' | 'en'>('es')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)

  async function send(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      const res = await fetch(`/api/pos/closed/${tabId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'email', email, lang }) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) return setError(j.error ?? 'Could not send')
      setSent(true)
      setTimeout(onClose, 1400)
    } finally { setBusy(false) }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center" onClick={onClose}>
      <form onSubmit={send} onClick={(e) => e.stopPropagation()} className="w-full max-w-sm rounded-3xl p-5" style={{ background: C.panel, border: `1px solid ${C.line}`, color: C.cream }}>
        <p className="text-sm" style={{ color: C.oliveHi }}>✓ Paid · {label}</p>
        <h2 className="mt-1 text-2xl font-semibold">Send a receipt?</h2>
        <p className="mt-1 text-sm" style={{ color: C.mute }}>${amount.toLocaleString('en-US', { minimumFractionDigits: 2 })} MXN · the guest gets the receipt by email.</p>
        {sent ? <p className="mt-4 rounded-xl px-4 py-3" style={{ background: 'rgba(var(--pos-accent-rgb),.2)', border: `1px solid ${C.olive}` }}>✓ Receipt sent to {email}</p> : (
          <>
            <label className="mt-4 block text-sm" style={{ color: C.mute }}>Guest email
              <input type="email" inputMode="email" autoComplete="off" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com"
                className="mt-1 block w-full rounded-xl px-4 py-3 text-base outline-none" style={{ background: 'rgba(255,255,255,.06)', border: `1px solid ${C.line}`, color: C.cream }} />
            </label>
            <div className="mt-3 flex items-center gap-2 text-sm" role="group" aria-label="Language">
              <span style={{ color: C.mute }}>Language</span>
              {(['es', 'en'] as const).map((l) => (
                <button key={l} type="button" onClick={() => setLang(l)} className="rounded-full px-3 py-1 font-semibold"
                  style={lang === l ? { background: C.olive, color: C.ink } : { border: `1px solid ${C.line}` }}>{l === 'es' ? 'Español' : 'English'}</button>
              ))}
            </div>
            {error && <p className="mt-3 text-sm text-red-300">{error}</p>}
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button type="button" onClick={onClose} className="rounded-2xl py-3 font-semibold" style={{ background: 'rgba(255,255,255,.06)', border: `1px solid ${C.line}` }}>No thanks</button>
              <button type="submit" disabled={busy || !email.trim()} className="rounded-2xl py-3 font-semibold disabled:opacity-40" style={{ background: C.olive, color: C.ink }}>{busy ? 'Sending…' : 'Send receipt'}</button>
            </div>
          </>
        )}
      </form>
    </div>
  )
}
