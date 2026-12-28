import type { PmsAdapter } from './pms/types'
import type { AirbnbChat } from './airbnb-chat'

interface Stay { reservationID: string; guestName?: string; status?: string; startDate?: string; endDate?: string; sourceName?: string }

export type AirbnbMatch = { reservationID: string; by: 'name+dates' | 'name+changed dates' | 'dates' } | { reservationID: null; why: 'no dates' | 'none' | 'several' | 'lookup failed' }

const words = (s: string | null | undefined) => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const cancelled = (s: Stay) => /cancel|declin|no.?show/i.test(s.status ?? '')

/**
 * The booking an Airbnb chat belongs to: an Airbnb booking with the same dates and the guest's first name.
 * Only a single possible answer counts — with two that fit, nothing is guessed.
 */
export async function findAirbnbBooking(pms: PmsAdapter, c: Pick<AirbnbChat, 'name' | 'booker' | 'start' | 'end' | 'kind'>): Promise<AirbnbMatch> {
  if (!c.start || !c.end) return { reservationID: null, why: 'no dates' }
  const [arr, dep] = await Promise.all([
    pms.getArrivalsInWindow(c.start).catch(() => null),
    pms.getDeparturesInWindow(c.end).catch(() => null),
  ])
  if (!arr?.success || !dep?.success) return { reservationID: null, why: 'lookup failed' }
  const stays = new Map<string, Stay>()
  for (const s of [...arr.arrivals, ...dep.departures] as Stay[]) if (s.reservationID && /airbnb/i.test(s.sourceName ?? '')) stays.set(String(s.reservationID), s)
  const all = [...stays.values()]
  const wanted = words(c.name)
  const named = (s: Stay) => { const w = words(s.guestName); return wanted.length > 0 && wanted.every((x) => w.includes(x)) }
  // Airbnb may show two first names where the booking has one ("Sean Peter" / "Sean Smith").
  const firstNamed = (s: Stay) => wanted[0]?.length > 2 && words(s.guestName)[0] === wanted[0]
  const exact = (s: Stay) => (s.startDate ?? '').slice(0, 10) === c.start && (s.endDate ?? '').slice(0, 10) === c.end
  /** One booking — or several by the same person (two rooms): the first of those. Cancelled ones only if nothing else fits. */
  const only = (list: Stay[]): Stay | 'several' | null => {
    const pool = list.some((s) => !cancelled(s)) ? list.filter((s) => !cancelled(s)) : list
    if (!pool.length) return null
    const full = new Set(pool.map((s) => words(s.guestName).join(' ')))
    // A bare first name on two bookings can be two people.
    if (pool.length > 1 && (full.size > 1 || words(pool[0].guestName).length < 2)) return 'several'
    return [...pool].sort((a, b) => a.reservationID.localeCompare(b.reservationID))[0]
  }
  for (const [list, by] of [[all.filter((s) => named(s) && exact(s)), 'name+dates'], [all.filter((s) => firstNamed(s) && exact(s)), 'name+dates'], [all.filter(named), 'name+changed dates']] as const) {
    const hit = only(list)
    if (hit === 'several') return { reservationID: null, why: 'several' }
    if (hit) return { reservationID: hit.reservationID, by }
  }
  // Written by someone travelling with the person who booked: their name isn't on the booking, so only the dates can tell.
  if (!c.booker && c.kind === 'reservation') {
    const same = all.filter(exact)
    if (same.length === 1) return { reservationID: same[0].reservationID, by: 'dates' }
    if (same.length) return { reservationID: null, why: 'several' }
  }
  return { reservationID: null, why: 'none' }
}
