import { NextResponse } from 'next/server'
import { createCharge } from '@/lib/pos-charge'
import { posCaller } from '@/lib/pos-auth'
import { startPhonePayment } from '@/lib/pos-phone-pay'
import { getTables } from '@/lib/pos-tables'
import { omegaInHouseGuests, usesOmegaPms } from '@/lib/pos-omega'
import type { TabItem } from '../route'

export const maxDuration = 30

type Action =
  | { action: 'move'; toSlot: number; reservationId?: string }
  | { action: 'move_table'; toSlot: number }
  | { action: 'paid'; method?: string }
  | { action: 'take'; lines: { itemId: string; quantity: number }[]; then: 'paid' | 'room'; method?: string; toSlot?: number; reservationId?: string }
  | { action: 'void' }
  | { action: 'phone'; lines?: { itemId: string; quantity: number }[] }
  | { action: 'charge'; reservationId?: string; guestName?: string; room?: string }

/** What can be done with one open tab: slide a table tab onto a room, mark it paid, void it, or charge a room tab to the guest's bill. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const { id } = await params
  const b = (await req.json().catch(() => ({}))) as Action
  const { data: tab } = await c.db.from('pos_tabs').select('*, credit, credit_method, credit_from').eq('id', id).eq('tenant_id', c.tenantId).eq('status', 'open').maybeSingle()
  if (!tab) return NextResponse.json({ error: 'This tab is already closed.' }, { status: 404 })
  const items = (tab.items as TabItem[]) ?? []
  // Already paid earlier (a reopened bill paid by phone, card terminal or transfer): taken off what is still due.
  const credit = Math.round(Number(tab.credit ?? 0) * 100) / 100
  const paidEarlierMsg = `This table already has an earlier payment of $${credit.toFixed(2)} — settle it here with Paid or Pay by phone (whole table).`
  const close = (status: string, note?: string, extra: Record<string, unknown> = {}) =>
    c.db.from('pos_tabs').update({ status, closed_at: new Date().toISOString(), note: note ?? null, closed_by: c.email || null, ...extra }).eq('id', id)
  // How a bill was settled at the bar (shown and refunded under Closed bills).
  const method = (m?: string) => { const v = String(m ?? '').toLowerCase(); return v.includes('card') ? 'card' : v.includes('transfer') ? 'transfer' : 'cash' }
  /** A table bill may only go onto a room whose guest is checked in right now (Omega PMS checks the reservation). */
  const roomGuestError = async (toSlot: number, reservationId?: string): Promise<string | null> => {
    if (!reservationId) return `Room ${toSlot} has no checked-in guest.`
    if (!(await usesOmegaPms(c.db, c.tenantId))) return null
    const inHouse = await omegaInHouseGuests(c.db, c.tenantId)
    return inHouse.some((g) => g.reservationID === reservationId) ? null : `Room ${toSlot}'s guest is not checked in.`
  }
  const sum = (list: TabItem[]) => Math.round(list.reduce((s, i) => s + Number(i.price) * i.quantity, 0) * 100) / 100

  if (b.action === 'void') {
    await close('void')
    return NextResponse.json({ ok: true })
  }

  if (b.action === 'paid') {
    if (tab.kind !== 'table') return NextResponse.json({ error: 'Room tabs are charged to the room.' }, { status: 400 })
    await close('paid', b.method ? `Paid · ${String(b.method).slice(0, 80)}` : undefined, { paid_method: method(b.method), paid_amount: sum(items) })
    return NextResponse.json({ ok: true })
  }

  // Pay by phone (QR code → Stripe): the whole table, or the items one person pays (lines). The items wait in their
  // own tab until Stripe confirms; if the page expires or is cancelled they go back onto the table.
  if (b.action === 'phone') {
    if (tab.kind !== 'table') return NextResponse.json({ error: 'Room tabs are charged to the room.' }, { status: 400 })
    const want = (b.lines ?? []).filter((l) => l.quantity > 0)
    if (credit > 0 && want.length) return NextResponse.json({ error: paidEarlierMsg }, { status: 409 })
    const remaining: TabItem[] = items.map((i) => ({ ...i }))
    let paying: TabItem[]
    if (want.length) {
      paying = []
      for (const l of want) {
        const it = remaining.find((r) => r.itemId === l.itemId)
        const q = Math.floor(Number(l.quantity))
        if (!it || !(q >= 1) || q > it.quantity) return NextResponse.json({ error: 'The tab changed — please try again.' }, { status: 409 })
        it.quantity -= q
        paying.push({ ...it, quantity: q })
      }
    } else {
      paying = remaining.filter((r) => r.quantity > 0).map((r) => ({ ...r }))
      remaining.forEach((r) => (r.quantity = 0))
    }
    if (!paying.length) return NextResponse.json({ error: 'Nothing to pay on this table.' }, { status: 400 })
    const rest = remaining.filter((r) => r.quantity > 0)
    // Open the payment first; only when that worked are the items taken off the table (so they can't be charged twice).
    const r = await startPhonePayment(c.db, c.tenantId, tab.slot as number, paying,
      credit > 0 ? { credit, method: (tab.credit_method as string | null) ?? null, from: (tab.credit_from as string | null) ?? null } : undefined)
    if (!r.ok) return NextResponse.json({ error: r.message }, { status: r.status })
    if (rest.length) await c.db.from('pos_tabs').update({ items: rest }).eq('id', id)
    else await close('moved', 'Pay by phone')
    return NextResponse.json({ ok: true, payTabId: r.tabId, url: r.url, amount: r.amount, expiresAt: r.expiresAt, remaining: rest.length })
  }

  // Split bill: take some items off a table tab and either mark them paid (cash/card) or put them on a room's tab.
  // Repeat until the table is empty. Each paid part is kept as its own closed tab, so the sales report stays exact.
  if (b.action === 'take') {
    if (tab.kind !== 'table') return NextResponse.json({ error: 'Only table tabs can be split.' }, { status: 400 })
    if (credit > 0) return NextResponse.json({ error: paidEarlierMsg }, { status: 409 })
    const want = (b.lines ?? []).filter((l) => l.quantity > 0)
    if (!want.length) return NextResponse.json({ error: 'Pick the items for this part of the bill.' }, { status: 400 })
    const remaining: TabItem[] = items.map((i) => ({ ...i }))
    const taken: TabItem[] = []
    for (const l of want) {
      const it = remaining.find((r) => r.itemId === l.itemId)
      const q = Math.floor(Number(l.quantity))
      if (!it || !(q >= 1) || q > it.quantity) return NextResponse.json({ error: 'The tab changed — please try again.' }, { status: 409 })
      it.quantity -= q
      taken.push({ ...it, quantity: q })
    }
    const rest = remaining.filter((r) => r.quantity > 0)

    if (b.then === 'room') {
      const toSlot = Number(b.toSlot)
      if (!(toSlot >= 1 && toSlot <= 8)) return NextResponse.json({ error: 'Pick a room.' }, { status: 400 })
      const gErr = await roomGuestError(toSlot, b.reservationId)
      if (gErr) return NextResponse.json({ error: gErr }, { status: 409 })
      const { data: room } = await c.db.from('pos_tabs').select('id, items').eq('tenant_id', c.tenantId).eq('kind', 'room').eq('slot', toSlot).eq('status', 'open').maybeSingle()
      const merged: TabItem[] = ((room?.items as TabItem[] | undefined) ?? []).map((i) => ({ ...i }))
      for (const it of taken) {
        const hit = merged.find((m) => m.itemId === it.itemId)
        if (hit) hit.quantity += it.quantity
        else merged.push({ ...it })
      }
      const { error } = room
        ? await c.db.from('pos_tabs').update({ items: merged }).eq('id', room.id)
        : await c.db.from('pos_tabs').insert({ tenant_id: c.tenantId, kind: 'room', slot: toSlot, items: merged })
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    } else {
      const { error } = await c.db.from('pos_tabs').insert({
        tenant_id: c.tenantId, kind: 'table', slot: tab.slot, items: taken, status: 'paid',
        note: `Split · paid${b.method ? ` · ${String(b.method).slice(0, 20)}` : ''}`, closed_at: new Date().toISOString(),
        paid_method: method(b.method), paid_amount: sum(taken), closed_by: c.email || null,
      })
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    }
    if (rest.length) await c.db.from('pos_tabs').update({ items: rest }).eq('id', id)
    // The last part was taken off the table: the now-empty table tab is just closed (the part has its own bill).
    else await close('moved', 'Split — last part')
    return NextResponse.json({ ok: true, remaining: rest.length })
  }

  if (b.action === 'move') {
    if (credit > 0) return NextResponse.json({ error: paidEarlierMsg }, { status: 409 })
    const toSlot = Number(b.toSlot)
    if (tab.kind !== 'table' || !(toSlot >= 1 && toSlot <= 8)) return NextResponse.json({ error: 'Only a table tab can slide onto a room.' }, { status: 400 })
    const gErr = await roomGuestError(toSlot, b.reservationId)
    if (gErr) return NextResponse.json({ error: gErr }, { status: 409 })
    const { data: room } = await c.db.from('pos_tabs').select('id, items').eq('tenant_id', c.tenantId).eq('kind', 'room').eq('slot', toSlot).eq('status', 'open').maybeSingle()
    const merged: TabItem[] = ((room?.items as TabItem[] | undefined) ?? []).map((i) => ({ ...i }))
    for (const it of items) {
      const hit = merged.find((m) => m.itemId === it.itemId)
      if (hit) hit.quantity += it.quantity
      else merged.push({ ...it })
    }
    if (room) {
      const { error } = await c.db.from('pos_tabs').update({ items: merged }).eq('id', room.id)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    } else {
      const { error } = await c.db.from('pos_tabs').insert({ tenant_id: c.tenantId, kind: 'room', slot: toSlot, items: merged })
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    }
    await close('moved', `Moved to room ${toSlot}`)
    return NextResponse.json({ ok: true })
  }

  // A table's tab dragged onto another table: its items join that table's tab (one is opened if it has none).
  if (b.action === 'move_table') {
    const toSlot = Number(b.toSlot)
    // A table's tab, or a room's open tab dragged back onto a table.
    if (tab.kind !== 'table' && tab.kind !== 'room') return NextResponse.json({ error: 'Only a table or room tab can move to a table.' }, { status: 400 })
    if (!Number.isInteger(toSlot) || (tab.kind === 'table' && toSlot === tab.slot)) return NextResponse.json({ error: 'Pick another table.' }, { status: 400 })
    const tables = await getTables(c.db, c.tenantId)
    const target = tables.find((t) => t.slot === toSlot)
    if (!target) return NextResponse.json({ error: 'That table does not exist.' }, { status: 400 })
    const { data: other } = await c.db.from('pos_tabs').select('id, items, credit, credit_method').eq('tenant_id', c.tenantId).eq('kind', 'table').eq('slot', toSlot).eq('status', 'open').maybeSingle()
    // An earlier payment travels with the items to the other table.
    const movedCredit = credit > 0 ? {
      credit: Math.round((Number(other?.credit ?? 0) + credit) * 100) / 100,
      credit_method: Number(other?.credit ?? 0) > 0 && other?.credit_method !== tab.credit_method ? 'mixed' : tab.credit_method,
      credit_from: tab.credit_from,
    } : {}
    const merged: TabItem[] = ((other?.items as TabItem[] | undefined) ?? []).map((i) => ({ ...i }))
    for (const it of items) {
      const hit = merged.find((m) => m.itemId === it.itemId)
      if (hit) hit.quantity += it.quantity
      else merged.push({ ...it })
    }
    const { error } = other
      ? await c.db.from('pos_tabs').update({ items: merged, ...movedCredit }).eq('id', other.id)
      : await c.db.from('pos_tabs').insert({ tenant_id: c.tenantId, kind: 'table', slot: toSlot, items: merged, ...movedCredit })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    await close('moved', `Moved to ${target.name}`)
    return NextResponse.json({ ok: true, to: target.name })
  }

  if (b.action === 'charge') {
    if (tab.kind !== 'room') return NextResponse.json({ error: 'Slide a table tab onto a room first.' }, { status: 400 })
    if (!b.reservationId) return NextResponse.json({ error: 'Choose which guest this room belongs to.' }, { status: 400 })
    if (!items.length) return NextResponse.json({ error: 'The tab is empty.' }, { status: 400 })
    const resp = await createCharge(c, {
      reservationId: b.reservationId,
      guestName: b.guestName,
      room: b.room ?? `Room ${tab.slot}`,
      requestId: `tab-${id}`,
      lines: items.map((i) => ({ itemId: i.itemId, name: i.name, category: i.category, price: i.price, quantity: i.quantity })),
    })
    if (!resp.ok) return resp
    await close('charged')
    return NextResponse.json({ ok: true, ...(await resp.json()) })
  }
  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
