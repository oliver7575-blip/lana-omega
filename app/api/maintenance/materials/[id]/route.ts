import { NextResponse } from 'next/server'
import { maintenanceCaller } from '@/lib/maintenance-auth'
import { MATERIAL_STATUSES, NEXT_STATUS, itemLabel, notifyRequester, type MaterialRow, type MaterialStatus } from '@/lib/maintenance-materials'
import { logEvent, loadEngineContext } from '@/lib/maintenance-engine'

const money = (v: unknown) => (v === '' || v == null ? null : Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : undefined)

/**
 * Change a material request: { status?, note?, est_cost?, actual_cost?, supplier?, quantity?, item?, unit?, notify? }.
 * Approve / reject / ordered / received tell the person who asked on WhatsApp (unless notify === false).
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await maintenanceCaller()
  if ('error' in c) return c.error
  const { data: m } = await c.supabase.from('maintenance_materials').select('*').eq('id', id).eq('tenant_id', c.tenantId).maybeSingle()
  if (!m) return NextResponse.json({ error: 'Request not found' }, { status: 404 })
  const row = m as MaterialRow
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const v: Record<string, unknown> = { updated_at: new Date().toISOString() }

  for (const k of ['est_cost', 'actual_cost'] as const) {
    if (body[k] !== undefined) {
      const n = money(body[k])
      if (n === undefined) return NextResponse.json({ error: 'Enter a valid amount' }, { status: 400 })
      v[k] = n
    }
  }
  if (typeof body.supplier === 'string') v.supplier = body.supplier.trim().slice(0, 120) || null
  if (typeof body.item === 'string') {
    if (!body.item.trim()) return NextResponse.json({ error: 'Item is required' }, { status: 400 })
    v.item = body.item.trim().slice(0, 200)
  }
  if (typeof body.unit === 'string') v.unit = body.unit.trim().slice(0, 40) || null
  if (body.quantity !== undefined) {
    const q = Number(body.quantity)
    if (!(q > 0)) return NextResponse.json({ error: 'Quantity must be more than 0' }, { status: 400 })
    v.quantity = q
  }

  const { data: me } = await c.supabase.from('staff_users').select('full_name, email').eq('id', c.staffUserId).maybeSingle()
  const who = (me?.full_name as string | null) || (me?.email as string | null) || 'staff'
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 300) || null : null

  let status: MaterialStatus | null = null
  if (body.status !== undefined && body.status !== row.status) {
    status = body.status as MaterialStatus
    if (!(MATERIAL_STATUSES as readonly string[]).includes(status)) return NextResponse.json({ error: 'Unknown status' }, { status: 400 })
    if (!NEXT_STATUS[row.status].includes(status)) {
      return NextResponse.json({ error: `Can't go from ${row.status} to ${status}` }, { status: 400 })
    }
    v.status = status
    const now = new Date().toISOString()
    if (status === 'approved' || status === 'rejected') {
      v.decided_by = who
      v.decided_at = now
      v.decision_note = note
    }
    if (status === 'requested') Object.assign(v, { decided_by: null, decided_at: null, decision_note: null })
    if (status === 'ordered') v.ordered_at = now
    if (status === 'received') v.received_at = now
  }

  const { data: updated, error } = await c.supabase.from('maintenance_materials').update(v).eq('id', id).select('*').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  if (status) {
    const ctx = await loadEngineContext(c.tenantId)
    if (row.task_id) await logEvent(ctx, row.task_id, `materials_${status}`, `${itemLabel(row)} — ${status} (${who})${note ? `: ${note}` : ''}`)
    if (body.notify !== false) {
      try {
        await notifyRequester(ctx, updated as MaterialRow, status, note)
      } catch (e) {
        console.error('[materials] notify failed', e)
      }
    }
  }
  return NextResponse.json({ material: updated })
}

/** Remove a request entered by mistake (only while it is still waiting for a decision). */
export async function DELETE(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await maintenanceCaller()
  if ('error' in c) return c.error
  const { data, error } = await c.supabase.from('maintenance_materials').delete().eq('id', id).eq('tenant_id', c.tenantId).eq('status', 'requested').select('id')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data?.length) return NextResponse.json({ error: 'Only requests still waiting for a decision can be removed' }, { status: 400 })
  return NextResponse.json({ ok: true })
}
