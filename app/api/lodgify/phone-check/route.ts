import { NextResponse } from 'next/server'
import { lodgifyForCaller } from '@/lib/lodgify-caller'
import { getBookingRaw, guestOf, listBookings, mapLodgifyStatus, sourceLabel, type Raw } from '@/lib/lodgify'
import { isPlaceholderPhone } from '@/lib/phone'

export const maxDuration = 60

const phoneIn = (g: Raw) => {
  for (const k of ['phone', 'phone_number', 'mobile']) {
    const v = g[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return null
}

/** Staff-only, read-only: how many current/upcoming Lodgify bookings lack a usable guest phone, and whether the booking's detail has one. */
export async function GET() {
  const l = await lodgifyForCaller()
  if (!l) return NextResponse.json({ error: 'Lodgify is not connected for this hotel' }, { status: 400 })
  try {
    const [cur, up] = await Promise.all([listBookings(l.auth, 'stayFilter=Current'), listBookings(l.auth, 'stayFilter=Upcoming')])
    if (!cur.ok) return NextResponse.json({ error: cur.error }, { status: 502 })
    if (!up.ok) return NextResponse.json({ error: up.error }, { status: 502 })
    const seen = new Set<string>()
    const rows = [...cur.rows, ...up.rows].filter((b) => {
      const id = String(b.id)
      if (seen.has(id)) return false
      seen.add(id)
      return !['canceled', 'enquiry'].includes(mapLodgifyStatus(b))
    })
    const bySource: Record<string, { total: number; noPhoneInList: number; phoneInDetail: number }> = {}
    const missing: { b: Raw; src: string }[] = []
    for (const b of rows) {
      const src = sourceLabel(b) ?? '?'
      const s = (bySource[src] ??= { total: 0, noPhoneInList: 0, phoneInDetail: 0 })
      s.total++
      const p = phoneIn(guestOf(b))
      if (!p || isPlaceholderPhone(p)) {
        s.noPhoneInList++
        missing.push({ b, src })
      }
    }
    let checked = 0
    const stillMissing: Record<string, unknown>[] = []
    let guestKeysSample: string[] | null = null
    for (const { b, src } of missing.slice(0, 30)) {
      const d = await getBookingRaw(l.auth, String(b.id))
      checked++
      const g = d.ok ? guestOf(d.data as Raw) : {}
      if (!guestKeysSample && d.ok) guestKeysSample = Object.keys(g)
      const p = phoneIn(g)
      if (p && !isPlaceholderPhone(p)) bySource[src].phoneInDetail++
      else stillMissing.push({ id: String(b.id), guestName: String(guestOf(b).name ?? ''), source: src, arrival: String(b.arrival ?? '').slice(0, 10) })
    }
    return NextResponse.json({
      currentOrUpcoming: rows.length,
      noUsablePhoneInList: missing.length,
      detailChecked: checked,
      bySource,
      guestFieldNames: guestKeysSample,
      stillMissing,
    })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Lodgify error' }, { status: 502 })
  }
}
