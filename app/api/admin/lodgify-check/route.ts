import { NextResponse } from 'next/server'
import { lodgifyForCaller } from '@/lib/lodgify-caller'
import { getBookingRaw, listBookings } from '@/lib/lodgify'

export const maxDuration = 60

/** Staff-only diagnostic: ?id=<booking id> → is it in the list the Reservations page reads, and what do its key fields look like. */
export async function GET(request: Request) {
  const l = await lodgifyForCaller()
  if (!l) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const id = new URL(request.url).searchParams.get('id') ?? ''
  const [raw, list] = await Promise.all([getBookingRaw(l.auth, id), listBookings(l.auth, 'stayFilter=All&includeCount=false')])
  const pick = (b: Record<string, unknown> | undefined) =>
    b ? { id: b.id, status: b.status, created_at: b.created_at, arrival: b.arrival, departure: b.departure, property_id: b.property_id, is_unavailable: b.is_unavailable, canceled_at: b.canceled_at, is_deleted: b.is_deleted, total_amount: b.total_amount, guest: (b.guest as { name?: unknown } | undefined)?.name } : null
  const rows = list.ok ? list.rows : []
  const hit = rows.find((b) => String(b.id) === id)
  return NextResponse.json({
    configuredPropertyId: l.auth.propertyId ?? null,
    singleFetch: raw.ok ? pick(raw.data as Record<string, unknown>) : { error: raw.error },
    listOk: list.ok,
    listError: list.ok ? undefined : list.error,
    listCount: rows.length,
    inList: Boolean(hit),
    listEntry: pick(hit),
    highestIdsInList: rows.map((b) => Number(b.id)).filter(Boolean).sort((a, b) => b - a).slice(0, 5),
  })
}
