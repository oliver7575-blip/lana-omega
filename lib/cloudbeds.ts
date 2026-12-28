import { hotelToday } from './tz'
import { isPlaceholderPhone, normalizePhone } from './phone'

interface CloudbedsRoom {
  roomName?: string
  roomTypeName?: string
}

interface CloudbedsGuestDetail {
  guestEmail?: string
  guestPhone?: string
  guestCellPhone?: string
  rooms?: CloudbedsRoom[]
}

function extractGuestDetail(reservation: Record<string, unknown>): CloudbedsGuestDetail | undefined {
  const guestID = reservation.guestID as string | undefined
  const guestList = reservation.guestList as Record<string, CloudbedsGuestDetail> | undefined
  if (!guestID || !guestList) return undefined
  return guestList[guestID]
}

function extractPhone(guestDetail: CloudbedsGuestDetail | undefined): string | undefined {
  if (!guestDetail) return undefined
  // Placeholder numbers (Booking.com bookings since Sept 2026) count as no phone.
  const usable = (p?: string) => (p && !isPlaceholderPhone(p) ? p.trim() : undefined)
  return usable(guestDetail.guestPhone) || usable(guestDetail.guestCellPhone)
}


/**
 * The booking's phone, falling back to the guest profile: for many Booking.com / Airbnb bookings the reservation
 * list carries no phone while the guest profile in Cloudbeds does. Placeholders never count.
 */
export async function phoneWithProfileFallback(apiKey: string, propertyId: string, r: Record<string, unknown>, guestDetail: CloudbedsGuestDetail | undefined): Promise<string | undefined> {
  const direct = extractPhone(guestDetail)
  if (direct) return direct
  const guestID = r.guestID as string | undefined
  if (!guestID) return undefined
  try {
    const res = await fetch(`https://api.cloudbeds.com/api/v1.3/getGuest?propertyID=${encodeURIComponent(propertyId)}&guestID=${encodeURIComponent(guestID)}`, { headers: { 'x-api-key': apiKey }, signal: AbortSignal.timeout(15000) })
    if (!res.ok) return undefined
    const p = ((await res.json()) as { data?: Record<string, unknown> }).data ?? {}
    for (const k of ['guestCellPhone', 'guestPhone', 'cellPhone', 'phone', 'guestHomePhone', 'homePhone']) {
      const v = typeof p[k] === 'string' ? (p[k] as string).trim() : ''
      if (v && !isPlaceholderPhone(v)) return v
    }
  } catch {
    // Best-effort.
  }
  return undefined
}

export interface ReservationLookupResult {
  found: boolean
  reservationID?: string
  /** Cloudbeds' id for the main guest on the booking (needed to save their phone). */
  guestID?: string
  guestName?: string
  guestEmail?: string
  guestPhone?: string
  startDate?: string
  endDate?: string
  status?: string
  /** The first room on the reservation — kept for backward compatibility; a multi-room booking has more in `rooms`. */
  roomName?: string
  roomTypeName?: string
  /** Every room assigned to this reservation. A single OTA confirmation number often covers more than one room. */
  rooms?: { roomName?: string; roomTypeName?: string }[]
  adults?: string
  children?: string
  balance?: number
  sourceName?: string
  /** The booking channel's own confirmation number (Booking.com, Airbnb…), when the PMS keeps it separately. */
  channelConfirmation?: string
  error?: string
}

const CB_V13 = 'https://api.cloudbeds.com/api/v1.3'
const MAX_PAGES = 30 // 3000 reservations; a time budget below stops earlier if Cloudbeds is slow
const PAGES_BUDGET_MS = 40_000

/**
 * getReservations returns at most 100 rows per call (pageSize is capped at
 * 100), so a single call silently misses everything past the first page.
 * This walks the pages (pageNumber) until a short page, `stop` returns true,
 * or MAX_PAGES is reached.
 */
async function fetchReservationPages(
  apiKey: string,
  propertyId: string,
  filters: string,
  stop?: (page: Record<string, unknown>[]) => boolean
): Promise<{ ok: true; rows: Record<string, unknown>[] } | { ok: false; error: string }> {
  const rows: Record<string, unknown>[] = []
  const started = Date.now()
  for (let page = 1; page <= MAX_PAGES; page++) {
    if (page > 1 && Date.now() - started > PAGES_BUDGET_MS) break
    const url = `${CB_V13}/getReservations?propertyID=${encodeURIComponent(propertyId)}${filters}&pageSize=100&pageNumber=${page}&includeGuestsDetails=true`
    const response = await fetch(url, { headers: { 'x-api-key': apiKey }, signal: AbortSignal.timeout(15000) })
    if (!response.ok) {
      const errText = await response.text()
      return { ok: false, error: `Cloudbeds API error: ${response.status} ${errText}` }
    }
    const data = await response.json()
    if (!data.success) return { ok: false, error: 'Cloudbeds API returned success=false' }
    const batch = (data.data ?? []) as Record<string, unknown>[]
    rows.push(...batch)
    if (batch.length < 100) break
    if (stop?.(batch)) break
  }
  return { ok: true, rows }
}

function daysFromToday(offset: number): string {
  return hotelToday(offset)
}

function toLookupResult(match: Record<string, unknown>): ReservationLookupResult {
  const guestDetail = extractGuestDetail(match)
  const rooms = guestDetail?.rooms ?? []
  // Multi-room stays: show a room that is still in use, not one the guest has already checked out of.
  const topRooms = (match.rooms as { roomID?: unknown; roomStatus?: unknown }[] | undefined) ?? []
  const out = new Set(
    topRooms
      .filter((x) => ['checked_out', 'checkedout'].includes(String(x.roomStatus ?? '').toLowerCase().replace(/[\s-]+/g, '_')))
      .flatMap((x) => [String(x.roomID ?? ''), String((x as { roomName?: unknown }).roomName ?? '')])
      .filter(Boolean)
  )
  const room = rooms.find((x) => !out.has(String((x as { roomID?: unknown }).roomID ?? '')) && !out.has(String(x.roomName ?? ''))) ?? rooms[0]
  return {
    found: true,
    reservationID: match.reservationID as string,
    guestID: match.guestID as string | undefined,
    guestName: match.guestName as string | undefined,
    guestEmail: guestDetail?.guestEmail,
    guestPhone: extractPhone(guestDetail),
    startDate: match.startDate as string | undefined,
    endDate: match.endDate as string | undefined,
    status: match.status as string | undefined,
    roomName: room?.roomName,
    roomTypeName: room?.roomTypeName,
    rooms: rooms.length ? rooms : undefined,
    adults: match.adults as string | undefined,
    children: match.children as string | undefined,
    balance: match.balance as number | undefined,
    sourceName: match.sourceName as string | undefined,
  }
}

export async function lookupReservation(
  apiKey: string,
  propertyId: string,
  confirmationNumber: string
): Promise<ReservationLookupResult> {
  try {
    const wanted = String(confirmationNumber ?? '').trim()
    if (!wanted) return { found: false }
    const isMatch = (r: Record<string, unknown>) =>
      String(r.thirdPartyIdentifier ?? '').trim() === wanted || String(r.reservationID ?? '').trim() === wanted

    // 0. The reservation number itself, asked for directly: never depends on how many stays the hotel has.
    if (/^\d{4,}$/.test(wanted)) {
      const direct = await fetchReservationPages(apiKey, propertyId, `&reservationID=${encodeURIComponent(wanted)}`)
      if (direct.ok) {
        const exact = direct.rows.find((r) => String(r.reservationID ?? '').trim() === wanted)
        if (exact) return toLookupResult(exact)
      }
    }

    // 1. Current, upcoming and recent stays (checking out from 120 days ago
    //    onwards), every page — not just the first 100 rows.
    const recent = await fetchReservationPages(apiKey, propertyId, `&checkOutFrom=${daysFromToday(-120)}`, (page) =>
      page.some(isMatch)
    )
    if (!recent.ok) return { found: false, error: recent.error }
    const hit = recent.rows.find(isMatch)
    if (hit) return toLookupResult(hit)

    // 2. Channel-side booking numbers (e.g. a Booking.com number the guest
    //    copies from their confirmation), via Cloudbeds' own filter.
    if (/^[A-Za-z0-9-]{4,}$/.test(wanted)) {
      const bySource = await fetchReservationPages(apiKey, propertyId, `&sourceReservationId=${encodeURIComponent(wanted)}`)
      if (bySource.ok && bySource.rows.length === 1) return toLookupResult(bySource.rows[0])
      if (bySource.ok) {
        const exact = bySource.rows.find(isMatch)
        if (exact) return toLookupResult(exact)
      }
    }

    return { found: false }
  } catch (err) {
    return { found: false, error: err instanceof Error ? err.message : 'Unknown error' }
  }
}

export interface UpdateArrivalResult {
  success: boolean
  error?: string
}

export async function updateArrivalTime(
  apiKey: string,
  propertyId: string,
  confirmationNumber: string,
  arrivalTime: string
): Promise<UpdateArrivalResult> {
  try {
    const lookup = await lookupReservation(apiKey, propertyId, confirmationNumber)

    if (!lookup.found) {
      if (lookup.error) {
        return {
          success: false,
          error: `Could not reach the reservation system to verify this: ${lookup.error}. This is not necessarily a problem with the confirmation number.`,
        }
      }
      return { success: false, error: 'No reservation found for that confirmation number' }
    }

    if (!lookup.reservationID) {
      return { success: false, error: 'Reservation found but has no reservationID' }
    }

    const response = await fetch('https://api.cloudbeds.com/api/v1.3/putReservation', {
      method: 'PUT',
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        propertyID: propertyId,
        reservationID: lookup.reservationID,
        estimatedArrivalTime: arrivalTime,
      }),
    })

    if (!response.ok) {
      const errText = await response.text()
      return { success: false, error: `Cloudbeds API error: ${response.status} ${errText}` }
    }

    const data = await response.json()
    if (!data.success) {
      return { success: false, error: data.message ?? 'Cloudbeds API returned success=false' }
    }

    return { success: true }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Unknown error' }
  }
}

/**
 * Saves the number a guest is messaging from as the contact phone on their
 * booking (Cloudbeds putGuest: PUT /api/v1.3/putGuest, form fields
 * propertyID, guestID, guestPhone, guestCellPhone).
 *
 * - Booking has no usable phone (e.g. Booking.com since Sept 2026): both
 *   guestPhone and guestCellPhone are set.
 * - Booking already has this number: nothing is sent.
 * - Booking has a different real number: it is kept, and the WhatsApp number
 *   goes into guestCellPhone so neither is lost.
 */
export async function setReservationContactPhone(
  apiKey: string,
  propertyId: string,
  confirmationNumber: string,
  phone: string
): Promise<{ success: boolean; changed?: boolean; error?: string }> {
  try {
    const formatted = `+${normalizePhone(phone)}`
    if (formatted.length < 9) return { success: false, error: 'Invalid phone number' }
    const lookup = await lookupReservation(apiKey, propertyId, confirmationNumber)
    if (!lookup.found) return { success: false, error: lookup.error ?? 'No reservation found for that confirmation number' }
    if (!lookup.guestID) return { success: false, error: 'Reservation has no guestID' }

    const onBooking = lookup.guestPhone
    if (onBooking && normalizePhone(onBooking) === normalizePhone(phone)) return { success: true, changed: false }

    const fields: Record<string, string> = { propertyID: propertyId, guestID: lookup.guestID }
    if (!onBooking) {
      fields.guestPhone = formatted
      fields.guestCellPhone = formatted
    } else {
      fields.guestCellPhone = formatted
    }

    const response = await fetch(`${CB_V13}/putGuest`, {
      method: 'PUT',
      headers: { 'x-api-key': apiKey, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) return { success: false, error: `Cloudbeds API error: ${response.status} ${await response.text()}` }
    const data = await response.json()
    if (!data.success) return { success: false, error: data.message ?? 'Cloudbeds API returned success=false' }
    return { success: true, changed: true }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Unknown error' }
  }
}

export interface UpcomingArrival {
  reservationID: string
  guestName?: string
  email?: string
  status?: string
  endDate?: string
  startDate?: string
  roomName?: string
  roomTypeName?: string
  rooms?: { roomName?: string; roomTypeName?: string }[]
  phone?: string
  /** Where the booking came from, e.g. "Airbnb". */
  sourceName?: string
}

export interface GetArrivalsResult {
  success: boolean
  arrivals: UpcomingArrival[]
  error?: string
}

export async function getArrivalsInWindow(
  apiKey: string,
  propertyId: string,
  date: string
): Promise<GetArrivalsResult> {
  try {
    const url = `https://api.cloudbeds.com/api/v1.3/getReservations?propertyID=${encodeURIComponent(propertyId)}&checkInFrom=${date}&checkInTo=${date}&pageSize=100&includeGuestsDetails=true`

    const response = await fetch(url, {
      headers: { 'x-api-key': apiKey },
    })

    if (!response.ok) {
      const errText = await response.text()
      return { success: false, arrivals: [], error: `Cloudbeds API error: ${response.status} ${errText}` }
    }

    const data = await response.json()
    if (!data.success) {
      return { success: false, arrivals: [], error: 'Cloudbeds API returned success=false' }
    }

    const reservations = (data.data ?? []) as Record<string, unknown>[]

    const arrivals: UpcomingArrival[] = await Promise.all(reservations.map(async (r) => {
      const guestDetail = extractGuestDetail(r)
      const rooms = guestDetail?.rooms ?? []
      const room = rooms[0]
      return {
        reservationID: r.reservationID as string,
        guestName: r.guestName as string | undefined,
        email: guestDetail?.guestEmail,
        status: r.status as string | undefined,
        startDate: r.startDate as string | undefined,
        endDate: r.endDate as string | undefined,
        roomName: room?.roomName,
        roomTypeName: room?.roomTypeName,
        sourceName: (r.sourceName ?? r.source) as string | undefined,
        rooms: rooms.length ? rooms : undefined,
        phone: await phoneWithProfileFallback(apiKey, propertyId, r, guestDetail),
      }
    }))

    return { success: true, arrivals }
  } catch (err) {
    return { success: false, arrivals: [], error: err instanceof Error ? err.message : 'Unknown error' }
  }
}

export interface RecentDeparture {
  reservationID: string
  guestName?: string
  email?: string
  status?: string
  startDate?: string
  endDate?: string
  roomTypeName?: string
  rooms?: { roomName?: string; roomTypeName?: string }[]
  phone?: string
  /** Where the booking came from, e.g. "Airbnb". */
  sourceName?: string
}

export interface GetDeparturesResult {
  success: boolean
  departures: RecentDeparture[]
  error?: string
}

export async function getDeparturesInWindow(
  apiKey: string,
  propertyId: string,
  date: string
): Promise<GetDeparturesResult> {
  try {
    // Filter by check-out date in Cloudbeds itself and read every page.
    const result = await fetchReservationPages(apiKey, propertyId, `&checkOutFrom=${date}&checkOutTo=${date}`)
    if (!result.ok) return { success: false, departures: [], error: result.error }

    const matching = result.rows.filter((r) => r.endDate === date)

    const departures: RecentDeparture[] = await Promise.all(matching.map(async (r) => {
      const guestDetail = extractGuestDetail(r)
      const rooms = guestDetail?.rooms ?? []
      const room = rooms[0]
      return {
        reservationID: r.reservationID as string,
        guestName: r.guestName as string | undefined,
        email: guestDetail?.guestEmail,
        status: r.status as string | undefined,
        startDate: r.startDate as string | undefined,
        endDate: r.endDate as string | undefined,
        roomTypeName: room?.roomTypeName,
        sourceName: (r.sourceName ?? r.source) as string | undefined,
        rooms: rooms.length ? rooms : undefined,
        phone: await phoneWithProfileFallback(apiKey, propertyId, r, guestDetail),
      }
    }))

    return { success: true, departures }
  } catch (err) {
    return { success: false, departures: [], error: err instanceof Error ? err.message : 'Unknown error' }
  }
}

export interface NewReservation {
  reservationID: string
  guestName?: string
  startDate?: string
  endDate?: string
  roomTypeName?: string
  rooms?: { roomName?: string; roomTypeName?: string }[]
  phone?: string
}

export interface GetNewReservationsResult {
  success: boolean
  reservations: NewReservation[]
  error?: string
}

export async function getRecentlyCreatedReservations(
  apiKey: string,
  propertyId: string,
  sinceHoursAgo: number
): Promise<GetNewReservationsResult> {
  try {
    // Every booking still to come checks out from today onwards; read every page.
    const result = await fetchReservationPages(apiKey, propertyId, `&checkOutFrom=${daysFromToday(0)}`)
    if (!result.ok) return { success: false, reservations: [], error: result.error }

    const cutoff = Date.now() - sinceHoursAgo * 60 * 60 * 1000
    const all = result.rows

    // dateCreated is a plain "YYYY-MM-DD HH:MM:SS" string with no timezone
    // marker in real data seen so far — treated as UTC here for a
    // deliberately generous cutoff window; a wrong assumption here means
    // catching a booking a bit early or late, not missing it or double
    // sending (sent_reminders dedup still protects against a repeat).
    const recent = all.filter((r) => {
      const created = r.dateCreated as string | undefined
      if (!created) return false
      const createdMs = new Date(created.replace(' ', 'T') + 'Z').getTime()
      return !Number.isNaN(createdMs) && createdMs >= cutoff
    })

    const reservations: NewReservation[] = await Promise.all(recent.map(async (r) => {
      const guestDetail = extractGuestDetail(r)
      const rooms = guestDetail?.rooms ?? []
      const room = rooms[0]
      return {
        reservationID: r.reservationID as string,
        guestName: r.guestName as string | undefined,
        startDate: r.startDate as string | undefined,
        endDate: r.endDate as string | undefined,
        roomTypeName: room?.roomTypeName,
        rooms: rooms.length ? rooms : undefined,
        phone: await phoneWithProfileFallback(apiKey, propertyId, r, guestDetail),
      }
    }))

    return { success: true, reservations }
  } catch (err) {
    return { success: false, reservations: [], error: err instanceof Error ? err.message : 'Unknown error' }
  }
}

export interface RoomTypePhotos {
  roomTypeName: string
  photos: string[]
}

/** Every room type with its photo URLs, straight from Cloudbeds. */
export async function getRoomTypePhotos(
  apiKey: string,
  propertyId: string
): Promise<{ success: boolean; roomTypes: RoomTypePhotos[]; error?: string }> {
  try {
    const res = await fetch(
      `https://api.cloudbeds.com/api/v1.3/getRoomTypes?propertyID=${encodeURIComponent(propertyId)}&pageSize=100`,
      { headers: { 'x-api-key': apiKey }, signal: AbortSignal.timeout(15000) }
    )
    if (!res.ok) {
      return { success: false, roomTypes: [], error: `Cloudbeds API error: ${res.status}` }
    }
    const data = await res.json()
    if (!data.success) return { success: false, roomTypes: [], error: 'Cloudbeds API returned success=false' }
    const roomTypes = ((data.data ?? []) as Record<string, unknown>[]).map((rt) => {
      const raw = (rt.roomTypePhotos ?? []) as unknown[]
      const photos = raw
        .map((p) => (typeof p === 'string' ? p : ((p as { image?: string; url?: string })?.image ?? (p as { url?: string })?.url)))
        .filter((u): u is string => typeof u === 'string' && /^https?:\/\//.test(u))
      return { roomTypeName: String(rt.roomTypeName ?? ''), photos }
    })
    return { success: true, roomTypes }
  } catch (err) {
    return { success: false, roomTypes: [], error: err instanceof Error ? err.message : 'Unknown error' }
  }
}

function normalizeRoomName(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(room|unit|the|habitacion|cuarto|suite|with|con|de|la|el)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Picks the room type a guest meant ("rooftop", "king room", "bungalow"…). */
export function matchRoomType(query: string, roomTypes: RoomTypePhotos[]): RoomTypePhotos | undefined {
  const q = normalizeRoomName(query)
  if (!q) return undefined
  const scored = roomTypes.map((rt) => {
    const n = normalizeRoomName(rt.roomTypeName)
    if (n === q) return { rt, score: 100 }
    if (n.includes(q) || q.includes(n)) return { rt, score: 80 }
    const qWords = q.split(' ')
    const hits = qWords.filter((w) => w.length > 2 && n.split(' ').includes(w)).length
    return { rt, score: hits ? (hits / qWords.length) * 60 : 0 }
  })
  const best = scored.sort((a, b) => b.score - a.score)[0]
  return best && best.score > 0 ? best.rt : undefined
}

/** Two numbers match if one ends with the other's last 10 digits (Cloudbeds often drops the country code). */
function phonesMatch(a: string | undefined, b: string): boolean {
  const na = normalizePhone(a)
  const nb = normalizePhone(b)
  if (na.length < 8 || nb.length < 8) return false
  const tail = (x: string) => x.slice(-10)
  return na.endsWith(tail(nb)) || nb.endsWith(tail(na))
}

/**
 * Finds the guest's current or upcoming reservation from their WhatsApp
 * number (Beta's "phone match"). Returns found:false if none or several match.
 */
export async function findReservationByPhone(
  apiKey: string,
  propertyId: string,
  phone: string
): Promise<ReservationLookupResult & { matches?: number }> {
  try {
    const today = hotelToday()
    const result = await fetchReservationPages(apiKey, propertyId, `&checkOutFrom=${today}`)
    if (!result.ok) return { found: false, error: result.error }

    const matches = result.rows.filter((r) => {
      const status = String(r.status ?? '').toLowerCase()
      if (['canceled', 'cancelled', 'no_show', 'checked_out'].includes(status)) return false
      return phonesMatch(extractPhone(extractGuestDetail(r)), phone)
    })
    if (matches.length !== 1) return { found: false, matches: matches.length }

    const match = matches[0]
    const guestDetail = extractGuestDetail(match)
    const rooms = guestDetail?.rooms ?? []
    const room = rooms[0]
    return {
      found: true,
      reservationID: match.reservationID as string,
      guestID: match.guestID as string | undefined,
      guestName: match.guestName as string | undefined,
      guestEmail: guestDetail?.guestEmail,
      guestPhone: extractPhone(guestDetail),
      startDate: match.startDate as string | undefined,
      endDate: match.endDate as string | undefined,
      status: match.status as string | undefined,
      roomName: room?.roomName,
      roomTypeName: room?.roomTypeName,
      rooms: rooms.length ? rooms : undefined,
      adults: match.adults as string | undefined,
      children: match.children as string | undefined,
      balance: match.balance as number | undefined,
      sourceName: match.sourceName as string | undefined,
      matches: 1,
    }
  } catch (err) {
    return { found: false, error: err instanceof Error ? err.message : 'Unknown error' }
  }
}


/** Staff edit of a guest's contact details on a reservation (phone and/or email). Empty string = leave as is. */
export async function setReservationGuestContact(
  apiKey: string,
  propertyId: string,
  confirmationNumber: string,
  c: { phone?: string; email?: string }
): Promise<{ success: boolean; error?: string }> {
  try {
    const lookup = await lookupReservation(apiKey, propertyId, confirmationNumber)
    if (!lookup.found) return { success: false, error: lookup.error ?? 'No reservation found' }
    if (!lookup.guestID) return { success: false, error: 'Reservation has no guest profile' }
    const fields: Record<string, string> = { propertyID: propertyId, guestID: lookup.guestID }
    if (c.phone) {
      const formatted = `+${normalizePhone(c.phone)}`
      if (formatted.length < 9) return { success: false, error: 'That phone number looks too short.' }
      fields.guestPhone = formatted
      fields.guestCellPhone = formatted
    }
    if (c.email) fields.guestEmail = c.email
    if (Object.keys(fields).length <= 2) return { success: true }
    const response = await fetch(`${CB_V13}/putGuest`, {
      method: 'PUT',
      headers: { 'x-api-key': apiKey, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) return { success: false, error: `Cloudbeds API error: ${response.status} ${await response.text()}` }
    const data = await response.json()
    if (!data.success) return { success: false, error: data.message ?? 'Cloudbeds refused the change' }
    return { success: true }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Unknown error' }
  }
}
