import { NextResponse } from 'next/server'
import { cleaningCaller } from '@/lib/cleaning-auth'
import { createServiceClient } from '@/lib/supabase/service'
import { hotelGroup } from '@/lib/hotel-group'
import { adminCleanerNames } from '@/lib/cleaning'
import { fromZoned, localDate } from '@/lib/tz'

export const maxDuration = 30

/**
 * Units of cleaning (room check / half / full) per person for a date range, separately for each hotel of the group.
 * ?from=YYYY-MM-DD&to=YYYY-MM-DD (inclusive, in each hotel's own time zone). Default: this month so far.
 */
export async function GET(request: Request) {
  const c = await cleaningCaller()
  if ('error' in c) return c.error
  const db = createServiceClient()
  const url = new URL(request.url)
  const ok = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)
  // Each hotel's own panel shows its own tally only (Lalo's is in Lalo's Cleaning panel).
  const group = (await hotelGroup(db, c.tenantId)).filter((h) => h.id === c.tenantId)
  const out = []
  for (const h of group) {
    const { data: t } = await db.from('tenants').select('timezone').eq('id', h.id).maybeSingle()
    const tz = (t?.timezone as string) || 'America/Mexico_City'
    const today = localDate(new Date(), tz)
    const to = ok(url.searchParams.get('to')) ?? today
    const from = ok(url.searchParams.get('from')) ?? today
    const [fy, fm, fd] = from.split('-').map(Number)
    const [ty, tm, td] = to.split('-').map(Number)
    const start = fromZoned(fy, fm, fd, 0, 0, tz)
    const end = new Date(fromZoned(ty, tm, td, 0, 0, tz).getTime() + 86400_000)
    const { data } = await db
      .from('cleaning_tasks')
      .select('staff_name, kind, done_at')
      .eq('tenant_id', h.id)
      .eq('status', 'done')
      .gte('done_at', start.toISOString())
      .lt('done_at', end.toISOString())
      .limit(20000)
    const asStaff = await adminCleanerNames(db, h.id)
    const per = new Map<string, { name: string; room_check: number; half: number; full: number; request: number }>()
    for (const w of data ?? []) {
      const name = asStaff.get(String(w.staff_name ?? '').toLowerCase())?.name ?? String(w.staff_name ?? '—')
      const row = per.get(name) ?? { name, room_check: 0, half: 0, full: 0, request: 0 }
      const k = w.kind as 'room_check' | 'half' | 'full' | 'request'
      if (k in row) row[k]++
      per.set(name, row)
    }
    out.push({ hotelId: h.id, hotel: h.name, from, to, rows: [...per.values()].sort((a, b) => a.name.localeCompare(b.name)) })
  }
  return NextResponse.json({ hotels: out })
}
