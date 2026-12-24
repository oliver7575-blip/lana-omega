import { NextResponse } from 'next/server'
import { dbError, pmsCaller } from '@/lib/pms-staff'

/**
 * Cash-up / all payments for ?from&to (Mexico City days, inclusive)[&bar=0].
 * Rooms: payments and refunds recorded on guest bills (by the day they were recorded).
 * OTA: "Paid via Booking.com / Airbnb" bill lines (and refunds when cancelled); other channel-collected stays
 *      (Expedia) (Booking.com / Airbnb / Expedia), by arrival day — not money in hand.
 * Bar: paid bills by the day they were paid (an earlier payment carried by a reopened bill counts under its own method),
 *      refunds by the day they were made. Bar charges sent to a room are paid with the room, so they appear under Rooms.
 */
const METHODS = ['cash', 'card', 'stripe', 'transfer', 'ota', 'pro_bono', 'other'] as const
type Method = (typeof METHODS)[number]
const norm = (m: unknown): Method => {
  const s = String(m ?? '').toLowerCase()
  if (s === 'cash' || s === 'efectivo') return 'cash'
  if (s === 'card' || s === 'terminal' || s === 'tarjeta') return 'card'
  if (s === 'stripe' || s === 'link' || s === 'phone' || s === 'qr') return 'stripe'
  if (s === 'transfer' || s === 'transferencia' || s === 'spei') return 'transfer'
  if (s === 'booking_com' || s === 'airbnb' || s === 'expedia') return 'ota'
  if (s === 'pro_bono') return 'pro_bono'
  return 'other'
}
const DAY = 86400000
const isDay = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v)
const mxStart = (d: string) => new Date(`${d}T06:00:00Z`).toISOString() // 00:00 in Mexico City (UTC−6, no DST)
const mxDay = (iso: string) => new Date(Date.parse(iso) - 6 * 3600000).toISOString().slice(0, 10)
const r2 = (n: number) => Math.round(n * 100) / 100

export interface PayLine { day: string; at: string; source: 'room' | 'ota' | 'bar'; method: Method; amount: number; ref: string; who: string | null; note: string | null; link: string | null }

export async function GET(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const u = new URL(req.url)
  const from = u.searchParams.get('from'), to = u.searchParams.get('to')
  const withBar = u.searchParams.get('bar') !== '0'
  if (!isDay(from) || !isDay(to) || to < from) return NextResponse.json({ error: 'Choose a valid period' }, { status: 400 })
  if ((Date.parse(to) - Date.parse(from)) / DAY > 366) return NextResponse.json({ error: 'At most one year' }, { status: 400 })
  const start = mxStart(from), end = new Date(Date.parse(mxStart(to)) + DAY).toISOString()

  const [folio, ota, tabs] = await Promise.all([
    c.db.from('pms_folio_lines').select('kind, amount, method, description, created_at, created_by, reservation_id, pms_reservations!inner(code, guest_name, tenant_id)')
      .eq('pms_reservations.tenant_id', c.tenantId).in('kind', ['payment', 'refund']).eq('voided', false).gte('created_at', start).lt('created_at', end).limit(10000),
    c.db.from('pms_reservations').select('id, code, guest_name, source, check_in, ota_collects, status, pms_folio_lines(kind, amount, voided)')
      .eq('tenant_id', c.tenantId).eq('ota_collects', true).neq('status', 'cancelled').gte('check_in', from).lte('check_in', to).limit(5000),
    withBar
      ? c.db.from('pos_tabs').select('id, folio, slot, status, closed_at, closed_by, paid_method, paid_amount, credit, credit_method, refunds')
        .eq('tenant_id', c.tenantId).eq('kind', 'table').in('status', ['paid', 'reopened']).gte('closed_at', new Date(Date.parse(start) - 60 * DAY).toISOString()).limit(20000)
      : Promise.resolve({ data: [], error: null }),
  ])
  const err = folio.error || ota.error || tabs.error
  if (err) return dbError(err, 500)

  const lines: PayLine[] = []
  for (const l of folio.data ?? []) {
    const r = l.pms_reservations as unknown as { code: string; guest_name: string }
    const amt = l.kind === 'payment' ? -Number(l.amount) : -Math.abs(Number(l.amount))
    const m = norm(l.method)
    lines.push({ day: mxDay(l.created_at as string), at: l.created_at as string, source: m === 'ota' ? 'ota' : 'room', method: m, amount: r2(amt),
      ref: `${r.code} · ${r.guest_name}`, who: (l.created_by as string | null) ?? null, note: l.kind === 'refund' ? 'Refund' : (l.description as string | null), link: `/pms/reservations/${l.reservation_id}` })
  }
  for (const r of ota.data ?? []) {
    const charges = ((r.pms_folio_lines ?? []) as { kind: string; amount: number; voided: boolean }[])
      .filter((x) => !x.voided && ['room', 'extra', 'pos', 'adjustment'].includes(x.kind)).reduce((s, x) => s + Number(x.amount), 0)
    if (charges <= 0) continue
    // Booking.com / Airbnb carry a real "Paid via …" line on the bill now (counted above).
    if (r.source === 'booking_com' || r.source === 'airbnb') continue
    lines.push({ day: r.check_in as string, at: `${r.check_in}T12:00:00Z`, source: 'ota', method: 'ota', amount: r2(charges),
      ref: `${r.code} · ${r.guest_name}`, who: null, note: String(r.source).replace('_', '.'), link: `/pms/reservations/${r.id}` })
  }
  for (const t of tabs.data ?? []) {
    const ref = `Bar · ${t.folio ?? `Table ${t.slot}`}`
    const at = t.closed_at as string
    if (t.status === 'paid' && at >= start && at < end) {
      const credit = Math.max(0, Number(t.credit ?? 0))
      const paid = Number(t.paid_amount ?? 0)
      if (credit > 0) lines.push({ day: mxDay(at), at, source: 'bar', method: norm(t.credit_method ?? 'stripe'), amount: r2(Math.min(credit, paid)), ref, who: t.closed_by as string | null, note: 'Paid earlier (reopened bill)', link: '/pos/closed' })
      if (paid - credit > 0) lines.push({ day: mxDay(at), at, source: 'bar', method: norm(t.paid_method ?? 'cash'), amount: r2(paid - credit), ref, who: t.closed_by as string | null, note: null, link: '/pos/closed' })
    }
    // Refunds of paid bills (a reopened bill's refund only cancels a payment that is no longer counted).
    if (t.status === 'paid') {
      for (const f of (t.refunds as { at: string; amount: number; method?: string; by?: string | null }[] | null) ?? []) {
        if (f.at < start || f.at >= end) continue
        lines.push({ day: mxDay(f.at), at: f.at, source: 'bar', method: norm(f.method ?? t.paid_method), amount: -r2(Number(f.amount)), ref, who: f.by ?? null, note: 'Refund', link: '/pos/closed' })
      }
    }
  }
  lines.sort((a, b) => a.at.localeCompare(b.at))

  const zero = () => Object.fromEntries(METHODS.map((m) => [m, 0])) as Record<Method, number>
  const totals = { room: zero(), ota: zero(), bar: zero(), all: zero() }
  const days: Record<string, Record<Method, number>> = {}
  for (const l of lines) {
    totals[l.source][l.method] += l.amount
    totals.all[l.method] += l.amount
    ;(days[l.day] ??= zero())[l.method] += l.amount
  }
  const round = (o: Record<Method, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, r2(v)])) as Record<Method, number>
  return NextResponse.json({
    from, to, bar: withBar, methods: METHODS,
    totals: { room: round(totals.room), ota: round(totals.ota), bar: round(totals.bar), all: round(totals.all) },
    by_day: Object.entries(days).sort(([a], [b]) => a.localeCompare(b)).map(([day, v]) => ({ day, ...round(v) })),
    lines,
  })
}
