import { NextResponse } from 'next/server'
import { apiAuth, range } from '@/lib/public-api'

/** GET /api/v1/sales?from&to — paid bar bills and bar charges posted to rooms (IVA included). */
export async function GET(req: Request) {
  const a = await apiAuth(req, 'sales:read')
  if (a instanceof NextResponse) return a
  const r = range(req)
  if (r instanceof NextResponse) return r
  // Days are Mexico City days.
  const start = new Date(`${r.from}T06:00:00Z`).toISOString()
  const end = new Date(Date.parse(`${r.to}T06:00:00Z`) + 86400000).toISOString()
  type Line = { name: string; category?: string; price: number; quantity: number }
  const [tabs, charges] = await Promise.all([
    a.db.from('pos_tabs').select('id, folio, slot, items, closed_at, paid_method, paid_amount, refunded_amount, closed_by')
      .eq('tenant_id', a.tenantId).eq('status', 'paid').gte('closed_at', start).lt('closed_at', end).order('closed_at').limit(5000),
    a.db.from('pos_charges').select('id, reservation_id, room, guest_name, items, total, status, created_at, voided_lines')
      .eq('tenant_id', a.tenantId).in('status', ['posted', 'voided']).gte('created_at', start).lt('created_at', end).order('created_at').limit(5000),
  ])
  const items = (l: unknown) => ((l as Line[]) ?? []).map((i) => ({ name: i.name, category: i.category ?? null, price: Number(i.price), quantity: i.quantity }))
  const bills = (tabs.data ?? []).map((t) => ({
    type: 'table', id: t.id, number: t.folio ?? null, table: t.slot, at: t.closed_at, paid_with: t.paid_method ?? 'cash',
    total: Number(t.paid_amount ?? 0), refunded: Number(t.refunded_amount ?? 0), staff: t.closed_by, items: items(t.items),
  }))
  const roomCharges = (charges.data ?? []).map((c) => {
    const lines = (c.items as Line[]) ?? []
    const voided = new Set((c.voided_lines as number[]) ?? [])
    return {
      type: 'room', id: c.id, reservation: c.reservation_id, room: c.room, guest: c.guest_name, at: c.created_at, status: c.status,
      total: Number(c.total), voided: lines.reduce((s, l, i) => s + (voided.has(i) ? Number(l.price) * l.quantity : 0), 0), items: items(c.items),
    }
  })
  const sum = (n: number[]) => Math.round(n.reduce((s, x) => s + x, 0) * 100) / 100
  return NextResponse.json({
    from: r.from, to: r.to, currency: 'MXN', taxes: 'IVA included',
    totals: {
      bills: sum(bills.map((b) => b.total - b.refunded)),
      room_charges: sum(roomCharges.map((c) => c.total - c.voided)),
    },
    sales: [...bills, ...roomCharges].sort((x, y) => String(x.at).localeCompare(String(y.at))),
  })
}
