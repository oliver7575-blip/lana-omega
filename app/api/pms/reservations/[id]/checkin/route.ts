import { NextResponse } from 'next/server'
import { pmsCaller } from '@/lib/pms-staff'
import { CHECKIN_BUCKET, appHost, checkinEmail, checkinUrl, ensureCheckin, guessLanguage } from '@/lib/pms-checkin'
import { sendTenantEmail } from '@/lib/email'

export const maxDuration = 30

async function reservation(db: Awaited<ReturnType<typeof pmsCaller>> extends infer C ? C extends { db: infer D } ? D : never : never, tenantId: string, id: string) {
  const { data } = await db.from('pms_reservations').select('id, code, status, check_in, guest_name, guest_email, guest_phone, guest_country').eq('tenant_id', tenantId).eq('id', id).maybeSingle()
  return data as { id: string; code: string; status: string; check_in: string; guest_name: string; guest_email: string | null; guest_phone: string | null; guest_country: string | null } | null
}

/** Staff: the reservation's online check-in (link, status, what the guest filled in, a short link to the ID photo). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const { id } = await params
  const r = await reservation(c.db, c.tenantId, id)
  if (!r) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { data: ck } = await c.db.from('pms_checkins').select('*').eq('tenant_id', c.tenantId).eq('reservation_id', id).maybeSingle()
  let photoUrl: string | null = null
  if (ck?.id_photo_path) {
    // Short-lived link (5 minutes): the photo never has a permanent public address.
    const s = await c.db.storage.from(CHECKIN_BUCKET).createSignedUrl(ck.id_photo_path as string, 300)
    photoUrl = s.data?.signedUrl ?? null
  }
  const host = new URL(req.url).host
  return NextResponse.json({ checkin: ck ? { ...ck, token: undefined, url: checkinUrl(host, ck.token as string) } : null, photoUrl })
}

/** Staff: { action: 'link' } makes (or returns) the guest's link; { action: 'email' } also emails it to the guest. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  if (c.readOnly) return NextResponse.json({ error: 'Read-only access' }, { status: 403 })
  const { id } = await params
  const body = (await req.json().catch(() => ({}))) as { action?: string }
  const r = await reservation(c.db, c.tenantId, id)
  if (!r) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (['cancelled', 'no_show', 'checked_out'].includes(r.status)) return NextResponse.json({ error: `The reservation is ${r.status.replace('_', ' ')}` }, { status: 409 })
  const ck = await ensureCheckin(c.db, c.tenantId, id)
  const url = checkinUrl(new URL(req.url).host || appHost(), ck.token)
  if (body.action === 'email') {
    if (!r.guest_email) return NextResponse.json({ error: 'The reservation has no guest email.' }, { status: 400 })
    const { data: t } = await c.db.from('tenants').select('name').eq('id', c.tenantId).single()
    const mail = checkinEmail((t?.name as string) || 'Hotel', r.guest_name, r.check_in, url, guessLanguage(r.guest_country))
    const sent = await sendTenantEmail(c.tenantId, r.guest_email, mail.subject, mail.html, { text: mail.text })
    if (!sent.success) return NextResponse.json({ error: sent.error ?? 'Email could not be sent', url }, { status: 502 })
    await c.db.from('pms_checkins').update({ sent_at: new Date().toISOString(), sent_via: 'email' }).eq('id', ck.id)
    await c.db.from('pms_reservation_events').insert({ tenant_id: c.tenantId, reservation_id: id, event_type: 'checkin_link_sent', detail: `email to ${r.guest_email}`, by_whom: c.who })
  } else if (body.action === 'mark_sent') {
    // Staff sent the link themselves (WhatsApp from their phone, copied into a chat).
    await c.db.from('pms_checkins').update({ sent_at: new Date().toISOString(), sent_via: 'staff' }).eq('id', ck.id)
  }
  return NextResponse.json({ url })
}
