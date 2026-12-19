/**
 * Omega's own PMS (Escalón). Everything is read from / written to Omega's own
 * pms_* tables (supabase/migrations/20261219_escalon_pms.sql) — no outside API.
 *
 * Uses the service client, always filtered by tenant_id, because the guest
 * pipelines (WhatsApp, widget, crons) run without a signed-in staff user.
 */
import { createServiceClient } from '../supabase/service'
import type { AvailabilityResult, PmsAdapter, ReservationLookupResult } from './types'

const SOURCE_LABEL: Record<string, string> = {
  direct: 'Website',
  walk_in: 'Walk-In',
  phone: 'Phone',
  booking_com: 'Booking.com',
  airbnb: 'Airbnb',
  expedia: 'Expedia',
  other: 'Other',
}

interface ResRow {
  id: string
  code: string
  status: string
  source: string
  channel_booking_id: string | null
  check_in: string
  check_out: string
  adults: number
  children: number
  guest_name: string
  guest_email: string | null
  guest_phone: string | null
  total: number
  ota_collects: boolean
  created_at: string
  pms_reservation_rooms?: {
    pms_room_types: { name: string } | null
    pms_rooms: { name: string } | null
  }[]
}

const RES_SELECT =
  'id, code, status, source, channel_booking_id, check_in, check_out, adults, children, guest_name, guest_email, guest_phone, total, ota_collects, created_at, ' +
  'pms_reservation_rooms(pms_room_types(name), pms_rooms(name))'

/** Digits only, last 10 — matches +52 958…, 958…, 52958… the same way. */
function phoneKey(p: string | null | undefined): string {
  const d = (p ?? '').replace(/\D/g, '')
  return d.slice(-10)
}

function addDays(date: string, n: number): string {
  const d = new Date(date + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

function nightsBetween(a: string, b: string): string[] {
  const out: string[] = []
  for (let d = a; d < b; d = addDays(d, 1)) out.push(d)
  return out
}

function roomsOf(r: ResRow) {
  return (r.pms_reservation_rooms ?? []).map((x) => ({
    roomName: x.pms_rooms?.name ?? undefined,
    roomTypeName: x.pms_room_types?.name ?? undefined,
  }))
}

async function balanceOf(tenantId: string, reservationId: string): Promise<number> {
  const db = createServiceClient()
  const { data } = await db
    .from('pms_folio_lines')
    .select('amount')
    .eq('tenant_id', tenantId)
    .eq('reservation_id', reservationId)
    .eq('voided', false)
  return Math.round(((data ?? []) as { amount: number }[]).reduce((s, l) => s + Number(l.amount), 0) * 100) / 100
}

async function toLookup(tenantId: string, r: ResRow): Promise<ReservationLookupResult> {
  const rooms = roomsOf(r)
  return {
    found: true,
    reservationID: r.code,
    guestName: r.guest_name,
    guestEmail: r.guest_email ?? undefined,
    guestPhone: r.guest_phone ?? undefined,
    startDate: r.check_in,
    endDate: r.check_out,
    status: r.status,
    roomName: rooms[0]?.roomName,
    roomTypeName: rooms[0]?.roomTypeName,
    rooms,
    adults: String(r.adults),
    children: String(r.children),
    // OTA bookings are paid on the platform — never show a balance (business rule).
    balance: r.ota_collects ? 0 : await balanceOf(tenantId, r.id),
    sourceName: SOURCE_LABEL[r.source] ?? r.source,
    channelConfirmation: r.channel_booking_id ?? undefined,
  }
}

async function findByNumber(tenantId: string, confirmationNumber: string): Promise<ResRow | null> {
  const db = createServiceClient()
  const n = confirmationNumber.trim()
  if (!n) return null
  const { data } = await db
    .from('pms_reservations')
    .select(RES_SELECT)
    .eq('tenant_id', tenantId)
    .or(`code.eq.${n},channel_booking_id.eq.${n}`)
    .limit(1)
  return ((data ?? [])[0] as unknown as ResRow) ?? null
}

/**
 * Free units, price and restrictions per room type for a stay.
 * Exported so the panel and the booking page use the exact same rules as Lana.
 */
export async function omegaAvailability(
  tenantId: string,
  checkIn: string,
  checkOut: string,
  adults: number,
  children: number,
): Promise<AvailabilityResult> {
  const db = createServiceClient()
  const nights = nightsBetween(checkIn, checkOut)
  const base: AvailabilityResult = {
    success: true, checkIn, checkOut, nights: nights.length, guests: adults + children,
    anyAvailable: false, options: [], currency: 'MXN',
  }
  if (nights.length === 0) return { ...base, success: false, error: 'Check-out must be after check-in.' }

  const { data: tenant } = await db.from('tenants').select('booking_config').eq('id', tenantId).single()
  const cfg = (tenant?.booking_config ?? {}) as { tax_iva_pct?: number; tax_ish_pct?: number }
  // Rates are stored before tax; guests are quoted what they pay (IVA + ISH included).
  const taxFactor = 1 + (Number(cfg.tax_iva_pct ?? 16) + Number(cfg.tax_ish_pct ?? 3)) / 100

  const [types, rooms, rates, booked, plans] = await Promise.all([
    db.from('pms_room_types').select('id, name, max_adults, max_children').eq('tenant_id', tenantId).eq('active', true).order('sort_order'),
    db.from('pms_rooms').select('id, room_type_id').eq('tenant_id', tenantId).eq('active', true),
    db.from('pms_rates').select('room_type_id, night, price, min_stay, closed, closed_to_arrival, closed_to_departure')
      .eq('tenant_id', tenantId).gte('night', checkIn).lte('night', checkOut),
    db.from('pms_room_nights').select('room_type_id, night').eq('tenant_id', tenantId).gte('night', checkIn).lt('night', checkOut),
    db.from('pms_rate_plans').select('kind, discount_pct, min_nights').eq('tenant_id', tenantId).eq('active', true),
  ])
  for (const r of [types, rooms, rates, booked, plans]) if (r.error) return { ...base, success: false, error: r.error.message }

  // Long stays get the best refundable discount they qualify for (weekly / monthly).
  let discount = 0
  for (const p of (plans.data ?? []) as { kind: string; discount_pct: number; min_nights: number }[]) {
    if ((p.kind === 'weekly' || p.kind === 'monthly') && nights.length >= p.min_nights) discount = Math.max(discount, Number(p.discount_pct))
  }

  for (const t of (types.data ?? []) as { id: string; name: string; max_adults: number; max_children: number }[]) {
    const units = (rooms.data ?? []).filter((r: { room_type_id: string }) => r.room_type_id === t.id).length
    if (units === 0 || adults > t.max_adults || adults + children > t.max_adults + t.max_children) continue

    const rateByNight = new Map(
      ((rates.data ?? []) as { room_type_id: string; night: string; price: number | null; min_stay: number; closed: boolean; closed_to_arrival: boolean; closed_to_departure: boolean }[])
        .filter((r) => r.room_type_id === t.id).map((r) => [r.night, r]),
    )
    const arrival = rateByNight.get(checkIn)
    const departure = rateByNight.get(checkOut)
    if (arrival?.closed_to_arrival || departure?.closed_to_departure) continue
    if (arrival && nights.length < arrival.min_stay) continue

    let free = units
    let total = 0
    let priced = true
    for (const night of nights) {
      const rate = rateByNight.get(night)
      if (!rate || rate.closed || rate.price == null) { priced = false; free = 0; break }
      const used = (booked.data ?? []).filter((b: { room_type_id: string; night: string }) => b.room_type_id === t.id && b.night === night).length
      free = Math.min(free, units - used)
      total += Number(rate.price)
    }
    if (!priced || free <= 0) continue

    total = Math.round(total * (1 - discount / 100) * taxFactor * 100) / 100
    base.options.push({
      roomType: t.name,
      maxGuests: t.max_adults + t.max_children,
      unitsFree: free,
      pricePerNight: Math.round((total / nights.length) * 100) / 100,
      totalForStay: total,
    })
  }
  base.anyAvailable = base.options.length > 0
  return base
}

export function omegaAdapter(tenantId: string): PmsAdapter {
  const db = () => createServiceClient()

  async function list(filter: 'arrivals' | 'departures' | 'created', value: string) {
    let q = db().from('pms_reservations').select(RES_SELECT).eq('tenant_id', tenantId).neq('status', 'cancelled')
    if (filter === 'arrivals') q = q.eq('check_in', value)
    else if (filter === 'departures') q = q.eq('check_out', value)
    else q = q.gte('created_at', value)
    const { data, error } = await q
    return { rows: (data ?? []) as unknown as ResRow[], error: error?.message }
  }

  return {
    kind: 'omega',
    label: 'Omega PMS',
    omega: { tenantId },
    cacheKey: `omega:${tenantId}`,

    async lookupReservation(confirmationNumber) {
      const r = await findByNumber(tenantId, confirmationNumber)
      return r ? toLookup(tenantId, r) : { found: false }
    },

    async findReservationByPhone(phone) {
      const key = phoneKey(phone)
      if (key.length < 7) return { found: false }
      const today = new Date().toISOString().slice(0, 10)
      const { data, error } = await db()
        .from('pms_reservations').select(RES_SELECT)
        .eq('tenant_id', tenantId).in('status', ['confirmed', 'checked_in']).gte('check_out', today)
      if (error) return { found: false, error: error.message }
      const matches = ((data ?? []) as unknown as ResRow[]).filter((r) => phoneKey(r.guest_phone) === key)
      if (matches.length !== 1) return { found: false, matches: matches.length }
      return { ...(await toLookup(tenantId, matches[0])), matches: 1 }
    },

    async setContactPhone(confirmationNumber, phone) {
      const r = await findByNumber(tenantId, confirmationNumber)
      if (!r) return { success: false, error: 'Reservation not found' }
      if (phoneKey(r.guest_phone) === phoneKey(phone)) return { success: true, changed: false }
      const { error } = await db().from('pms_reservations').update({ guest_phone: phone, updated_at: new Date().toISOString() }).eq('id', r.id)
      return error ? { success: false, error: error.message } : { success: true, changed: true }
    },

    async updateArrivalTime(confirmationNumber, arrivalTime) {
      const r = await findByNumber(tenantId, confirmationNumber)
      if (!r) return { success: false, error: 'Reservation not found' }
      const { error } = await db().from('pms_reservations')
        .update({ estimated_arrival: arrivalTime, updated_at: new Date().toISOString() }).eq('id', r.id)
      if (error) return { success: false, error: error.message }
      await db().from('pms_reservation_events').insert({
        tenant_id: tenantId, reservation_id: r.id, event_type: 'arrival_time', detail: arrivalTime, by_whom: 'Lana',
      })
      return { success: true }
    },

    async getArrivalsInWindow(date) {
      const { rows, error } = await list('arrivals', date)
      if (error) return { success: false, arrivals: [], error }
      return {
        success: true,
        arrivals: rows.map((r) => {
          const rooms = roomsOf(r)
          return { reservationID: r.code, guestName: r.guest_name, email: r.guest_email ?? undefined, status: r.status,
            startDate: r.check_in, endDate: r.check_out, roomName: rooms[0]?.roomName, roomTypeName: rooms[0]?.roomTypeName,
            rooms, phone: r.guest_phone ?? undefined }
        }),
      }
    },

    async getDeparturesInWindow(date) {
      const { rows, error } = await list('departures', date)
      if (error) return { success: false, departures: [], error }
      return {
        success: true,
        departures: rows.map((r) => {
          const rooms = roomsOf(r)
          return { reservationID: r.code, guestName: r.guest_name, email: r.guest_email ?? undefined, status: r.status,
            startDate: r.check_in, endDate: r.check_out, roomTypeName: rooms[0]?.roomTypeName, rooms, phone: r.guest_phone ?? undefined }
        }),
      }
    },

    async getRecentlyCreatedReservations(sinceHoursAgo) {
      const since = new Date(Date.now() - sinceHoursAgo * 3600_000).toISOString()
      const { rows, error } = await list('created', since)
      if (error) return { success: false, reservations: [], error }
      return {
        success: true,
        reservations: rows.map((r) => {
          const rooms = roomsOf(r)
          return { reservationID: r.code, guestName: r.guest_name, startDate: r.check_in, endDate: r.check_out,
            roomTypeName: rooms[0]?.roomTypeName, rooms, phone: r.guest_phone ?? undefined }
        }),
      }
    },

    async getRoomTypePhotos() {
      const { data, error } = await db().from('pms_room_types').select('name, photos')
        .eq('tenant_id', tenantId).eq('active', true).order('sort_order')
      if (error) return { success: false, roomTypes: [], error: error.message }
      return { success: true, roomTypes: ((data ?? []) as { name: string; photos: string[] }[]).map((t) => ({ roomTypeName: t.name, photos: t.photos ?? [] })) }
    },

    checkAvailability: (checkIn, checkOut, adults, children) => omegaAvailability(tenantId, checkIn, checkOut, adults, children),

    async testConnection() {
      const { count, error } = await db().from('pms_rooms').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId)
      if (error) return { ok: false, error: error.message }
      return count ? { ok: true, detail: `${count} rooms set up` } : { ok: false, error: 'No rooms set up yet' }
    },
  }
}
