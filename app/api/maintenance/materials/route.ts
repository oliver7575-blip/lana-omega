import { NextResponse } from 'next/server'
import { maintenanceCaller } from '@/lib/maintenance-auth'
import { cleanItems } from '@/lib/maintenance-materials'
import { logEvent, loadEngineContext } from '@/lib/maintenance-engine'

/** Material requests for the maintenance panel (newest first) or one task (?task=id). */
export async function GET(request: Request) {
  const c = await maintenanceCaller()
  if ('error' in c) return c.error
  const url = new URL(request.url)
  const task = url.searchParams.get('task')
  let q = c.supabase
    .from('maintenance_materials')
    .select('*, maintenance_tasks(task_code, title, location)')
    .eq('tenant_id', c.tenantId)
    .order('created_at', { ascending: false })
    .limit(300)
  if (task) q = q.eq('task_id', task)
  const { data, error } = await q
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ materials: data ?? [] })
}

/** Staff in the panel add a request: { task_id?, items: [{ item, quantity, unit, note }], est_cost?, supplier? }. */
export async function POST(request: Request) {
  const c = await maintenanceCaller()
  if ('error' in c) return c.error
  const body = (await request.json().catch(() => ({}))) as {
    task_id?: string | null
    items?: unknown
    est_cost?: number | string | null
    supplier?: string | null
    requested_by_staff?: string | null
  }
  const items = cleanItems(body.items)
  if (!items.length) return NextResponse.json({ error: 'Add at least one item' }, { status: 400 })
  const taskId = body.task_id && /^[0-9a-f-]{36}$/i.test(body.task_id) ? body.task_id : null
  if (taskId) {
    const { data: t } = await c.supabase.from('maintenance_tasks').select('id').eq('id', taskId).eq('tenant_id', c.tenantId).maybeSingle()
    if (!t) return NextResponse.json({ error: 'Task not found' }, { status: 404 })
  }
  let requestedBy: { id: string; name: string } | null = null
  if (body.requested_by_staff) {
    const { data: s } = await c.supabase.from('maintenance_staff').select('id, name').eq('id', body.requested_by_staff).eq('tenant_id', c.tenantId).maybeSingle()
    if (s) requestedBy = { id: s.id as string, name: s.name as string }
  }
  const { data: me } = await c.supabase.from('staff_users').select('full_name, email').eq('id', c.staffUserId).maybeSingle()
  const who = (me?.full_name as string | null) || (me?.email as string | null) || 'staff'
  const cost = body.est_cost === '' || body.est_cost == null ? null : Number(body.est_cost)
  const rows = items.map((i) => ({
    tenant_id: c.tenantId,
    task_id: taskId,
    item: i.item,
    quantity: i.quantity ?? 1,
    unit: i.unit,
    note: i.note,
    est_cost: items.length === 1 && cost != null && Number.isFinite(cost) && cost >= 0 ? cost : null,
    supplier: body.supplier?.trim().slice(0, 120) || null,
    requested_by_staff: requestedBy?.id ?? null,
    requested_by_name: requestedBy?.name ?? who,
    source: 'panel',
  }))
  const { data, error } = await c.supabase.from('maintenance_materials').insert(rows).select('*')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (taskId) {
    const ctx = await loadEngineContext(c.tenantId)
    await logEvent(ctx, taskId, 'materials_requested', `${requestedBy?.name ?? who}: ${items.map((i) => `${i.quantity} ${i.unit ?? ''} ${i.item}`.replace(/\s+/g, ' ')).join(', ')}`)
  }
  return NextResponse.json({ materials: data })
}
