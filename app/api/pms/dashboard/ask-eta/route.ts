import { NextResponse } from 'next/server'
import { pmsCaller } from '@/lib/pms-staff'
import { loadMessagingContext, sendGuestMessage } from '@/lib/guest-messages'

/** Dashboard: ask one arriving guest what time they'll arrive (the "Arrival time" message — WhatsApp and/or email). POST { reservationId } */
export async function POST(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  if (c.readOnly) return NextResponse.json({ error: 'Read-only access' }, { status: 403 })
  const { reservationId } = (await req.json().catch(() => ({}))) as { reservationId?: string }
  if (!reservationId) return NextResponse.json({ error: 'Missing reservation' }, { status: 400 })
  const { data: r } = await c.db.from('pms_reservations').select('code, status, guest_name, guest_email, guest_phone, check_in, check_out').eq('tenant_id', c.tenantId).eq('id', reservationId).maybeSingle()
  if (!r) return NextResponse.json({ error: 'Reservation not found' }, { status: 404 })
  if (['cancelled', 'no_show', 'checked_out'].includes(r.status as string)) return NextResponse.json({ error: 'This reservation is not arriving' }, { status: 409 })
  const ctx = await loadMessagingContext(c.tenantId)
  if (!ctx) return NextResponse.json({ error: 'Guest messages are not set up' }, { status: 409 })
  const res = await sendGuestMessage(ctx, 'arrival_time_reminder', {
    reservationID: r.code as string, guestName: r.guest_name as string, guestEmail: (r.guest_email as string | null) ?? undefined,
    guestPhone: (r.guest_phone as string | null) ?? undefined, startDate: r.check_in as string, endDate: r.check_out as string,
  })
  const sent = [res.whatsapp.sent && 'WhatsApp', res.email.sent && 'email'].filter(Boolean)
  if (sent.length) return NextResponse.json({ ok: true, message: `Asked by ${sent.join(' and ')}` })
  const why = [res.whatsapp.skipped ?? res.whatsapp.error, res.email.skipped ?? res.email.error].filter(Boolean)
  const already = why.every((w) => w === 'Already sent')
  return NextResponse.json({ ok: false, message: already ? 'Already asked earlier' : `Not sent: ${[...new Set(why)].join(' · ')}` })
}
