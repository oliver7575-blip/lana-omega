'use client'

import { useCallback, useEffect, useState } from 'react'

interface Account { id: string; address: string; label: string | null; last_polled_at: string | null; last_error: string | null }

/** Integrations → Email: extra mailboxes (one per Airbnb account etc.) that Lana reads and answers from. */
export default function EmailAccountsPanel() {
  const [list, setList] = useState<Account[] | null>(null)
  const [open, setOpen] = useState(false)
  const [v, setV] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  const load = useCallback(() => {
    fetch('/api/email/accounts').then(async (r) => { if (r.ok) setList((await r.json()).accounts) }).catch(() => {})
  }, [])
  useEffect(load, [load])

  async function add() {
    setBusy(true); setMsg(null)
    const r = await fetch('/api/email/accounts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(v) })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setMsg(j.error ?? 'Could not add the mailbox'); return }
    setOpen(false); setV({}); setMsg('Mailbox added. Lana reads it every 5 minutes.'); load()
  }
  async function remove(a: Account) {
    if (!window.confirm(`Stop reading ${a.address}? Emails already received stay in the panel.`)) return
    await fetch(`/api/email/accounts?id=${a.id}`, { method: 'DELETE' }); load()
  }
  const field = (key: string, label: string, type = 'text') => (
    <div style={{ marginBottom: 8 }}>
      <label>{label}</label><br />
      <input type={type} value={v[key] ?? ''} onChange={(e) => setV({ ...v, [key]: e.target.value })} style={{ width: '100%', padding: 6 }} autoComplete="off" />
    </div>
  )

  return (
    <div style={{ border: '1px solid #34508f', borderRadius: 8, padding: 16, marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <strong>Additional mailboxes</strong><br />
          <span style={{ fontSize: 13, color: 'rgba(231,233,240,0.6)' }}>Lana reads and answers every mailbox listed here (for example one per Airbnb account). Each reply goes out from the address the guest wrote to.</span>
        </div>
        <button onClick={() => { setOpen(!open); setMsg(null) }}>{open ? 'Cancel' : '+ Add mailbox'}</button>
      </div>
      {(list ?? []).map((a) => (
        <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 10, fontSize: 14 }}>
          <div>
            <b>{a.label || a.address}</b>{a.label ? ` · ${a.address}` : ''}
            <div style={{ fontSize: 12, color: a.last_error ? '#fca5a5' : 'rgba(231,233,240,0.55)' }}>
              {a.last_error ? `Problem: ${a.last_error}` : a.last_polled_at ? `Last read ${new Date(a.last_polled_at).toLocaleString()}` : 'Not read yet — first read within 5 minutes'}
            </div>
          </div>
          <button onClick={() => remove(a)}>Remove</button>
        </div>
      ))}
      {open && (
        <div style={{ marginTop: 14 }}>
          {field('label', 'Name for this mailbox (e.g. Airbnb – Lalo 2)')}
          {field('address', 'Email address (also the login)')}
          {field('password', 'Password (an app password for Gmail)', 'password')}
          {field('smtp_host', 'SMTP host (Gmail: smtp.gmail.com)')}
          {field('smtp_port', 'SMTP port (default 465)')}
          {field('imap_host', 'IMAP host (optional; defaults to the SMTP host with imap.)')}
          {field('from_name', 'Sender name guests see (optional)')}
          <button disabled={busy} onClick={add}>{busy ? 'Checking the login…' : 'Check & add'}</button>
        </div>
      )}
      {msg && <p style={{ marginTop: 10, fontSize: 13 }}>{msg}</p>}
    </div>
  )
}
