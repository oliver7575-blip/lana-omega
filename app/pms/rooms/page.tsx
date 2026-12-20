'use client'

import { useCallback, useEffect, useState } from 'react'
import { PmsTabs, api, input } from '@/components/pms/shared'

interface RoomType { id: string; name: string; description: string | null; max_adults: number; max_children: number; active: boolean }
interface Room { id: string; name: string; room_type_id: string; active: boolean }
interface Plan { id: string; name: string; kind: string; discount_pct: number; min_nights: number; free_cancel_days: number | null; deposit_nights: number; prepay_full: boolean; active: boolean }

export default function RoomsPage() {
  const [types, setTypes] = useState<RoomType[]>([])
  const [rooms, setRooms] = useState<Room[]>([])
  const [plans, setPlans] = useState<Plan[]>([])
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)

  const load = useCallback(() => {
    api<{ roomTypes: RoomType[]; rooms: Room[]; ratePlans: Plan[] }>('/api/pms/setup')
      .then((s) => { setTypes(s.roomTypes); setRooms(s.rooms); setPlans(s.ratePlans) })
      .catch((e) => setError(e.message))
  }, [])
  useEffect(load, [load])

  async function save(kind: string, id: string, fields: Record<string, unknown>) {
    setError(null); setSaved(null)
    try {
      await api('/api/pms/setup', { method: 'PATCH', body: JSON.stringify({ kind, id, ...fields }) })
      setSaved('Saved')
      setTimeout(() => setSaved(null), 1500)
      load()
    } catch (e) { setError((e as Error).message); load() }
  }

  /** Text/number field that saves when you leave it. */
  const cell = (kind: string, id: string, key: string, value: string | number | null, type = 'text', w = 'w-full') => (
    <input key={`${id}-${key}-${value}`} type={type} defaultValue={value ?? ''} className={`${input} ${w}`}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
      onBlur={(e) => {
        const v = e.target.value
        if (String(value ?? '') === v) return
        save(kind, id, { [key]: type === 'number' ? (v === '' ? null : Number(v)) : v })
      }} />
  )

  return (
    <div className="w-full max-w-4xl">
      <h1 className="esc-h1 mb-2 text-[20px] font-semibold leading-tight tracking-tight text-white">Rooms &amp; rate plans</h1>
      <PmsTabs active="rooms" />
      {error && <p className="mb-2 rounded-md bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{error}</p>}
      {saved && <p className="mb-2 text-[12px] text-emerald-300">{saved}</p>}

      <section className="mb-4 rounded-lg border border-line bg-surface/40 p-3">
        <p className="mb-2 text-[13px] font-semibold text-white">Room types</p>
        <table className="w-full text-[12px]">
          <thead className="text-left text-navy/55"><tr><th className="font-normal">Name</th><th className="font-normal">Max adults</th><th className="font-normal">Max children</th><th className="font-normal">Rooms</th></tr></thead>
          <tbody>
            {types.map((t) => (
              <tr key={t.id} className="border-t border-line/60">
                <td className="py-1 pr-2">{cell('room_type', t.id, 'name', t.name)}</td>
                <td className="pr-2">{cell('room_type', t.id, 'max_adults', t.max_adults, 'number', 'w-20')}</td>
                <td className="pr-2">{cell('room_type', t.id, 'max_children', t.max_children, 'number', 'w-20')}</td>
                <td className="text-navy/70">{rooms.filter((r) => r.room_type_id === t.id).map((r) => r.name).join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="mb-4 rounded-lg border border-line bg-surface/40 p-3">
        <p className="mb-2 text-[13px] font-semibold text-white">Rooms</p>
        <table className="w-full text-[12px]">
          <thead className="text-left text-navy/55"><tr><th className="font-normal">Name</th><th className="font-normal">Room type</th><th className="font-normal">In use</th></tr></thead>
          <tbody>
            {rooms.map((r) => (
              <tr key={r.id} className="border-t border-line/60">
                <td className="py-1 pr-2">{cell('room', r.id, 'name', r.name)}</td>
                <td className="pr-2">
                  <select className={input} value={r.room_type_id} onChange={(e) => save('room', r.id, { room_type_id: e.target.value })}>
                    {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </td>
                <td><input type="checkbox" checked={r.active} onChange={(e) => save('room', r.id, { active: e.target.checked })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="rounded-lg border border-line bg-surface/40 p-3">
        <p className="mb-2 text-[13px] font-semibold text-white">Rate plans</p>
        <table className="w-full text-[12px]">
          <thead className="text-left text-navy/55">
            <tr><th className="font-normal">Name</th><th className="font-normal">Discount %</th><th className="font-normal">Min nights</th><th className="font-normal">Free cancel (days before)</th><th className="font-normal">Deposit (nights)</th><th className="font-normal">Active</th></tr>
          </thead>
          <tbody>
            {plans.map((p) => (
              <tr key={p.id} className="border-t border-line/60">
                <td className="py-1 pr-2">{cell('rate_plan', p.id, 'name', p.name)}</td>
                <td className="pr-2">{p.kind === 'standard' ? <span className="text-navy/45">base price</span> : cell('rate_plan', p.id, 'discount_pct', p.discount_pct, 'number', 'w-20')}</td>
                <td className="pr-2">{p.kind === 'standard' || p.kind === 'non_refundable' ? <span className="text-navy/70">{p.min_nights}</span> : cell('rate_plan', p.id, 'min_nights', p.min_nights, 'number', 'w-20')}</td>
                <td className="pr-2">{p.prepay_full ? <span className="text-navy/45">no refund</span> : cell('rate_plan', p.id, 'free_cancel_days', p.free_cancel_days, 'number', 'w-20')}</td>
                <td className="pr-2">{p.prepay_full ? <span className="text-navy/45">paid in full</span> : cell('rate_plan', p.id, 'deposit_nights', p.deposit_nights, 'number', 'w-20')}</td>
                <td>{p.kind === 'standard' ? <span className="text-navy/45">always</span> : <input type="checkbox" checked={p.active} onChange={(e) => save('rate_plan', p.id, { active: e.target.checked })} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  )
}
