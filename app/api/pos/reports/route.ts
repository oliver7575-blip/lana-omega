import { NextResponse } from 'next/server'
import { posCaller, posTaxRate } from '@/lib/pos-auth'
import { getTables } from '@/lib/pos-tables'

export const maxDuration = 30

interface Item { itemId?: string; name: string; category?: string; price: number | string; quantity: number }

/**
 * Bar sales for reports, ?from=&to= (YYYY-MM-DD, Mexico City). Every sold line comes back as one row
 * (bill, time, how it was paid, who, where, item, category, quantity, amount, refunded) so the page can
 * filter and group however staff want. Paid table bills and charges to rooms; test charges left out.
 */
export async function GET(req: Request) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const u = new URL(req.url)
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })
  const day = (v: string | null, d: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : d)
  const from = day(u.searchParams.get('from'), today)
  const to = day(u.searchParams.get('to'), from)
  if (Date.parse(to) - Date.parse(from) > 400 * 86400000) return NextResponse.json({ error: 'Pick at most about a year.' }, { status: 400 })
  // Mexico City has no DST: UTC−6 all year.
  const start = new Date(`${from}T00:00:00-06:00`).toISOString()
  const end = new Date(new Date(`${to}T00:00:00-06:00`).getTime() + 86400000).toISOString()

  const [tabs, charges, tables, taxRate] = await Promise.all([
    c.db.from('pos_tabs').select('id, folio, slot, items, closed_at, closed_by, paid_method, refunded_lines')
      .eq('tenant_id', c.tenantId).eq('kind', 'table').eq('status', 'paid').gte('closed_at', start).lt('closed_at', end).limit(5000),
    c.db.from('pos_charges').select('id, room, guest_name, items, status, staff_email, created_at, voided_lines')
      .eq('tenant_id', c.tenantId).in('status', ['posted', 'voided']).gte('created_at', start).lt('created_at', end).limit(5000),
    getTables(c.db, c.tenantId),
    posTaxRate(c.db, c.tenantId),
  ])
  if (tabs.error) return NextResponse.json({ error: tabs.error.message }, { status: 500 })
  if (charges.error) return NextResponse.json({ error: charges.error.message }, { status: 500 })
  const tableName = (slot: number) => tables.find((t) => t.slot === slot)?.name ?? `Table ${slot}`
  const local = (iso: string) => {
    const d = new Date(new Date(iso).getTime() - 6 * 3600000)
    return { day: d.toISOString().slice(0, 10), hour: d.getUTCHours() }
  }

  const lines: {
    bill: string; source: 'table' | 'room'; at: string; day: string; hour: number; method: string; staff: string; place: string
    item: string; category: string; qty: number; amount: number; refunded: boolean
  }[] = []
  for (const t of tabs.data ?? []) {
    const gone = new Set((t.refunded_lines as number[] | null) ?? [])
    const { day: d, hour } = local(t.closed_at as string)
    ;((t.items as Item[] | null) ?? []).forEach((i, n) => lines.push({
      bill: (t.folio as string | null) ?? (t.id as string).slice(0, 6).toUpperCase(), source: 'table', at: t.closed_at as string, day: d, hour,
      method: (t.paid_method as string) || 'cash', staff: (t.closed_by as string) || '—', place: tableName(t.slot as number),
      item: i.name, category: i.category || 'Other', qty: Number(i.quantity) || 0,
      amount: Math.round(Number(i.price) * Number(i.quantity) * 100) / 100, refunded: gone.has(n),
    }))
  }
  for (const ch of charges.data ?? []) {
    const gone = new Set((ch.voided_lines as number[] | null) ?? [])
    const all = ch.status === 'voided'
    const { day: d, hour } = local(ch.created_at as string)
    ;((ch.items as Item[] | null) ?? []).forEach((i, n) => lines.push({
      bill: (ch.id as string).slice(0, 6).toUpperCase(), source: 'room', at: ch.created_at as string, day: d, hour,
      method: 'room', staff: (ch.staff_email as string) || '—', place: ch.room ? `Room ${String(ch.room).replace(/^room\s*/i, '')}` : 'Room',
      item: i.name, category: i.category || 'Other', qty: Number(i.quantity) || 0,
      amount: Math.round(Number(i.price) * Number(i.quantity) * 100) / 100, refunded: all || gone.has(n),
    }))
  }
  lines.sort((a, b) => a.at.localeCompare(b.at))
  return NextResponse.json({ from, to, taxRate, lines })
}
