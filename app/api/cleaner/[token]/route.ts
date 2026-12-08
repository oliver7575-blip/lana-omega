import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { cloudbedsForTenant } from '@/lib/cloudbeds-tenant'
import { cleaningBoard, updateRoom } from '@/lib/cleaning'
import { acceptRequest, clockIn, clockOut, completeRequest, type CleaningStaffRow, type RequestRow } from '@/lib/cleaning-requests'

export const maxDuration = 60

/**
 * A cleaner's own page (opened with their private link, no login): clock in / out, their rooms for today
 * with "clean & ready", and the guest requests sent to them (accept / done).
 */
async function staffFor(token: string) {
  if (!/^[a-f0-9]{32,80}$/.test(token)) return null
  const db = createServiceClient()
  const { data } = await db.from('cleaning_staff').select('*').eq('access_token', token).maybeSingle()
  if (!data || !data.active) return null
  return { db, staff: data as CleaningStaffRow }
}

export async function GET(_r: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const s = await staffFor(token)
  if (!s) return NextResponse.json({ error: 'Este enlace no es válido.' }, { status: 404 })
  const { db, staff } = s
  const [{ data: tenant }, { data: reqs }] = await Promise.all([
    db.from('tenants').select('name, timezone').eq('id', staff.tenant_id).single(),
    db.from('cleaning_requests').select('id, code, room_name, summary, status, created_at').eq('assigned_staff_id', staff.id).in('status', ['notified', 'accepted']).order('created_at'),
  ])
  const tz = (tenant?.timezone as string) || 'America/Mexico_City'
  let rooms: unknown[] = []
  let roomsError: string | null = null
  const cb = await cloudbedsForTenant(db, staff.tenant_id)
  if (cb) {
    try {
      const board = await cleaningBoard(db, staff.tenant_id, cb, tz)
      const mine = new Set(staff.room_ids ?? [])
      rooms = board.rooms.filter((r) => mine.size === 0 || mine.has(r.id))
    } catch (e) {
      roomsError = e instanceof Error ? e.message : 'No se pudieron cargar las habitaciones'
    }
  }
  return NextResponse.json({
    hotel: tenant?.name ?? '',
    timezone: tz,
    staff: { name: staff.name, clockedIn: staff.clocked_in, clockedInAt: staff.clocked_in_at, hasRooms: (staff.room_ids ?? []).length > 0 },
    rooms,
    roomsError,
    requests: reqs ?? [],
  })
}

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const s = await staffFor(token)
  if (!s) return NextResponse.json({ error: 'Este enlace no es válido.' }, { status: 404 })
  const { db, staff } = s
  const body = (await request.json().catch(() => ({}))) as { action?: string; roomId?: string; requestId?: string }

  if (body.action === 'clock_in') {
    await clockIn(db, staff)
    return NextResponse.json({ ok: true })
  }
  if (body.action === 'clock_out') {
    await clockOut(db, staff)
    return NextResponse.json({ ok: true })
  }
  if ((body.action === 'clean' || body.action === 'notify') && body.roomId) {
    if (!(staff.room_ids ?? []).length || staff.room_ids.includes(body.roomId)) {
      const cb = await cloudbedsForTenant(db, staff.tenant_id)
      if (!cb) return NextResponse.json({ error: 'Cloudbeds no está conectado' }, { status: 400 })
      const { data: t } = await db.from('tenants').select('timezone').eq('id', staff.tenant_id).single()
      const r = await updateRoom({ db, tenantId: staff.tenant_id, cb, tz: (t?.timezone as string) || 'America/Mexico_City', roomId: body.roomId, action: body.action === 'notify' ? 'notify' : 'clean', by: `${staff.name} (página de limpieza)` })
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 })
      const n = r.guestNotice
      if (body.action === 'notify' && n && !n.sent) return NextResponse.json({ error: `No se pudo avisar al huésped. La oficina lo verá en el panel.` }, { status: 400 })
      return NextResponse.json({ ok: true, sent: n?.sent ?? false })
    }
    return NextResponse.json({ error: 'Esta habitación no está asignada a ti' }, { status: 403 })
  }
  if ((body.action === 'accept' || body.action === 'done') && body.requestId) {
    const { data } = await db.from('cleaning_requests').select('*').eq('id', body.requestId).eq('assigned_staff_id', staff.id).maybeSingle()
    if (!data) return NextResponse.json({ error: 'Solicitud no encontrada' }, { status: 404 })
    if (body.action === 'accept') await acceptRequest(db, data as RequestRow, staff.name)
    else await completeRequest(db, data as RequestRow, staff.name)
    return NextResponse.json({ ok: true })
  }
  return NextResponse.json({ error: 'Acción desconocida' }, { status: 400 })
}
