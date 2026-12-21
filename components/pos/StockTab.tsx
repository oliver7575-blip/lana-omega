'use client'

import { useCallback, useEffect, useState } from 'react'

interface SItem { id: string; name: string; category: string; active: boolean; track_stock: boolean; stock: number | string; low_at: number | string }
interface Move { id: string; qty: number | string; kind: string; ref: string | null; note: string | null; by_whom: string | null; stock_after: number | string | null; created_at: string }

const KIND: Record<string, string> = { sale: 'Sold', return: 'Back in stock', received: 'Received', count: 'Stock count', waste: 'Waste / breakage' }
const input = 'rounded-lg border border-white/25 bg-transparent px-2 py-1.5 text-sm'
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' })
const n = (v: number | string) => Number(v)

/** Bar inventory: which items are counted, how many are left, and the moves (sales are automatic). */
export default function StockTab() {
  const [items, setItems] = useState<SItem[]>([])
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [moves, setMoves] = useState<Move[]>([])
  const [action, setAction] = useState<{ id: string; kind: 'received' | 'count' | 'waste'; qty: string; note: string; first?: boolean } | null>(null)
  const [onlyLow, setOnlyLow] = useState(false)

  const load = useCallback(async () => {
    const r = await fetch(`/api/pos/stock${open ? `?item=${open}` : ''}`)
    const j = await r.json()
    if (!r.ok) setError(j.error ?? 'Could not load')
    else { setItems(j.items); setMoves(j.moves ?? []) }
  }, [open])
  useEffect(() => { load() }, [load])

  async function call(method: string, body: unknown) {
    setError(null)
    const r = await fetch('/api/pos/stock', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (!r.ok) setError((await r.json().catch(() => ({}))).error ?? 'Could not save')
    await load()
  }

  const tracked = items.filter((i) => i.track_stock)
  const low = tracked.filter((i) => n(i.stock) <= n(i.low_at))
  const shown = onlyLow ? low : items
  const cats = [...new Set(shown.map((i) => i.category))]

  return (
    <div>
      <p className="text-sm text-white/60">
        Turn on <b>Count stock</b> for the items you want to follow. Every sale takes them off automatically (table bills when paid,
        room charges when posted); a reopened bill or a voided room charge puts them back. Use <b>Received</b> for deliveries,
        <b> Count</b> after a stock count, and <b>Waste</b> for breakage.
      </p>
      {error && <p className="mt-2 text-red-300">{error}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
        <span className="rounded-full bg-white/10 px-3 py-1">{tracked.length} counted</span>
        <span className={`rounded-full px-3 py-1 ${low.length ? 'bg-amber-500/25 text-amber-200' : 'bg-white/10'}`}>{low.length} low or out</span>
        <label className="flex items-center gap-2"><input type="checkbox" checked={onlyLow} onChange={(e) => setOnlyLow(e.target.checked)} /> Show only low</label>
      </div>

      {cats.map((c) => (
        <section key={c} className="mt-5">
          <h3 className="text-sm uppercase tracking-wide text-white/60">{c}</h3>
          <ul className="mt-2 space-y-2">
            {shown.filter((i) => i.category === c).map((i) => {
              const isLow = i.track_stock && n(i.stock) <= n(i.low_at)
              const out = i.track_stock && n(i.stock) <= 0
              return (
                <li key={i.id} className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <b className="min-w-[160px] flex-1">{i.name}{!i.active && <span className="ml-2 text-xs font-normal text-white/40">(hidden)</span>}</b>
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={i.track_stock} onChange={async (e) => {
                        const on = e.target.checked
                        await call('PATCH', { itemId: i.id, track_stock: on })
                        // Switching it on: ask straight away how many there are, so it doesn't start at 0.
                        if (on) setAction({ id: i.id, kind: 'count', qty: '', note: 'Starting stock', first: true })
                      }} /> Count stock
                    </label>
                    {i.track_stock && (
                      <>
                        <span className={`min-w-[90px] rounded-lg px-2 py-1 text-center text-sm font-bold tabular-nums ${out ? 'bg-red-500/30 text-red-100' : isLow ? 'bg-amber-500/25 text-amber-100' : 'bg-white/10'}`}>
                          {n(i.stock)} left
                        </span>
                        <label className="flex items-center gap-1 text-xs text-white/60">Warn at
                          <input key={`${i.id}-${i.low_at}`} defaultValue={n(i.low_at)} inputMode="decimal" className={`${input} w-16 text-center`}
                            onBlur={(e) => { if (Number(e.target.value) !== n(i.low_at)) call('PATCH', { itemId: i.id, low_at: e.target.value }) }} />
                        </label>
                        <div className="flex gap-1">
                          {(['received', 'count', 'waste'] as const).map((k) => (
                            <button key={k} onClick={() => setAction({ id: i.id, kind: k, qty: k === 'count' ? String(n(i.stock)) : '', note: '' })}
                              className="rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-semibold hover:bg-white/20">
                              {k === 'received' ? '+ Received' : k === 'count' ? 'Count' : '− Waste'}
                            </button>
                          ))}
                          <button onClick={() => setOpen(open === i.id ? null : i.id)} className="rounded-lg px-2.5 py-1.5 text-xs text-white/70 underline">
                            {open === i.id ? 'Hide history' : 'History'}
                          </button>
                        </div>
                      </>
                    )}
                  </div>

                  {action?.id === i.id && (
                    <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={async (e) => {
                      e.preventDefault()
                      if (!action.qty.trim()) { setError('Enter a number'); return }
                      await call('POST', { itemId: i.id, kind: action.kind, qty: action.qty, note: action.note })
                      setAction(null)
                    }}>
                      <span className="text-sm font-semibold">{action.first ? 'How many do you have now?' : action.kind === 'received' ? 'Received' : action.kind === 'count' ? 'Counted now' : 'Wasted'}</span>
                      <input autoFocus inputMode="decimal" className={`${input} w-24`} value={action.qty} onChange={(e) => setAction({ ...action, qty: e.target.value })} placeholder="Qty" />
                      <input className={`${input} min-w-[160px] flex-1`} value={action.note} onChange={(e) => setAction({ ...action, note: e.target.value })} placeholder="Note (optional — supplier, reason…)" />
                      <button className="rounded-lg bg-[color:var(--pos-accent)] px-3 py-1.5 text-sm font-bold text-black">Save</button>
                      <button type="button" className="text-sm text-white/60" onClick={async () => {
                        // Cancelling the starting count switches counting off again.
                        if (action.first) await call('PATCH', { itemId: i.id, track_stock: false })
                        setAction(null)
                      }}>Cancel</button>
                    </form>
                  )}

                  {open === i.id && (
                    <table className="mt-3 w-full text-xs">
                      <thead className="text-white/50"><tr><th className="py-1 text-left">When</th><th className="text-left">What</th><th className="text-right">Qty</th><th className="text-right">Left</th><th className="pl-3 text-left">By / note</th></tr></thead>
                      <tbody>
                        {moves.length === 0 && <tr><td colSpan={5} className="py-2 text-white/50">No moves yet.</td></tr>}
                        {moves.map((m) => (
                          <tr key={m.id} className="border-t border-white/10">
                            <td className="py-1">{when(m.created_at)}</td>
                            <td>{KIND[m.kind] ?? m.kind}</td>
                            <td className={`text-right tabular-nums ${n(m.qty) < 0 ? 'text-red-200' : 'text-emerald-200'}`}>{n(m.qty) > 0 ? '+' : ''}{n(m.qty)}</td>
                            <td className="text-right tabular-nums">{m.stock_after != null ? n(m.stock_after) : ''}</td>
                            <td className="pl-3 text-white/60">{[m.by_whom, m.note].filter(Boolean).join(' · ')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
