import { NextResponse } from 'next/server'
import { dbError, pmsCaller } from '@/lib/pms-staff'

const DAY = 86400000

/**
 * Free units and the price of each rate plan per room type, for
 * ?check_in=YYYY-MM-DD&check_out=YYYY-MM-DD. Used by the "New reservation" form.
 */
export async function GET(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const url = new URL(req.url)
  const checkIn = url.searchParams.get('check_in') ?? ''
  const checkOut = url.searchParams.get('check_out') ?? ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkIn) || !/^\d{4}-\d{2}-\d{2}$/.test(checkOut) || checkOut <= checkIn) {
    return NextResponse.json({ error: 'Check-out must be after check-in' }, { status: 400 })
  }
  const nights: string[] = []
  for (let t = new Date(checkIn + 'T00:00:00Z').getTime(); t < new Date(checkOut + 'T00:00:00Z').getTime(); t += DAY) {
    nights.push(new Date(t).toISOString().slice(0, 10))
  }
  if (nights.length > 366) return NextResponse.json({ error: 'At most one year' }, { status: 400 })

  const { data: tenant } = await c.db.from('tenants').select('booking_config').eq('id', c.tenantId).single()
  const cfg = (tenant?.booking_config ?? {}) as { tax_iva_pct?: number; tax_ish_pct?: number }
  const ivaPct = Number(cfg.tax_iva_pct ?? 16)
  const ishPct = Number(cfg.tax_ish_pct ?? 3)

  const [types, rooms, rates, sold, plans, assigned] = await Promise.all([
    c.db.from('pms_room_types').select('id, name, max_adults, max_children').eq('tenant_id', c.tenantId).eq('active', true).order('sort_order'),
    c.db.from('pms_rooms').select('id, name, room_type_id').eq('tenant_id', c.tenantId).eq('active', true).order('sort_order'),
    c.db.from('pms_rates').select('room_type_id, night, price, min_stay, closed, closed_to_arrival, closed_to_departure').eq('tenant_id', c.tenantId).gte('night', checkIn).lte('night', checkOut),
    c.db.from('pms_room_nights').select('room_type_id, night').eq('tenant_id', c.tenantId).gte('night', checkIn).lt('night', checkOut),
    c.db.from('pms_rate_plans').select('kind, name, discount_pct, min_nights').eq('tenant_id', c.tenantId).eq('active', true).order('min_nights'),
    c.db.from('pms_room_assignments').select('room_id').eq('tenant_id', c.tenantId).gte('night', checkIn).lt('night', checkOut),
  ])
  const err = types.error || rooms.error || rates.error || sold.error || plans.error || assigned.error
  if (err) return dbError(err, 500)

  const takenRooms = new Set((assigned.data ?? []).map((a) => a.room_id as string))
  const options = (types.data ?? []).map((t) => {
    const typeRooms = (rooms.data ?? []).filter((r) => r.room_type_id === t.id)
    const rateOf = new Map((rates.data ?? []).filter((r) => r.room_type_id === t.id).map((r) => [r.night as string, r]))
    let free = typeRooms.length
    let sum = 0
    const problems: string[] = []
    for (const n of nights) {
      const r = rateOf.get(n)
      const used = (sold.data ?? []).filter((s) => s.room_type_id === t.id && s.night === n).length
      free = Math.min(free, typeRooms.length - used)
      if (!r || r.price == null) problems.push(`no price on ${n}`)
      else sum += Number(r.price)
      if (r?.closed) problems.push(`closed on ${n}`)
    }
    const arrival = rateOf.get(checkIn)
    if (arrival?.closed_to_arrival) problems.push('closed to arrival')
    if (rateOf.get(checkOut)?.closed_to_departure) problems.push('closed to departure')
    if (arrival && nights.length < arrival.min_stay) problems.push(`minimum stay ${arrival.min_stay} nights`)

    return {
      roomTypeId: t.id,
      name: t.name,
      maxGuests: Number(t.max_adults) + Number(t.max_children),
      free: Math.max(0, free),
      freeRooms: typeRooms.filter((r) => !takenRooms.has(r.id as string)).map((r) => ({ id: r.id, name: r.name })),
      problems,
      // Rates are before tax; the guest pays net + IVA + ISH.
      plans: (plans.data ?? []).map((p) => {
        const net = Math.round(sum * (1 - Number(p.discount_pct) / 100) * 100) / 100
        return {
          kind: p.kind,
          name: p.name,
          eligible: nights.length >= Number(p.min_nights),
          net,
          total: Math.round(net * (1 + (ivaPct + ishPct) / 100) * 100) / 100,
        }
      }),
    }
  })
  return NextResponse.json({ checkIn, checkOut, nights: nights.length, ivaPct, ishPct, options })
}
