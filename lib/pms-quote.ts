/**
 * Availability + price of every room type and rate plan for a stay — the one calculation used by
 * the staff "New reservation" form and the public booking engine. Rates are before tax; `total`
 * adds IVA + ISH (the booking engine never sells walk-ins, so taxes always apply there).
 */
import type { createServiceClient } from './supabase/service'

type DB = ReturnType<typeof createServiceClient>
const DAY = 86400000

export interface QuotePlan { kind: string; name: string; ownPrice?: boolean; eligible: boolean; net: number; total: number; refundable: boolean; freeCancelDays: number | null; depositNights: number; prepayFull: boolean }
export interface QuoteOption {
  roomTypeId: string; name: string; description: string | null; photos: string[]; maxGuests: number; maxAdults: number
  free: number; freeRooms: { id: string; name: string }[]; problems: string[]; plans: QuotePlan[]
}
export interface Quote { checkIn: string; checkOut: string; nights: number; ivaPct: number; ishPct: number; options: QuoteOption[] }

/**
 * `online`: the guest-facing booking engine and public API, where "Rooms to sell" (PMS → Rates) caps how many
 * rooms may be sold. Staff see every free room.
 */
export async function quoteStay(db: DB, tenantId: string, checkIn: string, checkOut: string, opts: { online?: boolean } = {}): Promise<Quote | { error: string }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkIn) || !/^\d{4}-\d{2}-\d{2}$/.test(checkOut) || checkOut <= checkIn) {
    return { error: 'Check-out must be after check-in' }
  }
  const nights: string[] = []
  for (let t = new Date(checkIn + 'T00:00:00Z').getTime(); t < new Date(checkOut + 'T00:00:00Z').getTime(); t += DAY) {
    nights.push(new Date(t).toISOString().slice(0, 10))
  }
  if (nights.length > 366) return { error: 'At most one year' }

  const { data: tenant } = await db.from('tenants').select('booking_config').eq('id', tenantId).single()
  const cfg = (tenant?.booking_config ?? {}) as { tax_iva_pct?: number; tax_ish_pct?: number }
  const ivaPct = Number(cfg.tax_iva_pct ?? 16)
  const ishPct = Number(cfg.tax_ish_pct ?? 3)

  const [types, rooms, rates, sold, plans, assigned, planRates] = await Promise.all([
    db.from('pms_room_types').select('id, name, description, photos, max_adults, max_children').eq('tenant_id', tenantId).eq('active', true).order('sort_order'),
    db.from('pms_rooms').select('id, name, room_type_id').eq('tenant_id', tenantId).eq('active', true).order('sort_order'),
    db.from('pms_rates').select('room_type_id, night, price, min_stay, max_stay, rooms_to_sell, closed, closed_to_arrival, closed_to_departure').eq('tenant_id', tenantId).gte('night', checkIn).lte('night', checkOut),
    db.from('pms_room_nights').select('room_type_id, night').eq('tenant_id', tenantId).gte('night', checkIn).lt('night', checkOut),
    db.from('pms_rate_plans').select('id, kind, name, discount_pct, min_nights, refundable, free_cancel_days, deposit_nights, prepay_full').eq('tenant_id', tenantId).eq('active', true).order('min_nights'),
    db.from('pms_room_assignments').select('room_id').eq('tenant_id', tenantId).gte('night', checkIn).lt('night', checkOut),
    db.from('pms_plan_rates').select('rate_plan_id, room_type_id, night, price, min_stay, max_stay, closed, closed_to_arrival, closed_to_departure')
      .eq('tenant_id', tenantId).gte('night', checkIn).lte('night', checkOut),
  ])
  const err = types.error || rooms.error || rates.error || sold.error || plans.error || assigned.error || planRates.error
  if (err) return { error: err.message }

  const takenRooms = new Set((assigned.data ?? []).map((a) => a.room_id as string))
  const options: QuoteOption[] = (types.data ?? []).map((t) => {
    const typeRooms = (rooms.data ?? []).filter((r) => r.room_type_id === t.id)
    const rateOf = new Map((rates.data ?? []).filter((r) => r.room_type_id === t.id).map((r) => [r.night as string, r]))
    let free = typeRooms.length
    let sum = 0
    const problems: string[] = []
    for (const n of nights) {
      const r = rateOf.get(n)
      const used = (sold.data ?? []).filter((s) => s.room_type_id === t.id && s.night === n).length
      // "Rooms to sell" caps online sales below the rooms really free.
      const cap = opts.online && r?.rooms_to_sell != null ? Math.min(Number(r.rooms_to_sell), typeRooms.length) : typeRooms.length
      free = Math.min(free, cap - used)
      if (!r || r.price == null) problems.push(`no price on ${n}`)
      else sum += Number(r.price)
      if (r?.closed) problems.push(`closed on ${n}`)
    }
    const arrival = rateOf.get(checkIn)
    if (arrival?.closed_to_arrival) problems.push('closed to arrival')
    if (rateOf.get(checkOut)?.closed_to_departure) problems.push('closed to departure')
    if (arrival && nights.length < arrival.min_stay) problems.push(`minimum stay ${arrival.min_stay} nights`)
    if (arrival?.max_stay && nights.length > arrival.max_stay) problems.push(`maximum stay ${arrival.max_stay} nights`)
    // A rate plan's own price / restrictions for a night (PMS → Rates, plan rows) override the room type's.
    const own = new Map((planRates.data ?? []).filter((x) => x.room_type_id === t.id).map((x) => [`${x.rate_plan_id}|${x.night}`, x]))

    return {
      roomTypeId: t.id as string,
      name: t.name as string,
      description: (t.description as string | null) ?? null,
      photos: (t.photos as string[] | null) ?? [],
      maxGuests: Number(t.max_adults) + Number(t.max_children),
      maxAdults: Number(t.max_adults),
      free: Math.max(0, free),
      freeRooms: typeRooms.filter((r) => !takenRooms.has(r.id as string)).map((r) => ({ id: r.id as string, name: r.name as string })),
      problems,
      plans: (plans.data ?? []).map((p) => {
        const o = (n: string) => own.get(`${p.id}|${n}`)
        const hasOwn = nights.some((n) => o(n)?.price != null)
        // Without own prices: the Standard sum less the discount (as the database does); with them, night by night.
        const net = !hasOwn
          ? Math.round(sum * (1 - Number(p.discount_pct) / 100) * 100) / 100
          : Math.round(nights.reduce((t, n) => {
              const op = o(n)?.price
              const base = rateOf.get(n)?.price
              return t + (op != null ? Number(op) : base != null ? Number(base) * (1 - Number(p.discount_pct) / 100) : 0)
            }, 0) * 100) / 100
        const arr = o(checkIn)
        const planOk = !nights.some((n) => o(n)?.closed)
          && !arr?.closed_to_arrival && !o(checkOut)?.closed_to_departure
          && !(arr?.min_stay && nights.length < arr.min_stay)
          && !(arr?.max_stay && nights.length > arr.max_stay)
        return {
          kind: p.kind as string,
          name: p.name as string,
          ownPrice: hasOwn,
          eligible: nights.length >= Number(p.min_nights) && planOk,
          net,
          total: Math.round(net * (1 + (ivaPct + ishPct) / 100) * 100) / 100,
          refundable: !!p.refundable,
          freeCancelDays: (p.free_cancel_days as number | null) ?? null,
          depositNights: Number(p.deposit_nights ?? 1),
          prepayFull: !!p.prepay_full,
        }
      }),
    }
  })
  return { checkIn, checkOut, nights: nights.length, ivaPct, ishPct, options }
}
