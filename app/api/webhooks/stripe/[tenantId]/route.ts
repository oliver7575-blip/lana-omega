import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { stripeFor, verifyStripeSignature } from '@/lib/stripe'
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
  const event = JSON.parse(payload) as { type?: string; data?: { object?: { id?: string; object?: string } } }
  const obj = event.data?.object
  if (obj?.object !== 'checkout.session' || !obj.id) return NextResponse.json({ ok: true, ignored: event.type })

  const db = createServiceClient()
  const { data: row } = await db.from('payment_requests').select('*').eq('tenant_id', tenantId).eq('link_id', obj.id).maybeSingle()
  if (!row) return NextResponse.json({ ok: true, ignored: 'unknown session' })
  const be = await paymentBackendFor(await pmsForTenant(db, tenantId))
  if (!be) return NextResponse.json({ ok: true, ignored: 'no payment backend' })
  const result = await pollPayment(db, be, await loadPaymentContext(db, tenantId), row as PaymentRequestRow)
  return NextResponse.json({ ok: true, status: result.status })
}
