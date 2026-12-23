'use client'

import LiveRefresh from '@/components/LiveRefresh'
import { useEffect, useMemo, useRef, useState } from 'react'
import CashUpReport from '@/components/pms/CashUpReport'
import PdfButton, { type PdfReport } from '@/components/pms/ReportPdf'
import { PmsTabs, SOURCES, api, btn, fmtDate, hotelToday, input, money } from '@/components/pms/shared'

interface B { nights: number; net: number; iva: number; ish: number; total: number; other: number }
interface Report {
  basis: 'stay' | 'booked'; from: string; to: string
  summary: B & { room_revenue_net: number; adr: number; occupancy: number | null; revpar: number | null; rooms: number; days: number; reservations: number }
  by_type: (B & { id: string; name: string })[]
  by_source: (B & { source: string })[]
  by_day: (B & { day: string })[]
  reservations: (B & { id: string; code: string; guest: string; source: string; status: string; check_in: string; check_out: string; type: string; room: string | null })[]
  room_types: { id: string; name: string }[]
}

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
const monthStart = (d: string) => `${d.slice(0, 8)}01`
const monthEnd = (d: string) => { const [y, m] = d.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) }

const PRESETS: [string, (t: string) => [string, string]][] = [
  ['Today', (t) => [t, t]],
  ['Last 7 days', (t) => [addDays(t, -6), t]],
  ['This month', (t) => [monthStart(t), monthEnd(t)]],
  ['Last month', (t) => { const lm = addDays(monthStart(t), -1); return [monthStart(lm), lm] }],
  ['Next 30 days', (t) => [t, addDays(t, 29)]],
  ['This year', (t) => [`${t.slice(0, 4)}-01-01`, `${t.slice(0, 4)}-12-31`]],
]

function csv(name: string, header: string[], rows: (string | number | null)[][]) {
  const esc = (v: string | number | null) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
  const blob = new Blob(['\ufeff' + [header, ...rows].map((r) => r.map(esc).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  URL.revokeObjectURL(a.href)
}

const th = 'px-2 py-1 font-normal'
const td = 'px-2 py-1 text-right tabular-nums'

export default function ReportsPage() {
  const [tab, setTab] = useState<'sales' | 'payments'>('sales')
  return (
    <div className="w-full">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <h1 className="esc-h1 text-[20px] font-semibold leading-tight tracking-tight text-white">Reports</h1>
        <div className="esc-seg flex gap-1 rounded-lg border border-line p-0.5 print:hidden">
          {([['sales', 'Room sales'], ['payments', 'Payments / cash-up']] as const).map(([k, l]) => (
            <button key={k} data-on={tab === k} onClick={() => setTab(k)} className={`rounded-md px-3 py-1 text-[13px] ${tab === k ? 'bg-clay text-white' : 'text-navy/70 hover:bg-white/5'}`}>{l}</button>
          ))}
        </div>
      </div>
      {tab === 'sales' ? <SalesReport /> : <CashUpReport />}
    </div>
  )
}

function SalesReport() {
  const today = useMemo(() => hotelToday(), [])
  const [from, setFrom] = useState(monthStart(today))
  const [to, setTo] = useState(monthEnd(today))
  const [basis, setBasis] = useState<'stay' | 'booked'>('stay')
  const [types, setTypes] = useState<string[]>([])
  const [sources, setSources] = useState<string[]>([])
  const [allTypes, setAllTypes] = useState<{ id: string; name: string }[]>([])
  const [rep, setRep] = useState<Report | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const lastQ = useRef<string | null>(null)
  async function rerun() {
    if (!lastQ.current || busy) return
    try { setRep(await api<Report>(`/api/pms/reports/sales?${lastQ.current}`)) } catch { /* keep what is shown */ }
  }
  async function run() {
    setBusy(true); setError(null)
    try {
      const q = new URLSearchParams({ from, to, basis, types: types.join(','), sources: sources.join(',') })
      lastQ.current = q.toString()
      const j = await api<Report>(`/api/pms/reports/sales?${q}`)
      setRep(j)
      if (!allTypes.length) setAllTypes(j.room_types)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not run the report') } finally { setBusy(false) }
  }
  useEffect(() => { run() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v])
  const chip = (on: boolean) => `rounded-full border px-2.5 py-0.5 text-[12px] ${on ? 'border-clay bg-clay/20 text-white' : 'border-line text-navy/70 hover:text-white'}`
  const s = rep?.summary
  const rowCells = (b: B) => [b.nights, b.net, b.iva, b.ish, b.other, b.total]
  const head = ['Nights', 'Net', 'IVA', 'ISH', 'Extras & bar', 'Total']
  const fname = (what: string) => `escalon-${what}-${from}_${to}.csv`

  // The PDF covers the report as last run (its own dates and filters), not unsaved field edits.
  function pdfReport(): PdfReport | null {
    if (!rep || !s) return null
    const long = (d: string) => fmtDate(d, { day: 'numeric', month: 'short', year: 'numeric' })
    const typeNames = types.length ? allTypes.filter((t) => types.includes(t.id)).map((t) => t.name).join(', ') : 'all room types'
    const chanNames = sources.length ? sources.map((k) => SOURCES[k] ?? k).join(', ') : 'all channels'
    const money6 = (b: B) => [b.nights, money(b.net), money(b.iva), money(b.ish), money(b.other), money(b.total)]
    return {
      title: 'Room sales report',
      period: `${long(rep.from)} – ${long(rep.to)} · ${rep.basis === 'stay' ? 'nights stayed' : 'bookings made in these dates'}`,
      notes: `${typeNames} · ${chanNames} · cancelled bookings and unpaid booking-page holds left out · amounts in MXN`,
      file: `sales-report-${rep.from}_${rep.to}.pdf`,
      kpis: [
        ['Total sales', money(s.total)], ['Net (before tax)', money(s.net)], ['IVA', money(s.iva)], ['ISH', money(s.ish)],
        ['Room nights', String(s.nights)], ['ADR (net)', money(s.adr)], ['Occupancy', s.occupancy == null ? '—' : `${s.occupancy}%`], ['RevPAR (net)', s.revpar == null ? '—' : money(s.revpar)],
      ],
      tables: [
        { title: 'By room type', head: ['Room type', ...head], rows: rep.by_type.map((r) => [r.name, ...money6(r)]) },
        { title: 'By channel', head: ['Channel', ...head], rows: rep.by_source.map((r) => [SOURCES[r.source] ?? r.source, ...money6(r)]) },
        { title: 'By day', head: ['Date', ...head], rows: rep.by_day.map((r) => [fmtDate(r.day, { weekday: 'short', day: 'numeric', month: 'short' }), ...money6(r)]) },
        { title: `Reservations (${rep.reservations.length})`, head: ['Code', 'Guest', 'Channel', 'Stay', 'Room', ...head], rightFrom: 5,
          rows: rep.reservations.map((r) => [r.code, r.guest, SOURCES[r.source] ?? r.source, `${fmtDate(r.check_in)} – ${fmtDate(r.check_out)}`, r.room ?? r.type, ...money6(r)]) },
      ],
    }
  }

  return (
    <div className="w-full">
      <LiveRefresh tables={['pms_reservations', 'pms_folio_lines']} onChange={rerun} pollMs={60000} />
      <PmsTabs active="reports" />

      <section className="mb-4 space-y-3 rounded-lg border border-line bg-surface/40 p-3 text-[13px]">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-[12px] text-navy/60">From<input type="date" className={input} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="flex flex-col gap-1 text-[12px] text-navy/60">To<input type="date" className={input} value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="flex flex-col gap-1 text-[12px] text-navy/60">Count by
            <select className={input} value={basis} onChange={(e) => setBasis(e.target.value as 'stay' | 'booked')}>
              <option value="stay">Nights stayed in these dates</option>
              <option value="booked">Bookings made in these dates</option>
            </select>
          </label>
          <button className={btn} disabled={busy} onClick={run}>{busy ? 'Running…' : 'Run report'}</button>
          <span className="ml-auto"><PdfButton disabled={!rep || busy} build={pdfReport} /></span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map(([label, f]) => (
            <button key={label} className={chip(false)} onClick={() => { const [a, b] = f(today); setFrom(a); setTo(b) }}>{label}</button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[12px] text-navy/55">Room types</span>
          <button className={chip(types.length === 0)} onClick={() => setTypes([])}>All</button>
          {allTypes.map((t) => <button key={t.id} className={chip(types.includes(t.id))} onClick={() => toggle(types, setTypes, t.id)}>{t.name}</button>)}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[12px] text-navy/55">Channels</span>
          <button className={chip(sources.length === 0)} onClick={() => setSources([])}>All</button>
          {Object.entries(SOURCES).map(([k, l]) => <button key={k} className={chip(sources.includes(k))} onClick={() => toggle(sources, setSources, k)}>{l}</button>)}
        </div>
      </section>

      {error && <p className="mb-3 rounded-md bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{error}</p>}

      {rep && s && (
        <>
          <p className="mb-2 text-[12px] text-navy/55">
            {fmtDate(rep.from, { day: 'numeric', month: 'short', year: 'numeric' })} – {fmtDate(rep.to, { day: 'numeric', month: 'short', year: 'numeric' })}
            {' · '}{rep.basis === 'stay' ? 'nights stayed (extras and bar by the day charged)' : 'reservations made in these dates'}
            {' · '}cancelled bookings and unpaid booking-page holds are left out · amounts in MXN
          </p>
          <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
            {[
              ['Total sales', money(s.total)],
              ['Net (before tax)', money(s.net)],
              ['IVA', money(s.iva)],
              ['ISH', money(s.ish)],
              ['Room nights', String(s.nights)],
              ['ADR (net)', money(s.adr)],
              ['Occupancy', s.occupancy == null ? '—' : `${s.occupancy}%`],
              ['RevPAR (net)', s.revpar == null ? '—' : money(s.revpar)],
            ].map(([l, v]) => (
              <div key={l} className="rounded-lg border border-line bg-surface/40 px-3 py-2">
                <p className="text-[10.5px] uppercase tracking-wide text-navy/50">{l}</p>
                <p className="text-[16px] font-semibold text-white">{v}</p>
              </div>
            ))}
          </div>

          <div className="mb-4 grid gap-4 xl:grid-cols-2">
            {[
              { title: 'By room type', rows: rep.by_type.map((r) => ({ label: r.name, b: r as B })), file: 'by-room-type' },
              { title: 'By channel', rows: rep.by_source.map((r) => ({ label: SOURCES[r.source] ?? r.source, b: r as B })), file: 'by-channel' },
            ].map((t) => (
              <section key={t.title} className="rounded-lg border border-line bg-surface/40 p-3">
                <div className="mb-1 flex items-center justify-between">
                  <p className="text-[13px] font-semibold text-white">{t.title}</p>
                  <button className="text-[12px] text-clay hover:underline" onClick={() => csv(fname(t.file), [t.title.replace('By ', ''), ...head], t.rows.map((r) => [r.label, ...rowCells(r.b)]))}>Download CSV</button>
                </div>
                {t.rows.length === 0 ? <p className="text-[12px] text-navy/55">No sales.</p> : (
                  <table className="w-full text-[12px] text-navy/85">
                    <thead><tr className="text-left text-navy/50"><th className={th} />{head.map((h) => <th key={h} className={`${th} text-right`}>{h}</th>)}</tr></thead>
                    <tbody>
                      {t.rows.map((r) => (
                        <tr key={r.label} className="border-t border-line/60"><td className="px-2 py-1 text-white">{r.label}</td>{rowCells(r.b).map((v, i) => <td key={i} className={td}>{i === 0 ? v : money(v)}</td>)}</tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            ))}
          </div>

          <section className="mb-4 rounded-lg border border-line bg-surface/40 p-3">
            <div className="mb-1 flex items-center justify-between">
              <p className="text-[13px] font-semibold text-white">By day</p>
              <button className="text-[12px] text-clay hover:underline" onClick={() => csv(fname('by-day'), ['Date', ...head], rep.by_day.map((r) => [r.day, ...rowCells(r)]))}>Download CSV</button>
            </div>
            <div className="max-h-[420px] overflow-y-auto">
              <table className="w-full text-[12px] text-navy/85">
                <thead className="sticky top-0 bg-paper"><tr className="text-left text-navy/50"><th className={th}>Date</th>{head.map((h) => <th key={h} className={`${th} text-right`}>{h}</th>)}</tr></thead>
                <tbody>
                  {rep.by_day.map((r) => (
                    <tr key={r.day} className={`border-t border-line/60 ${r.total === 0 ? 'text-navy/40' : ''}`}>
                      <td className="px-2 py-1">{fmtDate(r.day, { weekday: 'short', day: 'numeric', month: 'short' })}</td>
                      {rowCells(r).map((v, i) => <td key={i} className={td}>{i === 0 ? v : money(v)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-lg border border-line bg-surface/40 p-3">
            <div className="mb-1 flex items-center justify-between">
              <p className="text-[13px] font-semibold text-white">Reservations ({rep.reservations.length})</p>
              <button className="text-[12px] text-clay hover:underline" onClick={() => csv(fname('reservations'),
                ['Code', 'Guest', 'Channel', 'Status', 'Check-in', 'Check-out', 'Room type', 'Room', ...head],
                rep.reservations.map((r) => [r.code, r.guest, SOURCES[r.source] ?? r.source, r.status, r.check_in, r.check_out, r.type, r.room, ...rowCells(r)]))}>Download CSV</button>
            </div>
            {rep.reservations.length === 0 ? <p className="text-[12px] text-navy/55">No reservations.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-[12px] text-navy/85">
                  <thead><tr className="text-left text-navy/50">{['Code', 'Guest', 'Channel', 'Stay', 'Room type', 'Room'].map((h) => <th key={h} className={th}>{h}</th>)}{head.map((h) => <th key={h} className={`${th} text-right`}>{h}</th>)}</tr></thead>
                  <tbody>
                    {rep.reservations.map((r) => (
                      <tr key={r.id} className="cursor-pointer border-t border-line/60 hover:bg-white/5" onClick={() => (window.location.href = `/pms/reservations/${r.id}`)}>
                        <td className="px-2 py-1 font-mono text-white">{r.code}</td>
                        <td className="px-2">{r.guest}</td>
                        <td className="px-2 text-navy/60">{SOURCES[r.source] ?? r.source}</td>
                        <td className="whitespace-nowrap px-2">{fmtDate(r.check_in)} – {fmtDate(r.check_out)}</td>
                        <td className="px-2">{r.type}</td>
                        <td className="px-2 text-navy/60">{r.room ?? '—'}</td>
                        {rowCells(r).map((v, i) => <td key={i} className={td}>{i === 0 ? v : money(v)}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
