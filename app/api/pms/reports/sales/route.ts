import { NextResponse } from 'next/server'
import { dbError, pmsCaller } from '@/lib/pms-staff'

const TZ = 'America/Mexico_City'
const localDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ })
const r2 = (n: number) => Math.round(n * 100) / 100
const isDay = (s: string | null) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s)

interface Line {
  kind: string; amount: number; iva_amount: number | null; ish_amount: number | null; night: string | null; created_at: string; reservation_id: string
}
interface Res {
  id: string; code: string; status: string; source: string; guest_name: string; check_in: string; check_out: string; created_at: string
  pms_reservation_rooms: { room_type_id: string; pms_rooms: { name: string } | null }[]
}
interface Bucket { nights: number; net: number; iva: number; ish: number; total: number; other: number }
const empty = (): Bucket => ({ nights: 0, net: 0, iva: 0, ish: 0, total: 0, other: 0 })
const round = (b: Bucket): Bucket => ({ nights: b.nights, net: r2(b.net), iva: r2(b.iva), ish: r2(b.ish), total: r2(b.total), other: r2(b.other) })

/**
 * Sales report. ?from=YYYY-MM-DD&to=YYYY-MM-DD (inclusive) &types=<id,id> &sources=<direct,booking_com,…>
 * &basis=stay (nights stayed in the range; extras/bar by the day they were charged) | booked (reservations made in the range).
 */
export async function GET(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const u = new URL(req.url).searchParams
  const from = u.get('from'), to = u.get('to')
  if (!isDay(from) || !isDay(to) || from! > to!) return NextResponse.json({ error: 'Choose a valid date range' }, { status: 400 })
  const span = Math.round((Date.parse(to!) - Date.parse(from!)) / 86400000) + 1
  if (span > 731) return NextResponse.json({ error: 'Choose at most two years' }, { status: 400 })
  const types = (u.get('types') || '').split(',').filter(Boolean)
  const sources = (u.get('sources') || '').split(',').filter(Boolean)
  const basis = u.get('basis') === 'booked' ? 'booked' : 'stay'

  const [{ data: roomTypes }, { data: rooms }] = await Promise.all([
    c.db.from('pms_room_types').select('id, name, sort_order').eq('tenant_id', c.tenantId).order('sort_order'),
    c.db.from('pms_rooms').select('id, room_type_id').eq('tenant_id', c.tenantId).eq('active', true),
  ])

  // Lines in scope.
  const cols = 'kind, amount, iva_amount, ish_amount, night, created_at, reservation_id'
  const kinds = ['room', 'extra', 'pos', 'adjustment']
  let lines: Line[] = []
  if (basis === 'stay') {
    const fromTs = new Date(`${from}T00:00:00-06:00`).toISOString()
    const toTs = new Date(Date.parse(`${to}T00:00:00-06:00`) + 86400000).toISOString()
    const [a, b] = await Promise.all([
      c.db.from('pms_folio_lines').select(cols).eq('tenant_id', c.tenantId).eq('voided', false).eq('kind', 'room').gte('night', from!).lte('night', to!).limit(20000),
      c.db.from('pms_folio_lines').select(cols).eq('tenant_id', c.tenantId).eq('voided', false).in('kind', kinds.filter((k) => k !== 'room')).gte('created_at', fromTs).lt('created_at', toTs).limit(20000),
    ])
    if (a.error) return dbError(a.error, 500)
    if (b.error) return dbError(b.error, 500)
    lines = [...(a.data ?? []), ...(b.data ?? [])] as Line[]
  } else {
    const fromTs = new Date(`${from}T00:00:00-06:00`).toISOString()
    const toTs = new Date(Date.parse(`${to}T00:00:00-06:00`) + 86400000).toISOString()
    const { data: made, error } = await c.db.from('pms_reservations').select('id').eq('tenant_id', c.tenantId).gte('created_at', fromTs).lt('created_at', toTs).limit(5000)
    if (error) return dbError(error, 500)
    const ids = (made ?? []).map((r) => r.id as string)
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error: e2 } = await c.db.from('pms_folio_lines').select(cols).eq('tenant_id', c.tenantId).eq('voided', false).in('kind', kinds).in('reservation_id', ids.slice(i, i + 200))
      if (e2) return dbError(e2, 500)
      lines.push(...((data ?? []) as Line[]))
    }
  }

  // Their reservations.
  const resIds = Array.from(new Set(lines.map((l) => l.reservation_id)))
  const resById = new Map<string, Res>()
  for (let i = 0; i < resIds.length; i += 200) {
    const { data, error } = await c.db.from('pms_reservations')
      .select('id, code, status, source, guest_name, check_in, check_out, created_at, pms_reservation_rooms(room_type_id, pms_rooms(name))')
      .in('id', resIds.slice(i, i + 200))
    if (error) return dbError(error, 500)
    for (const r of (data ?? []) as unknown as Res[]) resById.set(r.id, r)
  }

  const typeName = new Map((roomTypes ?? []).map((t) => [t.id as string, t.name as string]))
  const byType = new Map<string, Bucket>(), bySource = new Map<string, Bucket>(), byDay = new Map<string, Bucket>(), byRes = new Map<string, Bucket>()
  const total = empty()
  const add = (m: Map<string, Bucket>, k: string) => { if (!m.has(k)) m.set(k, empty()); return m.get(k)! }

  for (const l of lines) {
    const r = resById.get(l.reservation_id)
    if (!r || r.status === 'pending_payment') continue
    const typeId = r.pms_reservation_rooms?.[0]?.room_type_id ?? 'none'
    if (types.length && !types.includes(typeId)) continue
    if (sources.length && !sources.includes(r.source)) continue
    const amt = Number(l.amount), iva = Number(l.iva_amount ?? 0), ish = Number(l.ish_amount ?? 0)
    const day = l.night ?? localDay(l.created_at)
    for (const b of [total, add(byType, typeId), add(bySource, r.source), add(byDay, day), add(byRes, r.id)]) {
      if (l.kind === 'room') {
        b.nights += 1; b.net += amt - iva - ish; b.iva += iva; b.ish += ish; b.total += amt
      } else {
        // Extras, bar (POS) and adjustments: counted apart from room revenue.
        b.other += amt; b.iva += iva; b.net += amt - iva - ish; b.ish += ish; b.total += amt
      }
    }
  }

  // Occupancy: room nights sold / rooms available (active rooms of the chosen types × days), stay basis only.
  const roomsInScope = (rooms ?? []).filter((x) => !types.length || types.includes(x.room_type_id as string)).length
  const available = basis === 'stay' ? roomsInScope * span : null
  const roomRevenueNet = r2(lines.filter((l) => l.kind === 'room' && byRes.has(l.reservation_id)).reduce((s, l) => s + Number(l.amount) - Number(l.iva_amount ?? 0) - Number(l.ish_amount ?? 0), 0))

  const summary = {
    ...round(total),
    room_revenue_net: roomRevenueNet,
    adr: total.nights ? r2(roomRevenueNet / total.nights) : 0,
    occupancy: available ? r2((total.nights / available) * 100) : null,
    revpar: available ? r2(roomRevenueNet / available) : null,
    rooms: roomsInScope,
    days: span,
    reservations: byRes.size,
  }
  const days: { day: string; b: Bucket }[] = []
  if (basis === 'stay') for (let i = 0; i < span; i++) {
    const day = new Date(Date.parse(`${from}T12:00:00Z`) + i * 86400000).toISOString().slice(0, 10)
    days.push({ day, b: round(byDay.get(day) ?? empty()) })
  } else for (const [day, b] of Array.from(byDay.entries()).sort()) days.push({ day, b: round(b) })

  return NextResponse.json({
    basis, from, to,
    summary,
    by_type: Array.from(byType.entries()).map(([id, b]) => ({ id, name: typeName.get(id) ?? '—', ...round(b) })).sort((a, b) => b.total - a.total),
    by_source: Array.from(bySource.entries()).map(([source, b]) => ({ source, ...round(b) })).sort((a, b) => b.total - a.total),
    by_day: days.map(({ day, b }) => ({ day, ...b })),
    reservations: Array.from(byRes.entries()).map(([id, b]) => {
      const r = resById.get(id)!
      return { id, code: r.code, guest: r.guest_name, source: r.source, status: r.status, check_in: r.check_in, check_out: r.check_out,
        type: typeName.get(r.pms_reservation_rooms?.[0]?.room_type_id ?? '') ?? '—', room: r.pms_reservation_rooms?.[0]?.pms_rooms?.name ?? null, ...round(b) }
    }).sort((a, b) => a.check_in.localeCompare(b.check_in)),
    room_types: (roomTypes ?? []).map((t) => ({ id: t.id, name: t.name })),
  })
}
