import { quoteStay } from '@/lib/pms-quote'
import { NextResponse, after } from 'next/server'
import { addDaysIso, pushAriSafe } from '@/lib/pms-channex'
import { dbError, forbidReadOnly, minStayError, otaNumberError, pmsCaller } from '@/lib/pms-staff'

const SELECT =
  'id, code, status, source, channel_booking_id, check_in, check_out, adults, children, guest_name, guest_phone, guest_email, total, ota_collects, estimated_arrival, created_at, ' +
  'pms_reservation_rooms(id, room_type_id, room_id, pms_room_types(name), pms_rooms(name)), pms_rate_plans(name)'

/**
 * Reservations list. ?view=upcoming (default) | in_house | arrivals | departures | past | cancelled | all, &q=search
 */
export async function GET(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const url = new URL(req.url)
  const view = url.searchParams.get('view') || 'upcoming'
  const q = (url.searchParams.get('q') || '').trim()
  const today = url.searchParams.get('today') || new Date().toISOString().slice(0, 10)

  let query = c.db.from('pms_reservations').select(SELECT).eq('tenant_id', c.tenantId)
  if (view === 'upcoming') query = query.in('status', ['pending_payment', 'confirmed', 'checked_in']).gte('check_out', today).order('check_in')
  else if (view === 'in_house') query = query.eq('status', 'checked_in').order('check_out')
  else if (view === 'arrivals') query = query.in('status', ['confirmed', 'checked_in']).eq('check_in', today).order('guest_name')
  else if (view === 'departures') query = query.in('status', ['confirmed', 'checked_in', 'checked_out']).eq('check_out', today).order('guest_name')
  else if (view === 'past') query = query.lt('check_out', today).neq('status', 'cancelled').order('check_in', { ascending: false })
  else if (view === 'cancelled') query = query.eq('status', 'cancelled').order('cancelled_at', { ascending: false })
  else query = query.order('created_at', { ascending: false })
  if (q) {
    const safe = q.replace(/[,()%]/g, ' ')
    query = query.or(`guest_name.ilike.%${safe}%,code.ilike.%${safe}%,channel_booking_id.ilike.%${safe}%,guest_phone.ilike.%${safe}%,guest_email.ilike.%${safe}%`)
  }
  const { data, error } = await query.limit(300)
  if (error) return dbError(error, 500)
  return NextResponse.json({ reservations: data })
}

/** Creates a booking (all checks happen inside pms_create_reservation). */
export async function POST(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const str = (k: string) => String(b[k] ?? '').trim()
  if (!str('guest_name')) return NextResponse.json({ error: 'Guest name is required' }, { status: 400 })
  if (!str('guest_email') && !str('guest_phone')) return NextResponse.json({ error: 'Enter an email or a phone number' }, { status: 400 })
  if (!str('guest_country')) return NextResponse.json({ error: 'Country is required' }, { status: 400 })
  if (!str('estimated_arrival')) return NextResponse.json({ error: 'Estimated arrival time is required' }, { status: 400 })
  const allowed = ['room_type_id', 'room_id', 'check_in', 'check_out', 'rate_plan', 'source', 'channel_booking_id', 'adults', 'children',
    'guest_name', 'guest_email', 'guest_phone', 'guest_country', 'estimated_arrival', 'notes', 'total']
  const payload: Record<string, unknown> = Object.fromEntries(allowed.filter((k) => b[k] !== undefined && b[k] !== null).map((k) => [k, String(b[k])]))
  payload.created_by = c.who
  if (typeof payload.channel_booking_id === 'string') payload.channel_booking_id = payload.channel_booking_id.trim()
  const otaErr = await otaNumberError(c, String(payload.source ?? 'direct'), payload.channel_booking_id)
  if (otaErr) return NextResponse.json({ error: otaErr }, { status: 400 })
  if (payload.room_type_id && payload.check_in && payload.check_out) {
    const minErr = await minStayError(c, String(payload.room_type_id), String(payload.check_in), String(payload.check_out))
    if (minErr) return NextResponse.json({ error: minErr }, { status: 400 })
  }
  // No price typed: when the chosen rate plan has its own nightly prices (PMS → Rates), use them.
  if (!str('total') && payload.room_type_id && payload.check_in && payload.check_out) {
    const q = await quoteStay(c.db, c.tenantId, String(payload.check_in), String(payload.check_out))
    const plan = 'error' in q ? null : q.options.find((o) => o.roomTypeId === payload.room_type_id)?.plans.find((p) => p.kind === String(payload.rate_plan ?? 'standard'))
    if (plan?.ownPrice) payload.total = String(plan.net)
  }
  const { data, error } = await c.db.rpc('pms_create_reservation', { p_tenant: c.tenantId, p: payload })
  if (error) return dbError(error)
  // Booked from a guest's profile: keep it on that profile, whatever the trigger matched.
  const resId = (data as { id?: string } | null)?.id
  if (resId && typeof b.profile_id === 'string' && /^[0-9a-f-]{36}$/i.test(b.profile_id)) {
    const { data: prof } = await c.db.from('guest_profiles').select('id').eq('id', b.profile_id).eq('tenant_id', c.tenantId).is('merged_into', null).maybeSingle()
    if (prof) await c.db.from('pms_reservations').update({ profile_id: prof.id }).eq('id', resId).eq('tenant_id', c.tenantId)
  }
  // Availability changes only for the booked room type and nights.
  after(() => pushAriSafe(c.tenantId, String(payload.check_in), addDaysIso(String(payload.check_out), -1), 'availability', payload.room_type_id ? [String(payload.room_type_id)] : undefined))
  return NextResponse.json(data)
}
