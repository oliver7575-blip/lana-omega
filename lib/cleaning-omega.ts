/**
 * Cleaning module on Omega's own PMS (Escalón): today's rooms with who leaves, arrives or stays,
 * straight from pms_rooms + pms_reservations (the check-in / check-out status is the PMS's own).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { RoomStay, RoomToday } from './cloudbeds-ops'

export async function omegaRoomsToday(db: SupabaseClient, tenantId: string, today: string): Promise<RoomToday[]> {
  const [{ data: rooms }, { data: res }] = await Promise.all([
    db.from('pms_rooms').select('id, name, sort_order, pms_room_types(name)').eq('tenant_id', tenantId).eq('active', true).order('sort_order'),
    db.from('pms_reservations')
      .select('id, code, guest_name, status, check_in, check_out, pms_reservation_rooms(room_id)')
      .eq('tenant_id', tenantId).in('status', ['confirmed', 'checked_in', 'checked_out'])
      .lte('check_in', today).gte('check_out', today),
  ])
  const out: RoomToday[] = (rooms ?? []).map((r) => ({
    id: r.id as string,
    name: r.name as string,
    typeName: ((r.pms_room_types as unknown as { name: string } | null)?.name) ?? '',
    departure: null, arrival: null, stay: null,
  }))
  const byId = new Map(out.map((r) => [r.id, r]))
  for (const x of res ?? []) {
    // A guest who already checked out early no longer occupies the room.
    const stay: RoomStay = { reservationID: x.id as string, guestName: x.guest_name as string, status: x.status as string, start: x.check_in as string, end: x.check_out as string }
    for (const rr of (x.pms_reservation_rooms ?? []) as { room_id: string | null }[]) {
      const room = rr.room_id ? byId.get(rr.room_id) : undefined
      if (!room) continue
      if (x.check_out === today) room.departure = stay
      else if (x.check_in === today) room.arrival = stay
      else if (x.status !== 'checked_out') room.stay = stay
      else room.departure = { ...stay, status: 'checked_out' } // left early: room needs its check-out clean
    }
  }
  return out
}

export async function omegaGuestContact(db: SupabaseClient, tenantId: string, reservationId: string): Promise<{ phone: string | null; email: string | null }> {
  const { data } = await db.from('pms_reservations').select('guest_phone, guest_email').eq('tenant_id', tenantId).eq('id', reservationId).maybeSingle()
  return { phone: (data?.guest_phone as string | null) ?? null, email: (data?.guest_email as string | null) ?? null }
}

/** A room the guest named ("3", "Room 3") → PMS room. */
export async function omegaFindRoom(db: SupabaseClient, tenantId: string, matches: (name: string) => boolean): Promise<{ id: string; name: string } | null> {
  const { data } = await db.from('pms_rooms').select('id, name').eq('tenant_id', tenantId).eq('active', true)
  const r = (data ?? []).find((x) => matches(x.name as string))
  return r ? { id: r.id as string, name: r.name as string } : null
}

export async function usesOmegaPmsDb(db: SupabaseClient, tenantId: string): Promise<boolean> {
  const { data } = await db.from('tenant_integrations').select('id').eq('tenant_id', tenantId)
    .eq('integration_type', 'pms_omega').eq('status', 'connected').maybeSingle()
  return !!data
}

/** Arrivals / departures of a day in the shape of Cloudbeds' dashboard rows (for the cleaner app's "Hotel hoy"). */
export async function omegaDashList(db: SupabaseClient, tenantId: string, tab: 'arrivals' | 'departures', day: string) {
  const { data } = await db.from('pms_reservations')
    .select('id, guest_name, status, check_in, check_out, estimated_arrival, pms_reservation_rooms(pms_rooms(name))')
    .eq('tenant_id', tenantId).in('status', ['confirmed', 'checked_in', 'checked_out'])
    .eq(tab === 'arrivals' ? 'check_in' : 'check_out', day)
  return (data ?? []).map((r) => ({
    reservationID: r.id as string,
    guestName: r.guest_name as string,
    room: ((r.pms_reservation_rooms ?? []) as unknown as { pms_rooms: { name: string } | null }[]).map((x) => x.pms_rooms?.name).filter(Boolean).join(', ') || 'unassigned',
    arrivalTime: r.estimated_arrival ? String(r.estimated_arrival).slice(0, 5) : null,
    status: r.status as string,
    startDate: r.check_in as string,
    endDate: r.check_out as string,
  }))
}

/**
 * Check-in from the cleaner app on Omega's PMS: today's arrival, room assigned and clean,
 * and nobody else still checked in to that room.
 */
export async function omegaCleanerCheckIn(db: SupabaseClient, tenantId: string, reservationId: string, today: string, dirtyRooms: string[], by: string): Promise<string | null> {
  const { data: r } = await db.from('pms_reservations').select('id, status, check_in, pms_reservation_rooms(room_id, pms_rooms(name))').eq('tenant_id', tenantId).eq('id', reservationId).maybeSingle()
  if (!r || r.check_in !== today) return 'Esta reserva no llega hoy.'
  if (r.status === 'checked_in') return null
  if (r.status !== 'confirmed') return 'Esta reserva no está confirmada.'
  const rooms = (r.pms_reservation_rooms ?? []) as unknown as { room_id: string | null; pms_rooms: { name: string } | null }[]
  if (!rooms.length || rooms.some((x) => !x.room_id)) return 'La reserva todavía no tiene habitación asignada. Pide a la administración que la asigne.'
  const dirty = rooms.map((x) => x.pms_rooms?.name ?? '').filter((n) => dirtyRooms.includes(n))
  if (dirty.length) return `La habitación ${dirty.join(', ')} todavía no está limpia. Márcala como «Limpia y lista» antes de hacer el check-in.`
  for (const x of rooms) {
    const { data: other } = await db.from('pms_reservation_rooms').select('reservation_id, pms_reservations!inner(guest_name, status)')
      .eq('tenant_id', tenantId).eq('room_id', x.room_id!).neq('reservation_id', reservationId).eq('pms_reservations.status', 'checked_in').limit(1)
    const o = other?.[0] as unknown as { pms_reservations: { guest_name: string } } | undefined
    if (o) return `La habitación ${x.pms_rooms?.name ?? ''} todavía tiene a ${o.pms_reservations.guest_name} registrado. Primero hay que hacer su check-out.`
  }
  const now = new Date().toISOString()
  const { error } = await db.from('pms_reservations').update({ status: 'checked_in', checked_in_at: now, updated_at: now }).eq('id', reservationId)
  if (error) return 'No se pudo guardar el check-in. Avisa a la administración.'
  await db.from('pms_reservation_events').insert({ tenant_id: tenantId, reservation_id: reservationId, event_type: 'checked_in', detail: 'Cleaner app', by_whom: by })
  return null
}

/** Calendar for the staff app on Omega's own PMS: same shape as Cloudbeds' calendar() (no prices or sources). */
export async function omegaCalendar(db: SupabaseClient, tenantId: string, start: string, days: number) {
  const add = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
  const end = add(start, days)
  const [{ data: types }, { data: rooms }, { data: res }, { data: blocks }] = await Promise.all([
    db.from('pms_room_types').select('id, name, sort_order').eq('tenant_id', tenantId).order('sort_order'),
    db.from('pms_rooms').select('id, name, room_type_id, sort_order').eq('tenant_id', tenantId).eq('active', true).order('sort_order'),
    db.from('pms_reservations').select('id, guest_name, status, check_in, check_out, pms_reservation_rooms(room_id, room_type_id)')
      .eq('tenant_id', tenantId).in('status', ['confirmed', 'checked_in', 'checked_out']).lt('check_in', end).gt('check_out', start).limit(3000),
    db.from('pms_blocks').select('room_id, start_date, end_date, reason').eq('tenant_id', tenantId).lt('start_date', end).gt('end_date', start),
  ])
  const bookings: { reservationID: string; guestName: string; status: string; roomID: string; start: string; end: string }[] = []
  const unassigned: { reservationID: string; guestName: string; roomTypeID: string; start: string; end: string; status: string }[] = []
  for (const r of res ?? []) {
    for (const rr of (r.pms_reservation_rooms ?? []) as { room_id: string | null; room_type_id: string }[]) {
      const base = { reservationID: r.id as string, guestName: r.guest_name as string, status: r.status as string, start: r.check_in as string, end: r.check_out as string }
      if (rr.room_id) bookings.push({ ...base, roomID: rr.room_id })
      else unassigned.push({ ...base, roomTypeID: rr.room_type_id })
    }
  }
  return {
    start,
    days: Array.from({ length: days }, (_, i) => add(start, i)),
    roomTypes: (types ?? []).map((t) => ({ id: t.id as string, name: t.name as string, rooms: (rooms ?? []).filter((x) => x.room_type_id === t.id).map((x) => ({ id: x.id as string, name: x.name as string })) })),
    bookings,
    unassigned,
    blocks: (blocks ?? []).map((b) => ({ roomID: b.room_id as string, start: b.start_date as string, end: b.end_date as string, reason: (b.reason as string) ?? '' })),
  }
}
