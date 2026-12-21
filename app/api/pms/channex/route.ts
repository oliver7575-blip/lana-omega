import { ownerOnly } from '@/lib/owner-only'
import { NextResponse } from 'next/server'
import { dbError, forbidReadOnly, pmsCaller } from '@/lib/pms-staff'
import { channexFor, pullBookings, pushAri, setupChannex } from '@/lib/pms-channex'

export const maxDuration = 60

/** Status for PMS → Channels: connection, ids, recent sync log and booking revisions. */
export async function GET() {
  const notOwner = await ownerOnly()
  if (notOwner) return notOwner
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const cx = await channexFor(c.db, c.tenantId)
  const [types, plans, log, revs] = await Promise.all([
    c.db.from('pms_room_types').select('name, channex_room_type_id').eq('tenant_id', c.tenantId).eq('active', true).order('sort_order'),
    c.db.from('pms_rate_plans').select('name, channex_rate_plan_ids').eq('tenant_id', c.tenantId).eq('active', true).order('min_nights'),
    c.db.from('pms_channex_log').select('kind, ok, detail, created_at').eq('tenant_id', c.tenantId).order('created_at', { ascending: false }).limit(25),
    c.db.from('pms_channex_revisions').select('revision_id, status, ota_name, ota_reservation_code, result, error, acked, reservation_ids, received_at, payload->customer->>name, payload->customer->>surname, payload->>arrival_date, payload->>departure_date')
      .eq('tenant_id', c.tenantId).order('received_at', { ascending: false }).limit(40),
  ])
  const err = types.error || plans.error || log.error || revs.error
  if (err) return dbError(err, 500)
  return NextResponse.json({
    connected: !!cx,
    environment: cx ? (cx.conn.base.includes('staging') ? 'staging' : 'production') : null,
    propertyId: cx?.conn.propertyId ?? null,
    roomTypes: types.data, ratePlans: plans.data, log: log.data, revisions: revs.data,
  })
}

/** { action: 'setup' | 'push' | 'pull' } */
export async function POST(req: Request) {
  const notOwner = await ownerOnly()
  if (notOwner) return notOwner
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const { action } = (await req.json().catch(() => ({}))) as { action?: string }
  try {
    if (action === 'setup') {
      // The webhook must point at a stable address: the branch URL on previews, the real domain in production.
      const origin = process.env.VERCEL_ENV === 'preview' && process.env.VERCEL_BRANCH_URL
        ? `https://${process.env.VERCEL_BRANCH_URL}`
        : new URL(req.url).origin
      const steps = await setupChannex(c.tenantId, origin)
      const ari = await pushAri(c.tenantId)
      return NextResponse.json({ ok: true, detail: [...steps, ari].join('\n') })
    }
    if (action === 'push') return NextResponse.json({ ok: true, detail: await pushAri(c.tenantId) })
    if (action === 'pull') return NextResponse.json({ ok: true, detail: await pullBookings(c.tenantId) })
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  } catch (e) {
    const { logChannex } = await import('@/lib/pms-channex')
    await logChannex(c.db, c.tenantId, String(action), false, (e as Error).message)
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
