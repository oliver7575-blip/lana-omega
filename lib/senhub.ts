/**
 * SenHub (lite.senhub.mx) — CFDI 4.0 timbrado, pay per timbre. The emisor's CSD lives in SenHub's panel;
 * every request carries the emisor data and an Idempotency-Key so a retry never stamps twice.
 * Keys: sk_test_… = sandbox (never charges, cannot cancel real CFDI), sk_live_… = production.
 */
import { createHash, randomUUID } from 'crypto'
import { createServiceClient } from './supabase/service'
import { decryptCredentials, type EncryptedPayload } from './crypto'

const BASE = 'https://lite.senhub.mx/api/v1'

export interface SenhubConn {
  apiKey: string; sandbox: boolean
  emisor: { rfc: string; nombre: string; regimen: string; cp: string }
  /** ISH as its own concepto instead of the local-taxes complement (fallback; normal is the complement). */
  ishAsLine: boolean
}

export async function senhubFor(tenantId: string): Promise<SenhubConn | null> {
  const db = createServiceClient()
  const { data } = await db.from('tenant_integrations').select('status, credentials, config')
    .eq('tenant_id', tenantId).eq('integration_type', 'invoicing_senhub').maybeSingle()
  if (!data || data.status !== 'connected' || !data.credentials) return null
  const key = decryptCredentials<{ api_key: string }>(data.credentials as EncryptedPayload).api_key.trim()
  const c = (data.config ?? {}) as Record<string, string>
  return {
    apiKey: key, sandbox: !key.startsWith('sk_live_'),
    emisor: { rfc: (c.emisor_rfc ?? '').trim().toUpperCase(), nombre: (c.emisor_nombre ?? '').trim().toUpperCase(), regimen: (c.emisor_regimen ?? '').trim(), cp: (c.lugar_expedicion ?? '').trim() },
    ishAsLine: /^l[ií]nea$/i.test((c.ish_mode ?? '').trim()),
  }
}

export class SenhubError extends Error {}

function message(j: unknown, status: number): string {
  const d = (j as { detail?: unknown })?.detail
  if (typeof d === 'string') return d
  if (Array.isArray(d)) return d.map((x: { loc?: unknown[]; msg?: string }) => `${(x.loc ?? []).slice(1).join('.')}: ${x.msg}`).join(' · ')
  if (d && typeof d === 'object') return String((d as { message?: string }).message ?? (d as { code?: string }).code ?? JSON.stringify(d))
  return `SenHub ${status}`
}

export async function senhub<T>(conn: SenhubConn, path: string, init: RequestInit & { idempotencyKey?: string } = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${conn.apiKey}`, Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.idempotencyKey ? { 'Idempotency-Key': init.idempotencyKey } : {}),
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(45000),
  })
  const text = await res.text()
  let j: unknown = null
  try { j = JSON.parse(text) } catch { /* pdf / xml */ }
  if (!res.ok) throw new SenhubError(message(j, res.status))
  return (j ?? text) as T
}

export interface Concepto {
  clave_prod_serv: string; cantidad: number; clave_unidad: string; descripcion: string; valor_unitario: number
  objeto_imp: '01' | '02'; no_identificacion?: string
  traslados?: { impuesto: '002'; tipo_factor: 'Tasa'; tasa_o_cuota: '0.160000' }[]
}
export interface Receptor { rfc: string; nombre: string; domicilio_fiscal_receptor: string; regimen_fiscal_receptor: string; uso_cfdi: string }

/** Stamps one ingreso CFDI. Returns the SAT UUID. */
export async function timbrar(conn: SenhubConn, p: {
  receptor: Receptor; conceptos: Concepto[]; formaPago: string; idempotencyKey?: string
  ish?: { importe: number; tasa: number }
  global?: { periodicidad: string; meses: string; ano: number }
}): Promise<string> {
  const body: Record<string, unknown> = {
    emisor_rfc: conn.emisor.rfc, emisor_nombre: conn.emisor.nombre, emisor_regimen: conn.emisor.regimen,
    lugar_expedicion: conn.emisor.cp, tipo_de_comprobante: 'I', moneda: 'MXN', tipo_cambio: '1', exportacion: '01',
    forma_pago: p.formaPago, metodo_pago: 'PUE', receptor: p.receptor, conceptos: p.conceptos,
    ...(conn.sandbox ? { sandbox: true } : {}),
    ...(p.global ? { informacion_global: p.global } : {}),
    // Hotel tax (ISH, Oaxaca) is a local tax: Complemento de Impuestos Locales 1.0 — tasa in percent (3.0 = 3 %),
    // importe explicit, at most one local traslado per CFDI.
    ...(p.ish && p.ish.importe > 0 ? { impuestos_locales: { traslados_locales: [{ imp_loc_trasladado: 'ISH', tasa_de_traslado: p.ish.tasa, importe: p.ish.importe }], retenciones_locales: [] } } : {}),
  }
  const json = JSON.stringify(body)
  // Same request again → same key (a retry can never stamp twice); a corrected request → a new key.
  const key = p.idempotencyKey ? `${p.idempotencyKey}-${createHash('sha256').update(json).digest('hex').slice(0, 12)}` : randomUUID()
  const r = await senhub<{ uuid: string }>(conn, '/timbrado/timbrar', { method: 'POST', body: json, idempotencyKey: key })
  if (!r?.uuid) throw new SenhubError('SenHub did not return a UUID')
  return r.uuid
}

export async function cancelar(conn: SenhubConn, uuid: string, motivo = '02') {
  return senhub(conn, '/timbrado/cancelar', { method: 'POST', body: JSON.stringify({ emisor_rfc: conn.emisor.rfc, uuid, motivo, folio_sustitucion: null }) })
}

/** PDF or XML of a stamped CFDI (raw response). */
export async function cfdiFile(conn: SenhubConn, uuid: string, kind: 'pdf' | 'xml'): Promise<Response> {
  return fetch(`${BASE}/timbrado/cfdi/${encodeURIComponent(uuid)}/${kind}`, { headers: { Authorization: `Bearer ${conn.apiKey}` }, signal: AbortSignal.timeout(45000) })
}
