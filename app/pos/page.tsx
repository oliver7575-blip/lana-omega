'use client'

import LiveRefresh from '@/components/LiveRefresh'
import Link from 'next/link'
import { visibleInterval } from '@/lib/visible-interval'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import SplitDialog from '@/components/pos/SplitDialog'
import PhonePayDialog, { type PhonePay } from '@/components/pos/PhonePayDialog'
import ReceiptPrompt from '@/components/pos/ReceiptPrompt'
import SiteBackdrop, { AREA_KINDS, DEFAULT_AREAS, DEFAULT_ROOM_SPOTS, MAP_ASPECT, SiteAreas, defaultTableSpot, type AreaKind, type MapArea } from '@/components/pos/SiteBackdrop'

interface Item { id: string; name: string; category: string; price: number | string; active: boolean; track_stock?: boolean; stock?: number | string; low_at?: number | string }
interface Guest { reservationID: string; guestName: string; room: string }
interface TabItem { itemId: string; name: string; category: string; price: number; quantity: number }
interface PosTable { slot: number; name: string; mx?: number; my?: number; mw?: number; mh?: number }
type Geom = { x: number; y: number; w: number; h: number }
const TABLE_SIZE = { w: 0.09, h: 0.1 }
const ROOM_SIZE = { w: 0.145, h: 0.155 }
interface Tab { id: string; kind: 'table' | 'room'; slot: number; items: TabItem[]; opened_at: string; credit?: number | string | null; credit_method?: string | null }
type Sel = { kind: 'table' | 'room'; slot: number }

const SLOTS = [1, 2, 3, 4, 5, 6, 7, 8]
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
const PAPER_FONT = 'ui-monospace, SFMono-Regular, Menlo, monospace'
const m2 = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const itemsTotal = (t?: Tab) => (t?.items ?? []).reduce((s, i) => s + i.price * i.quantity, 0)
/** Already paid on a reopened bill (phone / card / transfer — kept, not refunded). */
const tabCredit = (t?: Tab) => Math.max(0, Number(t?.credit ?? 0))
/** What the table still owes. */
const tabTotal = (t?: Tab) => Math.round((itemsTotal(t) - tabCredit(t)) * 100) / 100
const PAID_HOW: Record<string, string> = { stripe: 'by phone', card: 'by card', transfer: 'by transfer', cash: 'in cash', mixed: '' }
const tabCount = (t?: Tab) => (t?.items ?? []).reduce((s, i) => s + i.quantity, 0)
const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}${Math.random().toString(36).slice(2, 10)}`)

// Olive palette
const C = {
  card: 'rgba(255,255,255,0.045)', line: 'rgba(var(--pos-line-rgb),0.16)', olive: 'var(--pos-accent)', oliveHi: 'var(--pos-accent-hi)', cream: 'var(--pos-text)', mute: 'var(--pos-mute)', ink: 'var(--pos-on-accent)',
}

/** Bar board: 8 rooms + 8 tables. Open a tab, add items, slide a table tab onto a room, charge the room. */
export default function PosPage() {
  const [items, setItems] = useState<Item[]>([])
  // Employees don't get bar reports.
  const [isEmployee, setIsEmployee] = useState(false)
  useEffect(() => { fetch('/api/shell').then((r) => (r.ok ? r.json() : null)).then((j) => setIsEmployee(j?.role === 'employee')).catch(() => {}) }, [])
  const [guests, setGuests] = useState<Guest[] | null>(null)
  const [guestError, setGuestError] = useState<string | null>(null)
  const [tabs, setTabs] = useState<Tab[]>([])
  const [tables, setTables] = useState<PosTable[]>([])
  const [adding, setAdding] = useState(false)
  const [arrange, setArrange] = useState(false)
  // "Shape areas": move / resize / rename / add / delete the map's areas (palapa, pool, garden…).
  const [shape, setShape] = useState(false)
  const [areas, setAreas] = useState<MapArea[]>(DEFAULT_AREAS)
  const [areaSel, setAreaSel] = useState<string | null>(null)
  const [newKind, setNewKind] = useState<AreaKind>('lounge')
  // Spots on the property map while dragging in Arrange mode, keyed 't3' (table 3) / 'r5' (room 5).
  const [pos, setPos] = useState<Record<string, Geom>>({})
  const [roomSpots, setRoomSpots] = useState<Record<string, { x: number; y: number; w?: number; h?: number }>>({})
  const canvasRef = useRef<HTMLDivElement>(null)
  const arrRef = useRef<{ key: string; mode: 'move' | 'resize'; sx: number; sy: number; start: Geom; cw: number; ch: number; moved: boolean } | null>(null)
  const [lastSized, setLastSized] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [testMode, setTestMode] = useState(true)
  const [taxRate, setTaxRate] = useState(16)
  const [sel, setSel] = useState<Sel | null>(null)
  const [category, setCategory] = useState<string | null>(null)
  const [manual, setManual] = useState<Record<number, Guest>>({})
  const [sheet, setSheet] = useState(false)
  const [picker, setPicker] = useState<null | { for: 'guest' } | { for: 'slide'; tabId: string }>(null)
  const [search, setSearch] = useState('')
  const [confirmCharge, setConfirmCharge] = useState(false)
  const [splitOpen, setSplitOpen] = useState(false)
  const [phonePay, setPhonePay] = useState<PhonePay | null>(null)
  // After a bill is paid: offer to email the receipt.
  const [receipt, setReceipt] = useState<{ tabId: string; label: string; amount: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [drag, setDrag] = useState<{ tabId: string; slot: number; fromRoom?: boolean; x: number; y: number; over: number | null; blocked?: number | null; overTable?: number | null } | null>(null)
  const dragRef = useRef<{ tabId: string; slot: number; fromRoom?: boolean; sx: number; sy: number; moved: boolean } | null>(null)

  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(null), 3500) }

  const loadTabs = useCallback(async () => {
    const res = await fetch('/api/pos/tabs', { cache: 'no-store' })
    if (res.ok) setTabs((await res.json()).tabs)
  }, [])
  const loadGuests = useCallback(async () => {
    setGuestError(null)
    try {
      const res = await fetch('/api/pos/guests')
      const j = await res.json()
      if (!res.ok) throw new Error(j.error ?? 'Could not load guests')
      setGuests(j.guests)
    } catch (e) {
      setGuests([])
      setGuestError(e instanceof Error ? e.message : 'Could not load guests')
    }
  }, [])

  useEffect(() => {
    const loadMenu = () => fetch('/api/pos/menu').then((r) => r.json()).then((j) => setItems((j.items ?? []).filter((i: Item) => i.active))).catch(() => {})
    loadMenu()
    const m = visibleInterval(loadMenu, 60000) // stock levels follow the sales (also live, below)
    fetch('/api/pos/settings').then((r) => r.json()).then((j) => { setTestMode(j.testMode !== false); if (typeof j.taxRate === 'number') setTaxRate(j.taxRate) })
    fetch('/api/pos/tables').then((r) => r.json()).then((j) => { setTables(j.tables ?? []); setRoomSpots(j.rooms ?? {}); if (Array.isArray(j.areas)) setAreas(j.areas) })
    loadTabs(); loadGuests()
    return () => { m() }
  }, [loadTabs, loadGuests])

  const tableName = (slot: number) => tables.find((t) => t.slot === slot)?.name ?? `Table ${slot}`
  async function addTable() {
    const name = newName.trim()
    if (!name) return
    const res = await fetch('/api/pos/tables', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) return setError(j.error ?? 'Could not add the table')
    setTables(j.tables); setAdding(false); setNewName(''); setError(null)
  }
  // Property map: a tile being dragged, else its saved spot and size, else a default spot in the garden / by the pool.
  const tableGeom = (t: PosTable, i: number): Geom => pos[`t${t.slot}`] ?? {
    ...(typeof t.mx === 'number' && typeof t.my === 'number' ? { x: t.mx, y: t.my } : defaultTableSpot(i)),
    ...(t.mw && t.mh ? { w: t.mw, h: t.mh } : TABLE_SIZE),
  }
  const roomGeom = (n: number): Geom => {
    if (pos[`r${n}`]) return pos[`r${n}`]
    const s = roomSpots[String(n)]
    return { ...(s ?? DEFAULT_ROOM_SPOTS[n] ?? { x: 0.8, y: 0.5 }), ...(s?.w && s?.h ? { w: s.w, h: s.h } : ROOM_SIZE) }
  }
  const geomOf = (key: string): Geom => {
    const n = Number(key.slice(1))
    if (key[0] === 'r') return roomGeom(n)
    const i = tables.findIndex((t) => t.slot === n)
    return tableGeom(tables[i], i)
  }
  /** Arrange mode: drag a tile to move it, or pull its corner dot to make it smaller or larger. */
  function arrDown(e: React.PointerEvent, key: string, mode: 'move' | 'resize' = 'move') {
    const cv = canvasRef.current
    if (!cv) return
    e.stopPropagation()
    const cr = cv.getBoundingClientRect()
    arrRef.current = { key, mode, sx: e.clientX, sy: e.clientY, start: geomOf(key), cw: cr.width, ch: cr.height, moved: false }
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  }
  function arrMove(e: React.PointerEvent) {
    const a = arrRef.current
    if (!a) return
    if (!a.moved && Math.hypot(e.clientX - a.sx, e.clientY - a.sy) < 3) return
    a.moved = true
    const dx = (e.clientX - a.sx) / a.cw, dy = (e.clientY - a.sy) / a.ch
    const s = a.start
    let g: Geom
    if (a.mode === 'move') {
      g = { ...s, x: Math.min(1 - s.w / 2, Math.max(s.w / 2, s.x + dx)), y: Math.min(1 - s.h / 2, Math.max(s.h / 2, s.y + dy)) }
    } else {
      // The top-left corner stays put; the tile grows or shrinks from the bottom-right.
      const left = s.x - s.w / 2, top = s.y - s.h / 2
      const w = Math.min(0.4, 1 - left, Math.max(0.03, s.w + dx)), h = Math.min(0.4, 1 - top, Math.max(0.03, s.h + dy))
      g = { x: left + w / 2, y: top + h / 2, w, h }
    }
    setPos((p) => ({ ...p, [a.key]: g }))
  }
  function arrUp() {
    const a = arrRef.current
    arrRef.current = null
    if (!a || !a.moved || !pos[a.key]) return
    const g = pos[a.key]
    const n = Number(a.key.slice(1))
    const sized = a.mode === 'resize'
    const body = { x: g.x, y: g.y, ...(sized ? { w: g.w, h: g.h } : {}) }
    if (a.key[0] === 't') {
      setTables((ts) => ts.map((t) => (t.slot === n ? { ...t, mx: g.x, my: g.y, ...(sized ? { mw: g.w, mh: g.h } : {}) } : t)))
      fetch('/api/pos/tables', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slot: n, ...body }) })
    } else {
      setRoomSpots((r) => ({ ...r, [String(n)]: { ...(r[String(n)] ?? {}), ...body } }))
      fetch('/api/pos/tables', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room: n, ...body }) })
    }
    if (sized) setLastSized(a.key)
    setPos((p) => { const q = { ...p }; delete q[a.key]; return q })
  }
  /** "Same size for all": every table (or room) gets the size of the one just resized. */
  async function sizeAll(key: string) {
    const g = geomOf(key)
    const kind = key[0] === 't' ? 'tables' : 'rooms'
    const rooms = SLOTS.map((n) => ({ slot: n, x: roomGeom(n).x, y: roomGeom(n).y }))
    const res = await fetch('/api/pos/tables', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sizeAll: kind, w: g.w, h: g.h, ...(kind === 'rooms' ? { rooms } : {}) }) })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) return setError(j.error ?? 'Could not resize')
    if (j.tables) setTables(j.tables)
    if (j.rooms) setRoomSpots(j.rooms)
    flash(`All ${kind} are now the same size`)
  }
  async function saveAreas(next: MapArea[] | null) {
    const res = await fetch('/api/pos/tables', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ areas: next }) })
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'Could not save the map')
  }
  const changeArea = (id: string, patch: Partial<MapArea>) => {
    const next = areas.map((a) => (a.id === id ? { ...a, ...patch } : a))
    setAreas(next); saveAreas(next)
  }
  function addArea() {
    const name = AREA_KINDS.find((k) => k.kind === newKind)?.name ?? 'Area'
    const a: MapArea = { id: `a${Date.now().toString(36)}`, kind: newKind, label: name.split(' /')[0], x: 0.4, y: 0.4, w: 0.18, h: 0.2 }
    const next = [...areas, a]
    setAreas(next); setAreaSel(a.id); saveAreas(next)
  }
  function deleteArea(id: string) {
    const a = areas.find((x) => x.id === id)
    if (!a || !confirm(`Delete the area "${a.label || 'unnamed'}"? Tables and rooms on it stay where they are.`)) return
    const next = areas.filter((x) => x.id !== id)
    setAreas(next); setAreaSel(null); saveAreas(next)
  }
  // Areas are drawn in list order (later on top); "Bring to front" moves one to the end.
  const selArea = areas.find((a) => a.id === areaSel) ?? null

  const tabOf = (kind: 'table' | 'room', slot: number) => tabs.find((t) => t.kind === kind && t.slot === slot)
  const guestOfRoom = (slot: number): Guest | null =>
    manual[slot] ?? (guests ?? []).find((g) => new RegExp(`(^|\\D)${slot}(\\D|$)`).test(g.room)) ?? null

  const categories = useMemo(() => [...new Set(items.map((i) => i.category))], [items])
  const activeCat = category && categories.includes(category) ? category : categories[0] ?? null
  const shown = items.filter((i) => i.category === activeCat)
  const cur = sel ? tabOf(sel.kind, sel.slot) : undefined
  const curQty = (id: string) => cur?.items.find((i) => i.itemId === id)?.quantity ?? 0

  async function adjust(item: { id: string; name: string; category: string; price: number | string }, delta: 1 | -1) {
    if (!sel) return
    const { kind, slot } = sel
    // Instant on screen, then saved.
    setTabs((prev) => {
      const t = prev.find((x) => x.kind === kind && x.slot === slot)
      const list = (t?.items ?? []).map((i) => ({ ...i }))
      const hit = list.find((i) => i.itemId === item.id)
      if (hit) hit.quantity += delta
      else if (delta > 0) list.push({ itemId: item.id, name: item.name, category: item.category, price: Number(item.price), quantity: 1 })
      const next = list.filter((i) => i.quantity > 0)
      const others = prev.filter((x) => x !== t)
      return next.length ? [...others, { id: t?.id ?? 'pending', kind, slot, items: next, opened_at: t?.opened_at ?? new Date().toISOString() }] : others
    })
    await fetch('/api/pos/tabs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, slot, itemId: item.id, delta }) })
    loadTabs()
  }

  async function act(tabId: string, body: Record<string, unknown>): Promise<boolean> {
    setBusy(true); setError(null)
    try {
      const res = await fetch(`/api/pos/tabs/${tabId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error ?? 'Something went wrong')
      await loadTabs()
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong')
      return false
    } finally {
      setBusy(false)
    }
  }

  // Pay by phone: the whole table (no lines) or one person's part. Shows a QR code for a Stripe payment page.
  async function payByPhone(tabId: string, slot: number, lines?: { itemId: string; quantity: number }[]): Promise<boolean> {
    setBusy(true); setError(null)
    try {
      const res = await fetch(`/api/pos/tabs/${tabId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'phone', lines }) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error ?? 'Could not start the phone payment')
      setPhonePay({ payTabId: j.payTabId, url: j.url, amount: j.amount, expiresAt: j.expiresAt, label: `${tableName(slot)}${lines ? ' · part' : ''}` })
      await loadTabs()
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong')
      return false
    } finally {
      setBusy(false)
    }
  }

  /** A table's tab dropped on another table: everything joins that table's tab. */
  async function moveToTable(tabId: string, fromSlot: number, toSlot: number) {
    if (await act(tabId, { action: 'move_table', toSlot })) {
      flash(`${tableName(fromSlot)} → ${tableName(toSlot)}`)
      if (sel?.kind === 'table' && sel.slot === fromSlot) setSel({ kind: 'table', slot: toSlot })
    }
  }

  /** A room's bill dragged back onto a table: everything joins that table's tab. */
  async function roomToTable(tabId: string, fromSlot: number, toSlot: number) {
    if (await act(tabId, { action: 'move_table', toSlot })) {
      flash(`Room ${fromSlot} → ${tableName(toSlot)}`)
      if (sel?.kind === 'room' && sel.slot === fromSlot) setSel(null)
    }
  }

  async function slide(tabId: string, fromSlot: number, toSlot: number) {
    // A table bill can only go onto a room with a checked-in guest (it ends up on that guest's bill).
    const g = guestOfRoom(toSlot)
    if (!g) { setError(null); flash(`Room ${toSlot} has no checked-in guest — the bill stays on ${tableName(fromSlot)}`); return }
    if (await act(tabId, { action: 'move', toSlot, reservationId: g.reservationID })) {
      flash(`${tableName(fromSlot)} → Room ${toSlot}`)
      setPicker(null); setSel(null); setSheet(false)
    }
  }

  async function chargeRoom() {
    if (!sel || !cur) return
    const g = guestOfRoom(sel.slot)
    if (!g) { setError('Choose which guest this room belongs to.'); return }
    if (await act(cur.id, { action: 'charge', reservationId: g.reservationID, guestName: g.guestName, room: `Room ${sel.slot}` })) {
      flash(`${money(tabTotal(cur))} ${testMode ? 'saved as a TEST charge' : 'charged'} · Room ${sel.slot} · ${g.guestName}`)
      setConfirmCharge(false); setSel(null); setSheet(false)
    }
  }

  // --- drag a table tab onto a room (touch + mouse) ---
  function onDown(e: React.PointerEvent, t: Tab) {
    dragRef.current = { tabId: t.id, slot: t.slot, fromRoom: t.kind === 'room', sx: e.clientX, sy: e.clientY, moved: false }
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  }
  function onMove(e: React.PointerEvent) {
    const d = dragRef.current
    if (!d) return
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 10) return
    d.moved = true
    const under = document.elementFromPoint(e.clientX, e.clientY)
    const el = under?.closest('[data-room-slot]') as HTMLElement | null
    const n = el ? Number(el.dataset.roomSlot) : null
    // Another table: the tab can be dropped there too (its items join that table's tab).
    const tEl = under?.closest('[data-table-slot]') as HTMLElement | null
    const t = tEl ? Number(tEl.dataset.tableSlot) : null
    // Rooms without a checked-in guest don't light up as a place to drop.
    // A room's bill only goes back to a table (not onto another room).
    if (d.fromRoom) { setDrag({ tabId: d.tabId, slot: d.slot, fromRoom: true, x: e.clientX, y: e.clientY, over: null, blocked: null, overTable: t }); return }
    setDrag({ tabId: d.tabId, slot: d.slot, x: e.clientX, y: e.clientY, over: n && guestOfRoom(n) ? n : null, blocked: n && !guestOfRoom(n) ? n : null, overTable: t && t !== d.slot ? t : null })
  }
  function onUp(e: React.PointerEvent) {
    const d = dragRef.current
    dragRef.current = null
    if (!d) return
    if (!d.moved) { setSel({ kind: d.fromRoom ? 'room' : 'table', slot: d.slot }); setError(null); return }
    const under = document.elementFromPoint(e.clientX, e.clientY)
    const el = under?.closest('[data-room-slot]') as HTMLElement | null
    const tEl = under?.closest('[data-table-slot]') as HTMLElement | null
    setDrag(null)
    if (d.fromRoom) { if (tEl) roomToTable(d.tabId, d.slot, Number(tEl.dataset.tableSlot)); return }
    if (el) slide(d.tabId, d.slot, Number(el.dataset.roomSlot))
    else if (tEl && Number(tEl.dataset.tableSlot) !== d.slot) moveToTable(d.tabId, d.slot, Number(tEl.dataset.tableSlot))
  }

  const filtered = (guests ?? []).filter((g) => `${g.room} ${g.guestName}`.toLowerCase().includes(search.trim().toLowerCase()))
  const title = sel ? (sel.kind === 'table' ? tableName(sel.slot) : `Room ${sel.slot}`) : ''
  const selGuest = sel?.kind === 'room' ? guestOfRoom(sel.slot) : null
  const total = tabTotal(cur)
  const gross = itemsTotal(cur)
  const credit = tabCredit(cur)
  const count = tabCount(cur)

  const tabPanel = sel && (
    <div className="flex flex-col gap-3">
      {sel.kind === 'room' && (
        <button onClick={() => { setPicker({ for: 'guest' }); setSearch('') }} className="rounded-xl px-4 py-3 text-left text-base" style={{ border: `1px solid ${C.line}`, background: C.card }}>
          {selGuest ? <><span style={{ color: C.mute }}>Guest </span><b>{selGuest.guestName}</b></> : <span style={{ color: C.mute }}>Choose the guest in this room…</span>}
        </button>
      )}
      {/* The bill: printed-receipt look with the breakdown. Menu prices already include IVA. */}
      <div className="rounded-2xl px-4 pb-4 pt-3 shadow-lg" style={{ background: '#f4f1e4', color: '#1d2014', fontFamily: PAPER_FONT }}>
        <div className="text-center">
          <p className="text-[11px] font-bold uppercase tracking-[0.3em]">Escalón · Bar</p>
          <p className="mt-0.5 text-base font-bold">{title}</p>
          <p className="text-[11px]" style={{ color: '#6b6a58' }}>
            {cur?.opened_at && cur.id !== 'pending' ? `Opened ${new Date(cur.opened_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' })}` : new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Mexico_City' })}
            {cur && cur.id !== 'pending' ? ' · Open bill' : ''}
          </p>
          {sel.kind === 'room' && selGuest && <p className="text-[11px]" style={{ color: '#6b6a58' }}>Guest: {selGuest.guestName}</p>}
        </div>
        <div className="my-2 border-t border-dashed" style={{ borderColor: '#9c9a84' }} />
        <div className="grid grid-cols-[auto_1fr_auto] gap-x-3 text-[11px] font-bold uppercase" style={{ color: '#6b6a58' }}>
          <span>Qty</span><span>Item</span><span className="text-right">Amount</span>
        </div>
        <ul className="mt-1 space-y-1.5">
          {(cur?.items ?? []).length === 0 && <li className="py-3 text-center text-sm" style={{ color: '#6b6a58' }}>No items yet — tap the menu to add.</li>}
          {(cur?.items ?? []).map((i) => (
            <li key={i.itemId} className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 text-sm">
              <span className="flex items-center gap-1">
                <button onClick={() => adjust({ id: i.itemId, name: i.name, category: i.category, price: i.price }, -1)} className="h-7 w-7 rounded-full text-base leading-none" style={{ background: '#e3dfcb' }} aria-label={`One less ${i.name}`}>−</button>
                <span className="w-5 text-center font-bold">{i.quantity}</span>
                <button onClick={() => adjust({ id: i.itemId, name: i.name, category: i.category, price: i.price }, 1)} className="h-7 w-7 rounded-full text-base leading-none" style={{ background: '#e3dfcb' }} aria-label={`One more ${i.name}`}>+</button>
              </span>
              <span className="min-w-0">
                <span className="block truncate">{i.name}</span>
                <span className="block text-[11px]" style={{ color: '#6b6a58' }}>{i.quantity} × {m2(i.price)}</span>
              </span>
              <span className="text-right font-semibold tabular-nums">{m2(i.price * i.quantity)}</span>
            </li>
          ))}
        </ul>
        <div className="my-2 border-t border-dashed" style={{ borderColor: '#9c9a84' }} />
        <dl className="space-y-0.5 text-sm tabular-nums">
          <div className="flex justify-between"><dt>Items</dt><dd>{count}</dd></div>
          <div className="flex justify-between"><dt>Subtotal (before IVA)</dt><dd>{m2(gross / (1 + taxRate / 100))}</dd></div>
          <div className="flex justify-between"><dt>IVA {taxRate}%</dt><dd>{m2(gross - gross / (1 + taxRate / 100))}</dd></div>
          {credit > 0 && <>
            <div className="flex justify-between font-semibold"><dt>Total</dt><dd>{m2(gross)}</dd></div>
            <div className="flex justify-between font-semibold" style={{ color: '#3d6b2a' }}>
              <dt>Paid earlier {PAID_HOW[cur?.credit_method ?? ''] ?? ''}</dt><dd>−{m2(credit)}</dd>
            </div>
          </>}
        </dl>
        <div className="mt-2 flex items-baseline justify-between border-t-2 pt-2 text-xl font-bold" style={{ borderColor: '#1d2014' }}>
          <span>{credit > 0 ? 'TO PAY' : 'TOTAL'}</span><span className="tabular-nums">{m2(Math.max(0, total))} <span className="text-xs font-normal">MXN</span></span>
        </div>
        {credit > 0 && total < 0 && <p className="mt-1 text-center text-[11px] font-semibold" style={{ color: '#8a3b12' }}>{m2(-total)} more was paid than is on the bill — refund the difference from Closed bills if needed.</p>}
        <p className="mt-2 text-center text-[10px]" style={{ color: '#6b6a58' }}>
          {sel.kind === 'room' ? `Charged to Room ${sel.slot}'s bill · prices include IVA` : 'Prices include IVA · ¡Gracias!'}
        </p>
      </div>
      {error && <p className="text-sm text-red-300">{error}</p>}
      {sel.kind === 'table' ? (
        <TableActions disabled={!cur || busy} canSplit={count >= 2 && credit === 0}
          onSlide={() => cur && setPicker({ for: 'slide', tabId: cur.id })}
          onPaid={async () => { if (cur && await act(cur.id, { action: 'paid', method: 'cash' })) { flash(`${tableName(sel.slot)} paid in cash · ${money(total)}`); setReceipt({ tabId: cur.id, label: tableName(sel.slot), amount: total }); setSel(null); setSheet(false) } }}
          onPhone={() => cur && payByPhone(cur.id, sel.slot)}
          onSplit={() => { setError(null); setSplitOpen(true) }} />
      ) : (
        <Btn solid disabled={!cur || busy || !selGuest} onClick={() => { setError(null); setConfirmCharge(true) }}>Charge to room</Btn>
      )}
      {cur && (
        <button className="py-1 text-sm" style={{ color: C.mute }} onClick={async () => { if (confirm('Clear this tab? The items are discarded.') && await act(cur.id, { action: 'void' })) { setSel(null); setSheet(false) } }}>
          Clear tab
        </button>
      )}
    </div>
  )

  return (
    <main style={{ touchAction: 'manipulation' }}>
      {/* Other devices' changes show up instantly; a back-up check every 60 s. */}
      <LiveRefresh tables={['pos_tabs', 'pos_items']} onChange={() => { loadTabs() }} pollMs={60000} />
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.35em]" style={{ color: C.oliveHi }}>Escalón</p>
          <h1 className="esc-on-dark font-display text-4xl italic" style={{ color: C.cream }}>Bar</h1>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3 text-sm">
          {testMode && <span className="rounded-full px-3 py-1 text-xs font-semibold" style={{ background: 'rgba(230,190,70,.16)', color: '#e8c872' }}>TEST MODE · not sent to the room bill</span>}
          <Link href="/pos/closed" className="rounded-full px-3 py-1 text-xs font-semibold no-underline" style={{ background: C.card, border: `1px solid ${C.line}`, color: C.cream }}>Closed bills</Link>
          {!isEmployee && <Link href="/pos/reports" className="rounded-full px-3 py-1 text-xs font-semibold no-underline" style={{ background: C.card, border: `1px solid ${C.line}`, color: C.cream }}>Reports</Link>}
          {(() => {
            const low = items.filter((i) => i.track_stock && Number(i.stock ?? 0) <= Number(i.low_at ?? 0))
            return low.length > 0 && (
              <Link href="/pos/manage?tab=stock" title={low.map((i) => `${i.name}: ${Number(i.stock ?? 0)} left`).join('\n')}
                className="rounded-full px-3 py-1 text-xs font-semibold no-underline" style={{ background: 'rgba(230,160,60,.2)', border: '1px solid rgba(230,160,60,.5)', color: '#f3c98a' }}>
                ⚠ {low.length} low on stock
              </Link>
            )
          })()}
          <Link href="/pos/manage" className="no-underline" style={{ color: C.mute }}>Menu · Tables · Mode</Link>
            {!shape && (
              <button onClick={() => setArrange((v) => !v)} className="rounded-full px-4 py-2 text-sm font-semibold"
                style={arrange ? { background: C.olive, color: C.ink } : { background: C.card, border: `1px solid ${C.line}` }}>{arrange ? 'Done' : 'Arrange'}</button>
            )}
            {!arrange && (
              <button onClick={() => { setShape((v) => !v); setAreaSel(null) }} className="rounded-full px-4 py-2 text-sm font-semibold"
                style={shape ? { background: C.olive, color: C.ink } : { background: C.card, border: `1px solid ${C.line}` }}>{shape ? 'Done' : 'Shape areas'}</button>
            )}
            {!shape && <button onClick={() => { setAdding(true); setError(null) }} className="rounded-full px-4 py-2 text-sm font-semibold" style={{ background: C.card, border: `1px solid ${C.line}` }}>+ Add table</button>}
        </div>
      </header>
      {toast && <p className="mt-3 rounded-xl px-4 py-3 text-base" style={{ background: 'rgba(var(--pos-accent-rgb),.2)', border: `1px solid ${C.olive}` }}>✓ {toast}</p>}
      {guestError && <p className="mt-3 text-sm text-red-300">Could not load checked-in guests: {guestError} <button className="underline" onClick={loadGuests}>Retry</button></p>}

      <section className="mt-3">
        <div className="mb-2 flex flex-wrap items-center gap-3 text-xs">
          <Link href="/" className="no-underline" style={{ color: C.mute }}>← Admin</Link>
          {(shape || arrange) && (
            <span style={{ color: C.mute }}>
              {shape ? 'Drag an area to move it · tap it and pull the dots to make it smaller or larger' : 'Drag tables and rooms to where they are, then tap Done'}
            </span>
          )}
        </div>
        {/* On a phone the map keeps its shape and scrolls sideways; on an iPad or computer it fits the width. */}
        <div className="-mx-1 overflow-x-auto px-1 pb-1">
          <div ref={canvasRef} className="relative mx-auto min-w-[680px] max-w-[1040px] overflow-hidden rounded-3xl"
            style={{ aspectRatio: String(MAP_ASPECT), border: `1px ${arrange || shape ? 'dashed' : 'solid'} ${arrange || shape ? C.oliveHi : C.line}` }}
            onPointerDown={shape ? () => setAreaSel(null) : undefined}>
            <SiteBackdrop />
            <SiteAreas areas={areas} editing={shape} selected={areaSel} canvasRef={canvasRef} onSelect={setAreaSel}
              onChange={setAreas} onCommit={(next) => saveAreas(next)} />
            {arrange && <div className="pointer-events-none absolute inset-0" style={{ backgroundImage: 'radial-gradient(rgba(var(--pos-accent-hi-rgb),.28) 1px, transparent 1px)', backgroundSize: '24px 24px' }} />}
            {/* While shaping areas, tables and rooms fade and let the areas underneath be grabbed. */}
            <div className="absolute inset-0" style={{ pointerEvents: shape ? 'none' : undefined, opacity: shape ? 0.35 : 1, zIndex: 2 }}>
            {SLOTS.map((n) => {
              const t = tabOf('room', n); const g = guestOfRoom(n); const p = roomGeom(n)
              const box: React.CSSProperties = { position: 'absolute', width: `${p.w * 100}%`, height: `${p.h * 100}%`, left: `${p.x * 100}%`, top: `${p.y * 100}%`, transform: 'translate(-50%, -50%)', zIndex: 2, containerType: 'size' }
              return arrange ? (
                <div key={`r${n}`} className="select-none" style={{ ...box, touchAction: 'none', cursor: 'grab', zIndex: arrRef.current?.key === `r${n}` ? 6 : 2 }}
                  onPointerDown={(e) => arrDown(e, `r${n}`)} onPointerMove={arrMove} onPointerUp={arrUp} onPointerCancel={() => { arrRef.current = null }}>
                  <Tile compact room label={`Room ${n}`} sub={g ? g.guestName : ''} total={t ? tabTotal(t) : null} count={tabCount(t)} />
                  <SizeDot onDown={(e) => arrDown(e, `r${n}`, 'resize')} onMove={arrMove} onUp={arrUp} />
                </div>
              ) : (
                <div key={`r${n}`} className="select-none" style={{ ...box, touchAction: t ? 'none' : 'auto', opacity: drag?.tabId === t?.id ? 0.35 : 1 }}
                  onPointerDown={t ? (e) => onDown(e, t) : undefined} onPointerMove={t ? onMove : undefined} onPointerUp={t ? onUp : undefined} onPointerCancel={() => { dragRef.current = null; setDrag(null) }}>
                  <Tile compact room data-room-slot={n} active={drag?.over === n} onClick={t ? undefined : () => { setSel({ kind: 'room', slot: n }); setError(null) }}
                    label={`Room ${n}`} sub={g ? g.guestName : 'No guest'} dim={!g && !t} total={t ? tabTotal(t) : null} count={tabCount(t)} />
                </div>
              )
            })}

            {tables.map((tb, i) => {
              const n = tb.slot
              const t = tabOf('table', n)
              const p = tableGeom(tb, i)
              const box: React.CSSProperties = { position: 'absolute', width: `${p.w * 100}%`, height: `${p.h * 100}%`, left: `${p.x * 100}%`, top: `${p.y * 100}%`, transform: 'translate(-50%, -50%)', zIndex: 3, containerType: 'size' }
              return arrange ? (
                <div key={`t${n}`} className="select-none" style={{ ...box, touchAction: 'none', cursor: 'grab', zIndex: arrRef.current?.key === `t${n}` ? 6 : 3 }}
                  onPointerDown={(e) => arrDown(e, `t${n}`)} onPointerMove={arrMove} onPointerUp={arrUp} onPointerCancel={() => { arrRef.current = null }}>
                  <Tile small table label={tb.name} sub="" total={t ? tabTotal(t) : null} count={tabCount(t)} />
                  <SizeDot onDown={(e) => arrDown(e, `t${n}`, 'resize')} onMove={arrMove} onUp={arrUp} />
                </div>
              ) : (
                <div key={`t${n}`} data-table-slot={n} className="select-none" style={{ ...box, touchAction: t ? 'none' : 'auto', opacity: drag?.tabId === t?.id ? 0.35 : 1 }}
                  onPointerDown={t ? (e) => onDown(e, t) : undefined} onPointerMove={t ? onMove : undefined} onPointerUp={t ? onUp : undefined} onPointerCancel={() => { dragRef.current = null; setDrag(null) }}>
                  <Tile small table active={drag?.overTable === n} label={tb.name} sub="" total={t ? tabTotal(t) : null} count={tabCount(t)} onClick={t ? undefined : () => { setSel({ kind: 'table', slot: n }); setError(null) }} />
                </div>
              )
            })}
            </div>
          </div>
        </div>

        {arrange && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-2xl p-3 text-sm" style={{ background: C.card, border: `1px solid ${C.line}` }}>
            <span style={{ color: C.mute }}>Drag to move · pull the green dot at the bottom-right corner to make a table or room smaller or larger.</span>
            {lastSized && (
              <button onClick={() => sizeAll(lastSized)} className="ml-auto rounded-lg px-3 py-2 font-semibold" style={{ background: C.olive, color: C.ink }}>
                Make all {lastSized[0] === 't' ? 'tables' : 'rooms'} this size ({lastSized[0] === 't' ? tableName(Number(lastSized.slice(1))) : `Room ${lastSized.slice(1)}`})
              </button>
            )}
          </div>
        )}

        {shape && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-2xl p-3 text-sm" style={{ background: C.card, border: `1px solid ${C.line}` }}>
            {selArea ? (
              <>
                <span style={{ color: C.mute }}>Area</span>
                <input value={selArea.label} maxLength={30} onChange={(e) => setAreas((as) => as.map((a) => (a.id === selArea.id ? { ...a, label: e.target.value } : a)))}
                  onBlur={() => saveAreas(areas)} className="w-40 rounded-lg bg-transparent px-3 py-2" style={{ border: `1px solid ${C.line}` }} />
                <select value={selArea.kind} onChange={(e) => changeArea(selArea.id, { kind: e.target.value as AreaKind })}
                  className="rounded-lg px-3 py-2" style={{ background: 'var(--pos-panel)', border: `1px solid ${C.line}`, color: C.cream }}>
                  {AREA_KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.name}</option>)}
                </select>
                <button onClick={() => { const i = areas.findIndex((a) => a.id === selArea.id); const next = [...areas.slice(0, i), ...areas.slice(i + 1), areas[i]]; setAreas(next); saveAreas(next) }}
                  className="rounded-lg px-3 py-2 font-semibold" style={{ background: 'rgba(255,255,255,.08)' }}>Bring to front</button>
                <button onClick={() => deleteArea(selArea.id)} className="rounded-lg px-3 py-2 font-semibold text-red-200" style={{ background: 'rgba(200,60,60,.15)' }}>Delete area</button>
              </>
            ) : <span style={{ color: C.mute }}>Tap an area to rename, change or delete it.</span>}
            <span className="ml-auto flex flex-wrap items-center gap-2">
              <select value={newKind} onChange={(e) => setNewKind(e.target.value as AreaKind)} className="rounded-lg px-3 py-2" style={{ background: 'var(--pos-panel)', border: `1px solid ${C.line}`, color: C.cream }}>
                {AREA_KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.name}</option>)}
              </select>
              <button onClick={addArea} className="rounded-lg px-3 py-2 font-semibold" style={{ background: C.olive, color: C.ink }}>+ Add area</button>
              <button onClick={() => { if (confirm('Go back to the original Escalón layout? Your area changes are removed (tables and rooms stay put).')) { setAreas(DEFAULT_AREAS); setAreaSel(null); saveAreas(null) } }}
                className="rounded-lg px-3 py-2" style={{ background: 'rgba(255,255,255,.08)' }}>Reset map</button>
            </span>
          </div>
        )}
      </section>

      {adding && (
        <div className="fixed inset-0 z-[95] flex items-end justify-center bg-black/75 p-3 sm:items-center" onClick={() => setAdding(false)}>
          <div className="w-full max-w-md rounded-3xl p-5" style={{ background: 'var(--pos-panel)', border: `1px solid ${C.line}` }} onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-semibold">New table</h3>
            <p className="mt-1 text-sm" style={{ color: C.mute }}>For example "Pool 1", "Lounge" or "Patio 2".</p>
            <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addTable()} placeholder="Name"
              className="mt-3 w-full rounded-xl bg-transparent px-4 py-3 text-base" style={{ border: `1px solid ${C.line}` }} />
            {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
            <div className="mt-4 grid grid-cols-2 gap-3">
              <Btn onClick={() => setAdding(false)}>Cancel</Btn>
              <Btn solid disabled={!newName.trim()} onClick={addTable}>Add</Btn>
            </div>
          </div>
        </div>
      )}

      {drag && !drag.fromRoom && (
        <div className="fixed inset-x-0 top-0 z-[89] p-2" style={{ background: 'rgba(var(--pos-bg-rgb),.96)', borderBottom: `1px solid ${C.line}`, paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
          <p className="mb-1 text-center text-xs" style={{ color: C.mute }}>Drop on a room with a checked-in guest</p>
          <div className="grid grid-cols-4 gap-2">
            {SLOTS.map((n) => (
              <div key={n} data-room-slot={n} className="flex h-14 flex-col items-center justify-center rounded-xl text-sm font-semibold"
                style={{ background: drag.over === n ? C.olive : C.card, color: drag.over === n ? C.ink : C.cream, border: `1px solid ${drag.over === n ? C.oliveHi : C.line}`, opacity: guestOfRoom(n) ? 1 : 0.35 }}>
                Room {n}<span className="max-w-full truncate px-1 text-[10px] font-normal" style={{ opacity: .7 }}>{guestOfRoom(n)?.guestName ?? 'No guest'}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {drag && (
        <div className="pointer-events-none fixed z-[90] rounded-2xl px-4 py-3 text-base font-semibold shadow-2xl" style={{ left: drag.x - 60, top: drag.y - 30, background: C.olive, color: C.ink }}>
          {drag.fromRoom ? `Room ${drag.slot}${drag.overTable ? ` → ${tableName(drag.overTable)}` : ' · drop on a table'}`
            : <>{tableName(drag.slot)}{drag.over ? ` → Room ${drag.over}` : drag.overTable ? ` → ${tableName(drag.overTable)}` : drag.blocked ? ` · Room ${drag.blocked} has no guest` : ''}</>}
        </div>
      )}

      {/* Tab screen */}
      {sel && (
        <div className="fixed inset-0 z-[80] overflow-y-auto" style={{ background: 'var(--pos-bg)' }}>
          <div className="mx-auto max-w-[1400px] px-4 pb-28 pt-4 md:px-6 lg:pb-8" style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))' }}>
            <div className="flex items-center justify-between">
              <button onClick={() => { setSel(null); setSheet(false) }} className="rounded-full px-4 py-2 text-sm" style={{ background: C.card, border: `1px solid ${C.line}` }}>← Board</button>
              <h2 className="font-display text-3xl italic">{title}{selGuest ? <span className="ml-3 text-lg not-italic" style={{ color: C.mute }}>{selGuest.guestName}</span> : null}</h2>
              <span className="w-20" />
            </div>
            {sel.kind === 'table' && cur && (
              <div className="mt-3 lg:hidden">
                <TableActions disabled={busy} canSplit={count >= 2 && credit === 0}
                  onSlide={() => setPicker({ for: 'slide', tabId: cur.id })}
                  onPaid={async () => { if (await act(cur.id, { action: 'paid', method: 'cash' })) { flash(`${tableName(sel.slot)} paid in cash · ${money(total)}`); setReceipt({ tabId: cur.id, label: tableName(sel.slot), amount: total }); setSel(null); setSheet(false) } }}
                  onPhone={() => payByPhone(cur.id, sel.slot)}
                  onSplit={() => { setError(null); setSplitOpen(true) }} />
              </div>
            )}
            <div className="mt-4 grid gap-5 lg:grid-cols-[1fr_360px]">
              <section>
                {items.length === 0 ? <p style={{ color: C.mute }}>No menu yet. Add items in <Link href="/pos/manage" className="underline">Menu</Link>.</p> : (
                  <>
                    <div className="flex gap-2 overflow-x-auto pb-2">
                      {categories.map((c) => (
                        <button key={c} onClick={() => setCategory(c)} className="shrink-0 rounded-md px-4 py-2.5 text-sm font-bold uppercase tracking-[0.18em]"
                          style={{ fontFamily: PAPER_FONT, ...(c === activeCat ? { background: 'var(--pos-cat-on)', color: 'var(--pos-cat-on-ink)' } : { background: 'transparent', color: C.cream, border: '1px dashed rgba(244,241,228,.35)' }) }}>{c}</button>
                      ))}
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                      {shown.map((i, idx) => {
                        const q = curQty(i.id)
                        // Order slips: the same paper and type as the bill, each pinned at a slightly different angle.
                        const tilt = [-0.8, 0.5, -0.3, 0.9, -0.6, 0.3][(i.name.length + idx) % 6]
                        return (
                          <div key={i.id} style={{ transform: `rotate(${tilt}deg)`, filter: 'drop-shadow(0 3px 5px rgba(0,0,0,.45))' }}>
                          <button onClick={() => adjust(i, 1)} className="relative flex min-h-[96px] w-full flex-col justify-between px-3.5 pb-3 pt-3 text-left transition active:scale-[0.97]"
                            style={{
                              background: q > 0 ? '#eef0d8' : '#f4f1e4', color: '#1d2014', fontFamily: PAPER_FONT, borderRadius: 3,
                              // torn bottom edge
                              WebkitMaskImage: 'linear-gradient(#000, #000), radial-gradient(circle at 5px 0, transparent 3.5px, #000 4px)',
                              WebkitMaskSize: '100% calc(100% - 5px), 10px 5px', WebkitMaskPosition: 'top, bottom', WebkitMaskRepeat: 'no-repeat, repeat-x',
                              maskImage: 'linear-gradient(#000, #000), radial-gradient(circle at 5px 0, transparent 3.5px, #000 4px)',
                              maskSize: '100% calc(100% - 5px), 10px 5px', maskPosition: 'top, bottom', maskRepeat: 'no-repeat, repeat-x',
                            }}>
                            <span className="pr-7 text-[15px] font-bold leading-tight">{i.name}</span>
                            <span className="mt-2 flex items-baseline gap-1 text-sm">
                              <span className="flex-1 translate-y-[-3px] border-b border-dotted" style={{ borderColor: '#9c9a84' }} />
                              <span className="font-semibold tabular-nums">{m2(Number(i.price))}</span>
                            </span>
                            {i.track_stock && (() => {
                              // Stock left after what's already on this bill.
                              const left = Number(i.stock ?? 0) - q
                              const low = left <= Number(i.low_at ?? 0)
                              return (
                                <span className="mt-1 text-[11px] font-bold uppercase tracking-wide" style={{ color: left <= 0 ? '#a3261b' : low ? '#a35a12' : '#7d7b66' }}>
                                  {left <= 0 ? 'Out of stock' : `${left} left`}
                                </span>
                              )
                            })()}
                            {q > 0 && (
                              <span className="absolute right-2 top-2 flex h-7 min-w-7 items-center justify-center rounded-full px-1.5 text-sm font-bold"
                                style={{ border: '2px solid #6f7d2c', color: '#55611f', transform: 'rotate(-8deg)' }}>×{q}</span>
                            )}
                          </button>
                          </div>
                        )
                      })}
                    </div>
                  </>
                )}
              </section>
              <aside className="hidden h-fit rounded-3xl p-5 lg:sticky lg:top-4 lg:block" style={{ background: C.card, border: `1px solid ${C.line}` }}>{tabPanel}</aside>
            </div>
          </div>
          {!sheet && (
            <div className="fixed inset-x-0 bottom-0 p-3 lg:hidden" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
              <button onClick={() => setSheet(true)} className="flex w-full items-center justify-between rounded-2xl px-5 py-4 text-lg font-bold shadow-xl" style={{ background: C.olive, color: C.ink }}>
                <span>{title} · {count || 'empty'}</span><span>{money(total)}</span>
              </button>
            </div>
          )}
          {sheet && (
            <div className="fixed inset-0 z-[85] flex items-end bg-black/70 lg:hidden" onClick={() => setSheet(false)}>
              <div className="max-h-[92vh] w-full overflow-y-auto rounded-t-3xl p-4" style={{ background: 'var(--pos-panel)', border: `1px solid ${C.line}`, paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }} onClick={(e) => e.stopPropagation()}>
                <div className="mb-3 flex items-center justify-between"><b className="text-lg">{title}</b><button onClick={() => setSheet(false)} className="rounded-full px-4 py-2 text-sm" style={{ background: C.card }}>Close</button></div>
                {tabPanel}
              </div>
            </div>
          )}
        </div>
      )}

      {splitOpen && sel?.kind === 'table' && (
        <SplitDialog
          title={tableName(sel.slot)}
          items={cur?.items ?? []}
          rooms={SLOTS.map((n) => ({ slot: n, label: `Room ${n} · ${guestOfRoom(n)?.guestName ?? 'no guest'}`, disabled: !guestOfRoom(n) }))}
          busy={busy}
          onTake={async (lines, then, opts) => {
            if (!cur) return false
            const ok = await act(cur.id, { action: 'take', lines, then, ...opts, ...(then === 'room' && opts.toSlot ? { reservationId: guestOfRoom(opts.toSlot)?.reservationID } : {}) })
            if (ok) flash(then === 'room' ? `Part moved to Room ${opts.toSlot}` : `Part paid (${opts.method})`)
            return ok
          }}
          onPhone={async (lines) => (cur ? payByPhone(cur.id, sel.slot, lines) : false)}
          onPaidAll={async (note) => {
            if (!cur) return false
            const ok = await act(cur.id, { action: 'paid', method: note })
            if (ok) { flash(`${tableName(sel.slot)} paid · ${note}`); setSel(null); setSheet(false) }
            return ok
          }}
          onClose={() => setSplitOpen(false)}
        />
      )}
      {receipt && <ReceiptPrompt tabId={receipt.tabId} label={receipt.label} amount={receipt.amount} onClose={() => setReceipt(null)} />}
      {phonePay && (
        <PhonePayDialog
          pay={phonePay}
          onPaid={() => { flash(`${phonePay.label} paid by phone · ${money(phonePay.amount)}`); setReceipt({ tabId: phonePay.payTabId, label: phonePay.label, amount: phonePay.amount }); setPhonePay(null); loadTabs() }}
          onReturned={() => loadTabs()}
          onClose={() => setPhonePay(null)}
        />
      )}
      {splitOpen && error && <div className="fixed left-1/2 top-4 z-[97] -translate-x-1/2 rounded-xl bg-red-900/90 px-4 py-2 text-sm text-white">{error}</div>}

      {/* Pickers */}
      {picker && (
        <div className="fixed inset-0 z-[95] flex items-end justify-center bg-black/75 p-3 sm:items-center" onClick={() => setPicker(null)}>
          <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-3xl p-4" style={{ background: 'var(--pos-panel)', border: `1px solid ${C.line}` }} onClick={(e) => e.stopPropagation()}>
            {picker.for === 'slide' ? (
              <>
                <h3 className="mb-3 text-lg font-semibold">Slide this tab to which room?</h3>
                <div className="grid grid-cols-2 gap-2">
                  {SLOTS.map((n) => { const g = guestOfRoom(n); const t = tabOf('room', n); return (
                    <button key={n} disabled={!g} onClick={() => sel && slide(picker.tabId, sel.slot, n)} className="rounded-xl p-3 text-left disabled:opacity-35" style={{ background: C.card, border: `1px solid ${C.line}` }}>
                      <b>Room {n}</b><br /><span className="text-sm" style={{ color: C.mute }}>{g ? g.guestName : 'No checked-in guest'}{t ? ` · tab ${money(tabTotal(t))}` : ''}</span>
                    </button>) })}
                </div>
              </>
            ) : (
              <>
                <input autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search room or name" className="w-full rounded-xl bg-transparent px-4 py-3 text-base" style={{ border: `1px solid ${C.line}` }} />
                {guests === null && <p className="mt-3" style={{ color: C.mute }}>Loading guests…</p>}
                {guests && filtered.length === 0 && <p className="mt-3" style={{ color: C.mute }}>No checked-in guests found.</p>}
                <ul className="mt-2">
                  {filtered.map((g) => (
                    <li key={g.reservationID}>
                      <button onClick={() => { if (sel) setManual((m) => ({ ...m, [sel.slot]: g })); setPicker(null) }} className="flex w-full items-center justify-between py-4 text-left text-base" style={{ borderBottom: `1px solid ${C.line}` }}>
                        <span>{g.guestName}</span><b>{g.room}</b>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </div>
      )}

      {confirmCharge && sel && selGuest && (
        <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 p-3">
          <div className="w-full max-w-md rounded-3xl p-5" style={{ background: 'var(--pos-panel)', border: `1px solid ${C.line}` }}>
            <h2 className="text-xl font-semibold">Charge {money(total)}?</h2>
            <p className="mt-1 text-base" style={{ color: C.mute }}>To <b style={{ color: C.cream }}>Room {sel.slot}</b> · {selGuest.guestName}</p>
            <ul className="mt-3 space-y-1 text-sm">{(cur?.items ?? []).map((i) => <li key={i.itemId}>{i.quantity} × {i.name}</li>)}</ul>
            {testMode && <p className="mt-3 text-sm" style={{ color: '#e8c872' }}>Test mode: nothing is sent to the room bill.</p>}
            {error && <p className="mt-3 text-base text-red-300">{error}</p>}
            <div className="mt-5 grid grid-cols-2 gap-3">
              <Btn disabled={busy} onClick={() => setConfirmCharge(false)}>Back</Btn>
              <Btn solid disabled={busy} onClick={chargeRoom}>{busy ? 'Sending…' : error ? 'Try again' : 'Confirm'}</Btn>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}

function SizeDot({ onDown, onMove, onUp }: { onDown: (e: React.PointerEvent) => void; onMove: (e: React.PointerEvent) => void; onUp: () => void }) {
  return (
    <span onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} title="Drag to resize"
      className="absolute -bottom-2 -right-2 z-10 h-5 w-5 rounded-full" style={{ background: C.oliveHi, border: `2px solid ${C.ink}`, touchAction: 'none', cursor: 'nwse-resize' }} />
  )
}

function Tile({ label, sub, total, count, dim, active, table, room, compact, small, onClick, ...rest }: {
  label: string; sub: string; total: number | null; count: number; dim?: boolean; active?: boolean; table?: boolean; room?: boolean; compact?: boolean; small?: boolean; onClick?: () => void
} & Record<string, unknown>) {
  const open = total !== null
  void table
  // Tiles on the map can be any size: the text scales with the tile (container units — the map wraps each tile in a size container), so it always fits.
  const onMap = small || room
  const fs = (h: number, w: number, min: number, max: number) => `clamp(${min}px, min(${h}cqh, ${w}cqw), ${max}px)`
  const style: React.CSSProperties = {
    // On the map: tables and rooms sit on top of the drawing, so they are solid (not see-through).
    background: active ? 'var(--pos-tile-active)' : open ? 'var(--pos-tile-open)' : small ? 'var(--pos-tile-small)' : room ? 'var(--pos-tile-room)' : 'rgba(255,255,255,0.04)',
    border: `1px solid ${active ? 'var(--pos-accent-hi)' : open ? 'rgba(var(--pos-accent-hi-rgb),.85)' : room ? 'var(--pos-room-line)' : small ? 'rgba(var(--pos-line-rgb),.45)' : 'rgba(var(--pos-line-rgb),.14)'}`,
    boxShadow: onMap ? '0 4px 14px rgba(0,0,0,.45)' : undefined,
    opacity: dim && !onMap ? 0.6 : 1,
    transform: active ? 'scale(1.03)' : undefined,
  }
  if (small) {
    // A table: name in the middle; with an open tab the total under it and the item count in the corner.
    return (
      <button {...(rest as object)} onClick={onClick} className="relative flex h-full w-full flex-col items-center justify-center overflow-hidden rounded-[22cqh] text-center transition" style={{ ...style, padding: '0 8cqw', lineHeight: 1.1 }}>
        <span className="max-w-full truncate font-semibold" style={{ color: 'var(--pos-text)', fontSize: fs(open ? 30 : 36, 15, 8, 15) }}>{label}</span>
        {open && (
          <span className="max-w-full truncate font-bold" style={{ color: 'var(--pos-accent-hi)', fontSize: fs(28, 14, 8, 14) }}>
            {money(total!)}<span style={{ color: '#cfd8a0', fontWeight: 600 }}> · {count}</span>
          </span>
        )}
      </button>
    )
  }
  if (room) {
    return (
      <button {...(rest as object)} onClick={onClick} className="relative flex h-full w-full flex-col justify-between overflow-hidden rounded-[12cqh] text-left transition" style={{ ...style, padding: '8cqh 8cqw', lineHeight: 1.15 }}>
        <span className="flex items-center justify-between gap-1">
          <span className="truncate font-semibold" style={{ color: 'var(--pos-text)', fontSize: fs(16, 11, 8, 16) }}>{label}</span>
          {open && <span className="shrink-0 rounded-full font-bold" style={{ fontSize: fs(11, 8, 7, 12), padding: '0 0.5em', background: 'var(--pos-accent)', color: 'var(--pos-on-accent)' }}>{count}</span>}
        </span>
        <span className="min-w-0">
          <span className="block truncate" style={{ color: 'var(--pos-mute)', fontSize: fs(12, 8.5, 7, 12) }}>{sub}</span>
          {open && <span className="block truncate font-semibold" style={{ color: 'var(--pos-accent-hi)', fontSize: fs(15, 10, 8, 16) }}>{money(total!)}</span>}
        </span>
      </button>
    )
  }
  return (
    <button {...(rest as object)} onClick={onClick} className={`relative flex w-full flex-col justify-between overflow-hidden text-left transition ${compact ? 'h-full rounded-2xl p-3' : 'min-h-[112px] rounded-2xl p-4'}`} style={style}>
      <span className="flex items-center justify-between">
        <span className={`truncate font-semibold ${compact ? 'text-base' : 'text-lg'}`} style={{ color: 'var(--pos-text)' }}>{label}</span>
        {open && <span className="rounded-full px-2 py-0.5 text-xs font-bold" style={{ background: 'var(--pos-accent)', color: 'var(--pos-on-accent)' }}>{count}</span>}
      </span>
      <span>
        <span className={`block truncate ${compact ? 'text-xs' : 'text-sm'}`} style={{ color: 'var(--pos-mute)' }}>{sub}</span>
        {open && <span className={`block font-semibold ${compact ? 'text-base' : 'mt-1 text-lg'}`} style={{ color: 'var(--pos-accent-hi)' }}>{money(total!)}</span>}
      </span>
    </button>
  )
}

function Btn({ children, solid, disabled, onClick }: { children: React.ReactNode; solid?: boolean; disabled?: boolean; onClick?: () => void }) {
  return (
    <button disabled={disabled} onClick={onClick}
      className="rounded-2xl px-4 py-3.5 text-base font-semibold tracking-tight transition hover:brightness-110 active:scale-[0.98] disabled:opacity-30 disabled:active:scale-100"
      style={solid
        ? { background: 'linear-gradient(180deg, var(--pos-accent-lo), var(--pos-accent))', color: C.ink, boxShadow: '0 6px 18px rgba(var(--pos-accent-rgb),.28), inset 0 1px 0 rgba(255,255,255,.25)' }
        : { background: 'rgba(255,255,255,.06)', border: '1px solid rgba(255,255,255,.09)', color: C.cream, boxShadow: 'inset 0 1px 0 rgba(255,255,255,.05)' }}>
      {children}
    </button>
  )
}

const ICON = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }

/** A table's actions: one main button (to a room), and three quick tiles with icons. */
function TableActions({ disabled, canSplit, onSlide, onPaid, onPhone, onSplit }: {
  disabled: boolean; canSplit: boolean; onSlide: () => void; onPaid: () => void; onPhone: () => void; onSplit: () => void
}) {
  const tile = 'group flex flex-col items-center justify-center gap-1.5 rounded-2xl px-2 py-3 text-sm font-semibold transition hover:brightness-125 active:scale-[0.97] disabled:opacity-30 disabled:active:scale-100'
  const tileStyle: React.CSSProperties = { background: 'rgba(255,255,255,.06)', border: '1px solid rgba(255,255,255,.09)', color: C.cream, boxShadow: 'inset 0 1px 0 rgba(255,255,255,.05)' }
  const iconWrap = 'flex h-9 w-9 items-center justify-center rounded-full'
  return (
    <div className="flex flex-col gap-2">
      <button disabled={disabled} onClick={onSlide}
        className="flex items-center justify-between rounded-2xl py-3.5 pl-4 pr-3 text-base font-semibold transition hover:brightness-110 active:scale-[0.98] disabled:opacity-30"
        style={{ background: 'var(--pos-slide-bg)', color: 'var(--pos-slide-ink)', boxShadow: '0 6px 18px var(--pos-slide-glow), inset 0 1px 0 rgba(255,255,255,.25)' }}>
        <span className="flex items-center gap-2.5">
          <svg width="20" height="20" viewBox="0 0 24 24" {...ICON}><path d="M3 20h18M5 20V9l7-5 7 5v11" /><path d="M10 20v-5h4v5" /></svg>
          Slide to room
        </span>
        <span className="flex h-8 w-8 items-center justify-center rounded-full" style={{ background: 'var(--pos-slide-dot)' }}>
          <svg width="16" height="16" viewBox="0 0 24 24" {...ICON} strokeWidth={2.2}><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        </span>
      </button>
      <div className="grid grid-cols-3 gap-2">
        <button disabled={disabled} onClick={onPaid} className={tile} style={tileStyle}>
          <span className={iconWrap} style={{ background: 'rgba(var(--pos-accent-hi-rgb),.16)', color: C.oliveHi }}>
            <svg width="18" height="18" viewBox="0 0 24 24" {...ICON}><rect x="2.5" y="6" width="19" height="12" rx="2" /><circle cx="12" cy="12" r="2.6" /><path d="M6 9.5v.01M18 14.5v.01" /></svg>
          </span>
          Pay cash
        </button>
        <button disabled={disabled} onClick={onPhone} className={tile} style={tileStyle}>
          <span className={iconWrap} style={{ background: 'rgba(120,190,200,.14)', color: '#9fd3da' }}>
            <svg width="18" height="18" viewBox="0 0 24 24" {...ICON}><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><path d="M14 14h2v2M20 14v.01M14 20h6v-3M17 17v.01" /></svg>
          </span>
          <span className="leading-tight">Pay by phone<span className="block text-[11px] font-normal" style={{ color: C.mute }}>QR · link</span></span>
        </button>
        <button disabled={disabled || !canSplit} onClick={onSplit} className={tile} style={tileStyle}>
          <span className={iconWrap} style={{ background: 'rgba(230,190,120,.14)', color: '#e8c98f' }}>
            <svg width="18" height="18" viewBox="0 0 24 24" {...ICON}><path d="M12 4v6M12 10l-6 10M12 10l6 10" /><circle cx="12" cy="4" r="1.2" /></svg>
          </span>
          Split bill
        </button>
      </div>
    </div>
  )
}

