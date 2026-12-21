/**
 * Emailed receipt for a paid bar bill (table bill or a paid part of a split bill).
 * Prices include IVA; the receipt shows the IVA part, any refunds and how it was paid. Not a CFDI.
 */
import { ensureRequest, facturaUrl } from './cfdi'
import { senhubFor } from './senhub'
import type { createServiceClient } from './supabase/service'
import { sendTenantEmail } from './email'
import { getTables } from './pos-tables'
import { posTaxRate } from './pos-auth'

type DB = ReturnType<typeof createServiceClient>
interface Item { name: string; price: number | string; quantity: number }
const METHOD: Record<string, [string, string]> = {
  cash: ['Cash', 'Efectivo'], card: ['Card', 'Tarjeta'], transfer: ['Transfer', 'Transferencia'], stripe: ['Card (online)', 'Tarjeta (en línea)'],
}
const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!)
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export async function emailBarReceipt(db: DB, tenantId: string, tabId: string, to: string, lang: 'en' | 'es' = 'es'): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const email = to.trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { ok: false, status: 400, message: 'Enter a valid email address.' }
  const [{ data: t }, { data: hotel }, tables, rate] = await Promise.all([
    db.from('pos_tabs').select('id, folio, slot, items, status, closed_at, paid_method, paid_amount, refunded_amount, refunded_lines').eq('id', tabId).eq('tenant_id', tenantId).maybeSingle(),
    db.from('tenants').select('name').eq('id', tenantId).single(),
    getTables(db, tenantId),
    posTaxRate(db, tenantId),
  ])
  if (!t) return { ok: false, status: 404, message: 'Bill not found.' }
  if (t.status !== 'paid') return { ok: false, status: 400, message: 'Only paid bills have a receipt.' }

  const es = lang === 'es'
  // With invoicing connected, the receipt carries the guest's own factura link.
  let factura: string | null = null
  if (await senhubFor(tenantId)) {
    const req = await ensureRequest(db, tenantId, 'pos_tab', tabId).catch(() => null)
    if (req && req.status !== 'in_global') factura = facturaUrl(req.token)
  }
  const name = (hotel?.name as string) || 'Hotel'
  const place = tables.find((x) => x.slot === t.slot)?.name ?? `Table ${t.slot}`
  const items = (t.items as Item[]) ?? []
  const gone = new Set((t.refunded_lines as number[] | null) ?? [])
  const total = Number(t.paid_amount ?? items.reduce((s, i) => s + Number(i.price) * i.quantity, 0))
  const refunded = Number(t.refunded_amount ?? 0)
  const iva = total - total / (1 + rate / 100)
  const when = new Date(t.closed_at as string).toLocaleString(es ? 'es-MX' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' })
  const method = METHOD[(t.paid_method as string) || 'cash']?.[es ? 1 : 0] ?? String(t.paid_method)
  const L = es
    ? { title: 'Recibo', subject: `${name} · Tu recibo del bar`, sub: 'Subtotal sin IVA', ivaL: `IVA ${rate}% incluido`, totalL: 'Total', paidL: 'Pagado con', refL: 'Reembolsado', note: 'Este recibo no es un CFDI. Si necesitas factura, solicítala al hotel.', thanks: '¡Gracias por tu visita!' }
    : { title: 'Receipt', subject: `${name} · Your bar receipt`, sub: 'Subtotal before IVA', ivaL: `IVA ${rate}% included`, totalL: 'Total', paidL: 'Paid by', refL: 'Refunded', note: 'This receipt is not a CFDI (Mexican tax invoice). Ask the hotel if you need one.', thanks: 'Thank you for your visit!' }

  const rows = items.map((i, n) => {
    const amt = Number(i.price) * i.quantity
    const st = gone.has(n) ? 'text-decoration:line-through;color:#a9a690' : ''
    return `<tr style="${st}"><td style="padding:4px 0">${i.quantity}× ${esc(i.name)}</td><td style="padding:4px 0;text-align:right">${money(amt)}</td></tr>`
  }).join('')
  const line = (a: string, b: string, style = '') => `<tr style="${style}"><td style="padding:3px 0">${a}</td><td style="padding:3px 0;text-align:right">${b}</td></tr>`
  const html = `<div style="background:#f1efe9;padding:24px 12px"><div style="max-width:420px;margin:0 auto;background:#f4f1e4;color:#1d2014;padding:22px 22px 18px;border-radius:14px;font-family:Menlo,Consolas,monospace;font-size:13px">
<p style="text-align:center;margin:0;font-weight:bold;letter-spacing:.3em;text-transform:uppercase;font-size:11px">${esc(name)} · Bar</p>
<p style="text-align:center;margin:4px 0 0;font-weight:bold;font-size:16px">${L.title}</p>
<p style="text-align:center;margin:2px 0 0;color:#6b6a58;font-size:11px">${esc(place)} · ${when} · ${esc(String(t.folio ?? String(t.id).slice(0, 6).toUpperCase()))}</p>
<hr style="border:0;border-top:1px dashed #9c9a84;margin:12px 0">
<table style="width:100%;border-collapse:collapse">${rows}</table>
<hr style="border:0;border-top:1px dashed #9c9a84;margin:12px 0">
<table style="width:100%;border-collapse:collapse">
${line(L.sub, money(total - iva))}${line(L.ivaL, money(iva))}
${line(`<b style="font-size:16px">${L.totalL}</b>`, `<b style="font-size:16px">${money(total)} MXN</b>`, 'border-top:2px solid #1d2014')}
${line(L.paidL, esc(method), 'color:#6b6a58')}
${refunded > 0 ? line(L.refL, `−${money(refunded)}`, 'color:#8a5a00') : ''}
</table>
<p style="text-align:center;margin:14px 0 0;color:#6b6a58;font-size:11px">${L.thanks}<br>${factura ? '' : L.note}</p>${factura ? `<p style="text-align:center;margin:14px 0 0"><a href="${factura}" style="display:inline-block;padding:10px 18px;border-radius:999px;background:#5e3d8f;color:#fff;text-decoration:none;font-family:Arial,sans-serif;font-size:13px;font-weight:bold">${es ? '¿Necesitas factura? Solicítala aquí' : 'Need a Mexican tax invoice (factura)? Request it here'}</a></p>` : ''}</div></div>`
  const text = `${name} · ${L.title}\n${place} · ${when}\n\n${items.map((i) => `${i.quantity}× ${i.name}  ${money(Number(i.price) * i.quantity)}`).join('\n')}\n\n${L.totalL}: ${money(total)} MXN (${L.ivaL}: ${money(iva)})\n${L.paidL}: ${method}${refunded > 0 ? `\n${L.refL}: ${money(refunded)}` : ''}\n\n${factura ? `${es ? 'Factura' : 'Tax invoice (factura)'}: ${factura}` : L.note}`

  const sent = await sendTenantEmail(tenantId, email, L.subject, html, { text })
  if (!sent.success) return { ok: false, status: 502, message: /not connected|missing/i.test(sent.error ?? '') ? 'The hotel email is not connected yet (Integrations → Email).' : sent.error ?? 'Could not send the email.' }
  return { ok: true }
}
