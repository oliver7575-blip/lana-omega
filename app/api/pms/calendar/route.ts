import { NextResponse } from 'next/server'
import { dbError, pmsCaller } from '@/lib/pms-staff'

const DAY = 86400000

/**
 * Calendar data for ?from=YYYY-MM-DD&days=N (max 92): rooms grouped by type, every
 * booking overlapping the window (with its room, or unassigned) and today's counts.
 */
export async function GET(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const url = new URL(req.url)
  const today = url.searchParams.get('today') || new Date().toISOString().slice(0, 10)
  const from = url.searchParams.get('from') || today
  const days = Math.min(92, Math.max(1, Number(url.searchParams.get('days') || 21)))
  const to = new Date(new Date(from + 'T00:00:00Z').getTime() + days * DAY).toISOString().slice(0, 10)

  const [types, rooms, res, todayRes, rates, blocks] = await Promise.all([
    c.db.from('pms_room_types').select('id, name, sort_order').eq('tenant_id', c.tenantId).eq('active', true).order('sort_order'),
    c.db.from('pms_rooms').select('id, name, room_type_id, sort_order').eq('tenant_id', c.tenantId).eq('active', true).order('sort_order'),
    c.db.from('pms_reservations')
      .select('id, code, status, source, check_in, check_out, guest_name, adults, children, ota_collects, pms_reservation_rooms(id, room_type_id, room_id)')
      .eq('tenant_id', c.tenantId).in('status', ['pending_payment', 'confirmed', 'checked_in', 'checked_out'])
      .lt('check_in', to).gt('check_out', from),
    c.db.from('pms_reservations').select('id, status, check_in, check_out')
      .eq('tenant_id', c.tenantId).in('status', ['confirmed', 'checked_in', 'checked_out'])
      .lte('check_in', today).gte('check_out', today),
    c.db.from('pms_rates').select('room_type_id, night, price, min_stay, closed').eq('tenant_id', c.tenantId).gte('night', from).lt('night', to),
    c.db.from('pms_blocks').select('id, room_id, room_type_id, start_date, end_date, reason, note, created_by')
      .eq('tenant_id', c.tenantId).lt('start_date', to).gt('end_date', from),
  ])
  const err = types.error || rooms.error || res.error || todayRes.error || rates.error || blocks.error
  if (err) return dbError(err, 500)

  const bookings = (res.data ?? []).flatMap((r) =>
    ((r.pms_reservation_rooms ?? []) as { id: string; room_type_id: string; room_id: string | null }[]).map((rr) => ({
      reservationId: r.id, reservationRoomId: rr.id, code: r.code, status: r.status, source: r.source,
      checkIn: r.check_in, checkOut: r.check_out, guestName: r.guest_name, guests: Number(r.adults) + Number(r.children),
      roomTypeId: rr.room_type_id, roomId: rr.room_id,
    })),
  )
  const t = todayRes.data ?? []
  const totalRooms = (rooms.data ?? []).length
  const occupied = t.filter((r) => r.check_in <= today && r.check_out > today).length
  return NextResponse.json({
    from, days, today,
    roomTypes: types.data, rooms: rooms.data, bookings, rates: rates.data,
    blocks: (blocks.data ?? []).map((x) => ({ id: x.id, roomId: x.room_id, roomTypeId: x.room_type_id, from: x.start_date, to: x.end_date, reason: x.reason, note: x.note, by: x.created_by })),
    summary: {
      arrivals: t.filter((r) => r.check_in === today).length,
      arrived: t.filter((r) => r.check_in === today && r.status !== 'confirmed').length,
      departures: t.filter((r) => r.check_out === today).length,
      departed: t.filter((r) => r.check_out === today && r.status === 'checked_out').length,
      inHouse: t.filter((r) => r.status === 'checked_in').length,
      occupied, totalRooms,
    },
  })
}
