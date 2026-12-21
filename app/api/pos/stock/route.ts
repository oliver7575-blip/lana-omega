import { NextResponse } from 'next/server'
import { posCaller } from '@/lib/pos-auth'

const num = (v: unknown) => Math.round(Number(v) * 1000) / 1000

/** GET: every menu item with its stock settings; ?item=<id> adds that item's last 100 stock moves. */
export async function GET(req: Request) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const itemId = new URL(req.url).searchParams.get('item')
  const { data, error } = await c.db.from('pos_items').select('id, name, category, active, track_stock, stock, low_at')
    .eq('tenant_id', c.tenantId).order('category').order('sort').order('name')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  let moves: unknown[] = []
  if (itemId) {
    const m = await c.db.from('pos_stock_moves').select('id, qty, kind, ref, note, by_whom, stock_after, created_at')
      .eq('tenant_id', c.tenantId).eq('item_id', itemId).order('created_at', { ascending: false }).limit(100)
    moves = m.data ?? []
  }
  return NextResponse.json({ items: data ?? [], moves })
}

/**
 * POST { itemId, kind, qty, note }:
 *  received → adds qty · waste → takes qty off · count → sets the stock to qty (a stock count).
 */
export async function POST(req: Request) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const b = (await req.json().catch(() => ({}))) as { itemId?: string; kind?: string; qty?: unknown; note?: string }
  const qty = num(b.qty)
  if (!b.itemId || !['received', 'waste', 'count'].includes(String(b.kind))) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  if (!Number.isFinite(qty) || qty < 0 || (b.kind !== 'count' && qty === 0)) return NextResponse.json({ error: 'Enter a quantity' }, { status: 400 })
  const { data: item } = await c.db.from('pos_items').select('stock').eq('id', b.itemId).eq('tenant_id', c.tenantId).maybeSingle()
  if (!item) return NextResponse.json({ error: 'Item not found' }, { status: 404 })
  const delta = b.kind === 'received' ? qty : b.kind === 'waste' ? -qty : num(qty - Number(item.stock))
  if (b.kind === 'count' && delta === 0) return NextResponse.json({ ok: true, stock: Number(item.stock) })
  const { data, error } = await c.db.from('pos_stock_moves').insert({
    tenant_id: c.tenantId, item_id: b.itemId, qty: delta, kind: b.kind, note: String(b.note ?? '').slice(0, 200) || null, by_whom: c.email,
  }).select('stock_after').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, stock: Number(data.stock_after) })
}

/** PATCH { itemId, track_stock?, low_at? } */
export async function PATCH(req: Request) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const b = (await req.json().catch(() => ({}))) as { itemId?: string; track_stock?: boolean; low_at?: unknown }
  const patch: Record<string, unknown> = {}
  if (typeof b.track_stock === 'boolean') patch.track_stock = b.track_stock
  if (b.low_at !== undefined) patch.low_at = Math.max(0, num(b.low_at) || 0)
  const { error } = await c.db.from('pos_items').update(patch).eq('id', b.itemId ?? '').eq('tenant_id', c.tenantId)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
