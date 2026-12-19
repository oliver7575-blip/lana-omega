import type { createServiceClient } from './supabase/service'

/**
 * mx / my: centre of the table on the property map, 0–1 (left→right, top→bottom); missing = automatic.
 * x / y were positions on the old plain floor plan and are no longer used.
 */
export interface PosTable { slot: number; name: string; x?: number; y?: number; mx?: number; my?: number }
export type RoomSpots = Record<string, { x: number; y: number }>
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

export async function saveRoomSpot(db: Db, tenantId: string, slot: number, x: number, y: number): Promise<string | null> {
  const { data } = await db.from('tenants').select('channel_settings').eq('id', tenantId).single()
  const cs = (data?.channel_settings as Record<string, unknown>) ?? {}
  const spots = { ...((cs.pos_room_spots as RoomSpots) ?? {}), [String(slot)]: { x, y } }
  const { error } = await db.from('tenants').update({ channel_settings: { ...cs, pos_room_spots: spots } }).eq('id', tenantId)
  return error ? error.message : null
}
