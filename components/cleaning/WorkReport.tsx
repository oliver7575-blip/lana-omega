'use client'

import { useCallback, useEffect, useState } from 'react'

interface Row { name: string; room_check: number; half: number; full: number; request: number }
interface HotelReport { hotelId: string; hotel: string; from: string; to: string; rows: Row[] }

const iso = (d: Date) => d.toISOString().slice(0, 10)
const addDays = (s: string, n: number) => { const d = new Date(`${s}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return iso(d) }

/** Units of cleaning per person over a date range, one table per hotel (+ a combined total per person). */
export default function WorkReport() {
  const today = iso(new Date(Date.now() - 6 * 3600_000)) // close enough to the hotel's local date for presets
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [data, setData] = useState<HotelReport[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(`/api/cleaning/work?from=${from}&to=${to}`, { cache: 'no-store' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Could not load')
      setData(json.hotels)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load')
    }
    setLoading(false)
  }, [from, to])
  useEffect(() => { load() }, [load])

  const preset = (label: string, f: string, t: string) => (
    <button key={label} onClick={() => { setFrom(f); setTo(t) }} className={`rounded-full border px-2.5 py-1 text-[11.5px] font-semibold ${from === f && to === t ? 'border-[#8fb4ff] bg-white/15 text-white' : 'border-[#8fb4ff]/25 text-[#cfdcff] hover:bg-white/10'}`}>{label}</button>
  )
  const mon = (() => { const d = new Date(`${today}T12:00:00Z`); const wd = (d.getUTCDay() + 6) % 7; return addDays(today, -wd) })()
  const monthStart = `${today.slice(0, 8)}01`
  const prevEnd = addDays(monthStart, -1)
  const prevStart = `${prevEnd.slice(0, 8)}01`

  const totals = new Map<string, Row>()
  for (const h of data ?? []) for (const r of h.rows) {
    const t = totals.get(r.name) ?? { name: r.name, room_check: 0, half: 0, full: 0, request: 0 }
    t.room_check += r.room_check; t.half += r.half; t.full += r.full; t.request += r.request
    totals.set(r.name, t)
  }
  const table = (rows: Row[]) => (
    <table className="w-full text-[13px]">
      <thead>
        <tr className="text-left text-[10.5px] uppercase tracking-[.12em] text-[#9fb3dc]">
          <th className="py-1 font-semibold">Staff</th><th className="py-1 text-right font-semibold">Room check</th><th className="py-1 text-right font-semibold">Half</th><th className="py-1 text-right font-semibold">Full</th><th className="py-1 text-right font-semibold">Guest tasks</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((w) => (
          <tr key={w.name} className="border-t border-[#8fb4ff]/15 text-[#eaf0fb]">
            <td className="py-1.5">{w.name}</td><td className="py-1.5 text-right">{w.room_check}</td><td className="py-1.5 text-right">{w.half}</td><td className="py-1.5 text-right">{w.full}</td><td className="py-1.5 text-right">{w.request}</td>
          </tr>
        ))}
        <tr className="border-t border-[#8fb4ff]/30 font-semibold text-white">
          <td className="py-1.5">Total</td>
          <td className="py-1.5 text-right">{rows.reduce((a, r) => a + r.room_check, 0)}</td>
          <td className="py-1.5 text-right">{rows.reduce((a, r) => a + r.half, 0)}</td>
          <td className="py-1.5 text-right">{rows.reduce((a, r) => a + r.full, 0)}</td>
          <td className="py-1.5 text-right">{rows.reduce((a, r) => a + r.request, 0)}</td>
        </tr>
      </tbody>
    </table>
  )

  return (
    <section className="mb-4 rounded-2xl border border-[#8fb4ff]/25 bg-[#16285c]/60 px-4 py-3">
      <h2 className="text-[14px] font-semibold text-white">Work report</h2>
      <p className="mb-2 text-[11.5px] text-[#9fb3dc]">Units per person over a period, for this hotel only.</p>
      <div className="mb-2 flex flex-wrap gap-1.5">
        {preset('Today', today, today)}
        {preset('This week', mon, today)}
        {preset('This month', monthStart, today)}
        {preset('Last month', prevStart, prevEnd)}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-[12px] text-[#cfdcff]">
        <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className="rounded-lg bg-white/10 px-2 py-1 text-[12.5px] text-white" />
        <span>→</span>
        <input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} className="rounded-lg bg-white/10 px-2 py-1 text-[12.5px] text-white" />
        {loading && <span className="text-[#9fb3dc]">loading…</span>}
      </div>
      {error && <p className="text-[12.5px] text-red-300">{error}</p>}
      {(data ?? []).map((h) => (
        <div key={h.hotelId} className="mb-3">
          <p className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-[#9fb3dc]">{h.hotel}</p>
          {h.rows.length ? table(h.rows) : <p className="text-[12.5px] text-[#9fb3dc]">Nothing recorded in this period.</p>}
        </div>
      ))}
      {(data?.length ?? 0) > 1 && totals.size > 0 && (
        <div>
          <p className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-[#9fb3dc]">All hotels combined</p>
          {table([...totals.values()].sort((a, b) => a.name.localeCompare(b.name)))}
        </div>
      )}
    </section>
  )
}
