/**
 * Channex channel-manager API (https://docs.channex.io). Header `user-api-key`.
 * Staging (https://staging.channex.io/api/v1) until the PMS certification is passed.
 */
import { decryptCredentials, type EncryptedPayload } from './crypto'

export interface ChannexConn {
  base: string
  apiKey: string
  propertyId: string | null
}

export function channexBase(environment: string | null | undefined): string {
  return (environment ?? '').trim().toLowerCase() === 'production'
    ? 'https://app.channex.io/api/v1' // production URL: confirm in docs.channex.io before going live
    : 'https://staging.channex.io/api/v1'
}

export function channexConn(credentials: unknown, config: unknown): ChannexConn {
  const { api_key } = decryptCredentials<{ api_key: string }>(credentials as EncryptedPayload)
  const cfg = (config ?? {}) as { environment?: string; property_id?: string }
  return { base: channexBase(cfg.environment), apiKey: api_key, propertyId: cfg.property_id?.trim() || null }
}

export async function channex<T = unknown>(conn: ChannexConn, path: string, init?: RequestInit): Promise<T> {
  let res: Response
  // Rate limited (429): wait as Channex asks (Retry-After) and try again, up to 3 times.
  for (let attempt = 0; ; attempt++) {
    res = await fetch(conn.base + path, {
      ...init,
      headers: { 'user-api-key': conn.apiKey, Accept: 'application/json', 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
      signal: init?.signal ?? AbortSignal.timeout(15000),
    })
    if (res.status !== 429 || attempt >= 3) break
    const wait = Math.min(60, Math.max(2, Number(res.headers.get('retry-after')) || 10 * (attempt + 1)))
    await new Promise((r) => setTimeout(r, wait * 1000))
  }
  const text = await res.text()
  if (!res.ok) throw new Error(`Channex ${res.status}: ${text.slice(0, 300)}`)
  return (text ? JSON.parse(text) : {}) as T
}
