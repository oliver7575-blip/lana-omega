import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { pmsForTenant } from '@/lib/pms'

/** The guest's linked reservation for this chat, scoped to the caller's tenant. */
async function linked(id: string) {
  const supabase = await createClient()
  const { data: c } = await supabase.from('conversations').select('tenant_id, guest_id').eq('id', id).single()
  if (!c?.guest_id) return null
  const { data: g } = await supabase.from('guest_reservations').select('confirmation_number').eq('guest_id', c.guest_id).maybeSingle()
  if (!g?.confirmation_number) return null
  return { tenantId: c.tenant_id as string, confirmation: g.confirmation_number as string, supabase }
}

export async function GET(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const l = await linked(id)
  if (!l) return NextResponse.json({ time: null })
  const pms = await pmsForTenant(l.supabase, l.tenantId)
  if (!pms) return NextResponse.json({ time: null })
  try {
    const r = (await pms.lookupReservation(l.confirmation)) as { found: boolean; arrivalTime?: string | null; estimatedArrivalTime?: string | null }
    if (pms.kind === 'lodgify') {
      const { data } = await createServiceClient().from('pms_arrival_times').select('arrival_time').eq('tenant_id', l.tenantId).eq('reservation_id', l.confirmation).maybeSingle()
      return NextResponse.json({ time: (data?.arrival_time as string | null) ?? null })
    }
    return NextResponse.json({ time: r.arrivalTime ?? r.estimatedArrivalTime ?? null })
  } catch {
    return NextResponse.json({ time: null })
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const l = await linked(id)
  if (!l) return NextResponse.json({ error: 'Link a reservation first' }, { status: 400 })
  const { time } = (await request.json().catch(() => ({}))) as { time?: string }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time ?? '')) return NextResponse.json({ error: 'Use the format HH:MM, e.g. 15:00' }, { status: 400 })
  const pms = await pmsForTenant(l.supabase, l.tenantId)
  if (!pms) return NextResponse.json({ error: 'No PMS connected' }, { status: 400 })
  const res = await pms.updateArrivalTime(l.confirmation, time!)
  if (!res.success) return NextResponse.json({ error: res.error ?? 'Could not save' }, { status: 502 })
  return NextResponse.json({ ok: true, time })
}
