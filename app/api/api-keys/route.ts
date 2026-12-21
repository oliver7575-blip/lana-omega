import { NextResponse } from 'next/server'
import { ownerOnly } from '@/lib/owner-only'
import { pmsCaller } from '@/lib/pms-staff'
import { API_SCOPES, newKey } from '@/lib/public-api'

/** API keys for the public API (/api/v1) — Owner only. */
export async function GET() {
  const notOwner = await ownerOnly()
  if (notOwner) return notOwner
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const { data } = await c.db.from('api_keys').select('id, name, prefix, scopes, created_by, created_at, last_used_at, revoked_at')
    .eq('tenant_id', c.tenantId).order('created_at', { ascending: false })
  return NextResponse.json({ keys: data ?? [], scopes: API_SCOPES })
}

export async function POST(req: Request) {
  const notOwner = await ownerOnly()
  if (notOwner) return notOwner
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const b = (await req.json().catch(() => ({}))) as { name?: string; scopes?: string[] }
  const name = String(b.name ?? '').trim().slice(0, 60)
  const scopes = (b.scopes ?? []).filter((s) => s in API_SCOPES)
  if (!name) return NextResponse.json({ error: 'Give the key a name (who or what will use it)' }, { status: 400 })
  if (!scopes.length) return NextResponse.json({ error: 'Choose at least one permission' }, { status: 400 })
  const k = newKey()
  const { error } = await c.db.from('api_keys').insert({ tenant_id: c.tenantId, name, prefix: k.prefix, key_hash: k.hash, scopes, created_by: c.who })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ key: k.key })
}

export async function DELETE(req: Request) {
  const notOwner = await ownerOnly()
  if (notOwner) return notOwner
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const id = new URL(req.url).searchParams.get('id') ?? ''
  const { error } = await c.db.from('api_keys').update({ revoked_at: new Date().toISOString() }).eq('id', id).eq('tenant_id', c.tenantId)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
