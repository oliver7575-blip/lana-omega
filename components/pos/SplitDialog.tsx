'use client'

import { useMemo, useState } from 'react'

interface TabItem { itemId: string; name: string; category: string; price: number; quantity: number }

const C = { card: 'rgba(255,255,255,0.045)', line: 'rgba(var(--pos-line-rgb),0.16)', olive: 'var(--pos-accent)', oliveHi: 'var(--pos-accent-hi)', cream: 'var(--pos-text)', mute: 'var(--pos-mute)', ink: 'var(--pos-on-accent)' }
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`

/**
 * Split a table's bill.
 *  - By items: pick what one person pays, then "Paid cash", "Paid card" or put it on a room's tab. Repeat.
 *  - Equally: shows what each of N people pays; "All paid" closes the table.
 */
export default function SplitDialog({ title, items, rooms, busy, onTake, onPhone, onPaidAll, onClose }: {
  title: string
  items: TabItem[]
  rooms: { slot: number; label: string; disabled?: boolean }[]
  busy: boolean
  onTake: (lines: { itemId: string; quantity: number }[], then: 'paid' | 'room', opts: { method?: string; toSlot?: number }) => Promise<boolean>
  /** Pay this part by phone (QR code). */
  onPhone?: (lines: { itemId: string; quantity: number }[]) => Promise<boolean>
  onPaidAll: (note: string) => Promise<boolean>
  onClose: () => void
}) {
  const [mode, setMode] = useState<'items' | 'equal'>('items')
  const [pick, setPick] = useState<Record<string, number>>({})
  const [people, setPeople] = useState(2)
  const [roomPicker, setRoomPicker] = useState(false)
  const [paidN, setPaidN] = useState(0)

  const total = items.reduce((s, i) => s + i.price * i.quantity, 0)
  const partTotal = items.reduce((s, i) => s + i.price * (pick[i.itemId] ?? 0), 0)
  const lines = Object.entries(pick).filter(([, q]) => q > 0).map(([itemId, quantity]) => ({ itemId, quantity }))
  // Equal split in whole pesos: everyone pays the same, the last one pays the remainder.
  const shares = useMemo(() => {
    const each = Math.floor((total / people) * 100) / 100
    return Array.from({ length: people }, (_, i) => (i < people - 1 ? each : Math.round((total - each * (people - 1)) * 100) / 100))
  }, [total, people])

  async function take(then: 'paid' | 'room', opts: { method?: string; toSlot?: number }) {
    if (await onTake(lines, then, opts)) { setPick({}); setRoomPicker(false) }
  }

  const btn = (solid?: boolean) => ({
    className: 'rounded-xl px-4 py-3 text-base font-bold disabled:opacity-30',
    style: solid ? { background: C.olive, color: C.ink } : { background: C.card, border: `1px solid ${C.line}`, color: C.cream },
  })

  return (
    <div className="fixed inset-0 z-[96] flex items-end justify-center bg-black/75 p-3 sm:items-center" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-3xl p-4" style={{ background: 'var(--pos-panel)', border: `1px solid ${C.line}`, color: C.cream }} onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-lg font-semibold">Split · {title} · {money(total)}</h3>
          <button onClick={onClose} className="rounded-full px-4 py-2 text-sm" style={{ background: C.card }}>Close</button>
        </div>
        <div className="mb-4 grid grid-cols-2 gap-2">
          {(['items', 'equal'] as const).map((m) => (
            <button key={m} onClick={() => setMode(m)} className="rounded-full py-2 text-sm font-semibold"
              style={mode === m ? { background: C.olive, color: C.ink } : { background: C.card, border: `1px solid ${C.line}` }}>
              {m === 'items' ? 'By items' : 'Equally'}
            </button>
          ))}
        </div>

        {items.length === 0 && <p style={{ color: C.mute }}>Everything is settled.</p>}

        {mode === 'items' && items.length > 0 && (
          <>
            <p className="mb-2 text-sm" style={{ color: C.mute }}>Tap + on what this person pays.</p>
            <ul className="space-y-2">
              {items.map((i) => {
                const q = pick[i.itemId] ?? 0
                return (
                  <li key={i.itemId} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 truncate">{i.name}<span className="ml-2 text-sm" style={{ color: C.mute }}>{i.quantity}× {money(i.price)}</span></span>
                    <span className="flex items-center gap-2">
                      <button className="h-10 w-10 rounded-full text-xl" style={{ background: C.card, border: `1px solid ${C.line}` }} onClick={() => setPick({ ...pick, [i.itemId]: Math.max(0, q - 1) })}>−</button>
                      <span className="w-10 text-center">{q}/{i.quantity}</span>
                      <button className="h-10 w-10 rounded-full text-xl" style={{ background: C.card, border: `1px solid ${C.line}` }} onClick={() => setPick({ ...pick, [i.itemId]: Math.min(i.quantity, q + 1) })}>+</button>
                    </span>
                  </li>
                )
              })}
            </ul>
            <div className="mt-3 flex items-center justify-between border-t pt-3 text-xl font-semibold" style={{ borderColor: C.line }}>
              <span>This part</span><span>{money(partTotal)}</span>
            </div>
            {!roomPicker ? (
              <div className="mt-3 grid grid-cols-3 gap-2">
                <button {...btn(true)} disabled={busy || !lines.length} onClick={() => take('paid', { method: 'cash' })}>Paid cash</button>
                <button {...btn(true)} disabled={busy || !lines.length} onClick={() => take('paid', { method: 'card' })}>Paid card</button>
                <button {...btn()} disabled={busy || !lines.length} onClick={() => setRoomPicker(true)}>To room →</button>
                {onPhone && (
                  <button {...btn()} className="col-span-3 rounded-xl px-4 py-3 text-base font-bold disabled:opacity-30" disabled={busy || !lines.length}
                    onClick={async () => { if (await onPhone(lines)) setPick({}) }}>Pay by phone (QR / link) · {money(partTotal)}</button>
                )}
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-2 gap-2">
                {rooms.map((r) => (
                  <button key={r.slot} className="rounded-xl p-3 text-left text-sm disabled:opacity-35" style={{ background: C.card, border: `1px solid ${C.line}` }}
                    disabled={busy || r.disabled} onClick={() => take('room', { toSlot: r.slot })}>{r.label}</button>
                ))}
                <button className="col-span-2 py-1 text-sm" style={{ color: C.mute }} onClick={() => setRoomPicker(false)}>Back</button>
              </div>
            )}
          </>
        )}

        {mode === 'equal' && items.length > 0 && (
          <>
            <div className="flex items-center justify-center gap-4">
              <button className="h-12 w-12 rounded-full text-2xl" style={{ background: C.card, border: `1px solid ${C.line}` }} onClick={() => { setPeople(Math.max(2, people - 1)); setPaidN(0) }}>−</button>
              <span className="text-2xl font-semibold">{people} people</span>
              <button className="h-12 w-12 rounded-full text-2xl" style={{ background: C.card, border: `1px solid ${C.line}` }} onClick={() => { setPeople(Math.min(20, people + 1)); setPaidN(0) }}>+</button>
            </div>
            <ul className="mt-4 space-y-2">
              {shares.map((s, i) => (
                <li key={i} className="flex items-center justify-between rounded-xl px-4 py-3" style={{ background: C.card, border: `1px solid ${i < paidN ? C.olive : C.line}` }}>
                  <span>Person {i + 1}</span>
                  <span className="flex items-center gap-3">
                    <b>{money(s)}</b>
                    {i < paidN ? <span style={{ color: C.oliveHi }}>✓ paid</span> : i === paidN ? (
                      <button className="rounded-lg px-3 py-1 text-sm font-bold" style={{ background: C.olive, color: C.ink }} onClick={() => setPaidN(paidN + 1)}>Paid</button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
            <button {...btn(true)} className="mt-4 w-full rounded-xl px-4 py-3 text-base font-bold disabled:opacity-30" disabled={busy || paidN < people}
              onClick={async () => { if (await onPaidAll(`Split equally · ${people} × ${money(shares[0])}`)) onClose() }}>
              {paidN < people ? `${people - paidN} still to pay` : 'Close the table'}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
