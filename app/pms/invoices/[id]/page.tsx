'use client'

import { use, useEffect, useState } from 'react'
import type { BillTo, InvoiceLine, InvoiceTotals, Issuer } from '@/lib/pms-invoice'

interface Invoice {
  id: string; number: number; folio?: string | null; issued_at: string; language: 'es' | 'en'; status: 'issued' | 'void'
  issuer: Issuer; bill_to: BillTo; totals: InvoiceTotals
  lines: { stay: { code: string; check_in: string; check_out: string; adults: number; children: number }; charges: InvoiceLine[]; payments: InvoiceLine[] }
}

const T = {
  es: {
    title: 'Nota de venta', number: 'Número', date: 'Fecha', billTo: 'Facturar a', stay: 'Estancia', booking: 'Reserva',
    guests: 'Huéspedes', desc: 'Concepto', net: 'Importe', total: 'Total', subtotal: 'Subtotal', paid: 'Pagado', balance: 'Saldo pendiente',
    payments: 'Pagos', bar: 'Bar', print: 'Imprimir / Guardar PDF', back: '← Volver a la reserva', void: 'ANULADA',
    notFiscal: 'Este documento no es un comprobante fiscal (CFDI). Si requiere factura fiscal, solicítela con sus datos fiscales.',
    adults: (n: number) => `${n} adulto${n === 1 ? '' : 's'}`, nights: (n: number) => `${n} noche${n === 1 ? '' : 's'}`,
  },
  en: {
    title: 'Invoice', number: 'Number', date: 'Date', billTo: 'Bill to', stay: 'Stay', booking: 'Booking',
    guests: 'Guests', desc: 'Description', net: 'Amount', total: 'Total', subtotal: 'Subtotal', paid: 'Paid', balance: 'Balance due',
    payments: 'Payments', bar: 'Bar', print: 'Print / Save as PDF', back: '← Back to the reservation', void: 'VOID',
    notFiscal: 'This document is not a Mexican tax receipt (CFDI). If you need a CFDI, please request it with your tax details.',
    adults: (n: number) => `${n} adult${n === 1 ? '' : 's'}`, nights: (n: number) => `${n} night${n === 1 ? '' : 's'}`,
  },
}

/** Bar items (kind pos) of the same day come together as one "Bar" line with the items listed under it. */
function invoiceRows(lines: InvoiceLine[]) {
  const out: (InvoiceLine & { bar?: boolean; items: string[] })[] = []
  for (const l of lines) {
    const last = out[out.length - 1]
    if (l.kind === 'pos' && last?.bar && last.date === l.date) {
      last.items.push(l.description)
      last.net = Math.round((last.net + l.net) * 100) / 100
      last.iva = Math.round((last.iva + l.iva) * 100) / 100
      last.ish = Math.round((last.ish + l.ish) * 100) / 100
      last.total = Math.round((last.total + l.total) * 100) / 100
    } else out.push({ ...l, bar: l.kind === 'pos', items: l.kind === 'pos' ? [l.description] : [] })
  }
  return out
}

const money = (n: number) => `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export default function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const [inv, setInv] = useState<Invoice | null>(null)
  const [resId, setResId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    fetch(`/api/pms/invoices/${id}`).then(async (r) => {
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Could not load the invoice')
      setInv(j.invoice)
      setResId(j.invoice.reservation_id)
    }).catch((e) => setError(e.message))
  }, [id])

  if (error) return <main className="p-10 text-red-700">{error}</main>
  if (!inv) return <main className="p-10 text-stone-500">Loading…</main>
  const t = T[inv.language] ?? T.es
  const lang = inv.language === 'en' ? 'en-GB' : 'es-MX'
  // Short date for the lines (the year is in the header).
  const ds = (s: string) => new Date(s.length === 10 ? `${s}T12:00:00` : s).toLocaleDateString(lang, { day: 'numeric', month: 'short' })
  const d = (s: string) => new Date(s.length === 10 ? `${s}T12:00:00` : s).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' })
  const s = inv.lines.stay
  const nights = Math.round((Date.parse(s.check_out) - Date.parse(s.check_in)) / 86400000)
  const tt = inv.totals

  return (
    <div className="min-h-screen bg-stone-200 py-4 text-stone-900 sm:py-8 print:bg-white print:py-0">
      <style>{'@media print { @page { size: A4; margin: 14mm } .no-print { display: none !important } }'}</style>
      <div className="no-print mx-auto mb-4 flex max-w-[800px] justify-between px-2 text-[13px]">
        {resId ? <a href={`/pms/reservations/${resId}`} className="text-stone-600 hover:underline">{t.back}</a> : <span />}
        <button onClick={() => window.print()} className="keep-white rounded-md bg-stone-900 px-4 py-1.5 font-medium text-white hover:bg-stone-700">{t.print}</button>
      </div>
      <article className="relative mx-auto max-w-[800px] overflow-hidden bg-white p-5 text-[12px] leading-relaxed shadow sm:p-10 sm:text-[13px] print:max-w-none print:overflow-visible print:p-0 print:text-[13px] print:shadow-none">
        {inv.status === 'void' && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[96px] font-bold text-red-500/20 rotate-[-20deg]">{t.void}</div>}
        <header className="mb-6 flex flex-col gap-3 sm:mb-8 sm:flex-row sm:items-start sm:justify-between sm:gap-6 print:flex-row print:justify-between">
          <div>
            <p className="font-serif text-[24px] leading-tight sm:text-[28px]">{inv.issuer.name}</p>
            {inv.issuer.legal_name && <p>{inv.issuer.legal_name}</p>}
            {inv.issuer.rfc && <p>RFC: {inv.issuer.rfc}</p>}
            {inv.issuer.address && <p className="whitespace-pre-line text-stone-600">{inv.issuer.address}</p>}
            <p className="text-stone-600">{[inv.issuer.email, inv.issuer.phone].filter(Boolean).join(' · ')}</p>
          </div>
          <div className="sm:text-right print:text-right">
            <p className="text-[17px] font-semibold uppercase tracking-wide sm:text-[20px]">{t.title}</p>
            <p>{t.number}: <span className="font-semibold">{inv.folio ?? String(inv.number).padStart(4, '0')}</span></p>
            <p>{t.date}: {d(inv.issued_at)}</p>
          </div>
        </header>

        <section className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6 print:grid-cols-2">
          <div>
            <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-stone-500">{t.billTo}</p>
            {inv.bill_to.company && <p className="font-semibold">{inv.bill_to.company}</p>}
            <p className={inv.bill_to.company ? '' : 'font-semibold'}>{inv.bill_to.name}</p>
            {inv.bill_to.rfc && <p>RFC: {inv.bill_to.rfc}</p>}
            {inv.bill_to.address && <p className="whitespace-pre-line text-stone-600">{inv.bill_to.address}</p>}
            {inv.bill_to.email && <p className="text-stone-600">{inv.bill_to.email}</p>}
          </div>
          <div>
            <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-stone-500">{t.stay}</p>
            <p>{t.booking}: {s.code}</p>
            <p>{d(s.check_in)} → {d(s.check_out)} · {t.nights(nights)}</p>
            <p>{t.guests}: {t.adults(s.adults)}{s.children ? ` + ${s.children}` : ''}</p>
          </div>
        </section>

        <table className="mb-4 w-full border-collapse">
          <thead>
            <tr className="border-b-2 border-stone-800 text-left text-[10.5px] uppercase tracking-wider text-stone-600 sm:text-[11px]">
              <th className="py-1.5 pr-2 font-semibold">{t.date}</th>
              <th className="pr-2 font-semibold">{t.desc}</th>
              <th className="hidden sm:table-cell print:table-cell pr-2 text-right font-semibold">{t.net}</th>
              <th className="hidden sm:table-cell print:table-cell pr-2 text-right font-semibold">IVA {tt.iva_pct}%</th>
              <th className="hidden sm:table-cell print:table-cell pr-2 text-right font-semibold">ISH {tt.ish_pct}%</th>
              <th className="text-right font-semibold">{t.total}</th>
            </tr>
          </thead>
          <tbody>
            {invoiceRows(inv.lines.charges).map((row, i) => row.bar ? (
              // A bill from the bar: one line, its items listed small underneath.
              <tr key={i} className="border-b border-stone-200 align-top">
                <td className="whitespace-nowrap py-1.5 pr-2 text-stone-600">{row.date ? ds(row.date) : ''}</td>
                <td className="pr-2">
                  <span className="font-medium">{t.bar}</span>
                  <span className="block text-[11px] leading-snug text-stone-500">{row.items.join(' · ')}</span>
                </td>
                <td className="hidden sm:table-cell print:table-cell pr-2 text-right tabular-nums">{money(row.net)}</td>
                <td className="hidden sm:table-cell print:table-cell pr-2 text-right tabular-nums">{money(row.iva)}</td>
                <td className="hidden sm:table-cell print:table-cell pr-2 text-right tabular-nums">{money(row.ish)}</td>
                <td className="text-right tabular-nums">{money(row.total)}</td>
              </tr>
            ) : (
              <tr key={i} className="border-b border-stone-200 align-top">
                <td className="whitespace-nowrap py-1.5 pr-2 text-stone-600">{row.date ? ds(row.date) : ''}</td>
                <td className="pr-2">{row.description}</td>
                <td className="hidden sm:table-cell print:table-cell pr-2 text-right tabular-nums">{money(row.net)}</td>
                <td className="hidden sm:table-cell print:table-cell pr-2 text-right tabular-nums">{money(row.iva)}</td>
                <td className="hidden sm:table-cell print:table-cell pr-2 text-right tabular-nums">{money(row.ish)}</td>
                <td className="text-right tabular-nums">{money(row.total)}</td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td className="py-2 pr-2" colSpan={2}>{t.subtotal}</td>
              <td className="hidden sm:table-cell print:table-cell pr-2 text-right tabular-nums">{money(tt.net)}</td>
              <td className="hidden sm:table-cell print:table-cell pr-2 text-right tabular-nums">{money(tt.iva)}</td>
              <td className="hidden sm:table-cell print:table-cell pr-2 text-right tabular-nums">{money(tt.ish)}</td>
              <td className="text-right tabular-nums">{money(tt.total)}</td>
            </tr>
          </tbody>
        </table>

        <div className="ml-auto w-full max-w-72 space-y-1">
          <div className="flex justify-between"><span>{t.net}</span><span className="tabular-nums">{money(tt.net)}</span></div>
          <div className="flex justify-between"><span>IVA {tt.iva_pct}%</span><span className="tabular-nums">{money(tt.iva)}</span></div>
          <div className="flex justify-between"><span>ISH {tt.ish_pct}%</span><span className="tabular-nums">{money(tt.ish)}</span></div>
          <div className="flex justify-between border-t border-stone-800 pt-1 text-[15px] font-semibold"><span>{t.total}</span><span className="tabular-nums">{money(tt.total)} {tt.currency}</span></div>
          {inv.lines.payments.length > 0 && (
            <>
              <p className="pt-2 text-[11px] font-semibold uppercase tracking-wider text-stone-500">{t.payments}</p>
              {inv.lines.payments.map((p, i) => (
                <div key={i} className="flex justify-between text-stone-600"><span>{d(p.date ?? inv.issued_at)} · {p.kind}</span><span className="tabular-nums">{money(p.total)}</span></div>
              ))}
              <div className="flex justify-between"><span>{t.paid}</span><span className="tabular-nums">{money(tt.paid)}</span></div>
            </>
          )}
          <div className="flex justify-between border-t border-stone-300 pt-1 font-semibold"><span>{t.balance}</span><span className="tabular-nums">{money(tt.balance)} {tt.currency}</span></div>
        </div>

        <footer className="mt-10 border-t border-stone-200 pt-3 text-[11px] text-stone-500">
          {inv.issuer.footer && <p className="mb-1 whitespace-pre-line">{inv.issuer.footer}</p>}
          <p>{t.notFiscal}</p>
        </footer>
      </article>
    </div>
  )
}
