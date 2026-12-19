/** Printable (non-fiscal) invoices for Omega PMS reservations. Contents are frozen when issued. */
import type { PmsCaller } from './pms-staff'

export interface Issuer { name?: string; legal_name?: string; rfc?: string; address?: string; email?: string; phone?: string; footer?: string }
export interface BillTo { name: string; company?: string; rfc?: string; address?: string; email?: string }
export interface InvoiceLine { date: string | null; description: string; kind: string; net: number; iva: number; ish: number; total: number }
export interface InvoiceTotals { net: number; iva: number; ish: number; total: number; paid: number; balance: number; currency: string; iva_pct: number; ish_pct: number }

const r2 = (n: number) => Math.round(n * 100) / 100
const CHARGE_KINDS = ['room', 'extra', 'pos', 'adjustment']
const PAYMENT_KINDS = ['payment', 'refund']

export async function issuerFor(c: PmsCaller): Promise<{ issuer: Issuer; iva: number; ish: number; tenantName: string }> {
  const { data: t } = await c.db.from('tenants').select('name, booking_config').eq('id', c.tenantId).single()
  const cfg = (t?.booking_config ?? {}) as { invoice_issuer?: Issuer; tax_iva_pct?: number; tax_ish_pct?: number }
  return {
    issuer: { name: t?.name as string, ...(cfg.invoice_issuer ?? {}) },
    iva: Number(cfg.tax_iva_pct ?? 16),
    ish: Number(cfg.tax_ish_pct ?? 3),
    tenantName: (t?.name as string) ?? '',
  }
}

/** Charges and payments on the bill right now (voided lines left out), split into net / IVA / ISH. */
export async function billBreakdown(c: PmsCaller, reservationId: string, ivaPct: number, ishPct: number): Promise<{ lines: InvoiceLine[]; payments: InvoiceLine[]; totals: InvoiceTotals }> {
  const { data } = await c.db.from('pms_folio_lines')
    .select('kind, description, amount, iva_amount, ish_amount, night, method, created_at, voided')
    .eq('tenant_id', c.tenantId).eq('reservation_id', reservationId).eq('voided', false).order('night', { ascending: true, nullsFirst: false }).order('created_at')
  const rows = (data ?? []) as { kind: string; description: string; amount: number; iva_amount: number | null; ish_amount: number | null; night: string | null; method: string | null; created_at: string }[]
  const lines: InvoiceLine[] = rows.filter((l) => CHARGE_KINDS.includes(l.kind)).map((l) => {
    const iva = r2(Number(l.iva_amount ?? 0)), ish = r2(Number(l.ish_amount ?? 0)), total = r2(Number(l.amount))
    return { date: l.night ?? l.created_at.slice(0, 10), description: l.description, kind: l.kind, net: r2(total - iva - ish), iva, ish, total }
  })
  const payments: InvoiceLine[] = rows.filter((l) => PAYMENT_KINDS.includes(l.kind)).map((l) => ({
    date: l.created_at.slice(0, 10), description: l.description || (l.kind === 'refund' ? 'Refund' : 'Payment'), kind: l.kind + (l.method ? ` · ${l.method}` : ''),
    net: 0, iva: 0, ish: 0, total: r2(-Number(l.amount)),
  }))
  const sum = (k: keyof InvoiceLine) => r2(lines.reduce((s, l) => s + Number(l[k]), 0))
  const total = sum('total')
  const paid = r2(payments.reduce((s, p) => s + p.total, 0))
  return { lines, payments, totals: { net: sum('net'), iva: sum('iva'), ish: sum('ish'), total, paid, balance: r2(total - paid), currency: 'MXN', iva_pct: ivaPct, ish_pct: ishPct } }
}
