import { NextResponse } from 'next/server'
import { pmsCaller } from '@/lib/pms-staff'
import { folioTotals } from '@/lib/pms-folio'

/** Dashboard (Omega PMS): today's guests, occupancy, what needs a person, coming up, channel mix, waitlist. */
const ACTIVE = ['pending_payment', 'confirmed', 'checked_in', 'checked_out']
const day = (tz: string, d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
const add = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const nightsBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000)

type Res = {
  id: string; code: string; status: string; source: string; check_in: string; check_out: string; guest_name: string
  estimated_arrival: string | null; total: number | null; ota_collects: boolean | null; created_at: string; adults: number | null; children: number | null
  pms_reservation_rooms: { room_id: string | null; room_type_id: string; price_total: number | null; pms_rooms: { name: string } | null; pms_room_types: { name: string } | null }[]
}

export async function GET() {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const { db, tenantId } = c
  const { data: t } = await db.from('tenants').select('name, booking_config').eq('id', tenantId).single()
  const tz = ((t?.booking_config ?? {}) as { timezone?: string }).timezone || 'America/Mexico_City'
  const today = day(tz)
  const end14 = add(today, 14), end30 = add(today, 30)

  const [resQ, roomsQ, blocksQ, cancelledQ, cleaningQ, emailsQ, escQ, payQ, maintQ, tabsQ] = await Promise.all([
    db.from('pms_reservations')
      .select('id, code, status, source, check_in, check_out, guest_name, estimated_arrival, total, ota_collects, created_at, adults, children, pms_reservation_rooms(room_id, room_type_id, price_total, pms_rooms(name), pms_room_types(name))')
      .eq('tenant_id', tenantId).in('status', ACTIVE).lte('check_in', end30).gte('check_out', add(today, -1)).limit(2000),
    db.from('pms_rooms').select('id, name, sort_order').eq('tenant_id', tenantId).eq('active', true).order('sort_order').order('name'),
    db.from('pms_blocks').select('room_id, start_date, end_date').eq('tenant_id', tenantId).lt('start_date', end14).gt('end_date', today),
    db.from('pms_reservations').select('id, cancelled_at').eq('tenant_id', tenantId).eq('status', 'cancelled').gte('cancelled_at', add(today, -1)),
    db.from('room_cleaning').select('room_id, status').eq('tenant_id', tenantId),
    db.from('inbound_emails').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('folder', 'inbox').eq('status', 'new').not('category', 'in', '(automated,review)'),
    db.from('escalations').select('id, conversation_id, category, urgency, summary, room, created_at', { count: 'exact' }).eq('tenant_id', tenantId).eq('status', 'new').is('handled_at', null).order('created_at', { ascending: false }).limit(20),
    db.from('payment_requests').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).in('status', ['needs_review', 'paid_unverified']),
    db.from('maintenance_tasks').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('priority', 'urgent').not('status', 'in', '(done,cancelled)'),
    db.from('pos_tabs').select('id, kind, slot, guest_name, room_label, opened_at, items, status, paid_amount, closed_at, refunds').eq('tenant_id', tenantId).or(`status.eq.open,and(status.eq.paid,closed_at.gte.${add(today, -2)})`),
  ])
  const res = (resQ.data ?? []) as unknown as Res[]
  const rooms = roomsQ.data ?? []
  const totalRooms = rooms.length

  // Folio balances for today's guests and the next 14 days' arrivals.
  const watch = res.filter((r) => r.check_out >= today && r.check_in <= end14)
  const { data: lines } = watch.length
    ? await db.from('pms_folio_lines').select('reservation_id, kind, amount, iva_amount, ish_amount, voided').in('reservation_id', watch.map((r) => r.id))
    : { data: [] }
  const byRes = new Map<string, { kind: string; amount: number }[]>()
  for (const l of lines ?? []) byRes.set(l.reservation_id as string, [...(byRes.get(l.reservation_id as string) ?? []), l as never])
  const balance = (r: Res) => (r.ota_collects ? 0 : Math.max(0, folioTotals(byRes.get(r.id) ?? []).balance))

  const live = res.filter((r) => r.status !== 'pending_payment')
  // Arrival times (reservation, Lana's notes, online check-in) and online check-in status — today and tomorrow.
  const soon = live.filter((r) => r.check_in === today || r.check_in === add(today, 1))
  const [etaQ, ckQ] = soon.length
    ? await Promise.all([
        db.from('pms_arrival_times').select('reservation_id, arrival_time').eq('tenant_id', tenantId).in('reservation_id', [...soon.map((r) => r.code), ...soon.map((r) => r.id)]),
        db.from('pms_checkins').select('reservation_id, sent_at, opened_at, submitted_at, arrival_time').eq('tenant_id', tenantId).in('reservation_id', soon.map((r) => r.id)),
      ])
    : [{ data: [] }, { data: [] }]
  const etaNote = new Map((etaQ.data ?? []).map((x) => [String(x.reservation_id), String(x.arrival_time ?? '')]))
  const ckBy = new Map((ckQ.data ?? []).map((x) => [String(x.reservation_id), x]))
  const etaOf = (r: Res) => r.estimated_arrival?.slice(0, 5) || (ckBy.get(r.id)?.arrival_time as string | undefined) || etaNote.get(r.code) || etaNote.get(r.id) || null
  const checkinOf = (r: Res) => {
    const k = ckBy.get(r.id)
    return k?.submitted_at ? 'done' : k?.opened_at ? 'opened' : k?.sent_at ? 'sent' : 'not_sent'
  }

  const roomsOf = (r: Res) => r.pms_reservation_rooms.map((rr) => rr.pms_rooms?.name ?? rr.pms_room_types?.name ?? '—').join(', ')
  const cleanByRoom = new Map((cleaningQ.data ?? []).map((x) => [String(x.room_id), String(x.status)]))
  const guest = (r: Res, kind: 'arrival' | 'departure' | 'stayover') => ({
    id: r.id, code: r.code, kind, name: r.guest_name, room: roomsOf(r), source: r.source, status: r.status,
    checkIn: r.check_in, checkOut: r.check_out, nights: nightsBetween(r.check_in, r.check_out), eta: etaOf(r),
    balance: balance(r),
    roomReady: kind === 'arrival' ? r.pms_reservation_rooms.every((rr) => !rr.room_id || (cleanByRoom.get(rr.room_id) ?? 'clean') === 'clean') : null,
  })
  const arrivals = live.filter((r) => r.check_in === today).map((r) => guest(r, 'arrival'))
  const departures = live.filter((r) => r.check_out === today).map((r) => guest(r, 'departure'))
  const stayovers = live.filter((r) => r.check_in < today && r.check_out > today).map((r) => guest(r, 'stayover'))

  // Occupancy: rooms sold or blocked each night.
  const blocks = blocksQ.data ?? []
  const nights = Array.from({ length: 14 }, (_, i) => add(today, i))
  let soldNights = 0, roomRevenue = 0
  const next14 = nights.map((n) => {
    let occ = 0
    for (const r of live) {
      if (r.check_in <= n && r.check_out > n) {
        occ += r.pms_reservation_rooms.length
        const len = Math.max(1, nightsBetween(r.check_in, r.check_out))
        for (const rr of r.pms_reservation_rooms) { soldNights++; roomRevenue += Number(rr.price_total ?? 0) / len }
      }
    }
    const blocked = blocks.filter((b) => b.start_date <= n && b.end_date > n).length
    return { night: n, occ, blocked, pct: totalRooms ? Math.round(((occ + blocked) / totalRooms) * 100) : 0 }
  })
  const tonight = next14[0]

  // Today's activity (in hotel time).
  const isToday = (iso: string | null) => !!iso && day(tz, new Date(iso)) === today
  const bookedToday = res.filter((r) => isToday(r.created_at) && r.status !== 'pending_payment')
  const cancelledToday = (cancelledQ.data ?? []).filter((r) => isToday(r.cancelled_at as string)).length

  // Channel mix: stays in the next 30 days.
  const mix: Record<string, number> = {}
  for (const r of live.filter((x) => x.check_out > today)) mix[r.source] = (mix[r.source] ?? 0) + 1

  // Tomorrow at a glance: who comes and goes, which rooms to get ready, what's still missing.
  const tmr = add(today, 1)
  const tmrArr = live.filter((r) => r.check_in === tmr && r.status !== 'checked_in')
  const tmrDep = live.filter((r) => r.check_out === tmr && r.status !== 'checked_out')
  const tomorrow = {
    date: tmr,
    occ: next14[1]?.occ ?? 0, pct: next14[1]?.pct ?? 0,
    arrivals: tmrArr.map((r) => ({ id: r.id, name: r.guest_name, room: roomsOf(r), nights: nightsBetween(r.check_in, r.check_out), source: r.source, eta: etaOf(r), balance: balance(r), checkin: checkinOf(r) })),
    departures: tmrDep.map((r) => ({ id: r.id, name: r.guest_name, room: roomsOf(r), balance: balance(r) })),
  }

  const coming = live.filter((r) => r.check_in > today && r.check_in <= end14).sort((a, b) => a.check_in.localeCompare(b.check_in)).slice(0, 12)
    .map((r) => ({ id: r.id, code: r.code, name: r.guest_name, checkIn: r.check_in, nights: nightsBetween(r.check_in, r.check_out), room: roomsOf(r), source: r.source, due: balance(r) > 0 }))


  const openTabs = (tabsQ.data ?? []).filter((x) => x.status === 'open' && Array.isArray(x.items) && (x.items as unknown[]).length > 0).length
  // Bar money taken today (paid bills closed today, less refunds made today) — same rule as the cash-up report.
  let barPaidToday = 0
  for (const x of tabsQ.data ?? []) {
    if (x.status !== 'paid') continue
    if (isToday(x.closed_at as string)) barPaidToday += Number(x.paid_amount ?? 0)
    for (const f of ((x.refunds as { at: string; amount: number }[] | null) ?? [])) if (isToday(f.at)) barPaidToday -= Number(f.amount)
  }
  const due = arrivals.filter((a) => a.balance > 0).length
  const notReady = arrivals.filter((a) => a.roomReady === false).length

  // Online check-in: today's and tomorrow's arrivals.
  const checkins = soon.map((r) => ({ id: r.id, code: r.code, name: r.guest_name, checkIn: r.check_in, room: roomsOf(r), status: checkinOf(r), checkedIn: r.status === 'checked_in' }))
    .sort((a, b) => a.checkIn.localeCompare(b.checkIn) || a.name.localeCompare(b.name))

  // Room status board for today.
  const board = rooms.map((rm) => {
    const here = live.filter((r) => r.pms_reservation_rooms.some((rr) => rr.room_id === rm.id))
    const inHouse = here.find((r) => r.check_in < today && r.check_out > today)
    const arriving = here.find((r) => r.check_in === today)
    const leaving = here.find((r) => r.check_out === today)
    const blocked = blocks.some((b) => b.room_id === rm.id && b.start_date <= today && b.end_date > today)
    const state = blocked ? 'blocked' : inHouse ? 'occupied' : arriving && leaving ? 'turnover' : arriving ? 'arriving' : leaving ? 'departing' : 'free'
    const g = inHouse ?? arriving ?? leaving
    return { id: rm.id, name: rm.name as string, state, guest: g?.guest_name ?? null, reservationId: g?.id ?? null, clean: cleanByRoom.get(String(rm.id)) ?? null }
  })

  const escalations = ((escQ.data ?? []) as { id: string; conversation_id: string | null; category: string; urgency: string; summary: string; room: string | null; created_at: string }[])
    .map((e) => ({ id: e.id, conversationId: e.conversation_id, category: e.category, urgency: e.urgency, summary: e.summary, room: e.room, createdAt: e.created_at }))
  return NextResponse.json({
    escalations,
    checkins, board,
    hotel: t?.name ?? '', today, tz,
    totals: { arrivals: arrivals.length, departures: departures.length, stayovers: stayovers.length, rooms: totalRooms, occupied: tonight.occ, blocked: tonight.blocked, free: Math.max(0, totalRooms - tonight.occ - tonight.blocked), pct: tonight.pct },
    guests: { arrivals, departures, stayovers },
    needs: { emails: emailsQ.count ?? 0, escalations: escQ.count ?? 0, payments: payQ.count ?? 0, balancesDue: due, roomsNotReady: notReady, urgentMaintenance: maintQ.count ?? 0 },
    activity: { booked: bookedToday.length, cancelled: cancelledToday, roomNights: bookedToday.reduce((s, r) => s + nightsBetween(r.check_in, r.check_out) * r.pms_reservation_rooms.length, 0), revenue: bookedToday.reduce((s, r) => s + Number(r.total ?? 0), 0) },
    next14, avgRate: soldNights ? Math.round(roomRevenue / soldNights) : null,
    channels: mix, coming,
    tomorrow,
    bar: {
      openTabs, paidToday: Math.round(barPaidToday * 100) / 100,
      // The open tabs themselves, for the overview beside the rooms (biggest first).
      tabs: (tabsQ.data ?? [])
        .filter((x) => x.status === 'open' && Array.isArray(x.items) && (x.items as unknown[]).length > 0)
        .map((x) => {
          const items = x.items as { price: number; quantity: number }[]
          return {
            id: x.id as string, kind: x.kind as 'table' | 'room', slot: Number(x.slot), guest: (x.guest_name as string | null) ?? null,
            label: (x.room_label as string | null) ?? null, openedAt: (x.opened_at as string | null) ?? null,
            items: items.reduce((n, i) => n + Number(i.quantity || 0), 0),
            total: Math.round(items.reduce((n, i) => n + Number(i.price || 0) * Number(i.quantity || 0), 0) * 100) / 100,
          }
        })
        .sort((a, b) => b.total - a.total),
    },
  })
}
