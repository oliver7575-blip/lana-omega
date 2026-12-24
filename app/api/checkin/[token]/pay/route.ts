import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { loadCheckinByToken } from '@/lib/pms-checkin'
import { pmsForTenant } from '@/lib/pms'
import { paymentBackendFor } from '@/lib/payments/backend'
import { createPaymentLink, loadPaymentContext } from '@/lib/payments/service'

export const maxDuration = 60

/** Public: the guest pays the balance from the check-in page → a Stripe payment page (the amount comes from the bill, never the guest). */
export async function POST(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const db = createServiceClient()
  const x = await loadCheckinByToken(db, token)
  if (!x) return NextResponse.json({ error: 'This check-in link is not valid.' }, { status: 404 })
  const { checkin: ck, reservation: r, totals } = x
  if (r.ota_collects || totals.balance <= 0.004) return NextResponse.json({ error: 'There is nothing to pay.' }, { status: 409 })
  const be = await paymentBackendFor(await pmsForTenant(db, ck.tenant_id))
  if (!be) return NextResponse.json({ error: 'Online payment is not available right now. Please try again later or contact us.' }, { status: 400 })
  const ctx = await loadPaymentContext(db, ck.tenant_id)
  const result = await createPaymentLink(db, be, ctx, { reservationId: r.code, kind: 'balance', createdBy: 'guest_checkin', channel: 'checkin', language: ck.language })
  if (!result.ok || !result.request.link_url) return NextResponse.json({ error: result.ok ? 'Online payment is not available right now. Please try again later or contact us.' : result.message }, { status: 422 })
  return NextResponse.json({ url: result.request.link_url })
}
