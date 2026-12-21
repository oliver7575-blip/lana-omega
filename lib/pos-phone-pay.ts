/**
 * Bar POS "Pay by phone": the guest scans a QR code and pays a table (or their part of it) on a Stripe payment
 * page — card, Apple Pay / Google Pay or Stripe Link. The items being paid sit in their own tab with status
 * 'awaiting_payment'; paid → 'paid'; expired or cancelled → the items go back onto the table.
 */
import type { createServiceClient } from './supabase/service'
import { stripe, stripeFor, toCents } from './stripe'
import { appHost } from './payments/backend-omega'

type DB = ReturnType<typeof createServiceClient>
export interface PayItem { itemId: string; name: string; category: string; price: number; quantity: number }

const total = (items: PayItem[]) => Math.round(items.reduce((s, i) => s + Number(i.price) * i.quantity, 0) * 100) / 100

/** Puts these items in an 'awaiting_payment' tab and opens a Stripe payment page for them (30 minutes). */
export async function startPhonePayment(db: DB, tenantId: string, slot: number, items: PayItem[],
  paidEarlier?: { credit: number; method: string | null; from: string | null }): Promise<
  { ok: true; tabId: string; url: string; amount: number; expiresAt: string } | { ok: false; status: number; message: string }
> {
  // A reopened bill's earlier (non-cash) payment is taken off: the guest pays only the rest.
  const credit = Math.max(0, Number(paidEarlier?.credit ?? 0))
  const amount = Math.round((total(items) - credit) * 100) / 100
  if (credit > 0 && amount <= 0) return { ok: false, status: 400, message: 'Nothing left to pay — this table was already paid. Tap Paid to close it.' }
  if (!(amount >= 10)) return { ok: false, status: 400, message: 'The amount is too small to pay by phone (minimum $10).' }
  const keys = await stripeFor(tenantId)
  if (!keys) return { ok: false, status: 400, message: 'Stripe is not connected — add the keys under Integrations → Payments (Stripe).' }
  const { data: tenant } = await db.from('tenants').select('name').eq('id', tenantId).single()

  const { data: payTab, error } = await db.from('pos_tabs').insert({
    tenant_id: tenantId, kind: 'table', slot, items, status: 'awaiting_payment', note: 'Pay by phone', pay_amount: amount,
    ...(credit > 0 ? { credit, credit_method: paidEarlier?.method ?? null, credit_from: paidEarlier?.from ?? null } : {}),
  }).select('id').single()
  if (error || !payTab) return { ok: false, status: 500, message: error?.message ?? 'Could not start the payment' }

  const expires = Math.floor(Date.now() / 1000) + 31 * 60
  try {
    const s = await stripe<{ id: string; url: string; expires_at: number }>(keys, 'POST', '/checkout/sessions', {
      mode: 'payment',
      line_items: credit > 0
        // With an earlier payment the items can't be listed at full price: one line for what is still due.
        ? [{ quantity: 1, price_data: { currency: 'mxn', unit_amount: toCents(amount), product_data: { name: `Table ${slot} · balance (already paid ${credit.toFixed(2)})` } } }]
        : items.map((i) => ({
          quantity: i.quantity,
          price_data: { currency: 'mxn', unit_amount: toCents(Number(i.price)), product_data: { name: i.name } },
        })),
      success_url: `https://${appHost()}/pay/thanks`,
      expires_at: expires,
      // Instant methods only (cards, wallets, Link): the table should close while the guest is still there.
      excluded_payment_method_types: ['oxxo', 'customer_balance'],
      submit_type: 'pay',
      custom_text: { submit: { message: `${tenant?.name ?? 'Bar'} · Table ${slot}` } },
      metadata: { tenant_id: tenantId, kind: 'pos_tab', pos_tab_id: payTab.id },
      payment_intent_data: { metadata: { tenant_id: tenantId, kind: 'pos_tab', pos_tab_id: payTab.id }, description: `${tenant?.name ?? 'Bar'} · Table ${slot}` },
    }, `pos-tab-${payTab.id}`)
    const expiresAt = new Date(s.expires_at * 1000).toISOString()
    await db.from('pos_tabs').update({ pay_session_id: s.id, pay_url: s.url, pay_expires_at: expiresAt }).eq('id', payTab.id)
    return { ok: true, tabId: payTab.id, url: s.url, amount, expiresAt }
  } catch (e) {
    // Could not open the payment page: drop the payment tab (the items were never taken off the table).
    await db.from('pos_tabs').update({ status: 'void', note: 'Pay by phone · could not start', closed_at: new Date().toISOString() }).eq('id', payTab.id)
    return { ok: false, status: 502, message: (e as Error).message.replace(/^Stripe \d+: /, '') }
  }
}

/** Items of an awaiting payment go back onto the table's open tab (merged), and the payment tab is closed. */
async function returnToTable(db: DB, tenantId: string, payTabId: string) {
  const { data: pay } = await db.from('pos_tabs').select('slot, items, status, credit, credit_method, credit_from').eq('id', payTabId).eq('tenant_id', tenantId).maybeSingle()
  if (!pay || pay.status !== 'awaiting_payment') return
  const { data: open } = await db.from('pos_tabs').select('id, items, credit').eq('tenant_id', tenantId).eq('kind', 'table').eq('slot', pay.slot).eq('status', 'open').maybeSingle()
  // An earlier payment that came along goes back to the table too.
  const credit = Math.round((Number(open?.credit ?? 0) + Number(pay.credit ?? 0)) * 100) / 100
  const creditFields = Number(pay.credit ?? 0) > 0 ? { credit, credit_method: pay.credit_method, credit_from: pay.credit_from } : {}
  const merged: PayItem[] = ((open?.items as PayItem[] | undefined) ?? []).map((i) => ({ ...i }))
  for (const it of (pay.items as PayItem[]) ?? []) {
    const hit = merged.find((m) => m.itemId === it.itemId)
    if (hit) hit.quantity += it.quantity
    else merged.push({ ...it })
  }
  if (open) await db.from('pos_tabs').update({ items: merged, ...creditFields }).eq('id', open.id)
  else await db.from('pos_tabs').insert({ tenant_id: tenantId, kind: 'table', slot: pay.slot, items: merged, ...creditFields })
  await db.from('pos_tabs').update({ status: 'void', note: 'Pay by phone · not paid, items back on the table', closed_at: new Date().toISOString() })
    .eq('id', payTabId).eq('status', 'awaiting_payment')
}

/** Reads the payment page at Stripe and settles the tab: paid / still waiting / expired (items back). */
export async function checkPhonePayment(db: DB, tenantId: string, payTabId: string): Promise<'paid' | 'waiting' | 'returned' | 'unknown'> {
  const { data: tab } = await db.from('pos_tabs').select('id, status, pay_session_id, pay_amount, credit').eq('id', payTabId).eq('tenant_id', tenantId).maybeSingle()
  if (!tab) return 'unknown'
  if (tab.status === 'paid') return 'paid'
  if (tab.status !== 'awaiting_payment') return 'returned'
  if (!tab.pay_session_id) return 'waiting'
  const keys = await stripeFor(tenantId)
  if (!keys) return 'unknown'
  const s = await stripe<{ status: string; payment_status: string; amount_total: number; payment_intent: string | null; metadata?: Record<string, string> }>(
    keys, 'GET', `/checkout/sessions/${encodeURIComponent(tab.pay_session_id)}`)
  if (s.metadata?.pos_tab_id !== tab.id) return 'unknown'
  if (s.payment_status === 'paid') {
    if (Math.abs(s.amount_total - toCents(Number(tab.pay_amount))) > 1) return 'unknown'
    await db.from('pos_tabs').update({
      status: 'paid', closed_at: new Date().toISOString(),
      note: `Paid · phone (Stripe${s.payment_intent ? ` ${s.payment_intent}` : ''})`,
      // The bill's full value: what was paid now plus any earlier payment that came along with a reopened bill.
      paid_method: 'stripe', paid_amount: Math.round((Number(tab.pay_amount) + Number(tab.credit ?? 0)) * 100) / 100, pay_intent: s.payment_intent,
    }).eq('id', tab.id).eq('status', 'awaiting_payment')
    return 'paid'
  }
  if (s.status === 'expired') {
    await returnToTable(db, tenantId, tab.id)
    return 'returned'
  }
  return 'waiting'
}

/** Staff cancel a QR payment that hasn't been paid: close the page at Stripe and put the items back. */
export async function cancelPhonePayment(db: DB, tenantId: string, payTabId: string): Promise<'paid' | 'returned' | 'unknown'> {
  const state = await checkPhonePayment(db, tenantId, payTabId)
  if (state === 'paid' || state === 'returned') return state
  const { data: tab } = await db.from('pos_tabs').select('pay_session_id').eq('id', payTabId).eq('tenant_id', tenantId).maybeSingle()
  const keys = await stripeFor(tenantId)
  if (keys && tab?.pay_session_id) {
    try {
      await stripe(keys, 'POST', `/checkout/sessions/${encodeURIComponent(tab.pay_session_id)}/expire`)
    } catch {
      // Paid at the very last moment? Check again before giving the items back.
      if ((await checkPhonePayment(db, tenantId, payTabId)) === 'paid') return 'paid'
    }
  }
  await returnToTable(db, tenantId, payTabId)
  return 'returned'
}
