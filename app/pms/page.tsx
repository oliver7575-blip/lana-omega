'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { PmsTabs, SOURCE_BAR, SOURCES, addDays, api, btnGhost, fmtDate, hotelToday, nightsBetween, weekday } from '@/components/pms/shared'
import MoveDialog, { type MoveTarget } from '@/components/pms/MoveDialog'

interface Booking {
  reservationId: string; reservationRoomId: string; code: string; status: string; source: string
  checkIn: string; checkOut: string; guestName: string; guests: number; roomTypeId: string; roomId: string | null
}
interface CalData {
  from: string; days: number; today: string
  roomTypes: { id: string; name: string }[]
  rooms: { id: string; name: string; room_type_id: string }[]
  bookings: Booking[]
  rates: { room_type_id: string; night: string; price: number | null; min_stay: number; closed: boolean }[]
  summary: { arrivals: number; arrived: number; departures: number; departed: number; inHouse: number; occupied: number; totalRooms: number }
}

const DAYS = 21

/** Spread unassigned bookings of one type over as few lanes as possible. */
function lanes(list: Booking[]): Booking[][] {
  const out: Booking[][] = []
  for (const b of [...list].sort((x, y) => x.checkIn.localeCompare(y.checkIn))) {
    const lane = out.find((l) => l[l.length - 1].checkOut <= b.checkIn)
    if (lane) lane.push(b)
    else out.push([b])
  }
  return out
}

export default function PmsCalendarPage() {
  const today = useMemo(() => hotelToday(), [])
  const [from, setFrom] = useState(addDays(today, -2))
  const [data, setData] = useState<CalData | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Drag & drop: the booking being dragged and which of its nights was grabbed.
  const [drag, setDrag] = useState<{ b: Booking; offset: number } | null>(null)
  const [dropAt, setDropAt] = useState<string | null>(null)
  const [move, setMove] = useState<MoveTarget | null>(null)

  const load = useCallback(() => {
    setError(null)
    api<CalData>(`/api/pms/calendar?from=${from}&days=${DAYS}&today=${today}`).then(setData).catch((e) => setError(e.message))
  }, [from, today])
  useEffect(load, [load])

  const dates = Array.from({ length: DAYS }, (_, i) => addDays(from, i))

  async function saveMinStay(typeId: string, night: string, value: string, old: number) {
    const min = value.trim() === '' ? 1 : Math.floor(Number(value))
    if (!(min >= 1) || min > 365) { setError('Minimum nights must be 1–365'); load(); return }
    if (min === old) return
    try {
      await api('/api/pms/rates', { method: 'POST', body: JSON.stringify({ room_type_ids: [typeId], from: night, to: night, min_stay: min }) })
      load()
    } catch (e) { setError((e as Error).message) }
  }
  const cols = `150px repeat(${DAYS}, minmax(34px, 1fr))`

  function bar(b: Booking, key: string) {
    const start = b.checkIn < from ? 0 : dates.indexOf(b.checkIn)
    const endIdx = b.checkOut > dates[DAYS - 1] ? DAYS : dates.indexOf(b.checkOut)
    if (start < 0 || endIdx <= start) return null
    const movable = b.status === 'confirmed' || b.status === 'checked_in'
    return (
      <a key={key} href={`/pms/reservations/${b.reservationId}`}
        draggable={movable}
        onDragStart={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          const span = endIdx - start
          const grabbed = Math.min(span - 1, Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * span)))
          const hidden = b.checkIn < from ? nightsBetween(b.checkIn, from) : 0
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', b.reservationId)
          setDrag({ b, offset: grabbed + hidden })
        }}
        onDragEnd={() => { setDrag(null); setDropAt(null) }}
        title={`${b.guestName} · ${b.code} · ${SOURCES[b.source] ?? b.source} · ${fmtDate(b.checkIn)}–${fmtDate(b.checkOut)}`}
        style={{ gridColumn: `${start + 2} / ${endIdx + 2}`, gridRow: 1 }}
        className={`z-10 mx-[2px] my-[3px] truncate rounded px-1.5 text-[11px] leading-[20px] text-white ${movable ? 'cursor-grab active:cursor-grabbing' : ''} ${drag ? 'pointer-events-none' : ''} ${drag?.b.reservationRoomId === b.reservationRoomId ? 'opacity-40' : ''} ${SOURCE_BAR[b.source] ?? 'bg-[#555]'} ${b.status === 'checked_out' ? 'opacity-50' : ''} ${b.status === 'checked_in' ? 'ring-1 ring-emerald-300' : ''}`}>
        {b.guestName}
      </a>
    )
  }

  function cells(roomTypeId: string, roomId: string | null) {
    const rowKey = `${roomTypeId}|${roomId ?? ''}`
    return dates.map((d, i) => {
      // Highlight the nights the dragged booking would land on.
      const target = drag && dropAt?.startsWith(rowKey + '|') ? addDays(dropAt.split('|')[2], -drag.offset) : null
      const nights = drag ? nightsBetween(drag.b.checkIn, drag.b.checkOut) : 0
      const lit = target != null && d >= target && d < addDays(target, nights)
      return (
        <a key={d} href={`/pms/reservations/new?check_in=${d}&check_out=${addDays(d, 1)}&room_type_id=${roomTypeId}${roomId ? `&room_id=${roomId}` : ''}`}
          style={{ gridColumn: i + 2, gridRow: 1 }}
          onDragOver={(e) => { if (drag) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dropAt !== `${rowKey}|${d}`) setDropAt(`${rowKey}|${d}`) } }}
          onDrop={(e) => {
            e.preventDefault()
            if (!drag) return
            const b = drag.b
            // A checked-in guest can change room but not dates.
            const checkIn = b.status === 'checked_in' ? b.checkIn : addDays(d, -drag.offset)
            setDrag(null); setDropAt(null)
            if (checkIn === b.checkIn && roomTypeId === b.roomTypeId && (roomId ?? null) === (b.roomId ?? null)) return
            setMove({ booking: b, roomTypeId, roomId, checkIn })
          }}
          className={`h-[26px] border-l border-line/60 hover:bg-white/5 ${lit ? 'bg-clay/30' : d === today ? 'bg-clay/10' : ''} ${[0, 6].includes(new Date(d + 'T12:00:00Z').getUTCDay()) ? 'bg-white/[0.02]' : ''}`} />
      )
    })
  }

  return (
    <div className="w-full">
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <h1 className="text-[20px] font-semibold leading-tight tracking-tight text-white">PMS</h1>
        <a href="/pms/reservations/new" className="rounded-md bg-clay px-3 py-1 text-[13px] font-medium text-white hover:opacity-90">+ New reservation</a>
      </div>
      <PmsTabs active="calendar" />

      {data && (
        <div className="mb-3 flex flex-wrap gap-2 text-[12px]">
          {[
            ['Arrivals today', `${data.summary.arrived}/${data.summary.arrivals}`, '/pms/reservations?view=arrivals'],
            ['Departures today', `${data.summary.departed}/${data.summary.departures}`, '/pms/reservations?view=departures'],
            ['In house', String(data.summary.inHouse), '/pms/reservations?view=in_house'],
            ['Occupied tonight', `${data.summary.occupied}/${data.summary.totalRooms}`, null],
          ].map(([label, value, href]) => {
            const inner = (<><span className="text-navy/55">{label}</span> <span className="ml-1 font-semibold text-white">{value}</span></>)
            return href
              ? <a key={label} href={href} className="rounded-md border border-line bg-surface/40 px-2.5 py-1 hover:bg-white/5">{inner}</a>
              : <span key={label} className="rounded-md border border-line bg-surface/40 px-2.5 py-1">{inner}</span>
          })}
        </div>
      )}

      <div className="mb-2 flex items-center gap-2">
        <button className={btnGhost} onClick={() => setFrom(addDays(from, -7))}>‹ Week</button>
        <button className={btnGhost} onClick={() => setFrom(addDays(today, -2))}>Today</button>
        <button className={btnGhost} onClick={() => setFrom(addDays(from, 7))}>Week ›</button>
        <input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)}
          className="rounded-md border border-line bg-paper px-2 py-0.5 text-[12px] text-white" />
        <span className="ml-auto flex gap-2 text-[11px] text-navy/55">
          {Object.entries({ direct: 'Direct', booking_com: 'Booking.com', airbnb: 'Airbnb', expedia: 'Expedia', walk_in: 'Walk-in/phone' }).map(([k, l]) => (
            <span key={k} className="flex items-center gap-1"><span className={`inline-block h-2 w-3 rounded-sm ${SOURCE_BAR[k]}`} />{l}</span>
          ))}
        </span>
      </div>

      {error && <p className="mb-2 rounded-md bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{error}</p>}
      {!data && !error && <p className="text-[13px] text-navy/55">Loading…</p>}

      {data && (
        <div className="overflow-x-auto rounded-lg border border-line">
          <div className="min-w-[900px]">
            <div className="grid border-b border-line bg-surface/60" style={{ gridTemplateColumns: cols }}>
              <div className="px-2 py-1 text-[11px] text-navy/55">Room</div>
              {dates.map((d) => (
                <div key={d} className={`border-l border-line/60 py-0.5 text-center text-[10px] leading-tight ${d === today ? 'bg-clay/20 text-white' : 'text-navy/60'}`}>
                  <div>{weekday(d)}</div><div className="font-semibold">{fmtDate(d)}</div>
                </div>
              ))}
            </div>
            {data.roomTypes.map((t) => {
              const typeRooms = data.rooms.filter((r) => r.room_type_id === t.id)
              const unassigned = lanes(data.bookings.filter((b) => b.roomTypeId === t.id && !b.roomId && b.status !== 'checked_out'))
              return (
                <div key={t.id}>
                  <div className="grid border-b border-line bg-white/[0.03]" style={{ gridTemplateColumns: cols }}>
                    <div className="px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-navy/70">Type {t.name}
                      <span className="ml-1 font-normal normal-case tracking-normal text-navy/40">min nights →</span>
                    </div>
                    {dates.map((d) => {
                      const r = data.rates.find((x) => x.room_type_id === t.id && x.night === d)
                      const min = r?.min_stay ?? 1
                      return (
                        <div key={d} className={`border-l border-line/60 text-center ${r?.closed ? 'bg-red-500/10' : ''}`}
                          title={`Type ${t.name} · ${d}: ${r?.price != null ? `$${r.price} before tax` : 'no price'}${r?.closed ? ' · closed' : ''} · min ${min} nights`}>
                          <input key={`${d}-${min}`} defaultValue={min} inputMode="numeric"
                            onBlur={(e) => saveMinStay(t.id, d, e.target.value, min)}
                            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                            className={`w-full bg-transparent text-center text-[10px] focus:bg-paper focus:text-white focus:outline-none ${min > 1 ? 'font-semibold text-amber-200' : 'text-navy/35'}`} />
                        </div>
                      )
                    })}
                  </div>
                  {typeRooms.map((r) => (
                    <div key={r.id} className="grid border-b border-line/60" style={{ gridTemplateColumns: cols }}>
                      <div style={{ gridColumn: 1, gridRow: 1 }} className="truncate px-2 text-[12px] leading-[26px] text-white">{r.name}</div>
                      {cells(t.id, r.id)}
                      {data.bookings.filter((b) => b.roomId === r.id).map((b) => bar(b, b.reservationRoomId))}
                    </div>
                  ))}
                  {unassigned.map((lane, i) => (
                    <div key={i} className="grid border-b border-line/60 bg-amber-500/[0.04]" style={{ gridTemplateColumns: cols }}>
                      <div style={{ gridColumn: 1, gridRow: 1 }} className="truncate px-2 text-[11px] italic leading-[26px] text-amber-200/80">Unassigned {t.name}</div>
                      {cells(t.id, null)}
                      {lane.map((b) => bar(b, b.reservationRoomId))}
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        </div>
      )}
      <p className="mt-2 text-[11px] text-navy/45">Click an empty day to start a booking there. Drag a booking to another room, room type or day to move it. The number in each room-type row is the minimum nights for arrivals that day (click to change). Green outline = checked in; faded = checked out.</p>
      {move && data && (
        <MoveDialog target={move} roomTypes={data.roomTypes} rooms={data.rooms}
          onClose={() => setMove(null)} onDone={() => { setMove(null); load() }} />
      )}
    </div>
  )
}
