'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import ReceiptPrompt from '@/components/pos/ReceiptPrompt'

interface Line { itemId?: string; name: string; price: number; quantity: number }
interface Refund { at: string; by: string | null; amount: number; lines: number[]; method: string; stripe_refund?: string }
interface TabBill {
  id: string; folio?: string | null; slot: number; items: Line[]; status: 'paid' | 'reopened'; note: string | null
  opened_at: string; closed_at: string; reopened_at: string | null; closed_by: string | null
  paid_method: string | null; paid_amount: number | string | null; pay_intent: string | null
  refunded_amount: number | string; refunded_lines: number[]; refunds: Refund[]; credit_held?: number; credit?: number | string | null; credit_method?: string | null
}
interface RoomCharge {
  id: string; guest_name: string | null; room: string | null; items: Line[]; total: number | string
  status: 'posted' | 'test' | 'voided'; staff_email: string | null; created_at: string; voided_lines: number[] | null
}
type Bill = { kind: 'table'; at: string; b: TabBill } | { kind: 'room'; at: string; b: RoomCharge }

const C = { card: 'rgba(255,255,255,0.045)', line: 'rgba(var(--pos-line-rgb),0.16)', olive: 'var(--pos-accent)', oliveHi: 'var(--pos-accent-hi)', cream: 'var(--pos-text)', mute: 'var(--pos-mute)', ink: 'var(--pos-on-accent)' }
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const time = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' })
const mxDay = (offset = 0) => new Date(Date.now() + offset * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })
const METHOD: Record<string, string> = { cash: 'Cash', card: 'Card (terminal)', transfer: 'Transfer', stripe: 'Phone · Stripe' }

/** Closed bills of the bar: see what was paid and how, refund (whole bill or a line) and reopen a bill onto its table. */
export default function ClosedBillsPage() {
  const [from, setFrom] = useState(mxDay())
  const [to, setTo] = useState(mxDay())
  const [show, setShow] = useState<'all' | 'tables' | 'rooms'>('all')
  const [tabs, setTabs] = useState<TabBill[]>([])
  const [charges, setCharges] = useState<RoomCharge[]>([])
  const [tables, setTables] = useState<{ slot: number; name: string }[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<{ tabId: string; label: string; amount: number } | null>(null)

  const load = useCallback(async () => {
    setError(null)
    const res = await fetch(`/api/pos/closed?from=${from}&to=${to}`)
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setError(j.error ?? 'Could not load'); return }
    setTabs(j.tabs ?? []); setCharges(j.charges ?? [])
  }, [from, to])
  useEffect(() => { load() }, [load])
  useEffect(() => { fetch('/api/pos/tables').then((r) => r.json()).then((j) => setTables(j.tables ?? [])).catch(() => {}) }, [])
  const tableName = (slot: number) => tables.find((t) => t.slot === slot)?.name ?? `Table ${slot}`
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(null), 4000) }

  const bills: Bill[] = useMemo(() => {
    const list: Bill[] = [
      ...(show !== 'rooms' ? tabs.map((b) => ({ kind: 'table' as const, at: b.closed_at, b })) : []),
      ...(show !== 'tables' ? charges.map((b) => ({ kind: 'room' as const, at: b.created_at, b })) : []),
    ]
    return list.sort((a, b) => b.at.localeCompare(a.at))
  }, [tabs, charges, show])

  // Totals for the period: what came in at the bar, by method, and what went back.
  const totals = useMemo(() => {
    const by: Record<string, number> = {}
    let received = 0, refunded = 0, rooms = 0
    for (const t of tabs) {
      // A reopened bill was undone (its items went back on the table and were paid again on a new bill): not a sale.
      if (t.status !== 'paid') continue
      const paid = Number(t.paid_amount ?? 0)
      received += paid; refunded += Number(t.refunded_amount ?? 0)
      const m = t.paid_method ?? 'cash'
      // Part of a bill may have been paid earlier (a reopened phone/card payment carried over): count it under that method.
      const cr = Math.min(paid, Math.max(0, Number(t.credit ?? 0)))
      if (cr > 0) { const cm = t.credit_method ?? 'stripe'; by[cm] = (by[cm] ?? 0) + cr }
      by[m] = (by[m] ?? 0) + paid - cr - Number(t.refunded_amount ?? 0)
    }
    for (const c of charges) {
      if (c.status === 'test') continue
      const gone = new Set(c.voided_lines ?? [])
      rooms += c.status === 'voided' ? 0 : c.items.reduce((s, l, i) => s + (gone.has(i) ? 0 : l.price * l.quantity), 0)
    }
    return { received, refunded, net: received - refunded, by, rooms }
  }, [tabs, charges])

  async function post(url: string, body: unknown) {
    setBusy(true); setError(null)
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) { setError(j.error ?? 'Something went wrong'); return null }
      return j
    } finally { setBusy(false); load() }
  }

  async function refundTab(t: TabBill, line?: number) {
    const left = Number(t.paid_amount ?? 0) - Number(t.refunded_amount ?? 0)
    const what = line === undefined ? `the whole bill (${money(left)})` : `${t.items[line].quantity} × ${t.items[line].name} (${money(t.items[line].price * t.items[line].quantity)})`
    const how = t.paid_method === 'stripe' ? "The money goes back to the guest's card." : `Hand the money back yourself — this was paid ${METHOD[t.paid_method ?? 'cash']?.toLowerCase() ?? 'at the bar'}. It is recorded here.`
    if (!confirm(`Refund ${what}?\n\n${how}`)) return
    const j = await post(`/api/pos/closed/${t.id}`, { action: 'refund', ...(line === undefined ? {} : { line }) })
    if (j) flash(`Refunded ${money(j.amount)}`)
  }

  async function reopenTab(t: TabBill) {
    const left = Number(t.paid_amount ?? 0) - Number(t.refunded_amount ?? 0)
    const how = (t.paid_method ?? 'cash') === 'cash'
      ? `The cash payment of ${money(left)} is refunded automatically — hand the money back. The table owes the full amount again.`
      : `The ${METHOD[t.paid_method ?? '']?.toLowerCase() ?? ''} payment of ${money(left)} is NOT refunded: it stays on the table as "paid earlier", so the guest only pays what is added. You can still refund it here afterwards.`
    if (!confirm(`Reopen this bill on ${tableName(t.slot)}?\n\nThe items go back on the table. ${how}`)) return
    const j = await post(`/api/pos/closed/${t.id}`, { action: 'reopen' })
    if (j) flash(`${tableName(j.slot)} is open again${j.refunded ? ` · ${money(j.refunded)} cash refunded` : ''}${j.credit ? ` · ${money(j.credit)} kept as paid earlier` : ''}`)
  }

  async function refundReopened(t: TabBill) {
    const amt = Number(t.credit_held ?? 0)
    if (!confirm(`Refund ${money(amt)}${t.paid_method === 'stripe' ? " to the guest's card" : ' (hand it back yourself)'}?\n\nThe table stays open and owes the full amount again.`)) return
    const j = await post(`/api/pos/closed/${t.id}`, { action: 'refund' })
    if (j) flash(`Refunded ${money(j.amount)}`)
  }

  async function refundRoom(c: RoomCharge, line?: number) {
    if (!confirm(`Refund ${line === undefined ? 'this whole charge' : `${c.items[line].quantity} × ${c.items[line].name}`}? It is removed from the guest's room bill.`)) return
    setBusy(true); setError(null)
    const res = await fetch(`/api/pos/charge/${c.id}/void`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(line === undefined ? {} : { line }) })
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'Could not refund')
    else flash('Removed from the room bill')
    setBusy(false); load()
  }

  const preset = (a: number, b: number) => { setFrom(mxDay(a)); setTo(mxDay(b)) }
  const chip = (on: boolean) => ({ background: on ? C.olive : C.card, color: on ? C.ink : C.cream, border: `1px solid ${on ? C.olive : C.line}` })
  const btn = 'rounded-lg px-3 py-1.5 text-sm font-semibold disabled:opacity-40'

  return (
    <main>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.35em]" style={{ color: C.oliveHi }}>Bar</p>
          <h1 className="font-display text-4xl italic" style={{ color: C.cream }}>Closed bills</h1>
        </div>
        <Link href="/pos" className="rounded-full px-4 py-2 text-sm font-semibold no-underline" style={{ background: C.card, border: `1px solid ${C.line}`, color: C.cream }}>← Back to the bar</Link>
      </header>

      <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
        {[['Today', 0, 0], ['Yesterday', -1, -1], ['7 days', -6, 0], ['30 days', -29, 0]].map(([l, a, b]) => (
          <button key={l as string} className="rounded-full px-3 py-1.5 font-semibold" style={chip(from === mxDay(a as number) && to === mxDay(b as number))} onClick={() => preset(a as number, b as number)}>{l}</button>
        ))}
        <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className="rounded-lg bg-transparent px-2 py-1" style={{ border: `1px solid ${C.line}`, colorScheme: 'dark' }} />
        <span style={{ color: C.mute }}>to</span>
        <input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} className="rounded-lg bg-transparent px-2 py-1" style={{ border: `1px solid ${C.line}`, colorScheme: 'dark' }} />
        <span className="mx-2 h-5 w-px" style={{ background: C.line }} />
        {(['all', 'tables', 'rooms'] as const).map((s) => (
          <button key={s} className="rounded-full px-3 py-1.5 font-semibold capitalize" style={chip(show === s)} onClick={() => setShow(s)}>{s === 'rooms' ? 'Room charges' : s}</button>
        ))}
      </div>

      <section className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
        {[['Paid at the bar', totals.received], ['Refunded', totals.refunded], ['Net at the bar', totals.net], ['Charged to rooms', totals.rooms]].map(([l, v]) => (
          <div key={l as string} className="rounded-2xl p-3" style={{ background: C.card, border: `1px solid ${C.line}` }}>
            <p className="text-xs" style={{ color: C.mute }}>{l}</p>
            <p className="text-2xl font-semibold">{money(v as number)}</p>
          </div>
        ))}
      </section>
      {Object.keys(totals.by).length > 0 && (
        <p className="mt-2 text-sm" style={{ color: C.mute }}>
          Net by method: {Object.entries(totals.by).map(([m, v]) => `${METHOD[m] ?? m} ${money(v)}`).join(' · ')}
        </p>
      )}

      {toast && <p className="mt-3 rounded-xl px-4 py-3" style={{ background: 'rgba(var(--pos-accent-rgb),.2)', border: `1px solid ${C.olive}` }}>✓ {toast}</p>}
      {error && <p className="mt-3 rounded-xl px-4 py-3 text-red-200" style={{ background: 'rgba(200,60,60,.15)' }}>{error}</p>}

      {receipt && <ReceiptPrompt tabId={receipt.tabId} label={receipt.label} amount={receipt.amount} onClose={() => setReceipt(null)} />}
      <ul className="mt-4 space-y-2">
        {bills.length === 0 && <li style={{ color: C.mute }}>No closed bills in this period.</li>}
        {bills.map((x) => {
          if (x.kind === 'table') {
            const t = x.b
            const gone = new Set(t.refunded_lines ?? [])
            const paid = Number(t.paid_amount ?? 0), refunded = Number(t.refunded_amount ?? 0)
            const isOpen = open === t.id
            const live = t.status === 'paid'
            const allBack = refunded >= paid - 0.005
            return (
              <li key={t.id} className="rounded-2xl" style={{ background: C.card, border: `1px solid ${C.line}` }}>
                <button className="flex w-full flex-wrap items-center justify-between gap-2 p-3 text-left" onClick={() => setOpen(isOpen ? null : t.id)}>
                  <span>
                    <b className="text-base">{tableName(t.slot)}</b>
                    {t.folio && <span className="ml-2 font-mono text-xs" style={{ color: C.mute }}>{t.folio}</span>}
                    <span className="ml-2 text-sm" style={{ color: C.mute }}>{time(t.closed_at)} · {t.items.reduce((s, i) => s + i.quantity, 0)} items</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="rounded-full px-2 py-0.5 text-xs font-semibold" style={{ background: 'rgba(255,255,255,.08)' }}>{METHOD[t.paid_method ?? 'cash'] ?? t.paid_method}</span>
                    {t.status === 'reopened' && <span className="rounded-full px-2 py-0.5 text-xs font-semibold text-amber-200" style={{ background: 'rgba(230,190,70,.16)' }}>Reopened</span>}
                    {t.status === 'reopened' && refunded > 0 && <span className="rounded-full px-2 py-0.5 text-xs font-semibold text-amber-200" style={{ background: 'rgba(230,190,70,.16)' }}>{(t.paid_method ?? 'cash') === 'cash' ? 'Cash refunded' : 'Refunded'} {money(refunded)}</span>}
                    {t.status === 'reopened' && Number(t.credit_held ?? 0) > 0 && <span className="rounded-full px-2 py-0.5 text-xs font-semibold" style={{ background: 'rgba(var(--pos-accent-rgb),.25)' }}>Kept on table</span>}
                    {live && refunded > 0 && <span className="rounded-full px-2 py-0.5 text-xs font-semibold text-amber-200" style={{ background: 'rgba(230,190,70,.16)' }}>{allBack ? 'Refunded' : `Refunded ${money(refunded)}`}</span>}
                    <b className={allBack || t.status === 'reopened' ? 'line-through opacity-60' : ''}>{money(paid)}</b>
                    <span style={{ color: C.mute }}>{isOpen ? '▴' : '▾'}</span>
                  </span>
                </button>
                {isOpen && (
                  <div className="border-t px-3 pb-3 pt-2" style={{ borderColor: C.line }}>
                    <ul className="space-y-1">
                      {t.items.map((l, i) => (
                        <li key={i} className="flex items-center justify-between gap-2 text-sm">
                          <span className={gone.has(i) ? 'line-through opacity-50' : ''}>{l.quantity} × {l.name} · {money(l.price * l.quantity)}</span>
                          {live && !gone.has(i) && t.items.length > 1 && <button disabled={busy} onClick={() => refundTab(t, i)} className={btn} style={{ background: 'rgba(255,255,255,.08)' }}>Refund</button>}
                          {gone.has(i) && <span className="text-xs" style={{ color: C.mute }}>refunded</span>}
                        </li>
                      ))}
                    </ul>
                    {(t.refunds ?? []).length > 0 && (
                      <ul className="mt-2 space-y-0.5 text-xs" style={{ color: C.mute }}>
                        {t.refunds.map((r, i) => <li key={i}>↩ {money(r.amount)} · {time(r.at)}{r.by ? ` · ${r.by}` : ''}{r.stripe_refund ? ' · to the card' : ' · handed back'}</li>)}
                      </ul>
                    )}
                    <p className="mt-2 text-xs" style={{ color: C.mute }}>
                      Opened {time(t.opened_at)} · closed {time(t.closed_at)}{t.closed_by ? ` by ${t.closed_by}` : ''}
                      {t.reopened_at ? ` · reopened ${time(t.reopened_at)}` : ''}{t.note ? ` · ${t.note.replace(/\s*\(Stripe pi_[^)]*\)/, ' (Stripe)')}` : ''}
                    </p>
                    {t.status === 'reopened' && (t.paid_method ?? 'cash') !== 'cash' && Number(t.credit_held ?? 0) > 0 && (
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <span className="text-xs" style={{ color: C.mute }}>{money(Number(t.credit_held))} of this payment is still on {tableName(t.slot)} as paid earlier.</span>
                        <button disabled={busy} onClick={() => refundReopened(t)} className={btn} style={{ background: '#e8b04a', color: C.ink }}>Refund {money(Number(t.credit_held))}</button>
                      </div>
                    )}
                    {live && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {!allBack && <button disabled={busy} onClick={() => refundTab(t)} className={btn} style={{ background: C.olive, color: C.ink }}>Refund all</button>}
                        {!allBack && <button disabled={busy} onClick={() => reopenTab(t)} className={btn} style={{ background: 'rgba(255,255,255,.08)' }}>Reopen on {tableName(t.slot)}</button>}
                        <button disabled={busy} onClick={() => setReceipt({ tabId: t.id, label: tableName(t.slot), amount: paid })} className={btn} style={{ background: 'rgba(255,255,255,.08)' }}>Email receipt</button>
                      </div>
                    )}
                  </div>
                )}
              </li>
            )
          }
          const c = x.b
          const gone = new Set(c.voided_lines ?? [])
          const left = c.items.reduce((s, l, i) => s + (gone.has(i) ? 0 : l.price * l.quantity), 0)
          const live = c.status === 'posted' || c.status === 'test'
          const isOpen = open === c.id
          return (
            <li key={c.id} className="rounded-2xl" style={{ background: C.card, border: `1px solid ${C.line}` }}>
              <button className="flex w-full flex-wrap items-center justify-between gap-2 p-3 text-left" onClick={() => setOpen(isOpen ? null : c.id)}>
                <span>
                  <b className="text-base">Room {c.room ?? '—'}</b>
                  <span className="ml-2 text-sm" style={{ color: C.mute }}>{c.guest_name ?? ''} · {time(c.created_at)}</span>
                </span>
                <span className="flex items-center gap-2">
                  <span className="rounded-full px-2 py-0.5 text-xs font-semibold" style={{ background: 'rgba(255,255,255,.08)' }}>{c.status === 'test' ? 'Room bill · test' : 'Room bill'}</span>
                  {c.status === 'voided' && <span className="rounded-full px-2 py-0.5 text-xs font-semibold text-amber-200" style={{ background: 'rgba(230,190,70,.16)' }}>Refunded</span>}
                  <b className={c.status === 'voided' ? 'line-through opacity-60' : ''}>{money(c.status === 'voided' ? Number(c.total) : left)}</b>
                  <span style={{ color: C.mute }}>{isOpen ? '▴' : '▾'}</span>
                </span>
              </button>
              {isOpen && (
                <div className="border-t px-3 pb-3 pt-2" style={{ borderColor: C.line }}>
                  <ul className="space-y-1">
                    {c.items.map((l, i) => (
                      <li key={i} className="flex items-center justify-between gap-2 text-sm">
                        <span className={gone.has(i) || c.status === 'voided' ? 'line-through opacity-50' : ''}>{l.quantity} × {l.name} · {money(l.price * l.quantity)}</span>
                        {live && !gone.has(i) && c.items.length > 1 && <button disabled={busy} onClick={() => refundRoom(c, i)} className={btn} style={{ background: 'rgba(255,255,255,.08)' }}>Refund</button>}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 text-xs" style={{ color: C.mute }}>Charged to the room bill{c.staff_email ? ` by ${c.staff_email}` : ''}. A refund removes it from the guest's bill.</p>
                  {live && <button disabled={busy} onClick={() => refundRoom(c)} className={`${btn} mt-3`} style={{ background: C.olive, color: C.ink }}>Refund all</button>}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </main>
  )
}
