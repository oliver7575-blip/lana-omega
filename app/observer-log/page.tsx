'use client'

import { useEffect, useState } from 'react'
import { visibleInterval } from '@/lib/visible-interval'
import Link from 'next/link'

interface Row { id: number; created_at: string; email: string | null; kind: string; method: string; path: string; query: string | null; ip: string | null; user_agent: string | null }

const KIND: Record<string, string> = { page: 'Opened page', data: 'Viewed data', blocked: 'Tried to change (blocked)' }

export default function ObserverLogPage() {
  const [rows, setRows] = useState<Row[]>([])
  const [observers, setObservers] = useState<string[]>([])
  const [email, setEmail] = useState('')
  const [kind, setKind] = useState('page')
  const [error, setError] = useState('')

  useEffect(() => {
    const load = () => fetch(`/api/observer-log?limit=600${email ? `&email=${encodeURIComponent(email)}` : ''}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((j: { rows?: Row[]; observers?: string[]; error?: string }) => { if (j.error) setError(j.error); else { setError(''); setRows(j.rows ?? []); setObservers(j.observers ?? []) } })
      .catch(() => setError('Could not load'))
    load()
    const t = visibleInterval(load, 30000)
    return () => t()
  }, [email])

  const shown = rows.filter((r) => kind === 'all' || r.kind === kind)
  return (
    <div style={{ maxWidth: 1000, margin: '0 auto', padding: 16 }}>
      <Link href="/staff">← Staff</Link>
      <h1>Observer activity</h1>
      <p style={{ fontSize: 13, color: 'rgba(231,233,240,0.6)' }}>Every page an Observer opened, data they viewed, and any attempt to change something (refused). Times are in your local time.</p>
      <div style={{ display: 'flex', gap: 8, margin: '12px 0', flexWrap: 'wrap' }}>
        <select value={email} onChange={(e) => setEmail(e.target.value)}>
          <option value="">All observers</option>
          {observers.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="page">Pages opened</option>
          <option value="data">Data viewed</option>
          <option value="blocked">Blocked changes</option>
          <option value="all">Everything</option>
        </select>
      </div>
      {error && <p style={{ color: '#ff8b8b' }}>{error}</p>}
      <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
        <thead><tr style={{ textAlign: 'left' }}><th>When</th><th>Who</th><th>What</th><th>Where</th></tr></thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id} style={{ borderTop: '1px solid rgba(255,255,255,0.08)' }}>
              <td style={{ whiteSpace: 'nowrap', padding: '4px 8px 4px 0' }}>{new Date(r.created_at).toLocaleString()}</td>
              <td>{r.email}</td>
              <td>{KIND[r.kind] ?? r.kind}{r.kind === 'blocked' ? ` (${r.method})` : ''}</td>
              <td style={{ wordBreak: 'break-all' }}>{r.path}{r.query ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!shown.length && !error && <p>No activity yet.</p>}
    </div>
  )
}
