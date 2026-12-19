/**
 * Minimal Stripe REST client (no SDK): form-encoded requests, Bearer secret key.
 * Keys live per hotel in Integrations → "Payments (Stripe)" (payments_stripe).
 */
import { createHmac, timingSafeEqual } from 'crypto'
import { createServiceClient } from './supabase/service'
import { decryptCredentials, type EncryptedPayload } from './crypto'

export interface StripeKeys { secretKey: string; webhookSecret: string | null }

export async function stripeFor(tenantId: string): Promise<StripeKeys | null> {
  const db = createServiceClient()
  const { data } = await db.from('tenant_integrations').select('status, credentials')
    .eq('tenant_id', tenantId).eq('integration_type', 'payments_stripe').maybeSingle()
  if (!data || data.status !== 'connected' || !data.credentials) return null
  const c = decryptCredentials<{ secret_key: string; webhook_secret?: string }>(data.credentials as EncryptedPayload)
  return { secretKey: c.secret_key.trim(), webhookSecret: c.webhook_secret?.trim() || null }
}

/** Flattens { a: { b: 1 }, c: [ {d: 2} ] } into Stripe's a[b]=1&c[0][d]=2 form encoding. */
function form(obj: Record<string, unknown>, prefix = '', out = new URLSearchParams()): URLSearchParams {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue
    const key = prefix ? `${prefix}[${k}]` : k
    if (Array.isArray(v)) v.forEach((item, i) => (typeof item === 'object' ? form(item as Record<string, unknown>, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(item))))
    else if (typeof v === 'object') form(v as Record<string, unknown>, key, out)
    else out.append(key, String(v))
  }
  return out
}

export async function stripe<T = Record<string, unknown>>(keys: StripeKeys, method: 'GET' | 'POST', path: string, params?: Record<string, unknown>, idempotencyKey?: string): Promise<T> {
  const body = params ? form(params).toString() : undefined
  const url = `https://api.stripe.com/v1${path}${method === 'GET' && body ? `?${body}` : ''}`
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${keys.secretKey}`,
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: method === 'POST' ? body : undefined,
    signal: AbortSignal.timeout(15000),
  })
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } }
  if (!res.ok) throw new Error(`Stripe ${res.status}: ${json.error?.message ?? 'request failed'}`)
  return json
}

/** Verifies a Stripe-Signature header (t=…,v1=…) against the endpoint's signing secret. */
export function verifyStripeSignature(payload: string, header: string | null, secret: string, toleranceSec = 300): boolean {
  if (!header) return false
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=') as [string, string]).filter((p) => p.length === 2))
  const sigs = header.split(',').filter((p) => p.startsWith('v1=')).map((p) => p.slice(3))
  const t = Number(parts.t)
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSec || !sigs.length) return false
  const expected = createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex')
  return sigs.some((s) => s.length === expected.length && timingSafeEqual(Buffer.from(s), Buffer.from(expected)))
}

export const toCents = (n: number) => Math.round(n * 100)
