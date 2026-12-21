import { NextResponse } from 'next/server'
import { dbError, forbidReadOnly, pmsCaller } from '@/lib/pms-staff'
import { ensureRequest, facturaUrl, runGlobal } from '@/lib/cfdi'
import { senhubFor } from '@/lib/senhub'
import { cancelar } from '@/lib/senhub'
import { sendTenantEmail } from '@/lib/email'

/** GET ?month=YYYY-MM — facturas and open guest links of the month. */
export async function GET(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const month = new URL(req.url).searchParams.get('month') ?? new Date().toISOString().slice(0, 7)
  if (!/^\d{4}-\d{2}$/.test(month)) return NextResponse.json({ error: 'Bad month' }, { status: 400 })
  const [y, m] = month.split('-').map(Number)
  const next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)
  const conn = await senhubFor(c.tenantId)
  const { data, error } = await c.db.from('cfdi_requests').select('id, token, source_kind, source_id, label, bill_date, total, status, receptor, email, uuid, error, sandbox, stamped_at, period')
    .eq('tenant_id', c.tenantId).gte('bill_date', `${month}-01`).lt('bill_date', next).order('bill_date', { ascending: false })
  if (error) return dbError(error, 500)
  return NextResponse.json({
    connected: !!conn, sandbox: conn?.sandbox ?? true, emisor: conn?.emisor ?? null,
    requests: (data ?? []).map((r) => ({ ...r, url: r.source_kind === 'global' ? null : facturaUrl(r.token as string) })),
  })
}

/**
 * POST actions:
 *  link {kind: 'pos_tab'|'reservation', id}          → the guest's factura link (created once)
 *  email_link {kind, id, to, lang}                    → emails that link to the guest
 *  global {month}                                     → the month's factura global
 *  cancel {id}                                        → cancels a stamped factura at SAT (motivo 02)
 */
export async function POST(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const b = (await req.json().catch(() => ({}))) as Record<string, string>
  const kind = b.kind === 'pos_tab' ? 'pos_tab' : 'reservation'

  if (b.action === 'link' || b.action === 'email_link') {
    if (!(await senhubFor(c.tenantId))) return NextResponse.json({ error: 'Connect Facturación (SenHub) under Integrations first' }, { status: 400 })
    const r = await ensureRequest(c.db, c.tenantId, kind, String(b.id ?? ''))
    if (!r) return NextResponse.json({ error: kind === 'pos_tab' ? 'Only paid bills can be invoiced' : 'Reservation not found' }, { status: 404 })
    const url = facturaUrl(r.token)
    if (b.action === 'email_link') {
      const to = String(b.to ?? '').trim()
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return NextResponse.json({ error: 'Enter a valid email' }, { status: 400 })
      const { data: t } = await c.db.from('tenants').select('name').eq('id', c.tenantId).single()
      const es = b.lang !== 'en'
      const res = await sendTenantEmail(c.tenantId, to, es ? `${t?.name} · Solicita tu factura` : `${t?.name} · Request your invoice (factura)`,
        `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222"><p>${es ? 'Hola,' : 'Hi,'}</p>
        <p>${es ? 'Puedes generar tu factura de' : 'You can create your Mexican tax invoice (factura) for'} <b>${r.label}</b> ${es ? 'aquí:' : 'here:'}</p>
        <p><a href="${url}" style="display:inline-block;padding:10px 18px;border-radius:999px;background:#5e3d8f;color:#fff;text-decoration:none;font-weight:bold">${es ? 'Solicitar factura' : 'Request invoice'}</a></p>
        <p>${t?.name ?? ''}</p></div>`)
      if (!res.success) return NextResponse.json({ error: res.error ?? 'Could not send the email' }, { status: 502 })
    }
    return NextResponse.json({ ok: true, url, status: r.status })
  }
  if (b.action === 'global') {
    const r = await runGlobal(c.db, c.tenantId, String(b.month ?? ''))
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 })
    return NextResponse.json(r)
  }
  if (b.action === 'cancel') {
    const conn = await senhubFor(c.tenantId)
    if (!conn) return NextResponse.json({ error: 'Invoicing not connected' }, { status: 400 })
    const { data: r } = await c.db.from('cfdi_requests').select('id, uuid, status, source_kind').eq('tenant_id', c.tenantId).eq('id', String(b.id ?? '')).maybeSingle()
    if (!r?.uuid || r.status !== 'stamped') return NextResponse.json({ error: 'Only a stamped factura can be cancelled' }, { status: 400 })
    try { await cancelar(conn, r.uuid as string) } catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 502 }) }
    await c.db.from('cfdi_requests').update({ status: 'cancelled' }).eq('id', r.id)
    // The bills of a cancelled global can go into a new one; a cancelled guest factura can be requested again.
    if (r.source_kind === 'global') await c.db.from('cfdi_requests').update({ status: 'open', global_id: null }).eq('global_id', r.id)
    else await c.db.from('cfdi_requests').update({ status: 'open', uuid: null, stamped_at: null }).eq('id', r.id)
    return NextResponse.json({ ok: true })
  }
  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
