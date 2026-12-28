import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { lodgifyForCaller } from '@/lib/lodgify-caller'
import { lodgifyDetail } from '@/lib/lodgify-detail'
import { getReservationDetail, getReservationGuestContact } from '@/lib/cloudbeds-ops'
import { createClient } from '@/lib/supabase/server'
import { conversationForBooking } from '@/lib/email-thread'
import { createServiceClient } from '@/lib/supabase/service'
import { detectLang } from '@/lib/lana-reliability'

export const maxDuration = 30

/** The guest's WhatsApp conversation for this reservation — for the reservation modal's "Messages" link. */
export async function GET(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await cloudbedsForCaller()
  const l = 'error' in c ? await lodgifyForCaller() : null
  if ('error' in c && !l) return c.error

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: staff } = await supabase.from('staff_users').select('tenant_id').eq('auth_uid', user.id).single()
  if (!staff) return NextResponse.json({ error: 'No tenant record found' }, { status: 404 })

  try {
    const [reservation, contact] = l
      ? await lodgifyDetail(l, id).then((r) => [r, { phone: null as string | null, email: null as string | null }] as const)
      : await Promise.all([getReservationDetail((c as { cb: Parameters<typeof getReservationDetail>[0] }).cb, id), getReservationGuestContact((c as { cb: Parameters<typeof getReservationDetail>[0] }).cb, id)])
    const phone = contact.phone ?? reservation.guestPhone
    const email = contact.email ?? reservation.guestEmail
    const thread = await conversationForBooking(createServiceClient(), staff.tenant_id as string, { ...reservation, reservationID: id, guestPhone: phone, guestEmail: email })
    // No WhatsApp number: the booking's emails, answered by email.
    if (thread?.channel === 'email') return NextResponse.json({ conversationId: thread.conversationId, windowOpen: true, language: null, channel: 'email', email: email ?? null })
    const conversationId = thread?.conversationId
    if (!conversationId) return NextResponse.json({ error: 'Could not open a conversation for this guest.' }, { status: 500 })
    // WhatsApp only allows free text within 24 hours of the guest's last message; after that a template is needed.
    const { data: last } = await supabase
      .from('messages')
      .select('content, created_at')
      .eq('conversation_id', conversationId)
      .eq('sender_type', 'guest')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const lastAt = last?.created_at ? new Date(last.created_at as string).getTime() : 0
    const windowOpen = Date.now() - lastAt < 24 * 3600_000
    const language = last?.content ? detectLang(String(last.content)) : null
    return NextResponse.json({ conversationId, windowOpen, language, channel: 'whatsapp' })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Cloudbeds error' }, { status: 502 })
  }
}
