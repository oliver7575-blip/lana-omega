'use client'

import { useCallback, useEffect, useState } from 'react'
import { api, btn, btnGhost, input } from '@/components/pms/shared'

interface Key { id: string; name: string; prefix: string; scopes: string[]; created_by: string | null; created_at: string; last_used_at: string | null; revoked_at: string | null }
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—')

const DOCS: { path: string; scope: string; what: string; example: string }[] = [
  { path: '/api/v1/availability', scope: 'availability:read', what: 'Free rooms and the price of every rate plan for a stay (before and with tax).', example: '/api/v1/availability?check_in=2027-01-10&check_out=2027-01-14' },
  { path: '/api/v1/rates', scope: 'rates:read', what: 'Nightly price before tax, minimum stay and closed dates per room type.', example: '/api/v1/rates?from=2027-01-01&to=2027-01-31' },
  { path: '/api/v1/reservations', scope: 'reservations:read', what: 'Reservations by arrival date (by=check_in), by nights stayed (by=stay) or by booking date (by=created). Optional status=confirmed,checked_in.', example: '/api/v1/reservations?from=2027-01-01&to=2027-01-31&by=stay' },
  { path: '/api/v1/sales', scope: 'sales:read', what: 'Paid bar bills (with bill number B26-…, items and payment method) and bar charges posted to rooms.', example: '/api/v1/sales?from=2026-12-01&to=2026-12-31' },
]

/** Public API: keys (Owner only) and how to use them. */
export default function DevelopersPage() {
  const [keys, setKeys] = useState<Key[] | null>(null)
  const [scopes, setScopes] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [pick, setPick] = useState<string[]>([])
  const [fresh, setFresh] = useState<string | null>(null)
  const origin = typeof window !== 'undefined' ? window.location.origin : ''

  const load = useCallback(() => {
    api<{ keys: Key[]; scopes: Record<string, string> }>('/api/api-keys').then((r) => { setKeys(r.keys); setScopes(r.scopes); setError(null) }).catch((e) => setError(e.message))
  }, [])
  useEffect(load, [load])

  async function create(e: React.FormEvent) {
    e.preventDefault()
    try {
      const r = await api<{ key: string }>('/api/api-keys', { method: 'POST', body: JSON.stringify({ name, scopes: pick }) })
      setFresh(r.key); setName(''); setPick([]); load()
    } catch (er) { setError((er as Error).message) }
  }
  async function revoke(k: Key) {
    if (!window.confirm(`Revoke "${k.name}"? Anything using this key stops working straight away.`)) return
    try { await api(`/api/api-keys?id=${k.id}`, { method: 'DELETE' }); load() } catch (er) { setError((er as Error).message) }
  }

  return (
    <div className="w-full max-w-4xl text-[13px]">
      <h1 className="esc-h1 text-[22px] font-semibold text-white">API</h1>
      <p className="mt-1 text-navy/65">Let other systems — your accountant&apos;s software, a website, a spreadsheet — read this hotel&apos;s data with a key. Read-only: nothing can be changed through the API.</p>
      {error && <p className="mt-3 rounded bg-red-500/15 px-2 py-1.5 text-red-200">{error}</p>}

      {fresh && (
        <div className="mt-4 rounded-lg border border-emerald-400/50 bg-emerald-500/10 p-3">
          <p className="font-semibold text-white">Your new key — copy it now. It is shown only once.</p>
          <pre className="mt-2 select-all overflow-x-auto rounded bg-black/30 p-2 text-[12px] text-emerald-100">{fresh}</pre>
          <div className="mt-2 flex gap-2">
            <button className={btn} onClick={() => navigator.clipboard?.writeText(fresh)}>Copy</button>
            <button className={btnGhost} onClick={() => setFresh(null)}>I&apos;ve saved it</button>
          </div>
        </div>
      )}

      <form onSubmit={create} className="mt-5 rounded-lg border border-line p-3">
        <p className="mb-2 font-semibold text-white">New key</p>
        <input className={`${input} w-full max-w-sm`} placeholder="Name — e.g. Accountant, Website" value={name} onChange={(e) => setName(e.target.value)} />
        <div className="mt-2 grid gap-1 sm:grid-cols-2">
          {Object.entries(scopes).map(([s, label]) => (
            <label key={s} className="flex items-start gap-2">
              <input type="checkbox" className="mt-0.5" checked={pick.includes(s)} onChange={(e) => setPick(e.target.checked ? [...pick, s] : pick.filter((x) => x !== s))} />
              <span><b className="text-white">{s}</b><span className="block text-[11px] text-navy/55">{label}</span></span>
            </label>
          ))}
        </div>
        <button className={`${btn} mt-3`}>Create key</button>
      </form>

      <h2 className="mt-6 text-[15px] font-semibold text-white">Keys</h2>
      <table className="mt-2 w-full">
        <thead className="text-navy/55"><tr><th className="py-1 text-left font-medium">Name</th><th className="text-left font-medium">Key</th><th className="text-left font-medium">Permissions</th><th className="text-left font-medium">Last used</th><th /></tr></thead>
        <tbody>
          {(keys ?? []).map((k) => (
            <tr key={k.id} className={`border-t border-line/60 align-top ${k.revoked_at ? 'opacity-45' : ''}`}>
              <td className="py-1.5 font-semibold text-white">{k.name}<div className="text-[11px] font-normal text-navy/50">{when(k.created_at)}{k.created_by ? ` · ${k.created_by}` : ''}</div></td>
              <td className="font-mono">{k.prefix}…</td>
              <td className="text-[12px]">{k.scopes.join(', ')}</td>
              <td>{k.revoked_at ? `Revoked ${when(k.revoked_at)}` : when(k.last_used_at)}</td>
              <td className="text-right">{!k.revoked_at && <button className="text-[12px] text-red-300 underline" onClick={() => revoke(k)}>Revoke</button>}</td>
            </tr>
          ))}
          {keys && !keys.length && <tr><td colSpan={5} className="py-3 text-navy/55">No keys yet.</td></tr>}
        </tbody>
      </table>

      <h2 className="mt-8 text-[15px] font-semibold text-white">How to use it</h2>
      <p className="mt-1 text-navy/65">Send the key in the <code>Authorization</code> header. Dates are YYYY-MM-DD; a request covers at most a year. Amounts are MXN. Example:</p>
      <pre className="mt-2 overflow-x-auto rounded bg-black/25 p-2 text-[12px]">{`curl -H "Authorization: Bearer omk_your_key" \\\n  "${origin}/api/v1/reservations?from=2027-01-01&to=2027-01-31"`}</pre>
      <div className="mt-3 space-y-3">
        {DOCS.map((d) => (
          <div key={d.path} className="rounded-lg border border-line p-3">
            <p><b className="font-mono text-white">GET {d.path}</b> <span className="ml-2 rounded bg-white/10 px-1.5 py-0.5 text-[11px]">{d.scope}</span></p>
            <p className="mt-1 text-navy/70">{d.what}</p>
            <pre className="mt-1 overflow-x-auto text-[12px] text-navy/80">{origin}{d.example}</pre>
          </div>
        ))}
      </div>
    </div>
  )
}
