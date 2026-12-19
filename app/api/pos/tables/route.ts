import { NextResponse } from 'next/server'
import { posCaller } from '@/lib/pos-auth'
import { getMapAreas, getRoomSpots, getTables, saveMapAreas, saveRoomSpot, saveTables, sizeAllRooms } from '@/lib/pos-tables'

const MAX_TABLES = 40
const clamp01 = (v: unknown) => Math.round(Math.min(1, Math.max(0, Number(v) || 0)) * 1000) / 1000
const cleanName = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 30) : '')

export async function GET() {
  const c = await posCaller()
  if ('error' in c) return c.error
  const [tables, rooms, areas] = await Promise.all([getTables(c.db, c.tenantId), getRoomSpots(c.db, c.tenantId), getMapAreas(c.db, c.tenantId)])
  return NextResponse.json({ tables, rooms, areas })
}

/** { name } adds a table (e.g. "Pool 1"); { slot, name } renames one; { slot, x, y } places it on the map; { room, x, y } places a room. */
export async function POST(req: Request) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const b = (await req.json().catch(() => ({}))) as {
    slot?: number; room?: number; name?: string; x?: number; y?: number; w?: number; h?: number; areas?: unknown
    sizeAll?: 'tables' | 'rooms'; rooms?: { slot: number; x: number; y: number }[]
  }
  // Tile size on the map: 3–40 % of the width / height.
  const size = (v: unknown) => Math.round(Math.min(0.4, Math.max(0.03, Number(v) || 0)) * 1000) / 1000
  const hasSize = typeof b.w === 'number' && typeof b.h === 'number'
  if (b.sizeAll && hasSize) {
    const w = size(b.w), h = size(b.h)
    if (b.sizeAll === 'tables') {
      const next = (await getTables(c.db, c.tenantId)).map((t) => ({ ...t, mw: w, mh: h }))
      const err = await saveTables(c.db, c.tenantId, next)
      return err ? NextResponse.json({ error: err }, { status: 500 }) : NextResponse.json({ tables: next })
    }
    const list = (b.rooms ?? []).filter((r) => Number.isInteger(r.slot)).map((r) => ({ slot: r.slot, x: clamp01(r.x), y: clamp01(r.y) }))
    const err = await sizeAllRooms(c.db, c.tenantId, list, w, h)
    return err ? NextResponse.json({ error: err }, { status: 500 }) : NextResponse.json({ rooms: await getRoomSpots(c.db, c.tenantId) })
  }
  // { areas: [...] } saves the shapes of the map's areas; { areas: null } goes back to the built-in layout.
  if ('areas' in b) {
    const r = await saveMapAreas(c.db, c.tenantId, b.areas)
    return 'error' in r ? NextResponse.json({ error: r.error }, { status: 400 }) : NextResponse.json(r)
  }
  const clamp = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000
  if (b.room) {
    const room = Number(b.room)
    if (!(Number.isInteger(room) && room >= 1 && room <= 99) || typeof b.x !== 'number' || typeof b.y !== 'number') return NextResponse.json({ error: 'Bad room position' }, { status: 400 })
    const err = await saveRoomSpot(c.db, c.tenantId, room, clamp(b.x), clamp(b.y), hasSize ? { w: size(b.w), h: size(b.h) } : undefined)
    if (err) return NextResponse.json({ error: err }, { status: 500 })
    return NextResponse.json({ rooms: await getRoomSpots(c.db, c.tenantId) })
  }
  const name = cleanName(b.name)
  const tables = await getTables(c.db, c.tenantId)
  let next: typeof tables
  if (b.slot) {
    if (!tables.some((t) => t.slot === b.slot)) return NextResponse.json({ error: 'Table not found' }, { status: 404 })
    const moved = typeof b.x === 'number' && typeof b.y === 'number'
    if (!name && !moved) return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 })
    next = tables.map((t) => (t.slot === b.slot ? { ...t, ...(name ? { name } : {}), ...(moved ? { mx: clamp(b.x!), my: clamp(b.y!) } : {}), ...(hasSize ? { mw: size(b.w), mh: size(b.h) } : {}) } : t))
  } else {
    if (!name) return NextResponse.json({ error: 'Give the table a name.' }, { status: 400 })
    if (tables.length >= MAX_TABLES) return NextResponse.json({ error: `Up to ${MAX_TABLES} tables.` }, { status: 400 })
    if (tables.some((t) => t.name.toLowerCase() === name.toLowerCase())) return NextResponse.json({ error: 'A table with that name already exists.' }, { status: 400 })
    const slot = Math.max(0, ...tables.map((t) => t.slot)) + 1
    if (slot > 99) return NextResponse.json({ error: 'No more table numbers available.' }, { status: 400 })
    next = [...tables, { slot, name }]
  }
  const err = await saveTables(c.db, c.tenantId, next)
  if (err) return NextResponse.json({ error: err }, { status: 500 })
  return NextResponse.json({ tables: next })
}

/** Removes a table, only while it has no open tab. */
export async function DELETE(req: Request) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const slot = Number(new URL(req.url).searchParams.get('slot'))
  const tables = await getTables(c.db, c.tenantId)
  if (!tables.some((t) => t.slot === slot)) return NextResponse.json({ error: 'Table not found' }, { status: 404 })
  const { data: open } = await c.db.from('pos_tabs').select('id').eq('tenant_id', c.tenantId).eq('kind', 'table').eq('slot', slot).eq('status', 'open').maybeSingle()
  if (open) return NextResponse.json({ error: 'This table has an open tab. Move it to a room, mark it paid or clear it first.' }, { status: 409 })
  const next = tables.filter((t) => t.slot !== slot)
  const err = await saveTables(c.db, c.tenantId, next)
  if (err) return NextResponse.json({ error: err }, { status: 500 })
  return NextResponse.json({ tables: next })
}
