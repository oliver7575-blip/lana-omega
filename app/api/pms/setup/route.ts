import { NextResponse, after } from 'next/server'
import { pushAriSafe } from '@/lib/pms-channex'
import { dbError, forbidReadOnly, pmsCaller } from '@/lib/pms-staff'

/** Room types, rooms and rate plans of the hotel. */
export async function GET() {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const [types, rooms, plans] = await Promise.all([
    c.db.from('pms_room_types').select('id, name, description, max_adults, max_children, sort_order, active, photos').eq('tenant_id', c.tenantId).order('sort_order'),
    c.db.from('pms_rooms').select('id, name, room_type_id, sort_order, active').eq('tenant_id', c.tenantId).order('sort_order'),
    c.db.from('pms_rate_plans').select('id, name, kind, discount_pct, min_nights, refundable, free_cancel_days, deposit_nights, prepay_full, active').eq('tenant_id', c.tenantId).order('min_nights'),
  ])
  const err = types.error || rooms.error || plans.error
  if (err) return dbError(err, 500)
  return NextResponse.json({ roomTypes: types.data, rooms: rooms.data, ratePlans: plans.data })
}

/**
 * Updates one item: { kind: 'room_type' | 'room' | 'rate_plan', id, ...fields }.
 * Only the listed fields can change.
 */
export async function PATCH(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const id = String(body.id ?? '')
  const pick = (keys: string[]) => Object.fromEntries(keys.filter((k) => k in body).map((k) => [k, body[k]]))

  let table: string
  let fields: Record<string, unknown>
  if (body.kind === 'room_type') {
    table = 'pms_room_types'
    fields = pick(['name', 'description', 'max_adults', 'max_children', 'active'])
  } else if (body.kind === 'room') {
    table = 'pms_rooms'
    fields = pick(['name', 'room_type_id', 'active'])
  } else if (body.kind === 'rate_plan') {
    table = 'pms_rate_plans'
    fields = pick(['name', 'discount_pct', 'min_nights', 'free_cancel_days', 'deposit_nights', 'active'])
  } else {
    return NextResponse.json({ error: 'Unknown item' }, { status: 400 })
  }
  if (typeof fields.name === 'string') {
    fields.name = fields.name.trim()
    if (!fields.name) return NextResponse.json({ error: 'Name cannot be empty' }, { status: 400 })
  }
  if (Object.keys(fields).length === 0) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })

  if (body.kind === 'room' && 'room_type_id' in fields) {
    // Moving a room to another type would break bookings already counted against the old type.
    const { count } = await c.db.from('pms_room_assignments').select('night', { count: 'exact', head: true })
      .eq('tenant_id', c.tenantId).eq('room_id', id).gte('night', new Date().toISOString().slice(0, 10))
    if (count) return NextResponse.json({ error: 'This room has upcoming bookings — move them first' }, { status: 400 })
  }

  const { error } = await c.db.from(table).update(fields).eq('tenant_id', c.tenantId).eq('id', id)
  if (error) return dbError(error)
  // Rooms or discounts changed: availability / prices on the channels change too.
  if (body.kind === 'room' || body.kind === 'rate_plan') after(() => pushAriSafe(c.tenantId))
  return NextResponse.json({ ok: true })
}
