'use client'

import { useEffect, useMemo, useState } from 'react'

interface Entry {
  id: string
  full_name: string
  email: string | null
  phone: string | null
  date_requested: string
  check_in: string | null
  check_out: string | null
  notes: string | null
  status: string
  created_at: string
}

const VIOLET = 'var(--e-5e3d8f)'
const RED = '#d6343b'
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const parse = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
const long = (s: string) => parse(s).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
const nights = (a: string, b: string) => Math.round((parse(b).getTime() - parse(a).getTime()) / 86400000)
/** Arrival date: the saved one, else the first YYYY-MM-DD in the guest's own words. */
const arrival = (e: Entry) => e.check_in ?? e.date_requested.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null

/** Waitlist as a month calendar: a red pin on each arrival day; click a day for its list. */
export default function WaitlistCalendar({ onClose }: { onClose?: () => void }) {
  const today = iso(new Date())
  const [entries, setEntries] = useState<Entry[]>([])
  const [loading, setLoading] = useState(true)
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1) })
  const [day, setDay] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({ full_name: '', email: '', phone: '', check_out: '', notes: '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    fetch('/api/waitlist').then((r) => r.json()).then((j) => setEntries(j.entries ?? [])).finally(() => setLoading(false))
  }, [])
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose?.() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const byDay = useMemo(() => {
    const m = new Map<string, Entry[]>()
    for (const e of entries) { const a = arrival(e); if (a) m.set(a, [...(m.get(a) ?? []), e]) }
    return m
  }, [entries])
  const undated = entries.filter((e) => !arrival(e))

  const cells = useMemo(() => {
    const first = (month.getDay() + 6) % 7 // Monday first
    const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
    return [...Array(first).fill(null), ...Array.from({ length: days }, (_, i) => iso(new Date(month.getFullYear(), month.getMonth(), i + 1)))] as (string | null)[]
  }, [month])
  const shift = (n: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + n, 1))

  async function add() {
    if (!day) return
    setBusy(true); setErr(null)
    try {
      const r = await fetch('/api/waitlist', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...form, check_in: day }) })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error ?? 'Could not add')
      setEntries((l) => [j.entry, ...l])
      setForm({ full_name: '', email: '', phone: '', check_out: '', notes: '' })
      setAdding(false)
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  async function remove(e: Entry) {
    if (!confirm(`Remove ${e.full_name} from the waitlist? This can't be undone.`)) return
    const r = await fetch(`/api/waitlist?id=${encodeURIComponent(e.id)}`, { method: 'DELETE' })
    if (r.ok) setEntries((l) => l.filter((x) => x.id !== e.id))
    else setErr((await r.json().catch(() => ({}))).error ?? 'Could not remove')
  }

  const list = day ? byDay.get(day) ?? [] : []
  const inp = 'w-full rounded-md border border-[var(--e-d9d1c4)] bg-[var(--e-card)] px-2 py-1.5 text-[13px] text-[var(--e-2a2333)] outline-none focus:border-[var(--e-5e3d8f)]'

  const Card = ({ e }: { e: Entry }) => (
    <li className="rounded-lg border border-[var(--e-e6e0d6)] bg-[var(--e-card)] p-3">
      <div className="flex items-start justify-between gap-2">
        <p className="font-semibold text-[var(--e-2a2333)]">{e.full_name}</p>
        <button onClick={() => remove(e)} className="text-[12px] text-[var(--e-a03338)] hover:underline">Remove</button>
      </div>
      <p className="mt-0.5 text-[12.5px] text-[var(--e-4b4357)]">
        {e.check_in
          ? e.check_out ? `${long(e.check_in)} → ${long(e.check_out)} · ${nights(e.check_in, e.check_out)} night${nights(e.check_in, e.check_out) === 1 ? '' : 's'}` : `Arrives ${long(e.check_in)} · departure not given`
          : `Asked for: ${e.date_requested}`}
      </p>
      <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[12.5px]">
        {e.email && <a href={`mailto:${e.email}`} className="text-[var(--e-5e3d8f)] hover:underline">{e.email}</a>}
        {e.phone && <a href={`tel:${e.phone.replace(/[^\d+]/g, '')}`} className="text-[var(--e-5e3d8f)] hover:underline">{e.phone}</a>}
      </p>
      {e.notes && <p className="mt-1 text-[12px] text-[var(--e-6b6478)]">{e.notes}</p>}
    </li>
  )

  return (
    <div className="flex max-h-[85vh] w-[min(440px,calc(100vw-24px))] flex-col overflow-hidden rounded-2xl bg-[var(--e-faf7f0)] text-[var(--e-2a2333)] shadow-2xl">
      <div className="flex items-center justify-between border-b border-[var(--e-e6e0d6)] px-4 py-3">
        <h2 className="text-[16px] font-semibold">Waitlist</h2>
        {onClose && <button aria-label="Close" onClick={onClose} className="rounded-full px-2 text-[20px] leading-none text-[var(--e-6b6478)] hover:bg-black/5">×</button>}
      </div>
      <div className="overflow-y-auto px-4 pb-4 pt-3">
        <div className="mb-2 flex items-center justify-between">
          <button onClick={() => shift(-1)} aria-label="Previous month" className="rounded-full px-3 py-1 text-[18px] hover:bg-black/5">‹</button>
          <span className="text-[14px] font-semibold capitalize">{month.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</span>
          <button onClick={() => shift(1)} aria-label="Next month" className="rounded-full px-3 py-1 text-[18px] hover:bg-black/5">›</button>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center">
          {WEEK.map((w) => <span key={w} className="pb-1 text-[11px] font-semibold uppercase text-[var(--e-8a8295)]">{w}</span>)}
          {cells.map((d, i) => {
            if (!d) return <span key={`b${i}`} />
            const n = byDay.get(d)?.length ?? 0
            const on = d === day
            return (
              <button key={d} onClick={() => { setDay(on ? null : d); setAdding(false); setErr(null) }}
                aria-label={`${long(d)}${n ? `, ${n} on the list` : ''}`}
                className="relative flex h-10 items-center justify-center rounded-lg text-[13px] transition"
                style={{ background: on ? VIOLET : d === today ? 'var(--e-ece6f5)' : 'transparent', color: on ? '#fff' : d < today ? 'var(--e-b3acbd)' : 'var(--e-2a2333)', fontWeight: d === today || n ? 600 : 400 }}>
                {Number(d.slice(8))}
                {n > 0 && (
                  <span aria-hidden className="absolute right-1 top-0.5 flex items-center">
                    <svg width="11" height="14" viewBox="0 0 24 30"><path d="M12 0C5.4 0 0 5.2 0 11.7 0 20.5 12 30 12 30s12-9.5 12-18.3C24 5.2 18.6 0 12 0z" fill={RED} /><circle cx="12" cy="11.5" r="4.2" fill="#fff" /></svg>
                    {n > 1 && <span className="ml-px text-[9px] font-bold" style={{ color: on ? '#fff' : RED }}>{n}</span>}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        {loading && <p className="mt-3 text-[12.5px] text-[var(--e-8a8295)]">Loading…</p>}
        {err && <p className="mt-3 rounded-md bg-red-50 px-2 py-1.5 text-[12.5px] text-red-700">{err}</p>}

        {day ? (
          <div className="mt-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-[13.5px] font-semibold">Arriving {long(day)}</h3>
              {!adding && <button onClick={() => setAdding(true)} className="rounded-full px-3 py-1 text-[12.5px] font-medium text-white" style={{ background: VIOLET }}>+ Add</button>}
            </div>
            {adding && (
              <div className="mb-3 space-y-2 rounded-lg border border-[var(--e-e6e0d6)] bg-[var(--e-card)] p-3">
                <input className={inp} placeholder="Full name" value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} autoFocus />
                <label className="block text-[11.5px] text-[var(--e-6b6478)]">Departure
                  <input type="date" className={inp} min={day} value={form.check_out} onChange={(e) => setForm({ ...form, check_out: e.target.value })} />
                </label>
                <input className={inp} type="email" placeholder="Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
                <input className={inp} type="tel" placeholder="Phone (with country code)" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                <input className={inp} placeholder="Notes (optional)" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
                <div className="flex justify-end gap-2">
                  <button onClick={() => setAdding(false)} className="rounded-full px-3 py-1 text-[12.5px] hover:bg-black/5">Cancel</button>
                  <button onClick={add} disabled={busy} className="rounded-full px-3 py-1 text-[12.5px] font-medium text-white disabled:opacity-50" style={{ background: VIOLET }}>{busy ? 'Adding…' : 'Add to list'}</button>
                </div>
              </div>
            )}
            {list.length ? <ul className="space-y-2">{list.map((e) => <Card key={e.id} e={e} />)}</ul> : !adding && <p className="text-[12.5px] text-[var(--e-8a8295)]">Nobody on the list for this day.</p>}
          </div>
        ) : (
          <p className="mt-3 text-[12px] text-[var(--e-8a8295)]">Click a day to see its list or add someone. <span style={{ color: RED }}>●</span> = someone wants to arrive that day.</p>
        )}

        {undated.length > 0 && (
          <div className="mt-4">
            <h3 className="mb-2 text-[13px] font-semibold text-[var(--e-6b6478)]">No exact date yet ({undated.length})</h3>
            <ul className="space-y-2">{undated.map((e) => <Card key={e.id} e={e} />)}</ul>
          </div>
        )}
      </div>
    </div>
  )
}
