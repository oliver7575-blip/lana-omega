'use client'

import LiveRefresh from '@/components/LiveRefresh'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { PmsTabs, addDays, api, btn, btnGhost, fmtDate, hotelToday, input, weekday } from '@/components/pms/shared'

interface Rate { room_type_id: string; night: string; price: number | null; min_stay: number; max_stay: number | null; rooms_to_sell: number | null; closed: boolean; closed_to_arrival: boolean; closed_to_departure: boolean }
interface PlanRate { rate_plan_id: string; room_type_id: string; night: string; price: number | null; min_stay: number | null; max_stay: number | null; closed: boolean | null; closed_to_arrival: boolean | null; closed_to_departure: boolean | null }
interface Plan { id: string; name: string; kind: string; discount_pct: number; active: boolean }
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
  const [plans, setPlans] = useState<Plan[]>([])
  const [planRates, setPlanRates] = useState<Map<string, PlanRate>>(new Map())
  const [showPlans, setShowPlans] = useState(true)
  // Hold changes: save them in Omega but send them to Channex together, in one call, with "Send to Channex".
  const [hold, setHold] = useState(false)
  const [held, setHeld] = useState(0)
  const [sent, setSent] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [bulk, setBulk] = useState({ types: [] as string[], plan: '', from: today, to: addDays(today, 30), weekdays: [] as number[], price: '', min_stay: '', max_stay: '', rooms: '', closed: '', cta: '', ctd: '' })

  const load = useCallback(() => {
    api<{ rates: Rate[]; plan_rates: PlanRate[]; sold: Record<string, number>; held: number }>(`/api/pms/rates?from=${from}&days=${DAYS}`)
      .then((r) => {
        setHeld(r.held ?? 0)
        setRates(new Map(r.rates.map((x) => [`${x.room_type_id}|${x.night}`, x]))); setSold(r.sold)
        setPlanRates(new Map((r.plan_rates ?? []).map((x) => [`${x.rate_plan_id}|${x.room_type_id}|${x.night}`, x])))
      })
      .catch((e) => setError(e.message))
  }, [from])
  useEffect(() => {
    api<{ roomTypes: RoomType[]; rooms: Room[]; ratePlans: Plan[] }>('/api/pms/setup').then((s) => {
      setTypes(s.roomTypes); setRooms(s.rooms); setPlans((s.ratePlans ?? []).filter((p) => p.active))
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
      await api('/api/pms/rates', { method: 'POST', body: JSON.stringify({ room_type_ids: [typeId], from: night, to: night, price, hold }) })
      load()
    } catch (e) { setError((e as Error).message) }
  }

  /** A rate plan's own price for a night (empty = follow the room type price and the plan's discount). */
  async function savePlanCell(planId: string, typeId: string, night: string, value: string) {
    const old = planRates.get(`${planId}|${typeId}|${night}`)?.price ?? null
    const price = value.trim() === '' ? null : Number(value)
    if (price === (old == null ? null : Number(old)) || (price != null && !(price >= 0))) return
    try {
      await api('/api/pms/rates', { method: 'POST', body: JSON.stringify({ room_type_ids: [typeId], rate_plan_id: planId, from: night, to: night, price, hold }) })
      load()
    } catch (e) { setError((e as Error).message) }
  }

  async function saveMinStay(typeId: string, night: string, value: string) {
    const old = rates.get(`${typeId}|${night}`)?.min_stay ?? 1
    const min = value.trim() === '' ? 1 : Math.floor(Number(value))
    if (!(min >= 1) || min > 365) { setError('Minimum nights must be 1–365'); load(); return }
    if (min === old) return
    try {
      await api('/api/pms/rates', { method: 'POST', body: JSON.stringify({ room_type_ids: [typeId], from: night, to: night, min_stay: min, hold }) })
      load()
    } catch (e) { setError((e as Error).message) }
  }

  async function sendHeld() {
    setError(null); setSent(null); setBusy(true)
    try {
      const r = await api<{ sent: string[] }>('/api/pms/rates', { method: 'POST', body: JSON.stringify({ action: 'send' }) })
      setSent(r.sent.length ? r.sent.join(' · ') : 'Nothing was waiting.')
      load()
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  async function fullSync() {
    if (!confirm('Send ALL prices, restrictions and availability for the next 500 days to Channex now?\n\nUse it when the channels look out of step. Channex asks for a full sync at most about once a day; normal changes are sent automatically.')) return
    setError(null); setSent(null); setBusy(true)
    try {
      const r = await api<{ sent: string[] }>('/api/pms/rates', { method: 'POST', body: JSON.stringify({ action: 'full' }) })
      setSent(r.sent.join(' · '))
      load()
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  async function applyBulk() {
    setError(null); setMsg(null)
    const body: Record<string, unknown> = { room_type_ids: bulk.types, from: bulk.from, to: bulk.to, weekdays: bulk.weekdays }
    if (bulk.plan) body.rate_plan_id = bulk.plan
    if (hold) body.hold = true
    const base = Object.keys(body).length
    if (bulk.price !== '') body.price = Number(bulk.price)
    if (bulk.min_stay !== '') body.min_stay = Number(bulk.min_stay)
    if (bulk.max_stay !== '') body.max_stay = Number(bulk.max_stay) || null
    if (bulk.rooms !== '') body.rooms_to_sell = bulk.rooms.trim().toLowerCase() === 'all' ? null : Number(bulk.rooms)
    if (bulk.closed !== '') body.closed = bulk.closed === 'closed'
    if (bulk.cta !== '') body.closed_to_arrival = bulk.cta === 'yes'
    if (bulk.ctd !== '') body.closed_to_departure = bulk.ctd === 'yes'
    if (Object.keys(body).length === base) return setError('Enter a price, a stay rule or a closed setting')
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
      <LiveRefresh tables={['pms_rates', 'pms_plan_rates', 'pms_reservations', 'pms_blocks']} onChange={() => { const a = document.activeElement; if (a && ['INPUT', 'SELECT', 'TEXTAREA'].includes(a.tagName)) return; load() }} pollMs={60000} />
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
          <label className="flex flex-col gap-1">Rate plan
            <select className={input} value={bulk.plan} onChange={(e) => setBulk({ ...bulk, plan: e.target.value })}>
              <option value="">Room type (all plans)</option>
              {plans.map((p) => <option key={p.id} value={p.id}>Only {p.name}</option>)}
            </select>
          </label>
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
          <label className="flex flex-col gap-1">Price / night (before tax)<input type="number" min={0} className={`${input} w-32`} value={bulk.price} onChange={(e) => setBulk({ ...bulk, price: e.target.value })} /></label>
          <label className="flex flex-col gap-1">Min. stay<input type="number" min={1} className={`${input} w-20`} value={bulk.min_stay} onChange={(e) => setBulk({ ...bulk, min_stay: e.target.value })} /></label>
          <label className="flex flex-col gap-1">Max. stay<input type="number" min={0} placeholder="none" className={`${input} w-20`} value={bulk.max_stay} onChange={(e) => setBulk({ ...bulk, max_stay: e.target.value })} /></label>
          <label className="flex flex-col gap-1" title="How many rooms of the type the channels may sell (fewer than are free). Type all to sell every free room again.">Rooms to sell<input placeholder="all" className={`${input} w-20`} value={bulk.rooms} onChange={(e) => setBulk({ ...bulk, rooms: e.target.value })} /></label>
          <label className="flex flex-col gap-1">Closed to arrival
            <select className={input} value={bulk.cta} onChange={(e) => setBulk({ ...bulk, cta: e.target.value })}><option value="">No change</option><option value="yes">Yes</option><option value="no">No</option></select>
          </label>
          <label className="flex flex-col gap-1">Closed to departure
            <select className={input} value={bulk.ctd} onChange={(e) => setBulk({ ...bulk, ctd: e.target.value })}><option value="">No change</option><option value="yes">Yes</option><option value="no">No</option></select>
          </label>
          <label className="flex flex-col gap-1">Open / closed (stop sell)
            <select className={input} value={bulk.closed} onChange={(e) => setBulk({ ...bulk, closed: e.target.value })}>
              <option value="">No change</option><option value="open">Open</option><option value="closed">Closed</option>
            </select>
          </label>
          <button className={btn} disabled={busy || bulk.types.length === 0} onClick={applyBulk}>{busy ? 'Saving…' : 'Apply'}</button>
        </div>
        {msg && <p className="mt-2 text-emerald-300">{msg}</p>}
      </section>

      <section className={`mb-3 flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-[12px] ${hold ? 'border-amber-400/50 bg-amber-500/10' : 'border-line bg-surface/40'}`}>
        <label className="flex items-center gap-2 text-white">
          <input type="checkbox" checked={hold} onChange={(e) => setHold(e.target.checked)} />
          Hold changes (send them to Channex together)
        </label>
        {(hold || held > 0) && (
          <>
            <span className="text-navy/60">{held} change{held === 1 ? '' : 's'} waiting</span>
            <button className={btn} disabled={busy || held === 0} onClick={sendHeld}>{busy ? 'Sending…' : 'Send to Channex'}</button>
          </>
        )}
        <button className={`${btnGhost} ml-auto`} disabled={busy} onClick={fullSync} title="Every price, restriction and availability for the next 500 days">Full sync to Channex</button>
        {sent && <span className="basis-full break-all font-mono text-[11px] text-emerald-300">{sent}</span>}
      </section>

      {error && <p className="mb-2 rounded-md bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{error}</p>}

      <div className="mb-2 flex items-center gap-2">
        <button className={btnGhost} onClick={() => setFrom(addDays(from, -DAYS))}>‹</button>
        <button className={btnGhost} onClick={() => setFrom(today)}>Today</button>
        <button className={btnGhost} onClick={() => setFrom(addDays(from, DAYS))}>›</button>
        <label className="flex items-center gap-1 text-[11px] text-navy/60"><input type="checkbox" checked={showPlans} onChange={(e) => setShowPlans(e.target.checked)} /> Show rate plans</label>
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
          {types.map((t, typeIdx) => {
            const units = rooms.filter((r) => r.room_type_id === t.id && r.active).length
            const rowsPerType = 1 + (showPlans ? plans.length : 0)
            const ti = typeIdx * rowsPerType
            const lastRow = types.length * rowsPerType - 1
            const move = (e: React.KeyboardEvent<HTMLInputElement>, row: number, di: number) => {
              // Spreadsheet keys: Tab / Shift+Tab → next / previous night (wraps to the next row), Enter → same night, next row.
              let to: [number, number] | null = null
              if (e.key === 'Tab') to = e.shiftKey ? (di > 0 ? [row, di - 1] : [row - 1, dates.length - 1]) : (di < dates.length - 1 ? [row, di + 1] : [row + 1, 0])
              else if (e.key === 'Enter') to = e.shiftKey ? [row - 1, di] : [row + 1, di]
              if (!to) return
              e.preventDefault()
              const next = to[0] >= 0 && to[0] <= lastRow ? document.querySelector<HTMLInputElement>(`input[data-cell="${to[0]}-${to[1]}"]`) : null
              if (next) { next.focus(); next.select() } else (e.target as HTMLInputElement).blur()
            }
            return (
              <div key={t.id}>
              <div className="grid border-b border-line/60" style={{ gridTemplateColumns: cols }}>
                <div className="px-2 py-1 text-[12px] text-white">{t.name}<div className="text-[10px] text-navy/45">{units} rooms</div></div>
                {dates.map((d, di) => {
                  const r = rates.get(`${t.id}|${d}`)
                  const s = sold[`${t.id}|${d}`] ?? 0
                  return (
                    <div key={`${d}-${r?.price ?? ''}`} className={`border-l border-line/60 px-0.5 py-0.5 text-center ${r?.closed ? 'bg-red-500/10' : s >= units && units > 0 ? 'bg-amber-500/10' : ''}`}>
                      <input defaultValue={r?.price ?? ''} placeholder="—" inputMode="decimal" data-cell={`${ti}-${di}`}
                        onFocus={(e) => e.currentTarget.select()}
                        onBlur={(e) => saveCell(t.id, d, e.target.value)}
                        onKeyDown={(e) => move(e, ti, di)}
                        className="w-full rounded bg-transparent text-center text-[12px] text-white placeholder:text-red-300/60 focus:bg-paper focus:outline-none" />
                      <div className="flex items-center justify-center gap-0.5 text-[9px] leading-tight text-navy/45">
                        <span title={r?.rooms_to_sell != null ? `Selling ${r.rooms_to_sell} of ${units}` : undefined} className={r?.rooms_to_sell != null ? 'text-sky-200' : ''}>{s}/{r?.rooms_to_sell != null ? `${r.rooms_to_sell}*` : units}</span>
                        <span>·</span>
                        <input key={`min-${d}-${r?.min_stay ?? 1}`} defaultValue={r?.min_stay ?? 1} inputMode="numeric" tabIndex={-1} title="Minimum nights when arriving this day"
                          onBlur={(e) => saveMinStay(t.id, d, e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                          className={`w-5 rounded bg-transparent text-center focus:bg-paper focus:text-white focus:outline-none ${(r?.min_stay ?? 1) > 1 ? 'font-semibold text-amber-200' : ''}`} />
                        <span>n</span>
                        {r?.max_stay ? <span title="Maximum stay">· ≤{r.max_stay}</span> : null}
                        {r?.closed_to_arrival ? <span className="text-amber-200" title="Closed to arrival">· CTA</span> : null}
                        {r?.closed_to_departure ? <span className="text-amber-200" title="Closed to departure">· CTD</span> : null}
                        {r?.closed ? <span className="text-red-300">· closed</span> : null}
                      </div>
                    </div>
                  )
                })}
              </div>
              {showPlans && plans.map((p, pi) => (
                <div key={p.id} className="grid border-b border-line/40 bg-white/[0.02]" style={{ gridTemplateColumns: cols }}>
                  <div className="truncate py-0.5 pl-4 pr-1 text-[11px] text-navy/60" title={p.discount_pct > 0 ? `${p.name}: ${p.discount_pct}% off unless a price is set` : p.name}>{p.name}{p.discount_pct > 0 ? <span className="text-navy/40"> −{p.discount_pct}%</span> : null}</div>
                  {dates.map((d, di) => {
                    const r = rates.get(`${t.id}|${d}`)
                    const o = planRates.get(`${p.id}|${t.id}|${d}`)
                    const derived = r?.price != null ? Math.round(Number(r.price) * (1 - Number(p.discount_pct) / 100) * 100) / 100 : null
                    const flags = [o?.min_stay ? `min ${o.min_stay}` : '', o?.max_stay ? `≤${o.max_stay}` : '', o?.closed_to_arrival ? 'CTA' : '', o?.closed_to_departure ? 'CTD' : '', o?.closed ? 'closed' : ''].filter(Boolean)
                    return (
                      <div key={`${d}-${o?.price ?? ''}`} className={`border-l border-line/40 px-0.5 text-center ${o?.closed ? 'bg-red-500/10' : ''}`} title={flags.length ? flags.join(' · ') : undefined}>
                        <input defaultValue={o?.price ?? ''} placeholder={derived != null ? String(derived) : '—'} inputMode="decimal" data-cell={`${ti + 1 + pi}-${di}`}
                          onFocus={(e) => e.currentTarget.select()}
                          onBlur={(e) => savePlanCell(p.id, t.id, d, e.target.value)}
                          onKeyDown={(e) => move(e, ti + 1 + pi, di)}
                          className={`w-full rounded bg-transparent text-center text-[11px] focus:bg-paper focus:text-white focus:outline-none ${o?.price != null ? 'font-semibold text-sky-200' : 'text-navy/50 placeholder:text-navy/35'}`} />
                        {flags.length > 0 && <div className="truncate text-[8px] leading-tight text-amber-200/80">{flags.join(' ')}</div>}
                      </div>
                    )
                  })}
                </div>
              ))}
              </div>
            )
          })}
        </div>
      </div>
      <p className="mt-2 text-[11px] text-navy/45">The room type row is the Standard price, before tax (IVA 16% + ISH 3% are added on the bill). Under it, each rate plan: grey = calculated from the Standard price with the plan&apos;s discount; type a price to give that plan its own price for the night (blue), empty it to go back to the calculated one. Stay rules and closed settings for one plan: use &quot;Rate plan → Only …&quot; in the form above. A night without a price can&apos;t be booked.</p>
    </div>
  )
}
