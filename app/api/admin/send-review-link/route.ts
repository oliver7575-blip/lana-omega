import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { lodgifyForCaller } from '@/lib/lodgify-caller'
import { createServiceClient } from '@/lib/supabase/service'
import { sendEmailFollowUp } from '@/lib/email-reply'

export const maxDuration = 60

const GOOGLE_REVIEW = 'https://www.google.com/maps?q=soiree+oaxaca&entry=mc&hotel_occupancy=2&output=search'

/**
 * Staff-only: Lana emails a guest (through the Booking.com / Airbnb relay) a thank-you with the Google review link.
 * GET ?review=<reviews.id>[&send=1]  (without send=1 it only previews who it would go to)
 */
export async function GET(request: Request) {
  const c = await cloudbedsForCaller()
  const tenantId = 'error' in c ? (await lodgifyForCaller())?.tenantId : c.tenantId
  if (!tenantId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const url = new URL(request.url)
  const db = createServiceClient()
  const { data: review } = await db.from('reviews').select('id, guest_name, email_id').eq('id', url.searchParams.get('review') ?? '').eq('tenant_id', tenantId).maybeSingle()
  if (!review?.email_id) return NextResponse.json({ error: 'This review has no email to answer' }, { status: 404 })
  const { data: mail } = await db.from('inbound_emails').select('from_email, message_id, subject, body_text').eq('id', review.email_id).eq('tenant_id', tenantId).single()
  if (!mail) return NextResponse.json({ error: 'Email not found' }, { status: 404 })
  const preview = { to: mail.from_email, guest: review.guest_name, subject: mail.subject }
  if (url.searchParams.get('send') !== '1') return NextResponse.json({ mode: 'preview (add &send=1)', ...preview })
  const ok = await sendEmailFollowUp(
    db,
    tenantId,
    { to: mail.from_email, messageId: mail.message_id, references: null, subject: mail.subject, snippet: String(mail.body_text ?? '').slice(0, 800) },
    `Thank them warmly for their kind words about their stay. Invite them, if they would like, to share it as a Google review, which helps a small hotel a lot, and give this link on its own line: ${GOOGLE_REVIEW}`
  )
  return NextResponse.json({ sent: ok, ...preview })
}
