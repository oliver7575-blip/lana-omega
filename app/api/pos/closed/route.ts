import { NextResponse } from 'next/server'
import { posCaller } from '@/lib/pos-auth'

/** Closed bills of the bar: paid / reopened table bills and room charges, newest first. ?from=&to= (YYYY-MM-DD, Mexico City). */
export async function GET(req: Request) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const u = new URL(req.url)
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })
  const day = (v: string | null, d: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : d)
  const from = day(u.searchParams.get('from'), today)
  const to = day(u.searchParams.get('to'), from)
  // Mexico City has no DST: UTC−6 all year.
  const start = new Date(`${from}T00:00:00-06:00`).toISOString()
  const end = new Date(new Date(`${to}T00:00:00-06:00`).getTime() + 86400000).toISOString()

  const [tabs, charges] = await Promise.all([
    c.db.from('pos_tabs')
      .select('id, folio, slot, items, status, note, opened_at, closed_at, reopened_at, closed_by, paid_method, paid_amount, pay_intent, refunded_amount, refunded_lines, refunds, credit, credit_method')
      .eq('tenant_id', c.tenantId).eq('kind', 'table').in('status', ['paid', 'reopened'])
      .gte('closed_at', start).lt('closed_at', end).order('closed_at', { ascending: false }).limit(300),
    c.db.from('pos_charges')
      .select('id, reservation_id, guest_name, room, items, total, status, staff_email, created_at, voided_at, voided_lines')
      .eq('tenant_id', c.tenantId).in('status', ['posted', 'test', 'voided'])
      .gte('created_at', start).lt('created_at', end).order('created_at', { ascending: false }).limit(300),
  ])
  if (tabs.error) return NextResponse.json({ error: tabs.error.message }, { status: 500 })
  if (charges.error) return NextResponse.json({ error: charges.error.message }, { status: 500 })
  // Reopened phone payments still sitting on a table as "already paid": these can still be refunded.
  const reopenedIds = (tabs.data ?? []).filter((t) => t.status === 'reopened').map((t) => t.id)
  const held: Record<string, number> = {}
  if (reopenedIds.length) {
    const { data } = await c.db.from('pos_tabs').select('credit_from, credit').eq('tenant_id', c.tenantId).eq('status', 'open').in('credit_from', reopenedIds).gt('credit', 0)
    for (const r of data ?? []) held[r.credit_from as string] = Number(r.credit)
  }
  return NextResponse.json({ from, to, tabs: (tabs.data ?? []).map((t) => ({ ...t, credit_held: held[t.id] ?? 0 })), charges: charges.data ?? [] })
}
