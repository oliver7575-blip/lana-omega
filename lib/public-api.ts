import { createHash, randomBytes } from 'crypto'
import { NextResponse } from 'next/server'
import { createServiceClient } from './supabase/service'

type DB = ReturnType<typeof createServiceClient>

export const API_SCOPES = {
  'availability:read': 'Availability and prices for given dates',
  'rates:read': 'Nightly rates, minimum stay and closed dates',
  'reservations:read': 'Reservations (guest name, dates, room, status, totals)',
  'sales:read': 'Bar sales (paid bills and room charges)',
} as const
export type ApiScope = keyof typeof API_SCOPES

export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex')

/** A new key: shown once to the owner, only its hash is stored. */
export function newKey(): { key: string; prefix: string; hash: string } {
  const key = `omk_${randomBytes(24).toString('base64url')}`
  return { key, prefix: key.slice(0, 10), hash: hashKey(key) }
}

/** Checks `Authorization: Bearer omk_…` and the scope. Returns the hotel or an error response. */
export async function apiAuth(req: Request, scope: ApiScope): Promise<{ db: DB; tenantId: string } | NextResponse> {
  const h = req.headers.get('authorization') ?? ''
  const key = h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : (req.headers.get('x-api-key') ?? '').trim()
  if (!key.startsWith('omk_')) return err(401, 'Missing API key. Send it as: Authorization: Bearer omk_…')
  const db = createServiceClient()
  const { data } = await db.from('api_keys').select('id, tenant_id, scopes, revoked_at, last_used_at').eq('key_hash', hashKey(key)).maybeSingle()
  if (!data || data.revoked_at) return err(401, 'Invalid or revoked API key')
  if (!(data.scopes as string[]).includes(scope)) return err(403, `This key does not have the ${scope} permission`)
  // Note the last use (at most once a minute).
  if (!data.last_used_at || Date.now() - Date.parse(data.last_used_at as string) > 60_000) {
    await db.from('api_keys').update({ last_used_at: new Date().toISOString() }).eq('id', data.id)
  }
  return { db, tenantId: data.tenant_id as string }
}

export function err(status: number, message: string) {
  return NextResponse.json({ error: message }, { status })
}

const isDay = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v)
/** ?from=&to= (YYYY-MM-DD, inclusive), at most 366 days; defaults to the last 30 days. */
export function range(req: Request, maxDays = 366): { from: string; to: string } | NextResponse {
  const u = new URL(req.url)
  const today = new Date().toISOString().slice(0, 10)
  const from = u.searchParams.get('from') ?? new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
  const to = u.searchParams.get('to') ?? today
  if (!isDay(from) || !isDay(to) || to < from) return err(400, 'from and to must be dates (YYYY-MM-DD), to on or after from')
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > maxDays) return err(400, `At most ${maxDays} days per request`)
  return { from, to }
}
