import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { stripe, stripeFor, verifyStripeSignature } from '@/lib/stripe'
import { checkPhonePayment } from '@/lib/pos-phone-pay'
import { pmsForTenant } from '@/lib/pms'
import { paymentBackendFor } from '@/lib/payments/backend'
import { loadPaymentContext, pollPayment, type PaymentRequestRow } from '@/lib/payments/service'

export const maxDuration = 60

/**
 * Stripe webhook (checkout.session.completed / .expired / async_payment_*). The event is only a
 * trigger: the payment link is then checked against Stripe and the guest bill exactly like the
 * regular check, so a forged or replayed event can never mark anything paid.
 */
export async function POST(req: Request, ctx: { params: Promise<{ tenantId: string }> }) {
  const { tenantId } = await ctx.params
  const keys = await stripeFor(tenantId).catch(() => null)
  const payload = await req.text()
  if (!keys?.webhookSecret || !verifyStripeSignature(payload, req.headers.get('stripe-signature'), keys.webhookSecret)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 })
  }
  const event = JSON.parse(payload) as { type?: string; data?: { object?: { id?: string; object?: string; metadata?: Record<string, string> } } }
  const obj = event.data?.object
  const db = createServiceClient()

  // Refund that failed or was cancelled at the bank: take it off the guest bill again (state read fresh from Stripe).
  if (obj?.object === 'refund' && obj.id) {
    const r = await stripe<{ id: string; status: string; failure_reason?: string | null }>(keys, 'GET', `/refunds/${obj.id}`).catch(() => null)
    if (r && (r.status === 'failed' || r.status === 'canceled')) {
      const { data: line } = await db.from('pms_folio_lines').update({ voided: true }).eq('tenant_id', tenantId).eq('external_ref', r.id).eq('voided', false)
        .select('reservation_id').maybeSingle()
      if (line) {
        await db.from('pms_reservation_events').insert({
          tenant_id: tenantId, reservation_id: line.reservation_id, event_type: 'stripe_refund_failed',
          detail: `Refund ${r.status}${r.failure_reason ? ` (${r.failure_reason})` : ''} — taken off the bill`, by_whom: 'Stripe',
        })
      }
    }
    return NextResponse.json({ ok: true, refund: r?.status ?? 'unknown' })
  }
  if (obj?.object !== 'checkout.session' || !obj.id) return NextResponse.json({ ok: true, ignored: event.type })

  // Bar POS "Pay by phone": settle the table (state read fresh from Stripe).
  if (obj.metadata?.kind === 'pos_tab' && obj.metadata.pos_tab_id) {
    const state = await checkPhonePayment(db, tenantId, obj.metadata.pos_tab_id)
    return NextResponse.json({ ok: true, pos: state })
  }
  const { data: row } = await db.from('payment_requests').select('*').eq('tenant_id', tenantId).eq('link_id', obj.id).maybeSingle()
  if (!row) {
    // Ours (our metadata) but not saved yet — the event beat our own save: let Stripe retry shortly.
    if (obj.metadata?.tenant_id === tenantId) return NextResponse.json({ error: 'Payment not recorded yet, retry' }, { status: 409 })
    return NextResponse.json({ ok: true, ignored: 'unknown session' })
  }
  const be = await paymentBackendFor(await pmsForTenant(db, tenantId))
  if (!be) return NextResponse.json({ ok: true, ignored: 'no payment backend' })
  const result = await pollPayment(db, be, await loadPaymentContext(db, tenantId), row as PaymentRequestRow)
  return NextResponse.json({ ok: true, status: result.status })
}
