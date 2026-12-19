import { NextResponse } from 'next/server'
import { pmsCaller, dbError } from '@/lib/pms-staff'
import { PROFILE_COLS, summarise } from '@/lib/guest-profiles'

/** Guest list with stay totals. ?q= name / phone / email / country, &filter=vip|returning|in_house|upcoming */
export async function GET(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const url = new URL(req.url)
  const q = (url.searchParams.get('q') || '').trim().replace(/[,()%]/g, ' ')
  const filter = url.searchParams.get('filter') || ''
  const today = url.searchParams.get('today') || new Date().toISOString().slice(0, 10)

  let query = c.db.from('guest_profiles').select(`${PROFILE_COLS}, pms_reservations(id, status, check_in, check_out, total)`)
    .eq('tenant_id', c.tenantId).is('merged_into', null).order('updated_at', { ascending: false }).limit(500)
  if (q) {
    const digits = q.replace(/\D/g, '')
    query = query.or([`name.ilike.%${q}%`, `email.ilike.%${q}%`, `country.ilike.%${q}%`, ...(digits.length >= 4 ? [`phone_key.ilike.%${digits.slice(-10)}%`] : [])].join(','))
  }
  if (filter === 'vip') query = query.eq('vip', true)
  const { data, error } = await query
  if (error) return dbError(error, 500)
  let guests = (data ?? []).map((g) => {
    const res = (g.pms_reservations ?? []) as { status: string; check_in: string; check_out: string; total: number | null }[]
    const { pms_reservations: _r, ...rest } = g as typeof g & { pms_reservations: unknown }
    return {
      ...rest,
      ...summarise(res, today),
      in_house: res.some((r) => r.status === 'checked_in'),
    }
  })
  if (filter === 'returning') guests = guests.filter((g) => g.stays > 1)
  if (filter === 'in_house') guests = guests.filter((g) => g.in_house)
  if (filter === 'upcoming') guests = guests.filter((g) => g.next)
  return NextResponse.json({ guests })
}
