import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { CHECKIN_BUCKET, loadCheckinByToken, rulesFrom } from '@/lib/pms-checkin'

export const maxDuration = 30

/** Public: what the guest's online check-in page shows (opened by the private link, no login). */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const db = createServiceClient()
  const x = await loadCheckinByToken(db, token)
  if (!x) return NextResponse.json({ error: 'This check-in link is not valid.' }, { status: 404 })
  const { checkin: ck, reservation: r, tenant, totals } = x
  if (!ck.opened_at) await db.from('pms_checkins').update({ opened_at: new Date().toISOString() }).eq('id', ck.id)
  const rooms = (r.pms_reservation_rooms as { pms_room_types: { name: string } | null; pms_rooms: { name: string } | null }[] | null) ?? []
  return NextResponse.json({
    hotel: tenant.name,
    rules: rulesFrom(tenant.booking_config),
    reservation: {
      code: r.code, status: r.status, check_in: r.check_in, check_out: r.check_out, adults: r.adults, children: r.children,
      guest_name: r.guest_name, guest_email: r.guest_email, guest_phone: r.guest_phone, guest_country: r.guest_country, estimated_arrival: r.estimated_arrival,
      room_type: rooms.map((x) => x.pms_room_types?.name).filter(Boolean).join(', '),
      ota_collects: r.ota_collects,
    },
    // The channel (Airbnb, Booking.com…) collects the money: nothing to pay here.
    balance: r.ota_collects ? 0 : Math.max(0, totals.balance),
    paid: totals.paid,
    done: !!ck.submitted_at,
    submitted: ck.submitted_at ? {
      full_name: ck.full_name, nationality: ck.nationality, birth_date: ck.birth_date, id_type: ck.id_type, arrival_time: ck.arrival_time,
      adults: ck.adults, children: ck.children, phone: ck.phone, email: ck.email, has_photo: !!ck.id_photo_path, submitted_at: ck.submitted_at,
    } : null,
  })
}

const clean = (v: FormDataEntryValue | null, max = 120) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** Public: the guest sends the form (multipart; the ID photo is optional). Can be sent again to correct details. */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const db = createServiceClient()
  const x = await loadCheckinByToken(db, token)
  if (!x) return NextResponse.json({ error: 'This check-in link is not valid.' }, { status: 404 })
  const { checkin: ck, reservation: r } = x
  if (['cancelled', 'no_show', 'checked_out'].includes(r.status)) return NextResponse.json({ error: 'This booking can no longer be checked in online.' }, { status: 409 })

  const form = await req.formData().catch(() => null)
  if (!form) return NextResponse.json({ error: 'Could not read the form.' }, { status: 400 })
  const fullName = clean(form.get('full_name'))
  const signature = clean(form.get('signature'))
  const accepted = form.get('accept') === 'yes'
  if (fullName.length < 2) return NextResponse.json({ error: 'Please enter your full name.', field: 'full_name' }, { status: 400 })
  if (!accepted) return NextResponse.json({ error: 'Please accept the house rules.', field: 'accept' }, { status: 400 })
  if (signature.length < 2) return NextResponse.json({ error: 'Please type your name as your signature.', field: 'signature' }, { status: 400 })
  const birth = clean(form.get('birth_date'), 10)
  const adults = Math.min(20, Math.max(1, parseInt(clean(form.get('adults'), 3)) || Number(r.adults) || 1))
  const children = Math.min(20, Math.max(0, parseInt(clean(form.get('children'), 3)) || 0))

  // Optional ID / passport photo → private bucket, path by hotel and reservation.
  let photoPath = ck.id_photo_path
  const file = form.get('id_photo')
  if (file && typeof file === 'object' && 'arrayBuffer' in file && (file as File).size > 0) {
    const f = file as File
    if (f.size > 10 * 1024 * 1024) return NextResponse.json({ error: 'The photo is too large (max 10 MB).', field: 'id_photo' }, { status: 400 })
    const type = f.type || 'image/jpeg'
    if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(type) && type !== 'application/pdf') return NextResponse.json({ error: 'Please upload a photo (JPG, PNG, HEIC) or a PDF.', field: 'id_photo' }, { status: 400 })
    const ext = type === 'application/pdf' ? 'pdf' : type.split('/')[1].replace('jpeg', 'jpg')
    const path = `${ck.tenant_id}/${ck.reservation_id}/id-${Date.now()}.${ext}`
    const up = await db.storage.from(CHECKIN_BUCKET).upload(path, Buffer.from(await f.arrayBuffer()), { contentType: type, upsert: false })
    if (up.error) return NextResponse.json({ error: 'The photo could not be saved — please try again, or send the form without it.' }, { status: 500 })
    if (photoPath) await db.storage.from(CHECKIN_BUCKET).remove([photoPath]).catch(() => {})
    photoPath = path
  }

  const now = new Date().toISOString()
  const arrival = clean(form.get('arrival_time'), 20)
  const phone = clean(form.get('phone'), 40), email = clean(form.get('email'), 160)
  const { error } = await db.from('pms_checkins').update({
    full_name: fullName, nationality: clean(form.get('nationality'), 60) || null,
    birth_date: /^\d{4}-\d{2}-\d{2}$/.test(birth) ? birth : null,
    id_type: clean(form.get('id_type'), 30) || null, id_number: clean(form.get('id_number'), 40) || null,
    arrival_time: arrival || null, adults, children, phone: phone || null, email: email || null,
    address: clean(form.get('address'), 200) || null, id_photo_path: photoPath,
    rules_accepted_at: now, signature, language: clean(form.get('language'), 2) || null,
    submitted_at: ck.submitted_at ?? now, updated_at: now,
  }).eq('id', ck.id)
  if (error) return NextResponse.json({ error: 'Could not save — please try again.' }, { status: 500 })

  // Fill gaps on the reservation (never overwrite what staff entered) and note it on its history.
  const patch: Record<string, unknown> = {}
  if (arrival && !r.estimated_arrival) patch.estimated_arrival = arrival
  // The name the guest checked in under is the name on the stay and its bill.
  if (fullName && fullName !== (r as { guest_name?: string }).guest_name) patch.guest_name = fullName
  if (phone && !r.guest_phone) patch.guest_phone = phone
  if (email && !r.guest_email) patch.guest_email = email
  if (clean(form.get('nationality'), 60) && !r.guest_country) patch.guest_country = clean(form.get('nationality'), 60)
  if (Object.keys(patch).length) await db.from('pms_reservations').update({ ...patch, updated_at: now }).eq('id', ck.reservation_id)
  // …and on the guest's profile (Guests list), when the reservation has one.
  if (patch.guest_name) {
    const { data: res } = await db.from('pms_reservations').select('profile_id').eq('id', ck.reservation_id).maybeSingle()
    if (res?.profile_id) await db.from('guest_profiles').update({ name: fullName, updated_at: now }).eq('id', res.profile_id)
  }
  await db.from('pms_reservation_events').insert({
    tenant_id: ck.tenant_id, reservation_id: ck.reservation_id, event_type: ck.submitted_at ? 'online_checkin_updated' : 'online_checkin',
    detail: `${fullName}${photoPath ? ' · ID photo' : ''}${arrival ? ` · arriving ${arrival}` : ''}`, by_whom: 'guest',
  })
  return NextResponse.json({ ok: true })
}
