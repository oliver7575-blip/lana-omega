import { after, NextResponse } from 'next/server'
import { dbError, forbidReadOnly, pmsCaller } from '@/lib/pms-staff'
import { addDaysIso, pushAriSafe } from '@/lib/pms-channex'

const REASONS = ['maintenance', 'owner', 'private', 'other']
const isDay = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

/**
 * Blocked dates. POST { roomIds: string[], from, to (exclusive, like check-out), reason, note } blocks those rooms;
 * one room that can't be blocked doesn't stop the others. Channex is updated afterwards.
 */
export async function POST(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const b = (await req.json().catch(() => ({}))) as { roomIds?: unknown; from?: unknown; to?: unknown; reason?: unknown; note?: unknown }
  const roomIds = Array.isArray(b.roomIds) ? b.roomIds.filter((x): x is string => typeof x === 'string').slice(0, 50) : []
  if (!roomIds.length) return NextResponse.json({ error: 'Pick at least one room' }, { status: 400 })
  if (!isDay(b.from) || !isDay(b.to) || String(b.to) <= String(b.from)) return NextResponse.json({ error: 'The end date must be after the start date' }, { status: 400 })
  const reason = REASONS.includes(String(b.reason)) ? String(b.reason) : 'maintenance'
  const note = String(b.note ?? '').slice(0, 300)

  const made: string[] = []
  const failed: string[] = []
  for (const roomId of roomIds) {
    const { data, error } = await c.db.rpc('pms_create_block', {
      p_tenant: c.tenantId, p_room: roomId, p_from: b.from, p_to: b.to, p_reason: reason, p_note: note, p_by: c.who,
    })
    if (error) failed.push(error.message)
    else made.push(String(data))
  }
  if (made.length) after(async () => {
    const { data: rs } = await c.db.from('pms_rooms').select('room_type_id').in('id', roomIds)
    await pushAriSafe(c.tenantId, String(b.from), addDaysIso(String(b.to), -1), 'availability', [...new Set((rs ?? []).map((r) => r.room_type_id as string))])
  })
  if (!made.length) return NextResponse.json({ error: failed.join(' · ') }, { status: 409 })
  return NextResponse.json({ ok: true, blocked: made.length, failed })
}

/** DELETE ?id= — the room is for sale again on those dates. */
export async function DELETE(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const id = new URL(req.url).searchParams.get('id') ?? ''
  const { data, error } = await c.db.from('pms_blocks').delete().eq('id', id).eq('tenant_id', c.tenantId).select('start_date, end_date, room_id').maybeSingle()
  if (error) return dbError(error)
  if (!data) return NextResponse.json({ error: 'Block not found' }, { status: 404 })
  after(async () => {
    const { data: rm } = await c.db.from('pms_rooms').select('room_type_id').eq('id', data.room_id as string).maybeSingle()
    await pushAriSafe(c.tenantId, data.start_date as string, addDaysIso(data.end_date as string, -1), 'availability', rm ? [rm.room_type_id as string] : undefined)
  })
  return NextResponse.json({ ok: true })
}
