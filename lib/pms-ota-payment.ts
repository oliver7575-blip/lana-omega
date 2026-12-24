import type { SupabaseClient } from '@supabase/supabase-js'

/** Platforms that take the guest's money themselves: the room is paid through them, never due at the hotel. */
export const OTA_PAID: Record<string, string> = { booking_com: 'Booking.com', airbnb: 'Airbnb' }

const r2 = (n: number) => Math.round(n * 100) / 100

/**
 * Keeps a Booking.com / Airbnb booking's bill settled: a payment line (method = the platform) equal to the room
 * charges, adjusted when the stay changes, and refunded in full when the booking is cancelled (its room charges are
 * voided then). Extras and bar charges stay due at the hotel. Safe to call any number of times.
 */
export async function syncOtaPayment(db: SupabaseClient, tenantId: string, resId: string, who: string): Promise<void> {
  const { data: res } = await db.from('pms_reservations').select('source, status').eq('tenant_id', tenantId).eq('id', resId).maybeSingle()
  const platform = res ? OTA_PAID[res.source as string] : undefined
  if (!res || !platform) return
  const { data } = await db.from('pms_folio_lines').select('kind, amount, method, voided').eq('tenant_id', tenantId).eq('reservation_id', resId)
  const lines = ((data ?? []) as { kind: string; amount: number; method: string | null; voided: boolean }[]).filter((l) => !l.voided)
  const rooms = lines.filter((l) => l.kind === 'room').reduce((s, l) => s + Number(l.amount), 0)
  const mine = lines.filter((l) => l.method === res.source)
  const net = -mine.filter((l) => l.kind === 'payment').reduce((s, l) => s + Number(l.amount), 0)
    - mine.filter((l) => l.kind === 'refund').reduce((s, l) => s + Number(l.amount), 0)
  const target = res.status === 'cancelled' ? 0 : rooms
  const diff = r2(target - net)
  if (Math.abs(diff) < 0.005) return
  const line = diff > 0
    ? { kind: 'payment', amount: -diff, description: `Paid via ${platform}` }
    : { kind: 'refund', amount: -diff, description: res.status === 'cancelled' ? `Refunded via ${platform} (cancelled)` : `Refunded via ${platform} (booking changed)` }
  await db.from('pms_folio_lines').insert({ tenant_id: tenantId, reservation_id: resId, ...line, method: res.source, created_by: who })
  await db.from('pms_reservation_events').insert({ tenant_id: tenantId, reservation_id: resId, event_type: 'folio', detail: `${line.description} ${Math.abs(diff).toFixed(2)}`, by_whom: who })
}
