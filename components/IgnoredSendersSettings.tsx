'use client'

import { useCallback, useEffect, useState } from 'react'

interface Item { id: string; kind: 'phone' | 'email' | 'instagram'; value: string; label: string | null; note: string | null; created_by: string | null; created_at: string }

const KIND: Record<Item['kind'], string> = { phone: 'Phone', email: 'Email', instagram: 'Instagram' }
const show = (i: Item) => (i.kind === 'phone' ? `+${i.value}` : i.kind === 'instagram' ? `ig:${i.value}` : i.value)
const input: React.CSSProperties = { background: '#fff', color: '#111', colorScheme: 'light', padding: 8, borderRadius: 6, border: '1px solid #cfd6e4', width: '100%' }

/** Settings → Ignored senders: the hotel's blacklist. Their messages are not stored, shown or answered. */
export default function IgnoredSendersSettings() {
  const [items, setItems] = useState<Item[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState({ value: '', label: '', note: '' })
  const [adding, setAdding] = useState({ value: '', label: '' })
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/ignored-senders', { cache: 'no-store' })
    if (res.ok) setItems((await res.json()).items)
    else setError('Could not load the list')
  }, [])
  useEffect(() => { load() }, [load])

  async function call(method: string, body: unknown) {
    setBusy(true); setError(null)
    const res = await fetch('/api/ignored-senders', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(j.error ?? 'Something went wrong'); return false }
    await load()
    return true
  }

  function startEdit(i: Item) { setEditing(i.id); setDraft({ value: show(i), label: i.label ?? '', note: i.note ?? '' }) }
  async function saveEdit(i: Item) {
    const ok = await call('PATCH', { id: i.id, value: draft.value, label: draft.label, note: draft.note })
    if (ok) setEditing(null)
  }
  async function remove(i: Item) {
    if (!confirm(`Remove ${i.label || show(i)} from the ignored list? Their new messages will show up and be answered again.`)) return
    await call('DELETE', { id: i.id })
  }
  async function add(e: React.FormEvent) {
    e.preventDefault()
    if (await call('POST', adding)) setAdding({ value: '', label: '' })
  }

  return (
    <div style={{ marginTop: 48, borderTop: '1px solid #34508f', paddingTop: 16 }}>
      <h2>Ignored senders</h2>
      <p style={{ opacity: 0.75, fontSize: 14, margin: '4px 0 12px' }}>
        Messages from these phone numbers, email addresses and Instagram accounts are not saved, shown in the panel or answered by Lana. Use the <strong>Ignore</strong> button in Messages to add someone, or add them here.
      </p>

      {items === null ? <p style={{ opacity: 0.6 }}>Loading…</p> : items.length === 0 ? <p style={{ opacity: 0.6 }}>Nobody is ignored.</p> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {items.map((i) => (
            <div key={i.id} style={{ border: '1px solid #34508f', borderRadius: 10, padding: '10px 12px' }}>
              {editing === i.id ? (
                <div style={{ display: 'grid', gap: 6 }}>
                  <input style={input} value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} placeholder="Phone, email or ig:id" />
                  <input style={input} value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} placeholder="Name (optional)" />
                  <input style={input} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} placeholder="Note (optional)" />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button disabled={busy} onClick={() => saveEdit(i)}>Save</button>
                    <button disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div><strong>{i.label || show(i)}</strong> <span style={{ opacity: 0.55, fontSize: 12 }}>· {KIND[i.kind]}</span></div>
                    {i.label && <div style={{ fontSize: 13, opacity: 0.8 }}>{show(i)}</div>}
                    {i.note && <div style={{ fontSize: 13, opacity: 0.7 }}>{i.note}</div>}
                    <div style={{ fontSize: 11.5, opacity: 0.5 }}>Added {new Date(i.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}{i.created_by ? ` by ${i.created_by}` : ''}</div>
                  </div>
                  <button disabled={busy} onClick={() => startEdit(i)}>Edit</button>
                  <button disabled={busy} onClick={() => remove(i)} style={{ color: '#fca5a5' }}>Remove</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <form onSubmit={add} style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        <input style={{ ...input, flex: 2, minWidth: 220, width: 'auto' }} value={adding.value} onChange={(e) => setAdding({ ...adding, value: e.target.value })} placeholder="Add a phone number or email address" />
        <input style={{ ...input, flex: 1, minWidth: 140, width: 'auto' }} value={adding.label} onChange={(e) => setAdding({ ...adding, label: e.target.value })} placeholder="Name (optional)" />
        <button type="submit" disabled={busy || !adding.value.trim()}>Add</button>
      </form>
      {error && <p style={{ color: '#fca5a5' }}>{error}</p>}
    </div>
  )
}
