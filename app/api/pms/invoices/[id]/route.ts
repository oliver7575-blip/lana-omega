import { NextResponse } from 'next/server'
import { dbError, forbidReadOnly, pmsCaller } from '@/lib/pms-staff'

/** One invoice, as issued. */
export async function GET(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const { data } = await c.db.from('pms_invoices').select('*').eq('id', id).eq('tenant_id', c.tenantId).maybeSingle()
  if (!data) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
  return NextResponse.json({ invoice: data })
}

/** { action: 'void' } — an issued invoice is never edited; void it and issue a new one. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const body = (await req.json().catch(() => ({}))) as { action?: string }
  if (body.action !== 'void') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  const { data, error } = await c.db.from('pms_invoices').update({ status: 'void', voided_at: new Date().toISOString() })
    .eq('id', id).eq('tenant_id', c.tenantId).eq('status', 'issued').select('reservation_id, number, folio').maybeSingle()
  if (error) return dbError(error)
  if (!data) return NextResponse.json({ error: 'Invoice not found or already void' }, { status: 404 })
  await c.db.from('pms_reservation_events').insert({ tenant_id: c.tenantId, reservation_id: data.reservation_id, event_type: 'invoice_void', detail: `Invoice ${data.folio ?? `#${data.number}`} voided`, by_whom: c.who })
  return NextResponse.json({ ok: true })
}
