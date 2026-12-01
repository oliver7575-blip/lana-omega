import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { lodgifyForCaller } from '@/lib/lodgify-caller'
import { setReservationGuestContact } from '@/lib/cloudbeds'
import { setGuestContactLodgify } from '@/lib/lodgify-ops'

export const maxDuration = 30

/** Staff edit of the guest's phone and/or email on a reservation (Cloudbeds or Lodgify). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const body = (await request.json().catch(() => ({}))) as { phone?: string; email?: string }
  const phone = (body.phone ?? '').trim()
  const email = (body.email ?? '').trim()
  if (!phone && !email) return NextResponse.json({ error: 'Enter a phone number or an email.' }, { status: 400 })
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: 'That email address does not look right.' }, { status: 400 })

  const c = await cloudbedsForCaller()
  const l = 'error' in c ? await lodgifyForCaller() : null
  if ('error' in c && !l) return c.error
  const res = l
    ? await setGuestContactLodgify(l.auth, id, { phone, email })
    : await setReservationGuestContact((c as { cb: { apiKey: string; propertyId: string } }).cb.apiKey, (c as { cb: { apiKey: string; propertyId: string } }).cb.propertyId, id, { phone, email })
  if (!res.success) return NextResponse.json({ error: res.error ?? 'Could not save' }, { status: 502 })
  return NextResponse.json({ ok: true })
}
