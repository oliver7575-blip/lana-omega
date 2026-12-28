'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { api, btnGhost, fmtDate, money } from './shared'

interface Quote {
  from: string; until: string; maxUntil: string; stop: string | null; factor: number
  nights: { night: string; net: number | null; gross: number | null }[]
  room: string | null; roomType: string | null; plan: string | null
}

const day = (s: string) => fmtDate(s, { weekday: 'short', day: 'numeric', month: 'short' })

/** "Extend" next to Check out: a small box asking "Stay until?", with a suggested, editable price per extra night. */
export default function ExtendStay({ reservationId, isOta, onDone }: { reservationId: string; isOta: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState<Quote | null>(null)
  const [prices, setPrices] = useState<string[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  const fetchQuote = useCallback(async (until?: string) => {
    setErr(null)
    try {
      const r = await api<Quote>(`/api/pms/reservations/${reservationId}/extend${until ? `?until=${until}` : ''}`)
      setQ(r)
      setPrices(r.nights.map((n) => (n.gross ?? '').toString()))
    } catch (e) { setErr((e as Error).message) }
  }, [reservationId])

  useEffect(() => { if (open) fetchQuote() }, [open, fetchQuote])
  // Click outside or Esc closes it.
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', down); document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key) }
  }, [open])

  const total = prices.reduce((s, p) => s + (Number(p) || 0), 0)
  const changed = q ? prices.some((p, i) => q.nights[i]?.gross == null || Math.abs(Number(p) - Number(q.nights[i].gross)) > 0.004) : false
  const canGo = !!q && q.until > q.from && prices.length > 0 && prices.every((p) => p !== '' && Number(p) >= 0)

  async function extend() {
    if (!q) return
    setBusy(true); setErr(null)
    try {
      await api(`/api/pms/reservations/${reservationId}/extend`, { method: 'POST', body: JSON.stringify({ until: q.until, gross: prices.map(Number) }) })
      setOpen(false); setQ(null); onDone()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="relative" ref={box}>
      <button className={`${btnGhost} ${open ? 'border-[var(--e-5e3d8f)] bg-[var(--e-ece6f5)] text-[var(--e-5e3d8f)]' : ''}`} onClick={() => setOpen(!open)}>Extend</button>
      {open && (
        <div className="absolute right-0 top-full z-30 mt-1.5 w-[300px] rounded border border-[var(--e-5e3d8f)] bg-[var(--e-card)] p-3 text-[13px] text-[var(--e-2a2333)] shadow-sm">
          {!q && !err && <p className="text-[12px] text-[var(--e-8a8296)]">Checking…</p>}
          {q && (q.maxUntil <= q.from ? (
            <p className="text-[12px] text-[var(--e-8a5a00)]">{q.stop ?? 'Nothing free after this stay.'} Move the guest to another room first.</p>
          ) : (<>
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              <label htmlFor="extend-until">Stay until</label>
              <input id="extend-until" type="date" className="rounded border border-[var(--e-d6c9ea)] px-1.5 py-0.5 text-[13px]"
                min={new Date(Date.parse(q.from + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)} max={q.maxUntil}
                value={q.until} onChange={(e) => e.target.value && fetchQuote(e.target.value)} />
              <span className="text-[12px] text-[var(--e-2f6b2a)]">{q.room ? `${q.room} free` : 'free'}</span>
            </div>
            <div className="max-h-[220px] overflow-y-auto">
              {q.nights.map((n, i) => (
                <div key={n.night} className="grid grid-cols-[1fr_100px] items-center py-0.5">
                  <span>{day(n.night)}{n.gross != null && Math.abs(Number(prices[i]) - n.gross) > 0.004 && <span className="ml-1 text-[11px] text-[var(--e-8a8296)]">was {money(n.gross)}</span>}</span>
                  <input type="number" min={0} step="0.01" aria-label={`Price for ${day(n.night)}`} value={prices[i] ?? ''} placeholder="Price"
                    onChange={(e) => setPrices(prices.map((p, j) => (j === i ? e.target.value : p)))}
                    className={`rounded border px-2 py-0.5 text-right tabular-nums outline-none ${n.gross == null || Math.abs(Number(prices[i]) - n.gross) > 0.004 ? 'border-[var(--e-5e3d8f)] bg-[var(--e-f6f2fb)] text-[var(--e-5e3d8f)]' : 'border-[var(--e-d6c9ea)]'}`} />
                </div>
              ))}
            </div>
            <div className="mt-1.5 flex items-center justify-between border-t border-[var(--e-d6c9ea)] pt-1.5">
              <span className="text-[12px] text-[var(--e-8a8296)]">
                {changed
                  ? <span className="text-[var(--e-5e3d8f)]">Custom price · <button className="underline" onClick={() => setPrices(q.nights.map((n) => (n.gross ?? '').toString()))}>reset</button></span>
                  : `${q.plan ?? 'Rate'} · ${q.factor > 0 ? 'incl. IVA + ISH' : 'no taxes'}`}
              </span>
              <b className="tabular-nums">+{money(Math.round(total * 100) / 100)}</b>
            </div>
            {q.maxUntil < new Date(Date.parse(q.from + 'T00:00:00Z') + 59 * 86400000).toISOString().slice(0, 10) && q.stop && (
              <p className="mt-1 text-[11px] text-[var(--e-8a8296)]">Latest: {day(q.maxUntil)} · {q.stop.replace(/\d{4}-\d{2}-\d{2}/, (m) => day(m))}</p>
            )}
            {isOta && <p className="mt-1 text-[11px] text-[var(--e-8a5a00)]">Change the booking on the platform too, or its next update undoes this.</p>}
            <div className="mt-2 flex justify-end gap-2">
              <button className="rounded border border-[var(--e-d6c9ea)] px-2.5 py-1 text-[12px]" onClick={() => setOpen(false)}>Cancel</button>
              <button className="rounded bg-[var(--e-5e3d8f)] px-3 py-1 text-[12px] font-medium text-white disabled:opacity-50" disabled={busy || !canGo} onClick={extend}>
                {busy ? 'Extending…' : 'Extend'}
              </button>
            </div>
          </>))}
          {err && <p className="mt-1.5 text-[12px] text-[var(--e-a8322a)]">{err}</p>}
        </div>
      )}
    </div>
  )
}
