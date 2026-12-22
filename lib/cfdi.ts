/**
 * Facturas (CFDI 4.0) for Escalón through SenHub.
 *  - Every paid bar bill and every hotel stay can get a private guest link (/factura/<token>).
 *  - The guest fills in their tax details there and gets the factura by email (PDF + XML).
 *  - Each month, everything nobody asked a factura for goes into one factura global (público en general).
 * Prices in Omega include taxes; the CFDI carries the amounts before IVA (16%), plus ISH as a local tax.
 */
import { randomBytes, randomUUID } from 'crypto'
import type { createServiceClient } from './supabase/service'
import { senhubFor, timbrar, type Concepto, type Receptor, type SenhubConn } from './senhub'

type DB = ReturnType<typeof createServiceClient>
const r2 = (n: number) => Math.round(n * 100) / 100
const r6 = (n: number) => Math.round(n * 1e6) / 1e6
const IVA = { impuesto: '002', tipo_factor: 'Tasa', tasa_o_cuota: '0.160000' } as const
const TZ = 'America/Mexico_City'
const mxDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso))

export const CLAVES = { lodging: '90111800', restaurant: '90101501', global: '01010101' }
const PAY: Record<string, string> = { cash: '01', transfer: '03', stripe: '04', card: '04' }

export interface CfdiRequest {
  id: string; tenant_id: string; token: string; source_kind: 'pos_tab' | 'reservation' | 'global'; source_id: string | null
  label: string | null; bill_date: string; total: number; status: string; receptor: Receptor | null; email: string | null
  uuid: string | null; error: string | null; sandbox: boolean; created_at: string; stamped_at: string | null; period: string | null
}

export interface Bill {
  label: string; date: string; total: number; formaPago: string; ish: number; ishPct?: number
  lines: { description: string; amount: number }[]
  conceptos: Concepto[]
}

/** The bill behind a request, rebuilt from the source (amounts can change until the factura is made). */
export async function loadBill(db: DB, tenantId: string, kind: string, sourceId: string): Promise<Bill | null> {
  if (kind === 'pos_tab') {
    const { data: t } = await db.from('pos_tabs').select('id, folio, slot, items, status, paid_method, paid_amount, refunded_lines, closed_at')
      .eq('tenant_id', tenantId).eq('id', sourceId).maybeSingle()
    if (!t || t.status !== 'paid') return null
    const done = new Set<number>((t.refunded_lines as number[]) ?? [])
    const items = ((t.items as { name: string; price: number; quantity: number }[]) ?? []).filter((_, i) => !done.has(i))
    return {
      label: `Bar · ${t.folio ?? String(t.id).slice(0, 6).toUpperCase()}`, date: mxDay(t.closed_at as string),
      total: r2(items.reduce((s, i) => s + Number(i.price) * i.quantity, 0)), formaPago: PAY[String(t.paid_method)] ?? '01', ish: 0,
      lines: items.map((i) => ({ description: `${i.quantity} × ${i.name}`, amount: r2(Number(i.price) * i.quantity) })),
      conceptos: items.map((i) => ({
        clave_prod_serv: CLAVES.restaurant, cantidad: i.quantity, clave_unidad: 'E48', descripcion: i.name,
        valor_unitario: r6(Number(i.price) / 1.16), objeto_imp: '02', traslados: [IVA],
      })),
    }
  }
  if (kind === 'reservation') {
    const { data: r } = await db.from('pms_reservations').select('id, code, check_in, check_out, status').eq('tenant_id', tenantId).eq('id', sourceId).maybeSingle()
    if (!r) return null
    const { data: lines } = await db.from('pms_folio_lines').select('kind, description, amount, iva_amount, ish_amount, voided')
      .eq('reservation_id', sourceId).eq('voided', false).order('created_at')
    const charges = (lines ?? []).filter((l) => ['room', 'extra', 'pos', 'adjustment'].includes(l.kind as string) && Number(l.amount) > 0)
    const pays = (lines ?? []).filter((l) => l.kind === 'payment').map((l) => String(l.description ?? '').toLowerCase()).join(' ')
    const conceptos: Concepto[] = charges.map((l) => {
      const iva = Number(l.iva_amount ?? 0), ish = Number(l.ish_amount ?? 0)
      const net = Number(l.amount) - iva - ish
      // A bar charge on the room bill carries its IVA inside the amount.
      const barNet = l.kind === 'pos' && !iva ? Number(l.amount) / 1.16 : null
      return {
        clave_prod_serv: l.kind === 'pos' ? CLAVES.restaurant : CLAVES.lodging, cantidad: 1, clave_unidad: 'E48',
        descripcion: String(l.description ?? 'Hospedaje').slice(0, 1000), valor_unitario: r6(barNet ?? net),
        ...(iva > 0 || barNet != null ? { objeto_imp: '02' as const, traslados: [IVA] } : { objeto_imp: '01' as const }),
      }
    })
    const { data: tcfg } = await db.from('tenants').select('booking_config').eq('id', tenantId).single()
    const ishPct = Number(((tcfg?.booking_config ?? {}) as { tax_ish_pct?: number }).tax_ish_pct ?? 3)
    return {
      label: `Stay ${r.code}`, date: r.check_out as string,
      total: r2(charges.reduce((s, l) => s + Number(l.amount), 0)),
      formaPago: /stripe|card|tarjeta|link/.test(pays) ? '04' : /transfer/.test(pays) ? '03' : '01',
      ish: r2(charges.reduce((s, l) => s + Number(l.ish_amount ?? 0), 0)), ishPct,
      lines: charges.map((l) => ({ description: String(l.description ?? ''), amount: r2(Number(l.amount)) })),
      conceptos,
    }
  }
  return null
}

/** The guest link for a bill: created once, reused afterwards. */
export async function ensureRequest(db: DB, tenantId: string, kind: 'pos_tab' | 'reservation', sourceId: string): Promise<CfdiRequest | null> {
  const { data: have } = await db.from('cfdi_requests').select('*').eq('tenant_id', tenantId).eq('source_kind', kind).eq('source_id', sourceId).maybeSingle()
  if (have) return have as CfdiRequest
  const bill = await loadBill(db, tenantId, kind, sourceId)
  if (!bill) return null
  const conn = await senhubFor(tenantId)
  const { data, error } = await db.from('cfdi_requests').insert({
    tenant_id: tenantId, token: randomBytes(18).toString('base64url'), source_kind: kind, source_id: sourceId,
    label: bill.label, bill_date: bill.date, total: bill.total, sandbox: conn?.sandbox ?? true,
  }).select('*').single()
  if (error) {
    const { data: again } = await db.from('cfdi_requests').select('*').eq('tenant_id', tenantId).eq('source_kind', kind).eq('source_id', sourceId).maybeSingle()
    return (again as CfdiRequest) ?? null
  }
  return data as CfdiRequest
}

export function facturaUrl(token: string) {
  const host = process.env.VERCEL_BRANCH_URL || process.env.VERCEL_URL
  const base = process.env.NEXT_PUBLIC_APP_URL || (host ? `https://${host}` : 'http://localhost:3000')
  return `${base}/factura/${token}`
}

const FOREIGN_RFC = 'XEXX010101000'

/** Stamps the guest's factura. */
export async function stampRequest(db: DB, req: CfdiRequest, input: { rfc: string; nombre: string; cp: string; regimen: string; uso: string; email: string; foreign?: boolean }):
  Promise<{ ok: true; uuid: string } | { ok: false; error: string }> {
  if (req.status === 'stamped' && req.uuid) return { ok: true, uuid: req.uuid }
  if (req.status === 'in_global') return { ok: false, error: 'This bill was already included in the monthly public invoice (factura global). Please contact the hotel.' }
  const conn = await senhubFor(req.tenant_id)
  if (!conn) return { ok: false, error: 'Invoicing is not set up yet. Please contact the hotel.' }
  const bill = await loadBill(db, req.tenant_id, req.source_kind, req.source_id ?? '')
  if (!bill || !bill.conceptos.length) return { ok: false, error: 'This bill has nothing left to invoice.' }
  const receptor: Receptor = input.foreign
    ? { rfc: FOREIGN_RFC, nombre: input.nombre.trim().toUpperCase(), domicilio_fiscal_receptor: conn.emisor.cp, regimen_fiscal_receptor: '616', uso_cfdi: 'S01' }
    : { rfc: input.rfc.trim().toUpperCase(), nombre: input.nombre.trim().toUpperCase(), domicilio_fiscal_receptor: input.cp.trim(), regimen_fiscal_receptor: input.regimen, uso_cfdi: input.uso }
  try {
    const uuid = await timbrar(conn, { receptor, ...withIsh(conn, bill.conceptos, bill.ish, bill.ishPct ?? 3), formaPago: bill.formaPago, idempotencyKey: `req-${req.id}` })
    await db.from('cfdi_requests').update({ status: 'stamped', uuid, receptor, email: input.email.trim() || null, error: null, stamped_at: new Date().toISOString(), total: bill.total, sandbox: conn.sandbox }).eq('id', req.id)
    return { ok: true, uuid }
  } catch (e) {
    const msg = (e as Error).message
    await db.from('cfdi_requests').update({ error: msg, receptor, email: input.email.trim() || null }).eq('id', req.id)
    return { ok: false, error: msg }
  }
}

/** Monthly factura global: every paid bar bill and every finished stay of the month that has no factura of its own. */
export async function runGlobal(db: DB, tenantId: string, month: string): Promise<{ ok: true; uuid: string; count: number; total: number } | { ok: false; error: string }> {
  if (!/^\d{4}-\d{2}$/.test(month)) return { ok: false, error: 'Month must be YYYY-MM' }
  const conn = await senhubFor(tenantId)
  if (!conn) return { ok: false, error: 'Connect Facturación (SenHub) under Integrations first' }
  const { data: done } = await db.from('cfdi_requests').select('id').eq('tenant_id', tenantId).eq('source_kind', 'global').eq('period', month).eq('status', 'stamped').maybeSingle()
  if (done) return { ok: false, error: `The factura global for ${month} was already made` }
  const [y, m] = month.split('-').map(Number)
  const first = `${month}-01`
  const next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)
  const start = new Date(`${first}T06:00:00Z`).toISOString(), end = new Date(`${next}T06:00:00Z`).toISOString()

  const [tabs, stays] = await Promise.all([
    db.from('pos_tabs').select('id').eq('tenant_id', tenantId).eq('status', 'paid').gte('closed_at', start).lt('closed_at', end),
    db.from('pms_reservations').select('id').eq('tenant_id', tenantId).in('status', ['checked_out', 'checked_in', 'confirmed']).gte('check_out', first).lt('check_out', next),
  ])
  const sources = [...(tabs.data ?? []).map((t) => ['pos_tab', t.id] as const), ...(stays.data ?? []).map((r) => ['reservation', r.id] as const)]
  const conceptos: Concepto[] = []
  const include: string[] = []
  let total = 0, ish = 0, ishPct = 3
  for (const [kind, id] of sources) {
    const req = await ensureRequest(db, tenantId, kind, id as string)
    if (!req || req.status !== 'open') continue
    const bill = await loadBill(db, tenantId, kind, id as string)
    if (!bill || bill.total <= 0) continue
    // One line per ticket (SAT rule for the factura global): its amount before IVA, with the ticket number.
    const taxed = bill.conceptos.filter((c) => c.objeto_imp === '02').reduce((s, c) => s + c.valor_unitario * c.cantidad, 0)
    const untaxed = bill.conceptos.filter((c) => c.objeto_imp === '01').reduce((s, c) => s + c.valor_unitario * c.cantidad, 0)
    if (taxed > 0) conceptos.push({ clave_prod_serv: CLAVES.global, cantidad: 1, clave_unidad: 'ACT', descripcion: 'Venta', no_identificacion: bill.label, valor_unitario: r6(taxed), objeto_imp: '02', traslados: [IVA] })
    if (untaxed > 0) conceptos.push({ clave_prod_serv: CLAVES.global, cantidad: 1, clave_unidad: 'ACT', descripcion: 'Venta', no_identificacion: bill.label, valor_unitario: r6(untaxed), objeto_imp: '01' })
    include.push(req.id); total += bill.total; ish += bill.ish; ishPct = bill.ishPct ?? ishPct
  }
  if (!conceptos.length) return { ok: false, error: `Nothing to include for ${month}: every bill already has its own factura, or there were no sales` }
  const receptor: Receptor = { rfc: 'XAXX010101000', nombre: 'PUBLICO EN GENERAL', domicilio_fiscal_receptor: conn.emisor.cp, regimen_fiscal_receptor: '616', uso_cfdi: 'S01' }
  const { data: g } = await db.from('cfdi_requests').upsert({
    tenant_id: tenantId, token: randomBytes(18).toString('base64url'), source_kind: 'global', source_id: month, label: `Factura global ${month}`,
    bill_date: first, total: r2(total), period: month, sandbox: conn.sandbox,
  }, { onConflict: 'tenant_id,source_kind,source_id' }).select('id').single()
  try {
    const uuid = await timbrar(conn, {
      receptor, ...withIsh(conn, conceptos, ish, ishPct), formaPago: '01',
      global: { periodicidad: '04', meses: String(m).padStart(2, '0'), ano: y }, idempotencyKey: `global-${tenantId}-${month}-${randomUUID()}`,
    })
    await db.from('cfdi_requests').update({ status: 'stamped', uuid, receptor, stamped_at: new Date().toISOString(), error: null }).eq('id', g!.id)
    await db.from('cfdi_requests').update({ status: 'in_global', global_id: g!.id }).in('id', include)
    return { ok: true, uuid, count: include.length, total: r2(total) }
  } catch (e) {
    await db.from('cfdi_requests').update({ error: (e as Error).message }).eq('id', g!.id)
    return { ok: false, error: (e as Error).message }
  }
}

/** ISH: normally the local-taxes complement; with the integration's ish_mode = linea, its own line (no IVA). */
function withIsh(conn: SenhubConn, conceptos: Concepto[], ish: number, pct: number): { conceptos: Concepto[]; ish?: { importe: number; tasa: number } } {
  if (!(ish > 0)) return { conceptos }
  if (!conn.ishAsLine) return { conceptos, ish: { importe: r2(ish), tasa: pct } }
  return { conceptos: [...conceptos, { clave_prod_serv: CLAVES.lodging, cantidad: 1, clave_unidad: 'E48', descripcion: `Impuesto sobre hospedaje (ISH) ${pct}%`, valor_unitario: r6(ish), objeto_imp: '01' }] }
}

export type { SenhubConn }
