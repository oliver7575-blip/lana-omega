'use client'

import LiveRefresh from '@/components/LiveRefresh'
import { useEffect, useMemo, useState } from 'react'
import { PmsTabs, api, fmtDate, hotelToday, input, money } from '@/components/pms/shared'

interface Guest {
  id: string; name: string; email: string | null; phone: string | null; country: string | null; language: string | null
  tags: string[]; vip: boolean; do_not_rebook: boolean; preferences: string | null
  stays: number; nights: number; spent: number; last: string | null; next: string | null; in_house: boolean
}

const FILTERS: [string, string][] = [['', 'All'], ['in_house', 'In house'], ['upcoming', 'Coming'], ['returning', 'Returning'], ['vip', 'VIP']]

export default function GuestsPage() {
  const today = useMemo(() => hotelToday(), [])
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState('')
  const [rows, setRows] = useState<Guest[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const t = setTimeout(() => {
      api<{ guests: Guest[] }>(`/api/pms/guests?today=${today}&filter=${filter}&q=${encodeURIComponent(q)}`)
        .then((r) => { setRows(r.guests); setError(null) }).catch((e) => setError(e.message))
    }, q ? 250 : 0)
    return () => clearTimeout(t)
  }, [q, filter, today, tick])

  return (
    <div className="w-full">
      <LiveRefresh tables={['pms_reservations', 'guest_profiles']} onChange={() => setTick((n) => n + 1)} pollMs={60000} />
      <div className="mb-2 flex items-end justify-between">
        <h1 className="esc-h1 text-[20px] font-semibold leading-tight tracking-tight text-white">Guests</h1>
      </div>
      <PmsTabs active="guests" />
      <div className="mb-3 flex flex-wrap items-center gap-1">
        {FILTERS.map(([k, l]) => (
          <button key={k} onClick={() => setFilter(k)}
            className={`rounded-md px-2.5 py-1 text-[12px] ${filter === k ? 'bg-clay text-white' : 'text-navy/70 hover:bg-white/5'}`}>{l}</button>
        ))}
        <input className={`${input} ml-auto w-64`} placeholder="Search name, phone, email, country" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <p className="mb-3 text-[12px] text-navy/50">Every reservation is linked to a guest automatically by phone number or email, so returning guests show their full history.</p>
      {error && <p className="mb-2 rounded-md bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{error}</p>}
      {!rows && !error && <p className="text-[13px] text-navy/55">Loading…</p>}
      {rows && rows.length === 0 && <p className="text-[13px] text-navy/55">No guests.</p>}
      {rows && rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-[12px]">
            <thead className="bg-surface/60 text-left text-navy/55">
              <tr>{['Guest', 'Contact', 'Country / language', 'Stays', 'Nights', 'Last stay', 'Next', 'Spent'].map((h) => <th key={h} className="px-2 py-1 font-normal">{h}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((g) => (
                <tr key={g.id} className="cursor-pointer border-t border-line/60 hover:bg-white/5" onClick={() => (window.location.href = `/pms/guests/${g.id}`)}>
                  <td className="px-2 py-1 text-white">
                    {g.name}
                    {g.vip && <span className="ml-1.5 rounded bg-amber-400/20 px-1 text-[10px] font-semibold text-amber-200">VIP</span>}
                    {g.in_house && <span className="ml-1.5 rounded bg-emerald-400/20 px-1 text-[10px] font-semibold text-emerald-200">in house</span>}
                    {g.do_not_rebook && <span className="ml-1.5 rounded bg-red-400/20 px-1 text-[10px] font-semibold text-red-200">do not rebook</span>}
                    {g.tags.map((t) => <span key={t} className="ml-1.5 rounded bg-white/10 px-1 text-[10px] text-navy/75">{t}</span>)}
                  </td>
                  <td className="px-2 text-navy/70">{[g.phone, g.email].filter(Boolean).join(' · ') || '—'}</td>
                  <td className="px-2 text-navy/70">{[g.country, g.language?.toUpperCase()].filter(Boolean).join(' · ') || '—'}</td>
                  <td className="px-2 text-white">{g.stays}</td>
                  <td className="px-2 text-navy/80">{g.nights}</td>
                  <td className="px-2 text-navy/80">{g.last ? fmtDate(g.last) : '—'}</td>
                  <td className="px-2 text-navy/80">{g.next ? fmtDate(g.next) : '—'}</td>
                  <td className="px-2 text-right text-white">{money(g.spent)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
