import { pushToTenant } from './push'
import { logEvent, sendStaffText, type EngineContext, type StaffRow } from './maintenance-engine'

/** Material requests: parts and supplies the maintenance team needs, approved and tracked by managers. */
export const MATERIAL_STATUSES = ['requested', 'approved', 'rejected', 'ordered', 'received', 'cancelled'] as const
export type MaterialStatus = (typeof MATERIAL_STATUSES)[number]

export interface MaterialItem {
  item: string
  quantity?: number | null
  unit?: string | null
  note?: string | null
}

export interface MaterialRow {
  id: string
  task_id: string | null
  item: string
  quantity: number
  unit: string | null
  est_cost: number | null
  actual_cost: number | null
  supplier: string | null
  note: string | null
  status: MaterialStatus
  requested_by_staff: string | null
  requested_by_name: string | null
  source: 'panel' | 'whatsapp'
  decided_by: string | null
  decided_at: string | null
  decision_note: string | null
  ordered_at: string | null
  received_at: string | null
  created_at: string
}

/** Which status changes are allowed from each status. */
export const NEXT_STATUS: Record<MaterialStatus, MaterialStatus[]> = {
  requested: ['approved', 'rejected', 'cancelled'],
  approved: ['ordered', 'received', 'cancelled', 'requested'],
  ordered: ['received', 'cancelled', 'approved'],
  rejected: ['requested'],
  received: ['ordered'],
  cancelled: ['requested'],
}

export function cleanItems(raw: unknown): MaterialItem[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((r) => {
      const o = (r ?? {}) as Record<string, unknown>
      const item = String(o.item ?? '').trim().slice(0, 200)
      const q = Number(o.quantity)
      return {
        item,
        quantity: Number.isFinite(q) && q > 0 ? Math.min(q, 100000) : 1,
        unit: typeof o.unit === 'string' && o.unit.trim() ? o.unit.trim().slice(0, 40) : null,
        note: typeof o.note === 'string' && o.note.trim() ? o.note.trim().slice(0, 300) : null,
      }
    })
    .filter((i) => i.item)
    .slice(0, 20)
}

export const itemLabel = (m: { item: string; quantity: number | null; unit: string | null }) =>
  `${m.quantity && m.quantity !== 1 ? `${m.quantity}${m.unit ? ` ${m.unit}` : ' ×'} ` : m.unit ? `1 ${m.unit} ` : ''}${m.item}`

/** A staff member asked for materials on WhatsApp: record them, log on the task, tell the managers. */
export async function requestMaterialsFromStaff(
  ctx: EngineContext,
  staff: StaffRow,
  items: MaterialItem[],
  taskId: string | null,
  text: string
): Promise<number> {
  if (!items.length) return 0
  const rows = items.map((i) => ({
    tenant_id: ctx.tenantId,
    task_id: taskId,
    item: i.item,
    quantity: i.quantity ?? 1,
    unit: i.unit ?? null,
    note: i.note ?? null,
    requested_by_staff: staff.id,
    requested_by_name: staff.name,
    source: 'whatsapp',
    source_text: text.slice(0, 500),
  }))
  const { error } = await ctx.db.from('maintenance_materials').insert(rows)
  if (error) {
    console.error('[materials] insert failed', error.message)
    return 0
  }
  const list = items.map((i) => itemLabel({ item: i.item, quantity: i.quantity ?? 1, unit: i.unit ?? null })).join(', ')
  if (taskId) await logEvent(ctx, taskId, 'materials_requested', `${staff.name} pidió: ${list}`)
  await pushToTenant(ctx.tenantId, {
    title: 'Material request',
    body: `${staff.name}: ${list}`.slice(0, 180),
    url: '/maintenance#materials',
    tag: 'materials',
  })
  return rows.length
}

const STATUS_ES: Partial<Record<MaterialStatus, string>> = {
  approved: 'aprobado ✅',
  rejected: 'no aprobado ❌',
  ordered: 'pedido 🛒',
  received: 'ya llegó 📦',
}

/** Tell the person who asked (on WhatsApp) when their request is approved, refused, ordered or has arrived. */
export async function notifyRequester(ctx: EngineContext, m: MaterialRow, status: MaterialStatus, note?: string | null) {
  const word = STATUS_ES[status]
  if (!word || !m.requested_by_staff) return
  const { data: staff } = await ctx.db.from('maintenance_staff').select('*').eq('id', m.requested_by_staff).maybeSingle()
  if (!staff || !(staff as StaffRow).active) return
  const first = String((staff as StaffRow).name).split(' ')[0]
  const text = `Hola ${first}, tu pedido de material: ${itemLabel(m)} — ${word}.${note ? ` ${note}` : ''}`
  await sendStaffText(ctx, staff as StaffRow, m.task_id, text)
}
