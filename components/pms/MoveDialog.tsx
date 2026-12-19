'use client'

import { useEffect, useState } from 'react'
import { SOURCES, addDays, api, btn, btnGhost, fmtDate, input, money, nightsBetween } from './shared'

export interface MoveTarget {
  booking: {
    reservationId: string; code: string; guestName: string; status: string; source: string
    checkIn: string; checkOut: string; roomTypeId: string; roomId: string | null
  }
  roomTypeId: string
  roomId: string | null
  checkIn: string
}

interface Detail {
  reservation: { source: string; pms_rate_plans: { name: string; kind: string } | null }
  folio: { kind: string; amount: number; iva_amount: number; ish_amount: number; voided: boolean }[]
}
interface Quote {
  ivaPct: number; ishPct: number
  options: { roomTypeId: string; free: number; problems: string[]; plans: { kind: string; eligible: boolean; net: number }[] }[]
}

/**
 * Asks how to price a dragged booking: keep the current price, recalculate from the
 * new room type's rates, or enter a new price. Prices are before tax.
 */
export default function MoveDialog({ target, roomTypes, rooms, onClose, onDone }: {
  target: MoveTarget
  roomTypes: { id: string; name: string }[]
  rooms: { id: string; name: string }[]
  onClose: () => void
  onDone: () => void
}) {
  const b = target.booking
  const nights = nightsBetween(b.checkIn, b.checkOut)
  const checkOut = addDays(target.checkIn, nights)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [mode, setMode] = useState<'keep' | 'recalc' | 'custom'>('keep')
  const [custom, setCustom] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api<Detail>(`/api/pms/reservations/${b.reservationId}`).then(setDetail).catch((e) => setError(e.message))
    api<Quote>(`/api/pms/quote?check_in=${target.checkIn}&check_out=${checkOut}`).then(setQuote).catch((e) => setError(e.message))
  }, [b.reservationId, target.checkIn, checkOut])

  const typeName = (id: string) => roomTypes.find((t) => t.id === id)?.name ?? '?'
  const roomName = (id: string | null) => (id ? rooms.find((r) => r.id === id)?.name ?? '?' : 'unassigned')

  const walkIn = (detail?.reservation.source ?? b.source) === 'walk_in'
  const factor = walkIn ? 1 : 1 + ((quote?.ivaPct ?? 16) + (quote?.ishPct ?? 3)) / 100
  const gross = (net: number) => Math.round(net * factor * 100) / 100

  const roomLines = (detail?.folio ?? []).filter((l) => l.kind === 'room' && !l.voided)
  const currentNet = Math.round(roomLines.reduce((s, l) => s + Number(l.amount) - Number(l.iva_amount) - Number(l.ish_amount), 0) * 100) / 100
  const planKind = detail?.reservation.pms_rate_plans?.kind ?? 'standard'
  const opt = quote?.options.find((o) => o.roomTypeId === target.roomTypeId)
  const recalc = opt?.plans.find((p) => p.kind === planKind)
  const noPrice = opt?.problems.some((p) => p.startsWith('no price'))
  // The booking's own nights are still counted as taken in the quote when it stays in the same type.
  const recalcNet = recalc && !noPrice ? recalc.net : null

  async function confirm() {
    setError(null)
    if (mode === 'custom' && !(Number(custom) >= 0 && custom !== '')) return setError('Enter the new price')
    setBusy(true)
    try {
      await api(`/api/pms/reservations/${b.reservationId}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: 'move', room_type_id: target.roomTypeId, room_id: target.roomId, check_in: target.checkIn, mode, net: mode === 'custom' ? Number(custom) : undefined }),
      })
      onDone()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  const radio = (value: typeof mode, label: string, extra: React.ReactNode) => (
    <label className={`flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 ${mode === value ? 'border-clay bg-clay/10' : 'border-line'}`}>
      <input type="radio" className="mt-1" checked={mode === value} onChange={() => setMode(value)} />
      <span className="flex-1"><span className="text-white">{label}</span><span className="block text-[12px] text-navy/60">{extra}</span></span>
    </label>
  )

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="w-full max-w-md rounded-xl border border-line bg-surface p-4 text-[13px]" onClick={(e) => e.stopPropagation()}>
        <p className="text-[15px] font-semibold text-white">Move {b.guestName} <span className="font-mono text-[12px] text-navy/50">{b.code}</span></p>
        <div className="mt-2 space-y-0.5 text-[12px] text-navy/70">
          <p>From: Type {typeName(b.roomTypeId)} · {roomName(b.roomId)} · {fmtDate(b.checkIn)} → {fmtDate(b.checkOut)}</p>
          <p className="text-white">To: Type {typeName(target.roomTypeId)} · {roomName(target.roomId)} · {fmtDate(target.checkIn)} → {fmtDate(checkOut)} ({nights} night{nights === 1 ? '' : 's'})</p>
          {b.status === 'checked_in' && target.checkIn === b.checkIn && <p className="text-amber-200/80">Guest is checked in: only the room changes, not the dates.</p>}
          {['booking_com', 'airbnb', 'expedia'].includes(b.source) && (
            <p className="text-amber-200/80">{SOURCES[b.source]} booking: change it on {SOURCES[b.source]} too if the dates or room type change.</p>
          )}
        </div>

        <p className="mb-1 mt-3 text-[12px] text-navy/60">Rate — prices before tax{walkIn ? ' (walk-in: no taxes)' : ', guest pays incl. IVA + ISH'}</p>
        {!detail || !quote ? <p className="text-navy/55">Loading prices…</p> : (
          <div className="space-y-2">
            {radio('keep', 'Keep the same price', `${money(currentNet)} → total ${money(gross(currentNet))}`)}
            {radio('recalc', `Recalculate (${detail.reservation.pms_rate_plans?.name ?? 'rate'} for Type ${typeName(target.roomTypeId)})`,
              recalcNet != null ? `${money(recalcNet)} → total ${money(gross(recalcNet))}` : 'No price set for some of these nights')}
            {radio('custom', 'Enter a new price', (
              <span className="mt-1 flex items-center gap-2">
                <input type="number" min={0} step="0.01" className={`${input} w-32`} placeholder="Before tax" value={custom}
                  onFocus={() => setMode('custom')} onChange={(e) => setCustom(e.target.value)} />
                {custom !== '' && Number(custom) >= 0 && <span>→ total {money(gross(Number(custom)))}</span>}
              </span>
            ))}
          </div>
        )}

        {error && <p className="mt-3 rounded-md bg-red-500/10 px-2 py-1 text-[12px] text-red-300">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button className={btnGhost} onClick={onClose}>Cancel</button>
          <button className={btn} disabled={busy || !detail || !quote || (mode === 'recalc' && recalcNet == null)} onClick={confirm}>{busy ? 'Moving…' : 'Move booking'}</button>
        </div>
      </div>
    </div>
  )
}
