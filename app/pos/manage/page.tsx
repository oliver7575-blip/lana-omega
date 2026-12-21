'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import StockTab from '@/components/pos/StockTab'

interface Item { id: string; name: string; category: string; price: number | string; active: boolean }
interface Charge {
  id: string; reservation_id: string; guest_name: string | null; room: string | null
  items: { name: string; quantity: number; price: number }[]; total: number | string; tax_rate?: number | null; tax_amount?: number | string | null; net_amount?: number | string | null
  status: 'test' | 'posted' | 'failed' | 'voided'; staff_email: string | null; error: string | null; created_at: string; voided_lines: number[]
}

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const input = 'rounded-lg border border-white/25 bg-transparent px-3 py-2 text-base'
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' })

export default function PosManagePage() {
  const [tab, setTab] = useState<'menu' | 'stock' | 'tables' | 'charges' | 'mode'>('menu')
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab')
    if (t === 'menu' || t === 'stock' || t === 'tables' || t === 'charges' || t === 'mode') setTab(t)
  }, [])
  return (
    <main>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1>Bar · Manage</h1>
        <Link href="/pos" className="text-sm text-white/70 underline">← Back to the order screen</Link>
      </div>
      <div className="mt-3 flex gap-2">
        {(['menu', 'stock', 'tables', 'charges', 'mode'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`rounded-full px-4 py-2 text-sm font-semibold capitalize ${tab === t ? 'bg-[color:var(--pos-accent)] text-[color:var(--pos-on-accent)]' : 'bg-white/10'}`}>{t}</button>
        ))}
      </div>
      <div className="mt-4">
        {tab === 'menu' && <MenuTab />}
        {tab === 'stock' && <StockTab />}
        {tab === 'tables' && <TablesTab />}
        {tab === 'charges' && <ChargesTab />}
        {tab === 'mode' && <ModeTab />}
      </div>
    </main>
  )
}

function MenuTab() {
  const [items, setItems] = useState<Item[]>([])
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState({ name: '', category: 'Drinks', price: '' })

  const load = useCallback(async () => {
    const res = await fetch('/api/pos/menu')
    const j = await res.json()
    if (!res.ok) setError(j.error ?? 'Could not load')
    else setItems(j.items)
  }, [])
  useEffect(() => { load() }, [load])

  async function call(method: string, body?: unknown, qs = '') {
    setError(null)
    const res = await fetch(`/api/pos/menu${qs}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'Could not save')
    await load()
  }

  const categories = [...new Set(items.map((i) => i.category))]
  return (
    <div>
      {error && <p className="mb-2 text-red-300">{error}</p>}
      <form className="flex flex-wrap gap-2" onSubmit={async (e) => {
        e.preventDefault()
        if (!draft.name.trim()) return
        await call('POST', { name: draft.name, category: draft.category || 'Drinks', price: Number(draft.price) || 0 })
        setDraft({ ...draft, name: '', price: '' })
      }}>
        <input className={`${input} min-w-[180px] flex-1`} placeholder="Item name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        <input className={`${input} w-36`} placeholder="Category" list="pos-cats" value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })} />
        <datalist id="pos-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist>
        <input className={`${input} w-28`} placeholder="Price" inputMode="decimal" value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value })} />
        <button className="rounded-lg bg-[color:var(--pos-accent)] px-4 py-2 text-sm font-bold text-black">Add</button>
      </form>

      {categories.map((c) => (
        <section key={c} className="mt-5">
          <h3 className="text-sm uppercase tracking-wide text-white/60">{c}</h3>
          <ul className="mt-2 space-y-2">
            {items.filter((i) => i.category === c).map((i) => (
              <ItemRow key={i.id} item={i} onSave={(patch) => call('PATCH', { id: i.id, ...patch })} onDelete={() => { if (confirm(`Delete ${i.name}?`)) call('DELETE', undefined, `?id=${i.id}`) }} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function ItemRow({ item, onSave, onDelete }: { item: Item; onSave: (p: Partial<Item>) => void; onDelete: () => void }) {
  const [name, setName] = useState(item.name)
  const [category, setCategory] = useState(item.category)
  const [price, setPrice] = useState(String(item.price))
  const dirty = name !== item.name || category !== item.category || Number(price) !== Number(item.price)
  return (
    <li className={`flex flex-wrap items-center gap-2 ${item.active ? '' : 'opacity-50'}`}>
      <input className={`${input} min-w-[160px] flex-1`} value={name} onChange={(e) => setName(e.target.value)} />
      <input className={`${input} w-32`} value={category} onChange={(e) => setCategory(e.target.value)} />
      <input className={`${input} w-24`} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
      {dirty && <button onClick={() => onSave({ name, category, price: Number(price) || 0 })} className="rounded-lg bg-white px-3 py-2 text-sm font-semibold text-black">Save</button>}
      <button onClick={() => onSave({ active: !item.active })} className="rounded-lg bg-white/10 px-3 py-2 text-sm">{item.active ? 'Hide' : 'Show'}</button>
      <button onClick={onDelete} className="rounded-lg px-2 py-2 text-sm text-red-300">Delete</button>
    </li>
  )
}

function ChargesTab() {
  const [charges, setCharges] = useState<Charge[]>([])
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    const res = await fetch('/api/pos/charge')
    const j = await res.json()
    if (!res.ok) setError(j.error ?? 'Could not load')
    else setCharges(j.charges)
  }, [])
  useEffect(() => { load() }, [load])

  async function refund(id: string, line?: number, label?: string) {
    if (!confirm(`Refund ${label ?? 'this whole charge'}? It is removed from the guest's room bill.`)) return
    setError(null)
    const res = await fetch(`/api/pos/charge/${id}/void`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(line === undefined ? {} : { line }) })
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'Could not refund')
    load()
  }

  const badge: Record<Charge['status'], string> = {
    test: 'bg-amber-300/20 text-amber-200', posted: 'bg-emerald-300/20 text-[color:var(--pos-accent-hi)]', failed: 'bg-red-300/20 text-red-200', voided: 'bg-white/10 text-white/60',
  }
  return (
    <div>
      {error && <p className="mb-2 text-red-300">{error}</p>}
      {charges.length === 0 && <p className="text-white/70">No charges yet.</p>}
      <ul className="space-y-2">
        {charges.map((c) => {
          const gone = new Set(c.voided_lines ?? [])
          const left = c.items.reduce((sum, l, i) => sum + (gone.has(i) ? 0 : l.price * l.quantity), 0)
          const canRefund = c.status === 'test' || c.status === 'posted'
          return (
          <li key={c.id} className="rounded-xl border border-white/15 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-base"><b>{c.room ?? '—'}</b> · {c.guest_name}</span>
              <span className="flex items-center gap-2">
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold uppercase ${badge[c.status]}`}>{c.status === 'voided' ? 'refunded' : c.status}</span>
                <b className={c.status === 'voided' ? 'line-through opacity-60' : ''}>{money(c.status === 'voided' ? Number(c.total) : left)}</b>
              </span>
            </div>
            {c.tax_amount != null && <p className="mt-1 text-xs text-white/55">Net {money(Number(c.net_amount))} · IVA {c.tax_rate}% {money(Number(c.tax_amount))} included</p>}
            <ul className="mt-2 space-y-1">
              {c.items.map((l, i) => (
                <li key={i} className="flex items-center justify-between gap-2 text-sm">
                  <span className={gone.has(i) ? 'text-white/40 line-through' : 'text-white/80'}>{l.quantity} × {l.name} · {money(l.price * l.quantity)}</span>
                  {canRefund && !gone.has(i) && <button onClick={() => refund(c.id, i, `${l.quantity} × ${l.name}`)} className="rounded-lg bg-white/10 px-3 py-1.5 text-xs">Refund</button>}
                  {gone.has(i) && <span className="text-xs text-white/40">refunded</span>}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-white/50">{when(c.created_at)}{c.staff_email ? ` · ${c.staff_email}` : ''}</p>
            {c.error && <p className="mt-1 text-sm text-red-300">{c.error}</p>}
            {canRefund && c.items.length - gone.size > 1 && <button onClick={() => refund(c.id)} className="mt-2 rounded-lg bg-[color:var(--pos-accent)] px-3 py-1.5 text-sm font-semibold text-[color:var(--pos-on-accent)]">Refund all</button>}
          </li>
          )
        })}
      </ul>
    </div>
  )
}

function ModeTab() {
  const [testMode, setTestMode] = useState<boolean | null>(null)
  const [lock, setLock] = useState<string | null>(null)
  const [guests, setGuests] = useState<{ reservationID: string; guestName: string; room: string }[]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    fetch('/api/pos/settings').then((r) => r.json()).then((j) => { setTestMode(j.testMode !== false); setLock(j.lockReservationId ?? null) })
    fetch('/api/pos/guests').then((r) => r.json()).then((j) => setGuests(j.guests ?? []))
  }, [])

  async function put(body: Record<string, unknown>) {
    setError(null)
    const res = await fetch('/api/pos/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const j = await res.json()
    if (!res.ok) return setError(j.error ?? 'Could not save')
    setTestMode(j.testMode); setLock(j.lockReservationId ?? null)
  }
  async function setLive(live: boolean) {
    const msg = live
      ? lock
        ? 'Go LIVE? Real charges will be posted to the room bill, but ONLY for the locked test reservation.'
        : "Go LIVE with NO lock? Every charge will be posted to the guest's room bill."
      : 'Switch back to TEST mode? Charges will no longer be sent to the room bill.'
    if (confirm(msg)) put({ live })
  }
  if (testMode === null) return <p>Loading…</p>
  const locked = guests.find((g) => g.reservationID === lock)
  return (
    <div className="max-w-xl space-y-6">
      {error && <p className="text-red-300">{error}</p>}
      <div>
        <p className="text-base">Mode: <b className={testMode ? 'text-amber-200' : 'text-[color:var(--pos-accent-hi)]'}>{testMode ? 'TEST (nothing is sent to the room bill)' : 'LIVE (charges go to the room bill)'}</b></p>
        <button onClick={() => setLive(testMode)} className="mt-3 rounded-xl bg-[color:var(--pos-accent)] px-4 py-3 text-sm font-bold text-[color:var(--pos-on-accent)]">{testMode ? 'Go live' : 'Back to test mode'}</button>
      </div>
      <div>
        <p className="text-base font-semibold">Live test lock</p>
        <p className="mt-1 text-sm text-white/70">
          While a reservation is chosen here, live mode only accepts charges for that one reservation, so a wrong tap can never reach a real guest. Choose your test reservation (it must be checked in), then go live. Remove the lock only when testing is finished.
        </p>
        <select value={lock ?? ''} onChange={(e) => put({ lockReservationId: e.target.value || null })} className={`${input} mt-3 w-full bg-[color:var(--pos-bg)]`}>
          <option value="">No lock — all checked-in guests</option>
          {lock && !locked && <option value={lock}>Reservation {lock} (not checked in now)</option>}
          {guests.map((g) => <option key={g.reservationID} value={g.reservationID}>{g.room} · {g.guestName}</option>)}
        </select>
        {lock && <p className="mt-2 text-sm text-[color:var(--pos-accent-hi)]">Locked to {locked ? `${locked.room} · ${locked.guestName}` : `reservation ${lock}`}.</p>}
      </div>
    </div>
  )
}

function TablesTab() {
  const [tables, setTables] = useState<{ slot: number; name: string }[]>([])
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { fetch('/api/pos/tables').then((r) => r.json()).then((j) => setTables(j.tables ?? [])) }, [])

  async function call(method: string, body?: unknown, qs = '') {
    setError(null)
    const res = await fetch(`/api/pos/tables${qs}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) return setError(j.error ?? 'Could not save')
    setTables(j.tables)
  }
  return (
    <div className="max-w-xl">
      <p className="text-sm text-white/70">The tables shown on the bar board. Add places around the pool, rename them, or remove ones you don't use. A table can only be removed when it has no open tab.</p>
      {error && <p className="mt-2 text-red-300">{error}</p>}
      <form className="mt-3 flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (name.trim()) { await call('POST', { name }); setName('') } }}>
        <input className={`${input} flex-1`} placeholder="New table name (e.g. Pool 1)" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="rounded-lg bg-[color:var(--pos-accent)] px-4 py-2 text-sm font-bold text-[color:var(--pos-on-accent)]">Add</button>
      </form>
      <ul className="mt-4 space-y-2">
        {tables.map((t) => <TableRow key={t.slot} table={t} onRename={(n) => call('POST', { slot: t.slot, name: n })} onDelete={() => { if (confirm(`Remove ${t.name}?`)) call('DELETE', undefined, `?slot=${t.slot}`) }} />)}
      </ul>
    </div>
  )
}

function TableRow({ table, onRename, onDelete }: { table: { slot: number; name: string }; onRename: (n: string) => void; onDelete: () => void }) {
  const [name, setName] = useState(table.name)
  return (
    <li className="flex items-center gap-2">
      <input className={`${input} flex-1`} value={name} onChange={(e) => setName(e.target.value)} />
      {name.trim() !== table.name && name.trim() && <button onClick={() => onRename(name)} className="rounded-lg bg-[color:var(--pos-accent)] px-3 py-2 text-sm font-semibold text-[color:var(--pos-on-accent)]">Save</button>}
      <button onClick={onDelete} className="rounded-lg px-2 py-2 text-sm text-red-300">Remove</button>
    </li>
  )
}
