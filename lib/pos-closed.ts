/**
 * Bar POS "Closed bills": refund a paid table bill (whole or per line) and reopen it onto its table.
 * Bills paid by phone (Stripe) are refunded to the guest's card at Stripe; cash / card-terminal / transfer bills
 * are only recorded here — staff hand the money back themselves.
 */
import type { createServiceClient } from './supabase/service'
import { stripe, stripeFor, toCents } from './stripe'

type DB = ReturnType<typeof createServiceClient>
interface Line { itemId: string; name: string; category?: string; price: number; quantity: number }
export interface Refund { at: string; by: string | null; amount: number; lines: number[]; method: string; stripe_refund?: string }

const r2 = (n: number) => Math.round(n * 100) / 100

async function load(db: DB, tenantId: string, id: string) {
  const { data } = await db.from('pos_tabs')
    .select('id, kind, slot, items, status, paid_method, paid_amount, pay_intent, refunded_amount, refunded_lines, refunds, credit, credit_method')
    .eq('id', id).eq('tenant_id', tenantId).maybeSingle()
  return data
}

/** Refunds one line (index into items) or everything not refunded yet. */
export async function refundBill(db: DB, tenantId: string, id: string, line: number | undefined, by: string):
  Promise<{ ok: true; amount: number } | { ok: false; status: number; message: string }> {
  const t = await load(db, tenantId, id)
  if (!t) return { ok: false, status: 404, message: 'Bill not found.' }
  // A reopened bill paid by phone (QR / link) kept its payment as "already paid" on the table: it can still be refunded,
  // as long as that payment is still sitting on an open tab (not yet used to settle a later bill).
  const reopened = t.status === 'reopened'
  if (t.status !== 'paid' && !reopened) return { ok: false, status: 400, message: 'Only paid bills can be refunded.' }
  let holder: { id: string; credit: number } | null = null
  if (reopened) {
    if ((t.paid_method ?? 'cash') === 'cash') return { ok: false, status: 400, message: 'A cash bill was already refunded when it was reopened.' }
    if (typeof line === 'number') return { ok: false, status: 400, message: 'Refund the whole payment.' }
    const { data: h } = await db.from('pos_tabs').select('id, credit').eq('tenant_id', tenantId).eq('credit_from', id).in('status', ['open']).gt('credit', 0).maybeSingle()
    if (!h) return { ok: false, status: 409, message: 'This payment was already used to settle the table\'s later bill — refund that bill instead.' }
    holder = { id: h.id as string, credit: Number(h.credit) }
  }
  const items = (t.items as Line[]) ?? []
  const done = new Set<number>((t.refunded_lines as number[]) ?? [])
  const todo = typeof line === 'number' ? [line] : items.map((_, i) => i).filter((i) => !done.has(i) || reopened)
  if (todo.some((i) => !Number.isInteger(i) || i < 0 || i >= items.length)) return { ok: false, status: 400, message: 'Unknown line.' }
  if (!reopened && todo.some((i) => done.has(i))) return { ok: false, status: 409, message: 'That line is already refunded.' }
  if (!todo.length) return { ok: false, status: 400, message: 'Everything on this bill is already refunded.' }

  const paid = Number(t.paid_amount ?? 0)
  const left = r2(paid - Number(t.refunded_amount ?? 0))
  const amount = reopened ? Math.min(left, r2(holder!.credit)) : Math.min(left, r2(todo.reduce((s, i) => s + Number(items[i].price) * items[i].quantity, 0)))
  if (!(amount > 0)) return { ok: false, status: 400, message: 'Nothing left to refund on this bill.' }

  const method = t.paid_method ?? 'cash'
  let stripeRefund: string | undefined
  if (method === 'stripe') {
    if (!t.pay_intent) return { ok: false, status: 400, message: "This phone payment has no Stripe payment reference, so it can't be refunded here. Refund it in the Stripe dashboard." }
    const keys = await stripeFor(tenantId)
    if (!keys) return { ok: false, status: 400, message: 'Stripe is not connected.' }
    try {
      const rf = await stripe<{ id: string; status: string }>(keys, 'POST', '/refunds', {
        payment_intent: t.pay_intent, amount: toCents(amount),
        metadata: { tenant_id: tenantId, kind: 'pos_tab_refund', pos_tab_id: id, lines: todo.join(',') },
      }, `pos-refund-${id}-${todo.join('-')}`)
      if (rf.status === 'failed' || rf.status === 'canceled') return { ok: false, status: 502, message: `Stripe could not refund (${rf.status}).` }
      stripeRefund = rf.id
    } catch (e) {
      return { ok: false, status: 502, message: (e as Error).message.replace(/^Stripe \d+: /, '') }
    }
  }
  const entry: Refund = { at: new Date().toISOString(), by: by || null, amount, lines: todo, method, ...(stripeRefund ? { stripe_refund: stripeRefund } : {}) }
  const { error } = await db.from('pos_tabs').update({
    refunded_lines: [...done, ...todo].sort((a, b) => a - b),
    refunded_amount: r2(Number(t.refunded_amount ?? 0) + amount),
    refunds: [...((t.refunds as Refund[]) ?? []), entry],
  }).eq('id', id).eq('status', reopened ? 'reopened' : 'paid')
  if (error) return { ok: false, status: 500, message: `Refunded${stripeRefund ? ' at Stripe' : ''}, but the bill could not be updated: ${error.message}` }
  if (holder) {
    // The table no longer has this as "already paid": it owes the full amount again.
    const left2 = r2(holder.credit - amount)
    await db.from('pos_tabs').update(left2 > 0 ? { credit: left2 } : { credit: 0, credit_method: null, credit_from: null }).eq('id', holder.id)
  }
  return { ok: true, amount }
}

/**
 * Reopens a paid table bill: the items not refunded go back onto the table's open tab (merged).
 * - Paid in cash: the cash is refunded automatically (recorded on the bill — hand the money back), so the table owes everything again.
 * - Paid by phone (Stripe / QR), card terminal or transfer: the payment is NOT refunded. It travels with the table as
 *   "already paid" (credit), so the guest only pays what is added after reopening and is never charged twice.
 */
export async function reopenBill(db: DB, tenantId: string, id: string, by: string):
  Promise<{ ok: true; slot: number; refunded: number; credit: number } | { ok: false; status: number; message: string }> {
  const t = await load(db, tenantId, id)
  if (!t) return { ok: false, status: 404, message: 'Bill not found.' }
  if (t.status !== 'paid') return { ok: false, status: 400, message: 'Only paid bills can be reopened.' }
  if (t.kind !== 'table') return { ok: false, status: 400, message: 'Only table bills can be reopened.' }
  const items = (t.items as Line[]) ?? []
  const done = new Set<number>((t.refunded_lines as number[]) ?? [])
  const back = items.filter((_, i) => !done.has(i))
  if (!back.length) return { ok: false, status: 400, message: 'Everything on this bill was refunded — nothing to put back.' }

  const standing = r2(Number(t.paid_amount ?? 0) - Number(t.refunded_amount ?? 0))
  const earlierCredit = r2(Number(t.credit ?? 0)) // part of this bill that was itself paid earlier (non-cash) and carried over
  const method = (t.paid_method as string) || 'cash'
  let refunded = 0, carry = 0, carryMethod: string | null = null
  if (method === 'cash') {
    // Cash: refund what was paid in cash at this bill; an earlier non-cash part keeps travelling with the table.
    refunded = Math.max(0, r2(standing - earlierCredit))
    carry = Math.min(earlierCredit, standing)
    carryMethod = (t.credit_method as string) || null
    if (refunded > 0) {
      const entry: Refund = { at: new Date().toISOString(), by: by || null, amount: refunded, lines: [], method: 'cash' }
      await db.from('pos_tabs').update({
        refunded_amount: r2(Number(t.refunded_amount ?? 0) + refunded),
        refunds: [...((t.refunds as Refund[]) ?? []), entry],
      }).eq('id', id)
    }
  } else {
    carry = Math.max(0, standing)
    carryMethod = method
  }

  const { data: open } = await db.from('pos_tabs').select('id, items, credit, credit_method').eq('tenant_id', tenantId).eq('kind', 'table').eq('slot', t.slot).eq('status', 'open').maybeSingle()
  const merged: Line[] = ((open?.items as Line[] | undefined) ?? []).map((i) => ({ ...i }))
  for (const it of back) {
    const hit = merged.find((m) => m.itemId === it.itemId)
    if (hit) hit.quantity += it.quantity
    else merged.push({ ...it })
  }
  const oldCredit = r2(Number(open?.credit ?? 0))
  const credit = r2(oldCredit + carry)
  const creditMethod = carry > 0 ? (oldCredit > 0 && open?.credit_method && open.credit_method !== carryMethod ? 'mixed' : carryMethod) : (open?.credit_method as string | null) ?? null
  const creditFields = credit > 0 ? { credit, credit_method: creditMethod, credit_from: id } : {}
  const { error } = open
    ? await db.from('pos_tabs').update({ items: merged, ...creditFields }).eq('id', open.id)
    : await db.from('pos_tabs').insert({ tenant_id: tenantId, kind: 'table', slot: t.slot, items: merged, ...creditFields })
  if (error) return { ok: false, status: 500, message: error.message }
  await db.from('pos_tabs').update({ status: 'reopened', reopened_at: new Date().toISOString() }).eq('id', id)
  return { ok: true, slot: t.slot, refunded, credit: carry }
}
