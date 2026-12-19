import { NextResponse, after } from 'next/server'
import { timingSafeEqual } from 'crypto'
import { logChannex, pullBookings, webhookSecret } from '@/lib/pms-channex'
import { createServiceClient } from '@/lib/supabase/service'
import { handleChannexMessage, type ChannexMessagePayload } from '@/lib/channex-messages'

export const maxDuration = 60

/**
 * Channex webhooks: "message" (guest chat → Lana, see lib/channex-messages.ts) and booking events.
 * Booking events: The event only says "something changed"; we answer at once and
 * then pull the booking-revisions feed (which also handles anything missed earlier).
 * Auth: the per-hotel secret Channex sends in the x-omega-secret header.
 */
export async function POST(req: Request, ctx: { params: Promise<{ tenantId: string }> }) {
  const { tenantId } = await ctx.params
  const expected = await webhookSecret(tenantId).catch(() => null)
  const got = req.headers.get('x-omega-secret') ?? ''
  if (!expected || got.length !== expected.length || !timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const body = (await req.json().catch(() => ({}))) as { event?: string; payload?: ChannexMessagePayload }
  // Guest chat (Booking.com / Airbnb / Expedia) — the "message" webhook sends the message itself.
  if (body.event === 'message') {
    after(async () => {
      try {
        await handleChannexMessage(tenantId, body.payload ?? {})
      } catch (e) {
        await logChannex(createServiceClient(), tenantId, 'message', false, `Inbound message: ${(e as Error).message}`)
      }
    })
    return NextResponse.json({ ok: true })
  }
  after(async () => {
    try {
      await pullBookings(tenantId)
    } catch (e) {
      await logChannex(createServiceClient(), tenantId, 'webhook', false, `${body.event ?? 'event'}: ${(e as Error).message}`)
    }
  })
  return NextResponse.json({ ok: true })
}
