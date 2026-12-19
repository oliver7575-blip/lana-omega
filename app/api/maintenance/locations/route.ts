import { NextResponse } from 'next/server'
import { maintenanceCaller } from '@/lib/maintenance-auth'

/** Location suggestions for tasks: the hotel's own PMS rooms (Omega PMS) plus places used before. */
export async function GET() {
  const c = await maintenanceCaller()
  if ('error' in c) return c.error
  const [{ data: rooms }, { data: used }] = await Promise.all([
    c.supabase.from('pms_rooms').select('name, sort_order').eq('tenant_id', c.tenantId).eq('active', true).order('sort_order'),
    c.supabase.from('maintenance_tasks').select('location').eq('tenant_id', c.tenantId).not('location', 'is', null).order('created_at', { ascending: false }).limit(300),
  ])
  const out: string[] = []
  for (const n of [...(rooms ?? []).map((r) => r.name as string), ...(used ?? []).map((u) => u.location as string)]) {
    const v = (n ?? '').trim()
    if (v && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v)
  }
  return NextResponse.json({ locations: out.slice(0, 80) })
}
