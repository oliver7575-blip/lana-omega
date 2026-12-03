import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { lodgifyForCaller } from '@/lib/lodgify-caller'
import { createServiceClient } from '@/lib/supabase/service'
import { pmsForTenant } from '@/lib/pms'
import { processNewReservation } from '@/lib/new-reservation-notify'

export const maxDuration = 60

/**
 * Staff-only catch-up for welcome messages that never went out (e.g. during an outage).
 * GET ?hours=48            → lists recent bookings with no welcome attempt on record
 * GET ?hours=48&send=1     → sends the missing welcomes (each booking is only ever welcomed once)
 * Optional &q=name filters by guest name.
 * GET ?id=5904433682&send=1 → welcomes one specific booking (PMS or Booking.com/Airbnb number), however old.
 */
export async function GET(request: Request) {
  const c = await cloudbedsForCaller()
  const tenantId = 'error' in c ? (await lodgifyForCaller())?.tenantId : c.tenantId
  if (!tenantId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const url = new URL(request.url)
  const hours = Math.min(168, Math.max(1, Number(url.searchParams.get('hours')) || 48))
  const send = url.searchParams.get('send') === '1'
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase()

  const db = createServiceClient()
  const one = (url.searchParams.get('id') ?? '').trim()
  if (one) {
    if (!send) return NextResponse.json({ mode: 'preview (add &send=1 to send)', id: one })
    const res = (await processNewReservation(tenantId, one, 'catch-up')) as { step?: string; ok?: boolean; detail?: string; reservation?: { guestName?: string }; newReservation?: { whatsapp?: unknown; email?: unknown }; arrival?: { whatsapp?: unknown; email?: unknown } | null }
    return NextResponse.json({ id: one, guest: res.reservation?.guestName, step: res.step, ok: res.ok, detail: res.detail, welcome: { whatsapp: res.newReservation?.whatsapp, email: res.newReservation?.email }, arrivalInfo: res.arrival ? { whatsapp: res.arrival.whatsapp, email: res.arrival.email } : null })
  }
  const pms = await pmsForTenant(db, tenantId)
  if (!pms) return NextResponse.json({ error: 'No PMS connected' }, { status: 400 })
  const recent = await pms.getRecentlyCreatedReservations(hours)
  if (!recent.success) return NextResponse.json({ error: recent.error ?? 'PMS error' }, { status: 502 })

  const { data: logged } = await db
    .from('welcome_log')
    .select('reservation_id, result')
    .eq('tenant_id', tenantId)
    .gte('created_at', new Date(Date.now() - (hours + 24) * 3600_000).toISOString())
    .neq('source', 'webhook_received')
  const done = new Set((logged ?? []).filter((r) => (r.result as { step?: string })?.step === 'send').map((r) => String(r.reservation_id)))

  const missing = recent.reservations.filter((r) => !done.has(String(r.reservationID)) && (!q || String(r.guestName ?? '').toLowerCase().includes(q)))
  const out: Record<string, unknown>[] = []
  for (const r of missing) {
    const row: Record<string, unknown> = { reservationID: r.reservationID, guest: r.guestName, from: r.startDate, to: r.endDate, phone: r.phone ? 'yes' : 'no' }
    if (send) {
      const res = (await processNewReservation(tenantId, String(r.reservationID), 'catch-up')) as { step?: string; ok?: boolean; detail?: string; newReservation?: { whatsapp?: unknown; email?: unknown } }
      row.result = { step: res.step, ok: res.ok, detail: res.detail, whatsapp: res.newReservation?.whatsapp, email: res.newReservation?.email }
    }
    out.push(row)
  }
  return NextResponse.json({ mode: send ? 'sent' : 'preview (add &send=1 to send)', hours, count: out.length, bookings: out })
}
