import type { SupabaseClient } from '@supabase/supabase-js'
import { checkOut, checkOutRoom, getReservationDetail, roomsToday, type CB } from './cloudbeds-ops'
import { cleaningBoard } from './cleaning'
import { localDate, zonedParts } from './tz'

/**
 * Rooms on this booking that are not clean yet (Cleaning panel rules: a room someone leaves today stays
 * dirty until it is marked clean). A guest can't be checked in to a room that isn't clean.
 * `roomID` limits the check to one room (single-room check-in).
 */
export async function dirtyRoomsForCheckIn(
  db: SupabaseClient,
  tenantId: string,
  cb: CB,
  tz: string,
  reservationID: string,
  roomID?: string
): Promise<string[]> {
  const detail = await getReservationDetail(cb, reservationID)
  const ids = detail.rooms.map((r) => r.roomID).filter((x): x is string => Boolean(x)).filter((x) => !roomID || x === roomID)
  if (!ids.length) return []
  const board = await cleaningBoard(db, tenantId, cb, tz)
  return board.rooms.filter((r) => ids.includes(r.id) && !r.clean).map((r) => r.name)
}

export const AUTO_CHECKOUT_HOUR = 11

/**
 * From 11:00 hotel time, guests still checked in whose room check-out is today are checked out in Cloudbeds.
 * Their rooms then stay dirty until cleaning staff mark them clean. A failed check-out is tried once per day
 * (recorded in the room's cleaning activity) so it isn't retried every 5 minutes.
 */
export async function runAutoCheckout(db: SupabaseClient, tenantId: string, cb: CB, tz: string) {
  const p = zonedParts(new Date(), tz)
  if (p.hour < AUTO_CHECKOUT_HOUR) return { tenantId, checkedOut: 0, skipped: 'before 11:00' }
  const today = localDate(new Date(), tz)
  const rooms = await roomsToday(cb, today)
  const leaving = rooms.filter((r) => r.departure && r.departure.status === 'checked_in')
  if (!leaving.length) return { tenantId, checkedOut: 0 }

  const dayStart = new Date(Date.now() - (p.hour * 60 + p.minute) * 60_000).toISOString()
  const { data: tried } = await db
    .from('room_cleaning_events')
    .select('room_id')
    .eq('tenant_id', tenantId)
    .in('event_type', ['auto_checkout', 'auto_checkout_failed'])
    .gte('created_at', dayStart)
  const done = new Set((tried ?? []).map((t) => String(t.room_id)))

  // Group by booking: check the whole booking out when all its rooms leave today, otherwise only the leaving rooms.
  const byRes = new Map<string, typeof leaving>()
  for (const r of leaving) {
    if (done.has(r.id)) continue
    const id = r.departure!.reservationID
    byRes.set(id, [...(byRes.get(id) ?? []), r])
  }

  let checkedOut = 0
  for (const [reservationID, list] of byRes) {
    const log = (room: (typeof list)[number], type: string, detail: string) =>
      db.from('room_cleaning_events').insert({ tenant_id: tenantId, room_id: room.id, room_name: room.name, event_type: type, detail })
    try {
      const detail = await getReservationDetail(cb, reservationID)
      const allLeave = detail.rooms.filter((x) => x.roomID).every((x) => x.endDate === today)
      if (allLeave) await checkOut(cb, reservationID)
      else for (const room of list) await checkOutRoom(cb, reservationID, room.id)
      for (const room of list) await log(room, 'auto_checkout', `Check-out automático 11:00 — ${room.departure!.guestName}`)
      checkedOut += list.length
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e)
      for (const room of list) await log(room, 'auto_checkout_failed', `No se pudo hacer el check-out automático de ${room.departure!.guestName}: ${m.slice(0, 160)}`)
    }
  }
  return { tenantId, checkedOut }
}
