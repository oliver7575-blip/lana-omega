'use client'

import LiveRefresh from '@/components/LiveRefresh'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, btn, fmtDate, hotelToday, input, money } from './shared'
import PdfButton, { type PdfReport } from './ReportPdf'

type Method = 'cash' | 'card' | 'stripe' | 'transfer' | 'ota' | 'pro_bono' | 'other'
interface Line { day: string; at: string; source: 'room' | 'ota' | 'bar'; method: Method; amount: number; ref: string; who: string | null; note: string | null; link: string | null }
interface Rep {
  from: string; to: string; bar: boolean; methods: Method[]
  totals: Record<'room' | 'ota' | 'bar' | 'all', Record<Method, number>>
  by_day: ({ day: string } & Record<Method, number>)[]
  lines: Line[]
}
const LABEL: Record<Method, string> = { cash: 'Cash', card: 'Card (terminal)', stripe: 'Stripe (online / QR)', transfer: 'Transfer', ota: 'OTA (channel collects)', pro_bono: 'Pro Bono (no money)', other: 'Other' }
const SRC: Record<string, string> = { room: 'Room', ota: 'OTA', bar: 'Bar' }
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10)

/** Cash-up: every payment in, by method, rooms and (optionally) the bar. */
export default function CashUpReport() {
  const today = useMemo(() => hotelToday(), [])
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [bar, setBar] = useState(true)
  const [rep, setRep] = useState<Rep | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [only, setOnly] = useState<Method | null>(null)

  const run = useCallback(async (f = from, t = to, b = bar) => {
    setBusy(true); setError(null)
    try { setRep(await api<Rep>(`/api/pms/reports/payments?from=${f}&to=${t}&bar=${b ? 1 : 0}`)) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }, [from, to, bar])
  useEffect(() => { run() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const presets: [string, string, string][] = [
    ['Today', today, today], ['Yesterday', addDays(today, -1), addDays(today, -1)], ['Last 7 days', addDays(today, -6), today],
    ['This month', `${today.slice(0, 8)}01`, today],
  ]
  const methods = (rep?.methods ?? []).filter((m) => (rep?.totals.all[m] ?? 0) !== 0)
  const inHand = rep ? methods.filter((m) => m !== 'ota' && m !== 'pro_bono').reduce((s, m) => s + rep.totals.all[m], 0) : 0
  const lines = (rep?.lines ?? []).filter((l) => !only || l.method === only)

  function pdfReport(): PdfReport | null {
    if (!rep) return null
    const long = (d: string) => fmtDate(d, { day: 'numeric', month: 'short', year: 'numeric' })
    const ms = (rep.methods ?? []).filter((m) => rep.totals.all[m] !== 0)
    const received = ms.filter((m) => m !== 'ota' && m !== 'pro_bono').reduce((t, m) => t + rep.totals.all[m], 0)
    return {
      title: 'Payments / cash-up report',
      period: `${long(rep.from)}${rep.to !== rep.from ? ` – ${long(rep.to)}` : ''} · ${rep.bar ? 'rooms + bar' : 'rooms only'}`,
      notes: 'OTA = stays the channel collects (by arrival day), not money in hand · amounts in MXN',
      file: `cash-up-${rep.from}_${rep.to}${rep.bar ? '' : '-rooms-only'}.pdf`,
      kpis: [...ms.map((m) => [LABEL[m], money(rep.totals.all[m])] as [string, string]), ['Received (without OTA)', money(received)]],
      tables: [
        { title: 'By method', head: ['Method', 'Rooms', ...(rep.bar ? ['Bar'] : []), 'Total'],
          rows: ms.map((m) => [LABEL[m], money(rep.totals.room[m] + rep.totals.ota[m]), ...(rep.bar ? [money(rep.totals.bar[m])] : []), money(rep.totals.all[m])]) },
        ...(rep.by_day.length > 1 ? [{ title: 'By day', head: ['Day', ...ms.map((m) => LABEL[m]), 'Total'],
          rows: rep.by_day.map((d) => [fmtDate(d.day, { weekday: 'short', day: 'numeric', month: 'short' }), ...ms.map((m) => (d[m] ? money(d[m]) : '')), money(ms.reduce((t, m) => t + d[m], 0))]) }] : []),
        { title: `Every payment (${rep.lines.length})`, head: ['When', 'Source', 'Method', 'Reference', 'By / note', 'Amount'], rightFrom: 5,
          rows: rep.lines.map((l) => [`${fmtDate(l.day)} ${l.source !== 'ota' ? new Date(l.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' }) : ''}`.trim(), SRC[l.source], LABEL[l.method], l.ref, [l.who, l.note].filter(Boolean).join(' · '), money(l.amount)]) },
      ],
    }
  }

  function csv() {
    if (!rep) return
    const rows = [['Date', 'Time', 'Source', 'Method', 'Amount', 'Reference', 'By', 'Note'], ...rep.lines.map((l) => [l.day, l.at.slice(11, 16), SRC[l.source], LABEL[l.method], l.amount, l.ref, l.who ?? '', l.note ?? ''])]
    const text = '\ufeff' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
    a.download = `cash-up-${rep.from}_${rep.to}${rep.bar ? '' : '-rooms-only'}.csv`
    a.click()
  }

  return (
    <div className="text-[13px]">
      <LiveRefresh tables={['pms_folio_lines', 'pos_tabs']} onChange={() => { if (rep && !busy) run(rep.from, rep.to, rep.bar) }} pollMs={60000} />
      <section className="mb-4 flex flex-wrap items-end gap-2 rounded-lg border border-line bg-surface/40 p-3 print:hidden">
        {presets.map(([l, f, t]) => (
          <button key={l} onClick={() => { setFrom(f); setTo(t); run(f, t) }} className={`rounded-full border px-2.5 py-0.5 text-[12px] ${from === f && to === t ? 'border-clay bg-clay/20 text-white' : 'border-line text-navy/70 hover:text-white'}`}>{l}</button>
        ))}
        <label className="ml-2 flex flex-col gap-1">From<input type="date" className={input} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="flex flex-col gap-1">To<input type="date" className={input} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="flex items-center gap-2 rounded-full border border-line px-3 py-1">
          <input type="checkbox" checked={bar} onChange={(e) => { setBar(e.target.checked); run(from, to, e.target.checked) }} /> Include BAR
        </label>
        <button className={btn} disabled={busy} onClick={() => run()}>{busy ? 'Running…' : 'Run'}</button>
        <span className="ml-auto flex gap-2">
          <button className="rounded-md border border-line px-3 py-1" onClick={csv} disabled={!rep}>CSV</button>
          <button className="rounded-md border border-line px-3 py-1" onClick={() => window.print()}>Print</button>
          <PdfButton disabled={!rep || busy} build={pdfReport} />
        </span>
      </section>
      {error && <p className="mb-3 rounded bg-red-500/15 px-3 py-2 text-red-200">{error}</p>}

      {rep && (
        <>
          <h2 className="mb-2 text-[15px] font-semibold text-white">Cash-up {fmtDate(rep.from, { day: 'numeric', month: 'short', year: 'numeric' })}{rep.to !== rep.from ? ` – ${fmtDate(rep.to, { day: 'numeric', month: 'short', year: 'numeric' })}` : ''} · {rep.bar ? 'rooms + bar' : 'rooms only'}</h2>
          <div className="esc-kpis grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {methods.map((m) => (
              <button key={m} onClick={() => setOnly(only === m ? null : m)} className={`rounded-lg border p-3 text-left ${only === m ? 'border-clay bg-clay/10' : 'border-line bg-surface/40'}`}>
                <p className="text-[11px] uppercase tracking-wide text-navy/55">{LABEL[m]}</p>
                <p className="mt-1 text-[20px] font-semibold tabular-nums text-white">{money(rep.totals.all[m])}</p>
                <p className="text-[11px] text-navy/50">Rooms {money(rep.totals.room[m] + rep.totals.ota[m])}{rep.bar ? ` · Bar ${money(rep.totals.bar[m])}` : ''}</p>
              </button>
            ))}
            <div className="rounded-lg border border-line bg-surface/60 p-3">
              <p className="text-[11px] uppercase tracking-wide text-navy/55">Received (without OTA)</p>
              <p className="mt-1 text-[20px] font-bold tabular-nums text-white">{money(inHand)}</p>
            </div>
          </div>
          {!methods.length && <p className="mt-3 text-navy/55">No payments in this period.</p>}

          {rep.by_day.length > 1 && (
            <div className="mt-5 overflow-x-auto">
              <table className="w-full min-w-[640px]">
                <thead className="text-navy/55"><tr><th className="py-1 text-left font-medium">Day</th>{methods.map((m) => <th key={m} className="text-right font-medium">{LABEL[m]}</th>)}<th className="text-right font-medium">Total</th></tr></thead>
                <tbody>
                  {rep.by_day.map((d) => (
                    <tr key={d.day} className="border-t border-line/60">
                      <td className="py-1">{fmtDate(d.day, { weekday: 'short', day: 'numeric', month: 'short' })}</td>
                      {methods.map((m) => <td key={m} className="text-right tabular-nums">{d[m] ? money(d[m]) : ''}</td>)}
                      <td className="text-right font-semibold tabular-nums text-white">{money(methods.reduce((s, m) => s + d[m], 0))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h3 className="mb-1 mt-6 text-[14px] font-semibold text-white">Every payment{only ? ` · ${LABEL[only]}` : ''}{only && <button className="ml-2 text-[12px] font-normal underline" onClick={() => setOnly(null)}>show all</button>}</h3>
          <table className="w-full">
            <thead className="text-navy/55"><tr><th className="py-1 text-left font-medium">When</th><th className="text-left font-medium">Source</th><th className="text-left font-medium">Method</th><th className="text-left font-medium">Reference</th><th className="text-left font-medium">By / note</th><th className="text-right font-medium">Amount</th></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i} className="border-t border-line/60">
                  <td className="py-1 whitespace-nowrap">{fmtDate(l.day)} {l.source !== 'ota' ? new Date(l.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' }) : ''}</td>
                  <td><span className={`rounded px-1.5 py-0.5 text-[11px] ${l.source === 'bar' ? 'bg-violet-500/20 text-violet-100' : l.source === 'ota' ? 'bg-sky-500/20 text-sky-100' : 'bg-white/10'}`}>{SRC[l.source]}</span></td>
                  <td>{LABEL[l.method]}</td>
                  <td>{l.link ? <a className="underline" href={l.link}>{l.ref}</a> : l.ref}</td>
                  <td className="text-navy/60">{[l.who, l.note].filter(Boolean).join(' · ')}</td>
                  <td className={`text-right tabular-nums ${l.amount < 0 ? 'text-red-300' : 'text-white'}`}>{money(l.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-[11px] text-navy/50">Rooms: payments and refunds recorded on guest bills, by the day they were recorded. OTA: stays the channel collects, by arrival day — not money in hand. Bar: paid bills and refunds by the day they happened; bar charges sent to a room are paid with the room and appear under Rooms.</p>
        </>
      )}
    </div>
  )
}
