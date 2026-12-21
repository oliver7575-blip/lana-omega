'use client'

import { useState } from 'react'
import { api, btn, btnGhost, fmtDate, input, nightsBetween } from './shared'

export const BLOCK_REASONS: Record<string, string> = { maintenance: 'Maintenance', owner: 'Owner use', private: 'Private event', other: 'Other' }
export interface BlockDraft { from: string; to: string; roomIds: string[] }

/** Take rooms out of sale for some dates. "To" is the first night that is for sale again (like a check-out). */
export default function BlockDialog({ draft, roomTypes, rooms, onClose, onDone }: {
  draft: BlockDraft
  roomTypes: { id: string; name: string }[]
  rooms: { id: string; name: string; room_type_id: string }[]
  onClose: () => void
  onDone: () => void
}) {
  const [from, setFrom] = useState(draft.from)
  const [to, setTo] = useState(draft.to)
  const [picked, setPicked] = useState<string[]>(draft.roomIds)
  const [reason, setReason] = useState('maintenance')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nights = to > from ? nightsBetween(from, to) : 0
  const toggle = (id: string, on: boolean) => setPicked((p) => (on ? [...new Set([...p, id])] : p.filter((x) => x !== id)))

  async function save() {
    setError(null)
    if (!picked.length) return setError('Pick at least one room')
    if (!(to > from)) return setError('The end date must be after the start date')
    setBusy(true)
    try {
      const r = await api<{ blocked: number; failed: string[] }>('/api/pms/blocks', {
        method: 'POST', body: JSON.stringify({ roomIds: picked, from, to, reason, note }),
      })
      if (r.failed.length) window.alert(`${r.blocked} room${r.blocked === 1 ? '' : 's'} blocked. Not blocked:\n\n${r.failed.join('\n')}`)
      onDone()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl border border-line bg-surface p-4 text-[13px]" onClick={(e) => e.stopPropagation()}>
        <h2 className="mb-1 text-[16px] font-semibold text-white">⛔ Block dates</h2>
        <p className="mb-3 text-[12px] text-navy/60">The rooms can&apos;t be booked on these nights — not here, not on the booking engine, and not on Booking.com, Airbnb or Expedia.</p>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">First blocked night<input type="date" className={input} value={from} onChange={(e) => { setFrom(e.target.value); if (e.target.value >= to) setTo(e.target.value) }} /></label>
          <label className="flex flex-col gap-1">For sale again on<input type="date" className={input} min={from} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <p className="mt-1 text-[11px] text-navy/55">{nights > 0 ? `${nights} night${nights === 1 ? '' : 's'}: ${fmtDate(from)} – ${fmtDate(to)}` : 'Choose the dates'}</p>

        <p className="mb-1 mt-3 text-navy/70">Rooms</p>
        <div className="space-y-2">
          {roomTypes.map((t) => {
            const list = rooms.filter((r) => r.room_type_id === t.id)
            if (!list.length) return null
            const all = list.every((r) => picked.includes(r.id))
            return (
              <div key={t.id} className="rounded-lg border border-line/70 p-2">
                <label className="flex items-center gap-2 font-semibold text-white">
                  <input type="checkbox" checked={all} onChange={(e) => list.forEach((r) => toggle(r.id, e.target.checked))} /> Type {t.name} <span className="font-normal text-navy/50">(all)</span>
                </label>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 pl-6">
                  {list.map((r) => (
                    <label key={r.id} className="flex items-center gap-1.5 text-navy/85">
                      <input type="checkbox" checked={picked.includes(r.id)} onChange={(e) => toggle(r.id, e.target.checked)} /> {r.name}
                    </label>
                  ))}
                </div>
              </div>
            )
          })}
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">Reason
            <select className={input} value={reason} onChange={(e) => setReason(e.target.value)}>
              {Object.entries(BLOCK_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">Note (optional)<input className={input} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="e.g. AC repair" /></label>
        </div>

        {error && <p className="mt-3 rounded bg-red-500/15 px-2 py-1.5 text-red-200">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button className={btnGhost} onClick={onClose}>Cancel</button>
          <button className={btn} disabled={busy} onClick={save}>{busy ? 'Blocking…' : `Block ${picked.length || ''} room${picked.length === 1 ? '' : 's'}`}</button>
        </div>
      </div>
    </div>
  )
}
