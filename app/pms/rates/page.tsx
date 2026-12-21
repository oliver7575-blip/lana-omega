'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { PmsTabs, addDays, api, btn, btnGhost, fmtDate, hotelToday, input, weekday } from '@/components/pms/shared'

interface Rate { room_type_id: string; night: string; price: number | null; min_stay: number; closed: boolean; closed_to_arrival: boolean; closed_to_departure: boolean }
interface RoomType { id: string; name: string }
interface Room { id: string; room_type_id: string; active: boolean }

const DAYS = 28
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export default function RatesPage() {
  const today = useMemo(() => hotelToday(), [])
  const [from, setFrom] = useState(today)
  const [types, setTypes] = useState<RoomType[]>([])
  const [rooms, setRooms] = useState<Room[]>([])
  const [rates, setRates] = useState<Map<string, Rate>>(new Map())
  const [sold, setSold] = useState<Record<string, number>>({})
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [bulk, setBulk] = useState({ types: [] as string[], from: today, to: addDays(today, 30), weekdays: [] as number[], price: '', min_stay: '', closed: '' })

  const load = useCallback(() => {
    api<{ rates: Rate[]; sold: Record<string, number> }>(`/api/pms/rates?from=${from}&days=${DAYS}`)
      .then((r) => { setRates(new Map(r.rates.map((x) => [`${x.room_type_id}|${x.night}`, x]))); setSold(r.sold) })
      .catch((e) => setError(e.message))
  }, [from])
  useEffect(() => {
    api<{ roomTypes: RoomType[]; rooms: Room[] }>('/api/pms/setup').then((s) => {
      setTypes(s.roomTypes); setRooms(s.rooms)
      setBulk((b) => ({ ...b, types: s.roomTypes.map((t) => t.id) }))
    }).catch((e) => setError(e.message))
  }, [])
  useEffect(load, [load])

  const dates = Array.from({ length: DAYS }, (_, i) => addDays(from, i))

  async function saveCell(typeId: string, night: string, value: string) {
    const old = rates.get(`${typeId}|${night}`)?.price
    const price = value.trim() === '' ? null : Number(value)
    if (price === (old ?? null) || (price != null && !(price >= 0))) return
    try {
      await api('/api/pms/rates', { method: 'POST', body: JSON.stringify({ room_type_ids: [typeId], from: night, to: night, price }) })
      load()
    } catch (e) { setError((e as Error).message) }
  }

  async function saveMinStay(typeId: string, night: string, value: string) {
    const old = rates.get(`${typeId}|${night}`)?.min_stay ?? 1
    const min = value.trim() === '' ? 1 : Math.floor(Number(value))
    if (!(min >= 1) || min > 365) { setError('Minimum nights must be 1–365'); load(); return }
    if (min === old) return
    try {
      await api('/api/pms/rates', { method: 'POST', body: JSON.stringify({ room_type_ids: [typeId], from: night, to: night, min_stay: min }) })
      load()
    } catch (e) { setError((e as Error).message) }
  }

  async function applyBulk() {
    setError(null); setMsg(null)
    const body: Record<string, unknown> = { room_type_ids: bulk.types, from: bulk.from, to: bulk.to, weekdays: bulk.weekdays }
    if (bulk.price !== '') body.price = Number(bulk.price)
    if (bulk.min_stay !== '') body.min_stay = Number(bulk.min_stay)
    if (bulk.closed !== '') body.closed = bulk.closed === 'closed'
    if (Object.keys(body).length === 4) return setError('Enter a price, a minimum stay or open/closed')
    setBusy(true)
    try {
      const r = await api<{ updated: number }>('/api/pms/rates', { method: 'POST', body: JSON.stringify(body) })
      setMsg(`Updated ${r.updated} nights.`)
      load()
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  const cols = `120px repeat(${DAYS}, minmax(52px, 1fr))`

  return (
    <div className="w-full">
      <h1 className="esc-h1 mb-2 text-[20px] font-semibold leading-tight tracking-tight text-white">Rates</h1>
      <PmsTabs active="rates" />

      <section className="mb-4 rounded-lg border border-line bg-surface/40 p-3 text-[12px] text-navy/60">
        <p className="mb-2 font-semibold text-white">Set prices for a period</p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">Room types
            <div className="flex gap-2">
              {types.map((t) => (
                <label key={t.id} className="flex items-center gap-1 text-white">
                  <input type="checkbox" checked={bulk.types.includes(t.id)}
                    onChange={(e) => setBulk({ ...bulk, types: e.target.checked ? [...bulk.types, t.id] : bulk.types.filter((x) => x !== t.id) })} />{t.name}
                </label>
              ))}
            </div>
          </div>
          <label className="flex flex-col gap-1">From<input type="date" className={input} value={bulk.from} onChange={(e) => setBulk({ ...bulk, from: e.target.value })} /></label>
          <label className="flex flex-col gap-1">To (incl.)<input type="date" className={input} value={bulk.to} onChange={(e) => setBulk({ ...bulk, to: e.target.value })} /></label>
          <div className="flex flex-col gap-1">Only on (none = every day)
            <div className="flex gap-1">
              {WD.map((w, i) => (
                <button key={w} type="button" onClick={() => setBulk({ ...bulk, weekdays: bulk.weekdays.includes(i) ? bulk.weekdays.filter((x) => x !== i) : [...bulk.weekdays, i] })}
                  className={`rounded px-1.5 py-0.5 text-[11px] ${bulk.weekdays.includes(i) ? 'bg-clay text-white' : 'border border-line text-navy/70'}`}>{w}</button>
              ))}
            </div>
          </div>
          <label className="flex flex-col gap-1">Price / night (MXN, before tax)<input type="number" min={0} className={`${input} w-32`} value={bulk.price} onChange={(e) => setBulk({ ...bulk, price: e.target.value })} /></label>
          <label className="flex flex-col gap-1">Min. stay<input type="number" min={1} className={`${input} w-20`} value={bulk.min_stay} onChange={(e) => setBulk({ ...bulk, min_stay: e.target.value })} /></label>
          <label className="flex flex-col gap-1">Open / closed
            <select className={input} value={bulk.closed} onChange={(e) => setBulk({ ...bulk, closed: e.target.value })}>
              <option value="">No change</option><option value="open">Open</option><option value="closed">Closed</option>
            </select>
          </label>
          <button className={btn} disabled={busy || bulk.types.length === 0} onClick={applyBulk}>{busy ? 'Saving…' : 'Apply'}</button>
        </div>
        {msg && <p className="mt-2 text-emerald-300">{msg}</p>}
      </section>

      {error && <p className="mb-2 rounded-md bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{error}</p>}

      <div className="mb-2 flex items-center gap-2">
        <button className={btnGhost} onClick={() => setFrom(addDays(from, -DAYS))}>‹</button>
        <button className={btnGhost} onClick={() => setFrom(today)}>Today</button>
        <button className={btnGhost} onClick={() => setFrom(addDays(from, DAYS))}>›</button>
        <span className="text-[11px] text-navy/45">Click a price to change one night. Under it: rooms sold / rooms of that type · minimum nights for arrivals that day (click to change).</span>
      </div>

      <div className="overflow-x-auto rounded-lg border border-line">
        <div className="min-w-[1100px]">
          <div className="grid border-b border-line bg-surface/60" style={{ gridTemplateColumns: cols }}>
            <div className="px-2 py-1 text-[11px] text-navy/55">Room type</div>
            {dates.map((d) => (
              <div key={d} className={`border-l border-line/60 py-0.5 text-center text-[10px] leading-tight ${d === today ? 'bg-clay/20 text-white' : 'text-navy/60'}`}>
                <div>{weekday(d)}</div><div className="font-semibold">{fmtDate(d)}</div>
              </div>
            ))}
          </div>
          {types.map((t, ti) => {
            const units = rooms.filter((r) => r.room_type_id === t.id && r.active).length
            return (
              <div key={t.id} className="grid border-b border-line/60" style={{ gridTemplateColumns: cols }}>
                <div className="px-2 py-1 text-[12px] text-white">Type {t.name}<div className="text-[10px] text-navy/45">{units} rooms</div></div>
                {dates.map((d, di) => {
                  const r = rates.get(`${t.id}|${d}`)
                  const s = sold[`${t.id}|${d}`] ?? 0
                  return (
                    <div key={`${d}-${r?.price ?? ''}`} className={`border-l border-line/60 px-0.5 py-0.5 text-center ${r?.closed ? 'bg-red-500/10' : s >= units && units > 0 ? 'bg-amber-500/10' : ''}`}>
                      <input defaultValue={r?.price ?? ''} placeholder="—" inputMode="decimal" data-cell={`${ti}-${di}`}
                        onFocus={(e) => e.currentTarget.select()}
                        onBlur={(e) => saveCell(t.id, d, e.target.value)}
                        onKeyDown={(e) => {
                          // Spreadsheet keys: Tab / Shift+Tab → next / previous night (wraps to the next room type), Enter → same night, next room type.
                          let to: [number, number] | null = null
                          if (e.key === 'Tab') to = e.shiftKey ? (di > 0 ? [ti, di - 1] : [ti - 1, dates.length - 1]) : (di < dates.length - 1 ? [ti, di + 1] : [ti + 1, 0])
                          else if (e.key === 'Enter') to = e.shiftKey ? [ti - 1, di] : [ti + 1, di]
                          if (!to) return
                          const next = document.querySelector<HTMLInputElement>(`input[data-cell="${to[0]}-${to[1]}"]`)
                          e.preventDefault()
                          if (next) { next.focus(); next.select() } else (e.target as HTMLInputElement).blur()
                        }}
                        className="w-full rounded bg-transparent text-center text-[12px] text-white placeholder:text-red-300/60 focus:bg-paper focus:outline-none" />
                      <div className="flex items-center justify-center gap-0.5 text-[9px] leading-tight text-navy/45">
                        <span>{s}/{units}</span>
                        <span>·</span>
                        <input key={`min-${d}-${r?.min_stay ?? 1}`} defaultValue={r?.min_stay ?? 1} inputMode="numeric" tabIndex={-1} title="Minimum nights when arriving this day"
                          onBlur={(e) => saveMinStay(t.id, d, e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                          className={`w-5 rounded bg-transparent text-center focus:bg-paper focus:text-white focus:outline-none ${(r?.min_stay ?? 1) > 1 ? 'font-semibold text-amber-200' : ''}`} />
                        <span>n</span>
                        {r?.closed ? <span className="text-red-300">· closed</span> : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
      <p className="mt-2 text-[11px] text-navy/45">These are the Standard prices, before tax (IVA 16% + ISH 3% are added on the bill). Non-refundable, weekly and monthly are calculated from them with their discount (Rooms &amp; rate plans tab). A night without a price can&apos;t be booked.</p>
    </div>
  )
}
