'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'

interface Line {
  bill: string; source: 'table' | 'room'; at: string; day: string; hour: number; method: string; staff: string; place: string
  item: string; category: string; qty: number; amount: number; refunded: boolean
}

const C = { card: 'rgba(255,255,255,0.045)', line: 'rgba(var(--pos-line-rgb),0.16)', olive: 'var(--pos-accent)', oliveHi: 'var(--pos-accent-hi)', cream: 'var(--pos-text)', mute: 'var(--pos-mute)', ink: 'var(--pos-on-accent)' }
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const mxDay = (offset = 0) => new Date(Date.now() + offset * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })
const monthStart = () => `${mxDay().slice(0, 8)}01`
const METHOD: Record<string, string> = { cash: 'Cash', card: 'Card (terminal)', transfer: 'Transfer', stripe: 'Phone · Stripe', room: 'Charged to room' }
const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })

type Group = { key: string; qty: number; amount: number; bills: number }
function groupBy(lines: Line[], key: (l: Line) => string): Group[] {
  const m = new Map<string, { qty: number; amount: number; bills: Set<string> }>()
  for (const l of lines) {
    const k = key(l)
    const g = m.get(k) ?? { qty: 0, amount: 0, bills: new Set<string>() }
    g.qty += l.qty; g.amount += l.amount; g.bills.add(l.bill)
    m.set(k, g)
  }
  return [...m.entries()].map(([k, g]) => ({ key: k, qty: g.qty, amount: Math.round(g.amount * 100) / 100, bills: g.bills.size }))
}

/** Bar POS reports: sales for any days, filtered by payment, place, staff, category or item, grouped many ways. */
export default function PosReportsPage() {
  const [from, setFrom] = useState(mxDay())
  const [to, setTo] = useState(mxDay())
  const [lines, setLines] = useState<Line[]>([])
  const [taxRate, setTaxRate] = useState(16)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // filters
  const [methods, setMethods] = useState<string[]>([])
  const [source, setSource] = useState<'all' | 'table' | 'room'>('all')
  const [category, setCategory] = useState('')
  const [staff, setStaff] = useState('')
  const [place, setPlace] = useState('')
  const [itemQ, setItemQ] = useState('')
  const [hours, setHours] = useState<[number, number]>([0, 23])

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const res = await fetch(`/api/pos/reports?from=${from}&to=${to}`)
      const j = await res.json()
      if (!res.ok) throw new Error(j.error || 'Could not load')
      setLines(j.lines ?? []); setTaxRate(j.taxRate ?? 16)
    } catch (e) { setError((e as Error).message) } finally { setLoading(false) }
  }, [from, to])
  useEffect(() => { load() }, [load])

  const opts = useMemo(() => ({
    methods: [...new Set(lines.map((l) => l.method))].sort(),
    categories: [...new Set(lines.map((l) => l.category))].sort(),
    staff: [...new Set(lines.map((l) => l.staff))].sort(),
    places: [...new Set(lines.map((l) => l.place))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
  }), [lines])

  const filtered = useMemo(() => lines.filter((l) =>
    (!methods.length || methods.includes(l.method)) && (source === 'all' || l.source === source) &&
    (!category || l.category === category) && (!staff || l.staff === staff) && (!place || l.place === place) &&
    (!itemQ.trim() || l.item.toLowerCase().includes(itemQ.trim().toLowerCase())) && l.hour >= hours[0] && l.hour <= hours[1]), [lines, methods, source, category, staff, place, itemQ, hours])

  const sold = useMemo(() => filtered.filter((l) => !l.refunded), [filtered])
  const refundedLines = useMemo(() => filtered.filter((l) => l.refunded), [filtered])
  const k = useMemo(() => {
    const gross = filtered.reduce((s, l) => s + l.amount, 0)
    const refunds = refundedLines.reduce((s, l) => s + l.amount, 0)
    const net = gross - refunds
    const bills = new Set(sold.map((l) => l.bill)).size
    const preTax = net / (1 + taxRate / 100)
    return { gross, refunds, net, iva: net - preTax, preTax, bills, avg: bills ? net / bills : 0, items: sold.reduce((s, l) => s + l.qty, 0) }
  }, [filtered, refundedLines, sold, taxRate])

  const byDay = useMemo(() => groupBy(sold, (l) => l.day).sort((a, b) => a.key.localeCompare(b.key)), [sold])
  const byHour = useMemo(() => {
    const g = new Map(groupBy(sold, (l) => String(l.hour)).map((x) => [Number(x.key), x]))
    return Array.from({ length: 24 }, (_, h) => g.get(h) ?? { key: String(h), qty: 0, amount: 0, bills: 0 }).filter((x) => x.amount > 0 || (Number(x.key) >= 10 && Number(x.key) <= 23))
  }, [sold])
  const byMethod = useMemo(() => groupBy(sold, (l) => l.method).sort((a, b) => b.amount - a.amount), [sold])
  const byCategory = useMemo(() => groupBy(sold, (l) => l.category).sort((a, b) => b.amount - a.amount), [sold])
  const byItem = useMemo(() => groupBy(sold, (l) => `${l.item}\u0000${l.category}`).sort((a, b) => b.qty - a.qty || b.amount - a.amount), [sold])
  const byStaff = useMemo(() => groupBy(sold, (l) => l.staff).sort((a, b) => b.amount - a.amount), [sold])
  const byPlace = useMemo(() => groupBy(sold, (l) => l.place).sort((a, b) => b.amount - a.amount), [sold])

  function csv() {
    const head = ['date', 'time', 'bill', 'paid', 'place', 'staff', 'category', 'item', 'qty', 'amount_mxn', 'refunded']
    const rows = filtered.map((l) => [l.day, new Date(l.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' }), l.bill,
      METHOD[l.method] ?? l.method, l.place, l.staff, l.category, l.item, l.qty, l.amount.toFixed(2), l.refunded ? 'yes' : ''])
    const text = [head, ...rows].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
    a.download = `bar-sales-${from}${to !== from ? `_${to}` : ''}.csv`
    a.click()
  }

  const presets: [string, string, string][] = [['Today', mxDay(), mxDay()], ['Yesterday', mxDay(-1), mxDay(-1)], ['7 days', mxDay(-6), mxDay()], ['30 days', mxDay(-29), mxDay()], ['This month', monthStart(), mxDay()]]
  const chip = (on: boolean): React.CSSProperties => ({ background: on ? C.olive : C.card, color: on ? C.ink : C.cream, border: `1px solid ${on ? C.olive : C.line}` })
  const sel: React.CSSProperties = { background: 'var(--pos-panel)', border: `1px solid ${C.line}`, color: C.cream, colorScheme: 'dark' }
  const anyFilter = methods.length || source !== 'all' || category || staff || place || itemQ || hours[0] !== 0 || hours[1] !== 23
  const maxDay = Math.max(1, ...byDay.map((d) => d.amount))
  const maxHour = Math.max(1, ...byHour.map((d) => d.amount))

  const Table = ({ title, rows, label, showQty = true }: { title: string; rows: Group[]; label: (k: string) => React.ReactNode; showQty?: boolean }) => (
    <section className="rounded-2xl p-4" style={{ background: C.card, border: `1px solid ${C.line}` }}>
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-[0.2em]" style={{ color: C.oliveHi }}>{title}</h2>
      {rows.length === 0 ? <p className="text-sm" style={{ color: C.mute }}>Nothing sold.</p> : (
        <table className="w-full text-sm tabular-nums">
          <thead><tr className="text-left text-xs" style={{ color: C.mute }}><th className="py-1 font-normal">&nbsp;</th>{showQty && <th className="text-right font-normal">Qty</th>}<th className="text-right font-normal">Bills</th><th className="text-right font-normal">Sales</th><th className="w-14 text-right font-normal">%</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} style={{ borderTop: `1px solid ${C.line}` }}>
                <td className="py-1.5 pr-2">{label(r.key)}</td>
                {showQty && <td className="text-right">{r.qty}</td>}
                <td className="text-right" style={{ color: C.mute }}>{r.bills}</td>
                <td className="text-right font-semibold">{money(r.amount)}</td>
                <td className="text-right" style={{ color: C.mute }}>{k.net > 0 ? Math.round((r.amount / k.net) * 100) : 0}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )

  return (
    <main className="print:text-black">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.35em]" style={{ color: C.oliveHi }}>Bar</p>
          <h1 className="font-display text-4xl italic" style={{ color: C.cream }}>Reports</h1>
          <p className="text-sm" style={{ color: C.mute }}>{from === to ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`}{anyFilter ? ' · filtered' : ''}</p>
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <button onClick={csv} disabled={!filtered.length} className="rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-40" style={{ background: C.card, border: `1px solid ${C.line}`, color: C.cream }}>Download CSV</button>
          <button onClick={() => window.print()} className="rounded-full px-4 py-2 text-sm font-semibold" style={{ background: C.card, border: `1px solid ${C.line}`, color: C.cream }}>Print</button>
          <Link href="/pos" className="rounded-full px-4 py-2 text-sm font-semibold no-underline" style={{ background: C.olive, color: C.ink }}>← Back to the bar</Link>
        </div>
      </header>

      {/* Dates */}
      <div className="mt-4 flex flex-wrap items-center gap-2 text-sm print:hidden">
        {presets.map(([l, a, b]) => <button key={l} className="rounded-full px-3 py-1.5 font-semibold" style={chip(from === a && to === b)} onClick={() => { setFrom(a); setTo(b) }}>{l}</button>)}
        <input type="date" aria-label="From" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className="rounded-lg px-2 py-1" style={sel} />
        <span style={{ color: C.mute }}>to</span>
        <input type="date" aria-label="To" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} className="rounded-lg px-2 py-1" style={sel} />
      </div>

      {/* Filters */}
      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm print:hidden">
        <span style={{ color: C.mute }}>Paid by</span>
        {opts.methods.map((m) => (
          <button key={m} className="rounded-full px-3 py-1.5 font-semibold" style={chip(methods.includes(m))}
            onClick={() => setMethods((x) => (x.includes(m) ? x.filter((y) => y !== m) : [...x, m]))}>{METHOD[m] ?? m}</button>
        ))}
        <span className="mx-1 h-5 w-px" style={{ background: C.line }} />
        {(['all', 'table', 'room'] as const).map((s) => <button key={s} className="rounded-full px-3 py-1.5 font-semibold" style={chip(source === s)} onClick={() => setSource(s)}>{s === 'all' ? 'Tables & rooms' : s === 'table' ? 'Tables only' : 'Rooms only'}</button>)}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm print:hidden">
        <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)} className="rounded-lg px-2 py-1.5" style={sel}><option value="">All categories</option>{opts.categories.map((x) => <option key={x}>{x}</option>)}</select>
        <select aria-label="Table or room" value={place} onChange={(e) => setPlace(e.target.value)} className="rounded-lg px-2 py-1.5" style={sel}><option value="">All tables & rooms</option>{opts.places.map((x) => <option key={x}>{x}</option>)}</select>
        <select aria-label="Staff" value={staff} onChange={(e) => setStaff(e.target.value)} className="rounded-lg px-2 py-1.5" style={sel}><option value="">All staff</option>{opts.staff.map((x) => <option key={x}>{x}</option>)}</select>
        <input aria-label="Item" placeholder="Item (e.g. beer)" value={itemQ} onChange={(e) => setItemQ(e.target.value)} className="w-40 rounded-lg px-2 py-1.5" style={sel} />
        <span style={{ color: C.mute }}>Hours</span>
        <select aria-label="From hour" value={hours[0]} onChange={(e) => setHours([Number(e.target.value), Math.max(Number(e.target.value), hours[1])])} className="rounded-lg px-2 py-1.5" style={sel}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}</select>
        <span style={{ color: C.mute }}>–</span>
        <select aria-label="To hour" value={hours[1]} onChange={(e) => setHours([Math.min(hours[0], Number(e.target.value)), Number(e.target.value)])} className="rounded-lg px-2 py-1.5" style={sel}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:59</option>)}</select>
        {anyFilter ? <button onClick={() => { setMethods([]); setSource('all'); setCategory(''); setStaff(''); setPlace(''); setItemQ(''); setHours([0, 23]) }} className="underline" style={{ color: C.oliveHi }}>Clear filters</button> : null}
      </div>

      {error && <p className="mt-3 rounded-xl px-4 py-3 text-red-200" style={{ background: 'rgba(200,60,60,.15)' }}>{error}</p>}
      {loading && <p className="mt-4" style={{ color: C.mute }}>Loading…</p>}

      {!loading && (
        <>
          <section className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
            {[['Net sales', money(k.net), `${k.bills} bills · ${k.items} items`], ['Average bill', money(k.avg), 'net ÷ bills'],
              [`IVA ${taxRate}% (included)`, money(k.iva), `before IVA ${money(k.preTax)}`], ['Refunded', money(k.refunds), `gross ${money(k.gross)}`]].map(([l, v, s]) => (
              <div key={l} className="rounded-2xl p-3" style={{ background: C.card, border: `1px solid ${C.line}` }}>
                <p className="text-xs" style={{ color: C.mute }}>{l}</p>
                <p className="text-2xl font-semibold">{v}</p>
                <p className="text-xs" style={{ color: C.mute }}>{s}</p>
              </div>
            ))}
          </section>

          {byDay.length > 1 && (
            <section className="mt-3 rounded-2xl p-4" style={{ background: C.card, border: `1px solid ${C.line}` }}>
              <h2 className="mb-3 text-sm font-semibold uppercase tracking-[0.2em]" style={{ color: C.oliveHi }}>By day</h2>
              <div className="flex h-40 items-end gap-1 overflow-x-auto">
                {byDay.map((d) => (
                  <div key={d.key} className="flex min-w-[28px] flex-1 flex-col items-center gap-1" title={`${dayLabel(d.key)} · ${money(d.amount)} · ${d.bills} bills`}>
                    <span className="text-[10px]" style={{ color: C.mute }}>{d.amount >= 1000 ? `${Math.round(d.amount / 100) / 10}k` : Math.round(d.amount)}</span>
                    <div className="w-full rounded-t" style={{ height: `${Math.max(3, (d.amount / maxDay) * 110)}px`, background: C.olive }} />
                    <span className="text-[10px]" style={{ color: C.mute }}>{new Date(`${d.key}T12:00:00`).getDate()}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="mt-3 rounded-2xl p-4" style={{ background: C.card, border: `1px solid ${C.line}` }}>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-[0.2em]" style={{ color: C.oliveHi }}>By hour</h2>
            <div className="flex h-32 items-end gap-1">
              {byHour.map((h) => (
                <div key={h.key} className="flex flex-1 flex-col items-center gap-1" title={`${h.key.padStart(2, '0')}:00 · ${money(h.amount)} · ${h.bills} bills`}>
                  <div className="w-full rounded-t" style={{ height: `${h.amount ? Math.max(3, (h.amount / maxHour) * 96) : 2}px`, background: h.amount ? C.oliveHi : C.line }} />
                  <span className="text-[10px]" style={{ color: C.mute }}>{h.key}</span>
                </div>
              ))}
            </div>
          </section>

          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            <Table title="Payment" rows={byMethod} label={(x) => METHOD[x] ?? x} showQty={false} />
            <Table title="Category" rows={byCategory} label={(x) => x} />
            <Table title="Items" rows={byItem} label={(x) => { const [n, c] = x.split('\u0000'); return <>{n} <span style={{ color: C.mute }}>· {c}</span></> }} />
            <Table title="Tables & rooms" rows={byPlace} label={(x) => x} />
            <Table title="Staff" rows={byStaff} label={(x) => x} showQty={false} />
            {byDay.length > 0 && <Table title="Days" rows={byDay} label={(x) => dayLabel(x)} />}
          </div>
          {refundedLines.length > 0 && <p className="mt-3 text-xs" style={{ color: C.mute }}>Refunded items ({refundedLines.length}, {money(k.refunds)}) are left out of the sales figures above.</p>}
          <p className="mt-1 text-xs" style={{ color: C.mute }}>Sales = paid table bills (cash, card terminal, transfer, phone) plus bar charges to rooms. Prices include IVA {taxRate}%.</p>
        </>
      )}
    </main>
  )
}
