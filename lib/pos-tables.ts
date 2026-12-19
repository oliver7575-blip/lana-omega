import type { createServiceClient } from './supabase/service'

/**
 * mx / my: centre of the table on the property map, 0–1 (left→right, top→bottom); missing = automatic.
 * x / y were positions on the old plain floor plan and are no longer used.
 */
export interface PosTable { slot: number; name: string; x?: number; y?: number; mx?: number; my?: number; mw?: number; mh?: number }
/** Room tiles on the map: centre x / y, and w / h (share of the map) once resized. */
export type RoomSpots = Record<string, { x: number; y: number; w?: number; h?: number }>
type Db = ReturnType<typeof createServiceClient>

const DEFAULT_TABLES: PosTable[] = Array.from({ length: 8 }, (_, i) => ({ slot: i + 1, name: `Table ${i + 1}` }))

/** The hotel's bar / pool tables, kept in the hotel's settings (8 numbered tables until the first change). */
export async function getTables(db: Db, tenantId: string): Promise<PosTable[]> {
  const { data } = await db.from('tenants').select('channel_settings').eq('id', tenantId).single()
  const list = (data?.channel_settings as { pos_tables?: PosTable[] } | null)?.pos_tables
  return Array.isArray(list) && list.length ? list : DEFAULT_TABLES
}

export async function saveTables(db: Db, tenantId: string, tables: PosTable[]): Promise<string | null> {
  const { data } = await db.from('tenants').select('channel_settings').eq('id', tenantId).single()
  const next = { ...((data?.channel_settings as Record<string, unknown>) ?? {}), pos_tables: tables }
  const { error } = await db.from('tenants').update({ channel_settings: next }).eq('id', tenantId)
  return error ? error.message : null
}

/** Where each room tile sits on the property map (rooms dragged in Arrange mode). */
export async function getRoomSpots(db: Db, tenantId: string): Promise<RoomSpots> {
  const { data } = await db.from('tenants').select('channel_settings').eq('id', tenantId).single()
  const v = (data?.channel_settings as { pos_room_spots?: RoomSpots } | null)?.pos_room_spots
  return v && typeof v === 'object' ? v : {}
}

export async function saveRoomSpot(db: Db, tenantId: string, slot: number, x: number, y: number, size?: { w: number; h: number }): Promise<string | null> {
  const { data } = await db.from('tenants').select('channel_settings').eq('id', tenantId).single()
  const cs = (data?.channel_settings as Record<string, unknown>) ?? {}
  const old = ((cs.pos_room_spots as RoomSpots) ?? {})[String(slot)]
  const keep = size ?? (old?.w && old?.h ? { w: old.w, h: old.h } : undefined)
  const spots = { ...((cs.pos_room_spots as RoomSpots) ?? {}), [String(slot)]: { x, y, ...(keep ?? {}) } }
  const { error } = await db.from('tenants').update({ channel_settings: { ...cs, pos_room_spots: spots } }).eq('id', tenantId)
  return error ? error.message : null
}

/** Areas drawn on the bar's property map (palapa, pool, garden, buildings…); null = the built-in Escalón layout. */
export interface MapAreaRow { id: string; kind: string; label: string; x: number; y: number; w: number; h: number }
const AREA_KINDS = ['palapa', 'deck', 'pool', 'garden', 'building', 'bar', 'lounge', 'beach']

export async function getMapAreas(db: Db, tenantId: string): Promise<MapAreaRow[] | null> {
  const { data } = await db.from('tenants').select('channel_settings').eq('id', tenantId).single()
  const v = (data?.channel_settings as { pos_map_areas?: MapAreaRow[] } | null)?.pos_map_areas
  return Array.isArray(v) ? v : null
}

/** Cleans what the page sends (max 30 areas) and saves it; null resets to the built-in layout. */
export async function saveMapAreas(db: Db, tenantId: string, areas: unknown): Promise<{ areas: MapAreaRow[] | null } | { error: string }> {
  let clean: MapAreaRow[] | null = null
  if (areas !== null) {
    if (!Array.isArray(areas) || areas.length > 30) return { error: 'Up to 30 areas.' }
    const n = (v: unknown, min: number) => Math.round(Math.min(1, Math.max(min, Number(v) || 0)) * 1000) / 1000
    clean = areas.map((a: Record<string, unknown>, i) => {
      const x = n(a.x, 0), y = n(a.y, 0)
      return {
        id: String(a.id ?? `area-${i}`).replace(/[^\w-]/g, '').slice(0, 40) || `area-${i}`,
        kind: AREA_KINDS.includes(String(a.kind)) ? String(a.kind) : 'lounge',
        label: String(a.label ?? '').trim().slice(0, 30),
        x, y, w: Math.min(1 - x, n(a.w, 0.03)), h: Math.min(1 - y, n(a.h, 0.03)),
      }
    })
  }
  const { data } = await db.from('tenants').select('channel_settings').eq('id', tenantId).single()
  const cs = { ...((data?.channel_settings as Record<string, unknown>) ?? {}) }
  if (clean) cs.pos_map_areas = clean
  else delete cs.pos_map_areas
  const { error } = await db.from('tenants').update({ channel_settings: cs }).eq('id', tenantId)
  return error ? { error: error.message } : { areas: clean }
}

/** Gives every room tile the same size (rooms keep their place; ones never moved get their default spot). */
export async function sizeAllRooms(db: Db, tenantId: string, slots: { slot: number; x: number; y: number }[], w: number, h: number): Promise<string | null> {
  const { data } = await db.from('tenants').select('channel_settings').eq('id', tenantId).single()
  const cs = (data?.channel_settings as Record<string, unknown>) ?? {}
  const spots: RoomSpots = { ...((cs.pos_room_spots as RoomSpots) ?? {}) }
  for (const s of slots) spots[String(s.slot)] = { ...(spots[String(s.slot)] ?? { x: s.x, y: s.y }), w, h }
  const { error } = await db.from('tenants').update({ channel_settings: { ...cs, pos_room_spots: spots } }).eq('id', tenantId)
  return error ? error.message : null
}
