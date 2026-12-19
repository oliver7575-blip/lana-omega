/**
 * Bar / restaurant POS for hotels on Omega's own PMS: room charges go straight onto the guest bill
 * (pms_folio_lines, kind 'pos'), one line per menu line so a single line can be refunded.
 * Menu prices are final (tax included); the IVA portion is recorded on each line (walk-ins: none,
 * same as their rooms).
 */
import type { createServiceClient } from './supabase/service'
import type { InHouseGuest, PosLine } from './cloudbeds-pos'

type DB = ReturnType<typeof createServiceClient>

export async function usesOmegaPms(db: DB, tenantId: string): Promise<boolean> {
  const { data } = await db.from('tenant_integrations').select('id').eq('tenant_id', tenantId)
    .eq('integration_type', 'pms_omega').eq('status', 'connected').maybeSingle()
  return !!data
}

/** Checked-in guests with their room (reservationID = Omega reservation id). */
export async function omegaInHouseGuests(db: DB, tenantId: string): Promise<InHouseGuest[]> {
  const { data } = await db.from('pms_reservations')
    .select('id, guest_name, pms_reservation_rooms(pms_rooms(name, sort_order))')
    .eq('tenant_id', tenantId).eq('status', 'checked_in')
  return (data ?? []).flatMap((r) =>
    ((r.pms_reservation_rooms ?? []) as unknown as { pms_rooms: { name: string } | null }[])
      .filter((rr) => rr.pms_rooms)
      .map((rr) => ({ reservationID: r.id as string, guestName: r.guest_name as string, room: rr.pms_rooms!.name })),
  ).sort((a, b) => a.room.localeCompare(b.room, undefined, { numeric: true }))
}

/** Writes a POS charge onto the guest bill. Returns an error message, or null. */
export async function postToGuestBill(db: DB, tenantId: string, a: {
  chargeId: string; reservationId: string; lines: PosLine[]; taxRate: number; by: string
}): Promise<string | null> {
  const { data: res } = await db.from('pms_reservations').select('id, status, source').eq('tenant_id', tenantId).eq('id', a.reservationId).maybeSingle()
  if (!res) return 'Reservation not found'
  if (res.status !== 'checked_in') return 'Only checked-in guests can be charged'
  const walkIn = res.source === 'walk_in'
  const rows = a.lines.map((l, i) => {
    const amount = Math.round(l.price * l.quantity * 100) / 100
    const iva = walkIn ? 0 : Math.round((amount - amount / (1 + a.taxRate / 100)) * 100) / 100
    return {
      tenant_id: tenantId, reservation_id: a.reservationId, kind: 'pos', amount,
      description: `${l.quantity}× ${l.name}`, iva_amount: iva, ish_amount: 0, tax_amount: iva,
      pos_charge_id: a.chargeId, external_ref: `pos:${a.chargeId}:${i}`, created_by: a.by,
    }
  })
  const { error } = await db.from('pms_folio_lines').upsert(rows, { onConflict: 'tenant_id,external_ref', ignoreDuplicates: true })
  return error ? error.message : null
}

/** Refund POS lines: void them on the guest bill. */
export async function voidOnGuestBill(db: DB, tenantId: string, chargeId: string, lineIdx: number[]): Promise<string | null> {
  const refs = lineIdx.map((i) => `pos:${chargeId}:${i}`)
  const { error } = await db.from('pms_folio_lines').update({ voided: true }).eq('tenant_id', tenantId).in('external_ref', refs)
  return error ? error.message : null
}
