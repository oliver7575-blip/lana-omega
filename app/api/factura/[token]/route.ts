import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { facturaUrl, loadBill, stampRequest, type CfdiRequest } from '@/lib/cfdi'
import { sendTenantEmail } from '@/lib/email'

/** Guest's factura page data (public, by private token). */
async function load(token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null
  const db = createServiceClient()
  const { data } = await db.from('cfdi_requests').select('*').eq('token', token).maybeSingle()
  return data ? { db, req: data as CfdiRequest } : null
}

export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params
  const x = await load(token)
  if (!x || x.req.source_kind === 'global') return NextResponse.json({ error: 'Link not found' }, { status: 404 })
  const { db, req } = x
  const [{ data: t }, bill] = await Promise.all([
    db.from('tenants').select('name').eq('id', req.tenant_id).single(),
    loadBill(db, req.tenant_id, req.source_kind, req.source_id ?? ''),
  ])
  return NextResponse.json({
    hotel: t?.name ?? '', label: req.label, date: req.bill_date, total: bill?.total ?? req.total, lines: bill?.lines ?? [],
    status: req.status, uuid: req.uuid, email: req.email, sandbox: req.sandbox, error: req.status === 'open' ? null : req.error,
    receptor: req.receptor ? { rfc: req.receptor.rfc, nombre: req.receptor.nombre } : null,
  })
}

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
const RFC = /^([A-ZÑ&]{3,4})\d{6}([A-Z\d]{3})$/

export async function POST(request: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params
  const x = await load(token)
  if (!x || x.req.source_kind === 'global') return NextResponse.json({ error: 'Link not found' }, { status: 404 })
  const b = (await request.json().catch(() => ({}))) as Record<string, string | boolean>
  const s = (k: string) => String(b[k] ?? '').trim()
  const foreign = b.foreign === true
  const lang = s('lang') === 'en' ? 'en' : 'es'
  if (!s('nombre') || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s('email'))) {
    return NextResponse.json({ error: lang === 'es' ? 'Escribe tu nombre o razón social y un correo válido.' : 'Enter your name / company name and a valid email.' }, { status: 400 })
  }
  if (!foreign && (!RFC.test(s('rfc').toUpperCase()) || !/^\d{5}$/.test(s('cp')) || !/^\d{3}$/.test(s('regimen')) || !s('uso'))) {
    return NextResponse.json({ error: lang === 'es' ? 'Revisa tu RFC, código postal, régimen fiscal y uso del CFDI.' : 'Check your RFC, postal code, tax regime and CFDI use.' }, { status: 400 })
  }
  const r = await stampRequest(x.db, x.req, { rfc: s('rfc'), nombre: s('nombre'), cp: s('cp'), regimen: s('regimen'), uso: s('uso') || 'G03', email: s('email'), foreign })
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 })

  // Email the guest the links to their PDF and XML.
  const base = facturaUrl(token).replace(/\/factura\/.*/, '')
  const pdf = `${base}/api/factura/${token}/pdf`, xml = `${base}/api/factura/${token}/xml`
  const { data: t } = await x.db.from('tenants').select('name').eq('id', x.req.tenant_id).single()
  const hotel = t?.name ?? ''
  await sendTenantEmail(x.req.tenant_id, s('email'),
    lang === 'es' ? `${hotel} · Tu factura ${r.uuid.slice(0, 8)}` : `${hotel} · Your invoice (CFDI) ${r.uuid.slice(0, 8)}`,
    `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">
      <p>${lang === 'es' ? 'Hola' : 'Hi'} ${esc(s('nombre'))},</p>
      <p>${lang === 'es' ? 'Tu factura de' : 'Your invoice for'} <b>${esc(x.req.label ?? '')}</b> ${lang === 'es' ? 'está lista' : 'is ready'} (UUID ${r.uuid}).</p>
      <p><a href="${pdf}">PDF</a> · <a href="${xml}">XML</a></p>
      <p>${lang === 'es' ? '¡Gracias!' : 'Thank you!'}<br>${hotel}</p></div>`).catch(() => null)
  return NextResponse.json({ ok: true, uuid: r.uuid })
}
