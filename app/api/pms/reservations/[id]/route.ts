import { NextResponse, after } from 'next/server'
import { pushAriSafe } from '@/lib/pms-channex'
import { dbError, forbidReadOnly, minStayError, pmsCaller, type PmsCaller } from '@/lib/pms-staff'

type Ctx = { params: Promise<{ id: string }> }

async function load(c: PmsCaller, id: string) {
  const { data, error } = await c.db
    .from('pms_reservations')
    .select('*, pms_reservation_rooms(id, room_type_id, room_id, price_total, pms_room_types(name), pms_rooms(name)), pms_rate_plans(name, kind, refundable, free_cancel_days, deposit_nights, prepay_full)')
    .eq('tenant_id', c.tenantId)
    .eq('id', id)
    .maybeSingle()
  return { data, error }
}

export async function GET(_req: Request, ctx: Ctx) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const { id } = await ctx.params
  const { data, error } = await load(c, id)
  if (error) return dbError(error, 500)
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const [lines, events] = await Promise.all([
    c.db.from('pms_folio_lines').select('id, kind, description, amount, tax_amount, iva_amount, ish_amount, method, night, voided, created_by, created_at')
      .eq('tenant_id', c.tenantId).eq('reservation_id', id).order('created_at'),
    c.db.from('pms_reservation_events').select('event_type, detail, by_whom, created_at')
      .eq('tenant_id', c.tenantId).eq('reservation_id', id).order('created_at', { ascending: false }),
  ])
  const active = (lines.data ?? []).filter((l) => !l.voided)
  const charges = active.filter((l) => Number(l.amount) > 0).reduce((s, l) => s + Number(l.amount), 0)
  const paid = -active.filter((l) => Number(l.amount) < 0).reduce((s, l) => s + Number(l.amount), 0)
  const iva = active.reduce((s, l) => s + Number(l.iva_amount ?? 0), 0)
  const ish = active.reduce((s, l) => s + Number(l.ish_amount ?? 0), 0)
  return NextResponse.json({
    reservation: data,
    folio: lines.data ?? [],
    events: events.data ?? [],
    totals: { iva: Math.round(iva * 100) / 100, ish: Math.round(ish * 100) / 100, charges: Math.round(charges * 100) / 100, paid: Math.round(paid * 100) / 100, balance: Math.round((charges - paid) * 100) / 100 },
  })
}

/**
 * Actions: { action: 'edit' | 'assign_room' | 'check_in' | 'check_out' | 'cancel' | 'no_show' | 'add_line' | 'void_line', ... }
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const { id } = await ctx.params
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const { data: res, error: loadErr } = await load(c, id)
  if (loadErr) return dbError(loadErr, 500)
  if (!res) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const event = (event_type: string, detail?: string) =>
    c.db.from('pms_reservation_events').insert({ tenant_id: c.tenantId, reservation_id: id, event_type, detail: detail ?? null, by_whom: c.who })
  const now = new Date().toISOString()
  const today = String(b.today || now.slice(0, 10))

  switch (b.action) {
    case 'edit': {
      const keys = ['guest_name', 'guest_email', 'guest_phone', 'guest_country', 'estimated_arrival', 'notes', 'adults', 'children', 'channel_booking_id']
      const fields: Record<string, unknown> = {}
      for (const k of keys) if (k in b) fields[k] = b[k] === '' ? null : b[k]
      if ('guest_name' in fields && !String(fields.guest_name ?? '').trim()) return NextResponse.json({ error: 'Guest name is required' }, { status: 400 })
      const { error } = await c.db.from('pms_reservations').update({ ...fields, updated_at: now }).eq('id', id).eq('tenant_id', c.tenantId)
      if (error) return dbError(error)
      await event('edited', Object.keys(fields).join(', '))
      break
    }
    case 'assign_room': {
      const rr = String(b.reservation_room_id ?? res.pms_reservation_rooms?.[0]?.id ?? '')
      const { error } = await c.db.rpc('pms_assign_room', { p_tenant: c.tenantId, p_rr: rr, p_room: b.room_id || null, p_by: c.who })
      if (error) return dbError(error)
      break
    }
    case 'check_in': {
      if (res.status !== 'confirmed') return NextResponse.json({ error: `Reservation is ${res.status.replace('_', ' ')}` }, { status: 400 })
      if (res.check_in > today) return NextResponse.json({ error: 'Check-in date has not arrived yet' }, { status: 400 })
      const rooms = (res.pms_reservation_rooms ?? []) as { room_id: string | null }[]
      if (rooms.some((r) => !r.room_id)) return NextResponse.json({ error: 'Assign a room first' }, { status: 400 })
      // Only one checked-in reservation per room at a time.
      for (const r of rooms) {
        const { data: other } = await c.db.from('pms_reservation_rooms')
          .select('reservation_id, pms_reservations!inner(code, guest_name, status)')
          .eq('tenant_id', c.tenantId).eq('room_id', r.room_id as string).neq('reservation_id', id)
          .eq('pms_reservations.status', 'checked_in').limit(1)
        const o = other?.[0] as unknown as { pms_reservations: { code: string; guest_name: string } } | undefined
        if (o) return NextResponse.json({ error: `Room is still checked in for ${o.pms_reservations.guest_name} (${o.pms_reservations.code}) — check them out first` }, { status: 400 })
      }
      const { error } = await c.db.from('pms_reservations').update({ status: 'checked_in', checked_in_at: now, updated_at: now }).eq('id', id)
      if (error) return dbError(error)
      await event('checked_in')
      break
    }
    case 'check_out': {
      if (res.status !== 'checked_in') return NextResponse.json({ error: 'Guest is not checked in' }, { status: 400 })
      const { error } = await c.db.from('pms_reservations').update({ status: 'checked_out', checked_out_at: now, updated_at: now }).eq('id', id)
      if (error) return dbError(error)
      await event('checked_out')
      break
    }
    case 'check_back_in': {
      // A guest who checked out before their check-out date can be checked back in (Oliver 2026-12-19).
      if (res.status !== 'checked_out') return NextResponse.json({ error: 'Guest is not checked out' }, { status: 400 })
      if (today >= res.check_out) return NextResponse.json({ error: 'The stay has already ended — check back in is only possible before the check-out date' }, { status: 400 })
      for (const r of (res.pms_reservation_rooms ?? []) as { room_id: string | null }[]) {
        if (!r.room_id) continue
        const { data: other } = await c.db.from('pms_reservation_rooms')
          .select('reservation_id, pms_reservations!inner(code, guest_name, status)')
          .eq('tenant_id', c.tenantId).eq('room_id', r.room_id).neq('reservation_id', id)
          .eq('pms_reservations.status', 'checked_in').limit(1)
        const o = other?.[0] as unknown as { pms_reservations: { code: string; guest_name: string } } | undefined
        if (o) return NextResponse.json({ error: `Room is checked in for ${o.pms_reservations.guest_name} (${o.pms_reservations.code}) — check them out first` }, { status: 400 })
      }
      const { error } = await c.db.from('pms_reservations').update({ status: 'checked_in', checked_out_at: null, updated_at: now }).eq('id', id)
      if (error) return dbError(error)
      await event('checked_back_in')
      break
    }
    case 'undo_check_in': {
      if (res.status !== 'checked_in') return NextResponse.json({ error: 'Guest is not checked in' }, { status: 400 })
      const { error } = await c.db.from('pms_reservations').update({ status: 'confirmed', checked_in_at: null, updated_at: now }).eq('id', id)
      if (error) return dbError(error)
      await event('check_in_undone')
      break
    }
    case 'move': {
      // Calendar drag & drop: new room type / room / first night; price 'keep' | 'recalc' | 'custom' (net = before tax).
      const mode = String(b.mode ?? '')
      const newType = String(b.room_type_id ?? '')
      const newIn = b.check_in ? String(b.check_in) : res.check_in
      const oldType = res.pms_reservation_rooms?.[0]?.room_type_id
      if (newIn !== res.check_in || newType !== oldType) {
        const n = Math.round((new Date(res.check_out + 'T00:00:00Z').getTime() - new Date(res.check_in + 'T00:00:00Z').getTime()) / 86400000)
        const out = new Date(new Date(newIn + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10)
        const minErr = await minStayError(c, newType, newIn, out)
        if (minErr) return NextResponse.json({ error: minErr }, { status: 400 })
      }
      const { data: moved, error } = await c.db.rpc('pms_move_reservation', {
        p_tenant: c.tenantId,
        p_res: id,
        p_type: String(b.room_type_id ?? ''),
        p_room: b.room_id ? String(b.room_id) : null,
        p_check_in: b.check_in ? String(b.check_in) : null,
        p_mode: mode,
        p_net: mode === 'custom' ? Number(b.net) : null,
        p_by: c.who,
      })
      if (error) return dbError(error)
      {
        const nights = Math.round((new Date(res.check_out + 'T00:00:00Z').getTime() - new Date(res.check_in + 'T00:00:00Z').getTime()) / 86400000)
        const newOut = new Date(new Date(newIn + 'T00:00:00Z').getTime() + nights * 86400000).toISOString().slice(0, 10)
        // Old and new nights both change availability.
        after(() => pushAriSafe(c.tenantId, res.check_in < newIn ? res.check_in : newIn, res.check_out > newOut ? res.check_out : newOut))
      }
      return NextResponse.json({ ok: true, ...(moved as object) })
    }
    case 'cancel': {
      const { error } = await c.db.rpc('pms_cancel_reservation', { p_tenant: c.tenantId, p_res: id, p_by: c.who })
      if (error) return dbError(error)
      after(() => pushAriSafe(c.tenantId, res.check_in, res.check_out))
      break
    }
    case 'no_show': {
      if (res.status !== 'confirmed') return NextResponse.json({ error: 'Only a confirmed booking can be a no-show' }, { status: 400 })
      const { error } = await c.db.rpc('pms_cancel_reservation', { p_tenant: c.tenantId, p_res: id, p_by: c.who })
      if (error) return dbError(error)
      await c.db.from('pms_reservations').update({ status: 'no_show' }).eq('id', id)
      after(() => pushAriSafe(c.tenantId, res.check_in, res.check_out))
      await event('no_show')
      break
    }
    case 'add_line': {
      const kind = String(b.kind ?? '')
      const amount = Math.abs(Number(b.amount))
      if (!['payment', 'extra', 'refund', 'adjustment'].includes(kind) || !(amount > 0)) {
        return NextResponse.json({ error: 'Pick a type and an amount' }, { status: 400 })
      }
      // Payments reduce the balance (negative); charges, refunds paid back and adjustments increase it.
      const signed = kind === 'payment' ? -amount : amount
      const description = String(b.description ?? '').trim() || (kind === 'payment' ? `Payment (${b.method ?? 'cash'})` : kind)
      const { error } = await c.db.from('pms_folio_lines').insert({
        tenant_id: c.tenantId, reservation_id: id, kind, description, amount: signed,
        method: kind === 'payment' || kind === 'refund' ? String(b.method ?? 'cash') : null, created_by: c.who,
      })
      if (error) return dbError(error)
      await event('folio', `${kind} ${signed.toFixed(2)}`)
      break
    }
    case 'void_line': {
      const { error } = await c.db.from('pms_folio_lines').update({ voided: true })
        .eq('tenant_id', c.tenantId).eq('reservation_id', id).eq('id', String(b.line_id ?? ''))
      if (error) return dbError(error)
      await event('folio_void', String(b.line_id ?? ''))
      break
    }
    default:
      return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  }
  return NextResponse.json({ ok: true })
}
