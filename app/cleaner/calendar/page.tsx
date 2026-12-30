'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { swrClear, swrFetch, swrGet } from '@/lib/cleaner-cache'
import CleanerTabs from '@/components/cleaning/CleanerTabs'
import { useEscalon } from '@/components/cleaning/useEscalon'

interface Booking { reservationID: string; guestName: string; status: string; roomID: string; start: string; end: string }
interface Cal {
  today: string
  start: string
  days: string[]
  roomTypes: { id: string; name: string; rooms: { id: string; name: string }[] }[]
  bookings: Booking[]
  unassigned: { reservationID: string; guestName: string; roomTypeID: string; start: string; end: string; status: string }[]
  blocks: { roomID: string; start: string; end: string; reason: string }[]
  myRooms: string[]
  hotel?: { id: string; name: string }
  hotels?: { id: string; name: string }[]
  header?: string
}
interface Detail {
  reservationID: string
  guestName: string
  status: string
  startDate: string
  endDate: string
  nights: number
  adults: number
  children: number
  country: string | null
  arrivalTime: string | null
  rooms: { name: string | null; type: string }[]
  specialRequests: string | null
}

const CELL = 46
const ROOM_COL = 118
const STATUS: Record<string, { label: string; cls: string }> = {
  checked_in: { label: 'Dentro', cls: 'bg-emerald-500/80 border-emerald-300/60' },
  checked_out: { label: 'Ya salió', cls: 'bg-slate-500/70 border-slate-300/40' },
  confirmed: { label: 'Confirmada', cls: 'bg-[#4a7fe0]/85 border-[#a9c6ff]/50' },
  not_confirmed: { label: 'Sin confirmar', cls: 'bg-amber-500/80 border-amber-200/50' },
}
const statusOf = (s: string) => STATUS[s] ?? STATUS.confirmed

function addDays(date: string, n: number) {
  const d = new Date(`${date}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const dayIndex = (days: string[], date: string) => Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${days[0]}T12:00:00Z`)) / 86400000)
const fmt = (date: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('es-MX', { timeZone: 'UTC', ...opts }).format(new Date(`${date}T12:00:00Z`))

/** Calendar for cleaning staff: who is in which room on which day. Read-only; tapping a booking shows basic details. */
export default function CleanerCalendarPage() {
  const router = useRouter()
  const [meta, setMeta] = useState<{ header?: string; hotels: { id: string; name: string }[] } | null>(null)

  async function signOut() {
    swrClear(); await createClient().auth.signOut()
    router.push('/login')
    router.refresh()
  }

  const hotels = meta?.hotels ?? []
  const esc = useEscalon()
  return (
    <main className="cleaner-app keep-white min-h-screen bg-[#0b1633] px-4 pb-16 pt-6 text-[#eaf0fb]">
      <div className="mx-auto max-w-3xl">
        <div className="flex items-center justify-between">
          <p className="text-[13px] uppercase tracking-[.18em] text-[#9fb3dc]">{meta?.header ?? 'Calendario'}</p>
          <button onClick={signOut} className="text-[13px] text-[#9fb3dc] underline">Cerrar sesión</button>
        </div>
        <h1 className="mt-1 text-[26px] font-bold text-white">Calendario</h1>
        <div className="mx-auto max-w-md"><CleanerTabs active="calendar" /></div>
        {/* Every hotel she works at gets its own calendar, one under the other. */}
        {esc ? <UpcomingList onMeta={(h) => setMeta((p) => (p?.header === h ? p : { header: h, hotels: [] }))} /> : <>
        <HotelCalendar hotelId={null} multi={hotels.length > 1} onMeta={(m) => setMeta((prev) => (prev && prev.header === m.header && prev.hotels.length === m.hotels.length ? prev : m))} />
        {hotels.slice(1).map((h) => (
          <HotelCalendar key={h.id} hotelId={h.id} multi />
        ))}
        </>}
      </div>
    </main>
  )
}

function HotelCalendar({ hotelId, multi, onMeta }: { hotelId: string | null; multi: boolean; onMeta?: (m: { header?: string; hotels: { id: string; name: string }[] }) => void }) {
  const [start, setStart] = useState<string | null>(null)
  const hotelRef = useRef<string | null>(null)
  hotelRef.current = hotelId
  const [cal, setCal] = useState<Cal | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)

  const scroller = useRef<HTMLDivElement>(null)
  const loadingMore = useRef(false)

  const onMetaRef = useRef(onMeta)
  onMetaRef.current = onMeta
  const urlFor = (from: string | null, days: number) => `/api/cleaner/calendar?days=${days}${from ? `&start=${from}` : ''}${hotelRef.current ? `&hotel=${hotelRef.current}` : ''}`
  const fetchRange = async (from: string | null, days: number): Promise<Cal> => {
    const res = await fetch(urlFor(from, days), { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.error ?? 'No se pudo cargar el calendario')
    return json
  }

  const load = useCallback(async (from: string | null) => {
    setLoading(true)
    try {
      const c = from ? await fetchRange(from, 21) : await swrFetch<Cal>(urlFor(null, 21))
      setCal(c)
      onMetaRef.current?.({ header: c.header, hotels: c.hotels ?? [] })
      setError(null)
      if (scroller.current) scroller.current.scrollLeft = 0
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar el calendario')
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    // Opening the tab shows the last calendar straight away while the fresh one loads.
    if (!start) {
      const c = swrGet<Cal>(urlFor(null, 21))
      if (c) { setCal(c); onMetaRef.current?.({ header: c.header, hotels: c.hotels ?? [] }) }
    }
    load(start)
  }, [load, start, hotelId])

  // Scrolling to the right keeps loading the next two weeks, so future stays are always reachable.
  async function loadMore() {
    if (!cal || loadingMore.current) return
    loadingMore.current = true
    setLoading(true)
    try {
      const next = await fetchRange(addDays(cal.days[cal.days.length - 1], 1), 14)
      setCal((prev) => {
        if (!prev) return next
        const key = (b: { reservationID: string; start: string }, room: string) => `${b.reservationID}|${room}|${b.start}`
        const seen = new Set(prev.bookings.map((b) => key(b, b.roomID)))
        const seenU = new Set(prev.unassigned.map((u) => key(u, u.roomTypeID)))
        const seenB = new Set(prev.blocks.map((b) => `${b.roomID}|${b.start}|${b.end}`))
        return {
          ...prev,
          days: [...prev.days, ...next.days.filter((d) => !prev.days.includes(d))],
          bookings: [...prev.bookings, ...next.bookings.filter((b) => !seen.has(key(b, b.roomID)))],
          unassigned: [...prev.unassigned, ...next.unassigned.filter((u) => !seenU.has(key(u, u.roomTypeID)))],
          blocks: [...prev.blocks, ...next.blocks.filter((b) => !seenB.has(`${b.roomID}|${b.start}|${b.end}`))],
        }
      })
    } catch {
      // Try again on the next scroll.
    }
    loadingMore.current = false
    setLoading(false)
  }

  function onScroll() {
    const el = scroller.current
    if (el && el.scrollLeft + el.clientWidth > el.scrollWidth - CELL * 5) loadMore()
  }

  function scrollDays(n: number) {
    scroller.current?.scrollBy({ left: n * CELL, behavior: 'smooth' })
  }

  async function openBooking(id: string) {
    setOpen(id)
    setDetail(null)
    setDetailError(null)
    try {
      const res = await fetch(`/api/cleaner/reservation?id=${encodeURIComponent(id)}${cal?.hotel ? `&hotel=${cal.hotel.id}` : ''}`, { cache: 'no-store' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'No se pudo cargar la reserva')
      setDetail(json.reservation)
    } catch (e) {
      setDetailError(e instanceof Error ? e.message : 'No se pudo cargar la reserva')
    }
  }

  const mine = useMemo(() => new Set(cal?.myRooms ?? []), [cal])
  const width = (cal?.days.length ?? 21) * CELL

  const bar = (b: { start: string; end: string }) => {
    if (!cal) return null
    // From the middle of the arrival day to the middle of the departure day, clipped to the visible window.
    const s = Math.max(-0.5, dayIndex(cal.days, b.start)) + 0.5
    const e = Math.min(cal.days.length + 0.5, dayIndex(cal.days, b.end) + 0.5)
    if (e <= 0 || s >= cal.days.length) return null
    const left = Math.max(0, s) * CELL
    const right = Math.min(cal.days.length, e) * CELL
    return { left: left + 1, width: Math.max(8, right - left - 2) }
  }

  return (
    <section className="mt-6">
      {multi && <h2 className="mb-1 text-[19px] font-bold text-white">{cal?.hotel?.name ?? 'Cargando…'}</h2>}
      <div>
        <div className="mt-3 flex items-center justify-between gap-2">
          <button onClick={() => cal && setStart(addDays(cal.start, -7))} className="rounded-xl border border-[#8fb4ff]/25 bg-[#16285c]/70 px-4 py-2 text-[15px] font-semibold">‹ 7 días</button>
          <button onClick={() => { setStart(null); if (!start) load(null) }} className="rounded-xl border border-[#8fb4ff]/25 bg-[#16285c]/70 px-4 py-2 text-[15px] font-semibold">Hoy</button>
          <button onClick={() => scrollDays(7)} className="rounded-xl border border-[#8fb4ff]/25 bg-[#16285c]/70 px-4 py-2 text-[15px] font-semibold">7 días ›</button>
        </div>
        {cal && (
          <p className="mt-2 text-center text-[13px] text-[#9fb3dc]">
            {fmt(cal.days[0], { day: 'numeric', month: 'short' })} – {fmt(cal.days[cal.days.length - 1], { day: 'numeric', month: 'short' })}
            {loading ? ' · cargando…' : ' · desliza a la derecha para ver más días'}
          </p>
        )}

        {error && <p className="mt-4 rounded-xl bg-red-500/15 px-4 py-2 text-[14px] text-red-200">{error}</p>}
        {!cal && !error && <p className="mt-6 text-center text-[#cfdcff]">Cargando…</p>}

        {cal && (
          <div ref={scroller} onScroll={onScroll} className="mt-3 overflow-x-auto rounded-2xl border border-[#8fb4ff]/20 bg-[#16285c]/40">
            <div style={{ width: ROOM_COL + width }}>
              {/* Days */}
              <div className="sticky top-0 z-10 flex border-b border-[#8fb4ff]/20 bg-[#13234d]">
                <div className="sticky left-0 z-20 shrink-0 bg-[#13234d]" style={{ width: ROOM_COL }} />
                {cal.days.map((d) => (
                  <div key={d} className={`shrink-0 py-1.5 text-center text-[11px] leading-tight ${d === cal.today ? 'bg-white/10 font-bold text-white' : 'text-[#9fb3dc]'}`} style={{ width: CELL }}>
                    <div className="uppercase">{fmt(d, { weekday: 'short' }).replace('.', '')}</div>
                    <div className="text-[13px]">{fmt(d, { day: 'numeric' })}</div>
                  </div>
                ))}
              </div>

              {cal.roomTypes.map((rt) => (
                <div key={rt.id}>
                  <div className="sticky left-0 bg-[#0f1c40] px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#8ea3cf]" style={{ width: ROOM_COL + width }}>
                    {rt.name}
                  </div>
                  {rt.rooms.map((room) => (
                    <div key={room.id} className="relative flex h-11 border-b border-[#8fb4ff]/10">
                      <div className={`sticky left-0 z-10 flex shrink-0 items-center overflow-hidden px-2 text-[14px] font-bold leading-tight break-words ${mine.has(room.id) ? 'bg-[#1c3a2e] text-[#7be8b4]' : 'bg-[#13234d] text-white'}`} style={{ width: ROOM_COL }}>
                        {room.name}
                      </div>
                      <div className="relative" style={{ width }}>
                        {cal.days.map((d, i) => (
                          <div key={d} className={`absolute top-0 h-full border-l border-[#8fb4ff]/[0.07] ${d === cal.today ? 'bg-white/[0.05]' : ''}`} style={{ left: i * CELL, width: CELL }} />
                        ))}
                        {cal.blocks.filter((b) => b.roomID === room.id).map((b, i) => {
                          const pos = bar({ start: b.start, end: addDays(b.end, 1) })
                          return pos ? (
                            <div key={`b${i}`} title={b.reason} className="absolute top-1.5 h-8 rounded-md border border-white/10 bg-[repeating-linear-gradient(45deg,rgba(255,255,255,.08)_0_6px,transparent_6px_12px)] px-1.5 text-[11px] leading-8 text-[#9fb3dc]" style={pos}>
                              <span className="block truncate">Bloqueada</span>
                            </div>
                          ) : null
                        })}
                        {cal.bookings.filter((b) => b.roomID === room.id).map((b) => {
                          const pos = bar(b)
                          return pos ? (
                            <button key={b.reservationID + b.start} onClick={() => openBooking(b.reservationID)} className={`absolute top-1.5 h-8 rounded-md border px-1.5 text-left text-[12px] font-semibold leading-8 text-white ${statusOf(b.status).cls}`} style={pos}>
                              <span className="block truncate">{b.guestName}</span>
                            </button>
                          ) : null
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}

        {cal && (
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-[#9fb3dc]">
            <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-emerald-500/80" />Dentro</span>
            <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-[#4a7fe0]/85" />Confirmada</span>
            <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-slate-500/70" />Ya salió</span>
            <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-[#1c3a2e] ring-1 ring-[#7be8b4]/50" />Tus habitaciones</span>
          </div>
        )}

        {cal && cal.unassigned.length > 0 && (
          <section className="mt-5">
            <h2 className="mb-2 text-[15px] font-semibold text-white">Sin habitación asignada</h2>
            <div className="divide-y divide-[#8fb4ff]/15 rounded-2xl border border-[#8fb4ff]/20 bg-[#16285c]/40">
              {cal.unassigned.map((u) => (
                <button key={u.reservationID + u.start} onClick={() => openBooking(u.reservationID)} className="flex w-full items-center justify-between px-4 py-2.5 text-left">
                  <span className="truncate text-[14px] text-white">{u.guestName}</span>
                  <span className="shrink-0 text-[12px] text-[#9fb3dc]">{fmt(u.start, { day: 'numeric', month: 'short' })} – {fmt(u.end, { day: 'numeric', month: 'short' })}</span>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>

      {open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center" onClick={() => setOpen(null)}>
          <div className="w-full max-w-sm rounded-2xl border border-[#8fb4ff]/25 bg-[#13234d] p-5 text-[#eaf0fb]" onClick={(e) => e.stopPropagation()}>
            {!detail && !detailError && <p className="py-6 text-center text-[#cfdcff]">Cargando…</p>}
            {detailError && <p className="text-[14px] text-red-200">{detailError}</p>}
            {detail && (
              <>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[20px] font-bold text-white">{detail.guestName}</p>
                    <p className="text-[13px] text-[#9fb3dc]">Reserva #{detail.reservationID}</p>
                  </div>
                  <span className={`shrink-0 rounded-full border px-2.5 py-1 text-[12px] font-semibold text-white ${statusOf(detail.status).cls}`}>{statusOf(detail.status).label}</span>
                </div>
                <dl className="mt-4 grid grid-cols-2 gap-x-3 gap-y-3 text-[14px]">
                  <div><dt className="text-[12px] text-[#9fb3dc]">Llegada</dt><dd>{fmt(detail.startDate, { weekday: 'short', day: 'numeric', month: 'short' })}</dd></div>
                  <div><dt className="text-[12px] text-[#9fb3dc]">Salida</dt><dd>{fmt(detail.endDate, { weekday: 'short', day: 'numeric', month: 'short' })}</dd></div>
                  <div><dt className="text-[12px] text-[#9fb3dc]">Noches</dt><dd>{detail.nights}</dd></div>
                  <div><dt className="text-[12px] text-[#9fb3dc]">Huéspedes</dt><dd>{detail.adults} adulto{detail.adults === 1 ? '' : 's'}{detail.children ? `, ${detail.children} niño${detail.children === 1 ? '' : 's'}` : ''}</dd></div>
                  <div className="col-span-2"><dt className="text-[12px] text-[#9fb3dc]">Habitación</dt><dd>{detail.rooms.map((r) => (r.name ? `${r.name} · ${r.type}` : `${r.type} (sin asignar)`)).join(', ') || '—'}</dd></div>
                  {detail.arrivalTime && <div><dt className="text-[12px] text-[#9fb3dc]">Hora de llegada</dt><dd>{detail.arrivalTime}</dd></div>}
                  {detail.country && <div><dt className="text-[12px] text-[#9fb3dc]">País</dt><dd>{detail.country}</dd></div>}
                  {detail.specialRequests && <div className="col-span-2"><dt className="text-[12px] text-[#9fb3dc]">Peticiones del huésped</dt><dd className="whitespace-pre-wrap">{detail.specialRequests}</dd></div>}
                </dl>
              </>
            )}
            <button onClick={() => setOpen(null)} className="mt-5 w-full rounded-xl bg-white/10 py-3 text-[15px] font-semibold">Cerrar</button>
          </div>
        </div>
      )}
    </section>
  )
}

/** Escalón: a simple list of the coming stays, day by day (who arrives, which room, how long). */
function UpcomingList({ onMeta }: { onMeta: (header?: string) => void }) {
  const url = '/api/cleaner/calendar?days=30'
  const [cal, setCal] = useState<Cal | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const cached = swrGet<Cal>(url); if (cached) setCal(cached)
    swrFetch<Cal>(url).then((c) => { setCal(c); onMeta(c.header); setError(null) }).catch((e) => setError(e instanceof Error ? e.message : 'No se pudo cargar'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const roomName = useMemo(() => {
    const m = new Map<string, string>()
    for (const t of cal?.roomTypes ?? []) for (const r of t.rooms) m.set(r.id, r.name)
    return m
  }, [cal])
  const typeName = useMemo(() => new Map((cal?.roomTypes ?? []).map((t) => [t.id, t.name])), [cal])
  if (error) return <p className="mt-4 rounded-xl bg-red-500/15 px-4 py-2 text-[14px] text-red-200">{error}</p>
  if (!cal) return <p className="mt-6 text-center text-[#cfdcff]">Cargando…</p>
  const nights = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000)
  const stays = [
    ...cal.bookings.map((b) => ({ id: b.reservationID + b.roomID, guest: b.guestName, room: `#${(roomName.get(b.roomID) ?? '?').replace(/^Room\s*/i, '')}`, start: b.start, end: b.end, status: b.status })),
    ...cal.unassigned.map((u) => ({ id: u.reservationID, guest: u.guestName, room: typeName.get(u.roomTypeID) ?? 'Sin habitación', start: u.start, end: u.end, status: u.status })),
  ].filter((x) => x.start >= cal.today && x.status !== 'checked_out').sort((a, b) => a.start.localeCompare(b.start) || a.room.localeCompare(b.room))
  const days = [...new Set(stays.map((x) => x.start))]
  return (
    <div className="mx-auto mt-5 max-w-md">
      {days.length === 0 && <p className="text-[14px] text-[#9fb3dc]">No hay llegadas en los próximos 30 días.</p>}
      {days.map((d) => (
        <section key={d} className="mb-4">
          <h2 className="mb-1.5 text-[15px] font-semibold capitalize text-white">
            {d === cal.today ? 'Hoy' : d === addDays(cal.today, 1) ? 'Mañana' : fmt(d, { weekday: 'long', day: 'numeric', month: 'short' })}
          </h2>
          <div className="divide-y divide-[#8fb4ff]/15 rounded-2xl border border-[#8fb4ff]/20 bg-[#16285c]/40">
            {stays.filter((x) => x.start === d).map((x) => (
              <div key={x.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-[15px] text-white">{x.guest}</p>
                  <p className="text-[13px] text-[#9fb3dc]">{nights(x.start, x.end)} noche{nights(x.start, x.end) === 1 ? '' : 's'} · sale {fmt(x.end, { weekday: 'short', day: 'numeric' })}</p>
                </div>
                <span className="shrink-0 text-[16px] font-bold text-[#ff6b6b]">{x.room}</span>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
