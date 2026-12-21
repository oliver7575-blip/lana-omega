import { NextResponse } from 'next/server'
import { ownerOnly } from '@/lib/owner-only'
import { pmsCaller } from '@/lib/pms-staff'
import { senhub, senhubFor, SenhubError } from '@/lib/senhub'

export const maxDuration = 60

/**
 * The hotel's CSD (sello digital) at SenHub. Owner only. The files and the password go straight
 * to SenHub (POST /csd) — Omega never stores them.
 *   GET  → the CSDs SenHub holds for the account
 *   POST multipart { cer, key, password } → uploads them
 */
export async function GET() {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const deny = await ownerOnly()
  if (deny) return deny
  const conn = await senhubFor(c.tenantId)
  if (!conn) return NextResponse.json({ error: 'Connect SenHub first (Integrations → Facturación CFDI)' }, { status: 400 })
  try {
    const list = await senhub<unknown>(conn, '/csd')
    return NextResponse.json({ csd: list, rfc: conn.emisor.rfc })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}

export async function POST(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const deny = await ownerOnly()
  if (deny) return deny
  const conn = await senhubFor(c.tenantId)
  if (!conn) return NextResponse.json({ error: 'Connect SenHub first (Integrations → Facturación CFDI)' }, { status: 400 })
  const form = await req.formData().catch(() => null)
  const cer = form?.get('cer')
  const key = form?.get('key')
  const password = String(form?.get('password') ?? '')
  if (!(cer instanceof File) || !(key instanceof File) || !password) {
    return NextResponse.json({ error: 'Choose the .cer file, the .key file and type the CSD password' }, { status: 400 })
  }
  if (!/\.cer$/i.test(cer.name) || !/\.key$/i.test(key.name)) {
    return NextResponse.json({ error: 'The certificate must be a .cer file and the private key a .key file' }, { status: 400 })
  }
  if (cer.size > 20_000 || key.size > 20_000) return NextResponse.json({ error: 'Those files are too big to be a CSD' }, { status: 400 })

  const cerBuf = Buffer.from(await cer.arrayBuffer())
  const keyBuf = Buffer.from(await key.arrayBuffer())
  // SenHub's field names aren't spelled out in its docs: try the usual ones, then whatever its error asks for.
  const send = async (names: { cer: string; key: string; password: string; rfc?: string }) => {
    const fd = new FormData()
    fd.append(names.cer, new Blob([cerBuf], { type: 'application/x-x509-ca-cert' }), cer.name)
    fd.append(names.key, new Blob([keyBuf], { type: 'application/octet-stream' }), key.name)
    fd.append(names.password, password)
    if (names.rfc && conn.emisor.rfc) fd.append(names.rfc, conn.emisor.rfc)
    const res = await fetch('https://lite.senhub.mx/api/v1/csd', {
      method: 'POST', body: fd, headers: { Authorization: `Bearer ${conn.apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(45000),
    })
    const text = await res.text()
    let j: unknown = null
    try { j = JSON.parse(text) } catch { /* not json */ }
    return { ok: res.ok, status: res.status, j, text }
  }
  try {
    let r = await send({ cer: 'cer', key: 'key', password: 'password', rfc: 'rfc' })
    if (!r.ok && r.status === 422) {
      // FastAPI-style: detail: [{ loc: ['body', 'cer_file'], msg: 'Field required' }]
      const missing = ((r.j as { detail?: { loc?: string[] }[] })?.detail ?? []).map((d) => String(d.loc?.[d.loc.length - 1] ?? ''))
      const pick = (re: RegExp, dflt: string) => missing.find((m) => re.test(m)) ?? dflt
      if (missing.length) {
        r = await send({ cer: pick(/cer/i, 'cer'), key: pick(/key|llave/i, 'key'), password: pick(/pass|contra/i, 'password'), rfc: pick(/rfc/i, 'rfc') })
      }
    }
    if (!r.ok) {
      const d = (r.j as { detail?: unknown })?.detail
      const msg = typeof d === 'string' ? d : d ? JSON.stringify(d).slice(0, 300) : `SenHub ${r.status}`
      return NextResponse.json({ error: msg }, { status: 502 })
    }
    return NextResponse.json({ ok: true, result: r.j })
  } catch (e) {
    return NextResponse.json({ error: e instanceof SenhubError ? e.message : (e as Error).message }, { status: 502 })
  }
}
