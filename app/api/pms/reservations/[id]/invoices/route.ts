import { NextResponse } from 'next/server'
import { dbError, forbidReadOnly, pmsCaller } from '@/lib/pms-staff'
import { billBreakdown, issuerFor, type BillTo } from '@/lib/pms-invoice'

/** Invoices issued for this reservation (newest first). */
export async function GET(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const { data, error } = await c.db.from('pms_invoices').select('id, number, folio, issued_at, language, bill_to, totals, status')
    .eq('tenant_id', c.tenantId).eq('reservation_id', id).order('number', { ascending: false })
  if (error) return dbError(error, 500)
  return NextResponse.json({ invoices: data ?? [] })
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** Issue an invoice: { language: 'es'|'en', bill_to: { name, company?, rfc?, address?, email? } }. Freezes the bill as it is now. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const body = (await req.json().catch(() => ({}))) as { language?: string; bill_to?: Record<string, unknown> }
  const { data: res } = await c.db.from('pms_reservations').select('id, code, check_in, check_out, guest_name, guest_email, adults, children')
    .eq('id', id).eq('tenant_id', c.tenantId).maybeSingle()
  if (!res) return NextResponse.json({ error: 'Reservation not found' }, { status: 404 })
  const b = body.bill_to ?? {}
  const billTo: BillTo = {
    name: str(b.name, 120) || (res.guest_name as string),
    company: str(b.company, 160) || undefined,
    rfc: str(b.rfc, 20).toUpperCase() || undefined,
    address: str(b.address, 400) || undefined,
    email: str(b.email, 200) || (res.guest_email as string | null) || undefined,
  }
  const { issuer, iva, ish } = await issuerFor(c)
  const { lines, payments, totals } = await billBreakdown(c, id, iva, ish)
  if (!lines.length) return NextResponse.json({ error: 'There are no charges on the bill to invoice' }, { status: 400 })
  const stay = { code: res.code, check_in: res.check_in, check_out: res.check_out, adults: res.adults, children: res.children }

  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: n, error: nErr } = await c.db.rpc('pms_next_invoice_number', { p_tenant: c.tenantId })
    if (nErr) return dbError(nErr, 500)
    const { data, error } = await c.db.from('pms_invoices').insert({
      tenant_id: c.tenantId, reservation_id: id, number: n as number, language: body.language === 'en' ? 'en' : 'es',
      issuer, bill_to: billTo, lines: { stay, charges: lines, payments }, totals, created_by: c.who,
    }).select('id, number, folio').single()
    if (!error) {
      await c.db.from('pms_reservation_events').insert({ tenant_id: c.tenantId, reservation_id: id, event_type: 'invoice', detail: `Invoice ${data.folio ?? `#${data.number}`} issued`, by_whom: c.who })
      return NextResponse.json({ invoice: data })
    }
    if (!String(error.message).includes('duplicate')) return dbError(error, 500)
  }
  return NextResponse.json({ error: 'Could not number the invoice, try again' }, { status: 409 })
}
