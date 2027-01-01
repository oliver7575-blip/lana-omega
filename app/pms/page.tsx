'use client'

import ResPopupFrame from '@/components/pms/ResPopupFrame'
import LiveRefresh from '@/components/LiveRefresh'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PmsTabs, SOURCE_BAR, SOURCES, addDays, api, btnGhost, fmtDate, hotelToday, nightsBetween, weekday } from '@/components/pms/shared'
import MoveDialog, { type MoveTarget } from '@/components/pms/MoveDialog'
import BlockDialog, { BLOCK_REASONS, type BlockDraft } from '@/components/pms/BlockDialog'

interface Booking {
  reservationId: string; reservationRoomId: string; code: string; status: string; source: string
  checkIn: string; checkOut: string; guestName: string; guests: number; roomTypeId: string; roomId: string | null
}
interface CalData {
  from: string; days: number; today: string
  roomTypes: { id: string; name: string }[]
  rooms: { id: string; name: string; room_type_id: string }[]
  bookings: Booking[]
  blocks: { id: string; roomId: string; roomTypeId: string; from: string; to: string; reason: string; note: string | null; by: string | null }[]
  rates: { room_type_id: string; night: string; price: number | null; min_stay: number; closed: boolean }[]
  summary: { arrivals: number; arrived: number; departures: number; departed: number; inHouse: number; occupied: number; totalRooms: number }
}

// The calendar keeps 9 weeks loaded and scrolls sideways (swipe / trackpad / scroll bar),
// like the Soirée and Lalo calendars. Near either edge it loads 3 more weeks that way.
const DAYS = 91
const SHIFT = 28
const VIEWS = [10, 20, 30] as const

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
  const [from, setFrom] = useState(addDays(today, -2 - SHIFT))
  const scroller = useRef<HTMLDivElement>(null)
  const anchor = useRef<string | null>(addDays(today, -2)) // day to show at the left edge after the next load
  const loading = useRef(false)
  const [viewDay, setViewDay] = useState(addDays(today, -2))
  const [data, setData] = useState<CalData | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Drag & drop: the booking being dragged and which of its nights was grabbed.
  // Own pointer-based dragging (works in Safari, Chrome and on iPad touch; the browser's
  // built-in drag & drop is unreliable on links and in Safari).
  const [drag, setDrag] = useState<{ b: Booking; offset: number } | null>(null)
  const [dropAt, setDropAt] = useState<string | null>(null)
  const [move, setMove] = useState<MoveTarget | null>(null)
  const pending = useRef<{ b: Booking; offset: number; x: number; y: number } | null>(null)
  const dragRef = useRef<{ b: Booking; offset: number } | null>(null)
  const dropRef = useRef<string | null>(null)
  const suppressClick = useRef(false)
  // New reservation by two clicks: the check-in date, then the check-out date (same room row).
  const [pick, setPick] = useState<{ rowKey: string; roomTypeId: string; roomId: string | null; checkIn: string } | null>(null)
  const [pickHover, setPickHover] = useState<string | null>(null)
  const [choice, setChoice] = useState<{ roomTypeId: string; roomId: string | null; checkIn: string; checkOut: string } | null>(null)
  const [choiceMode, setChoiceMode] = useState<'reservation' | 'block'>('reservation')
  const [choiceReason, setChoiceReason] = useState('maintenance')
  const [choiceBusy, setChoiceBusy] = useState(false)
  const [choiceErr, setChoiceErr] = useState<string | null>(null)
  useEffect(() => { if (choice) { setChoiceMode('reservation'); setChoiceReason('maintenance'); setChoiceErr(null) } }, [choice])
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { setPick(null); setPickHover(null) } }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [])
  function clickCell(e: React.MouseEvent, roomTypeId: string, roomId: string | null, d: string) {
    e.preventDefault()
    if (suppressClick.current || drag) return
    const rowKey = `${roomTypeId}|${roomId ?? ''}`
    if (pick && pick.rowKey === rowKey && d > pick.checkIn) {
      // Both dates chosen: ask what to do with them — a new reservation or a block.
      setChoice({ roomTypeId, roomId, checkIn: pick.checkIn, checkOut: d })
      setPick(null); setPickHover(null)
      return
    }
    // First click (or a click on another row / an earlier day): this is the check-in.
    setPick({ rowKey, roomTypeId, roomId, checkIn: d })
    setPickHover(null)
  }

  useEffect(() => {
    function onMove(e: PointerEvent) {
      const p = pending.current
      if (!p) return
      if (!dragRef.current) {
        if (Math.abs(e.clientX - p.x) + Math.abs(e.clientY - p.y) < 6) return // still a click
        dragRef.current = { b: p.b, offset: p.offset }
        setDrag(dragRef.current)
      }
      e.preventDefault()
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-cell]') as HTMLElement | null
      const key = el?.dataset.cell ?? null
      if (key !== dropRef.current) { dropRef.current = key; setDropAt(key) }
    }
    function onUp() {
      const d = dragRef.current
      const key = dropRef.current
      pending.current = null
      dragRef.current = null
      dropRef.current = null
      setDrag(null)
      setDropAt(null)
      if (!d) return
      suppressClick.current = true
      setTimeout(() => { suppressClick.current = false }, 0)
      if (!key) return
      const [roomTypeId, roomIdRaw, day] = key.split('|')
      const roomId = roomIdRaw || null
      const b = d.b
      // A checked-in guest can change room but not dates.
      const checkIn = b.status === 'checked_in' ? b.checkIn : addDays(day, -d.offset)
      if (checkIn === b.checkIn && roomTypeId === b.roomTypeId && roomId === (b.roomId ?? null)) return
      setMove({ booking: b, roomTypeId, roomId, checkIn })
    }
    window.addEventListener('pointermove', onMove, { passive: false })
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [])

  const load = useCallback(() => {
    setError(null)
    loading.current = true
    api<CalData>(`/api/pms/calendar?from=${from}&days=${DAYS}&today=${today}`)
      .then(setData).catch((e) => setError(e.message)).finally(() => { loading.current = false })
  }, [from, today])
  useEffect(load, [load])

  // A booking opens as a popup over the calendar; an action in it saves, closes it and refreshes the calendar.
  const [popupId, setPopupIdRaw] = useState<string | null>(null)
  // Phones open a reservation as its own full page instead of the popup.
  const setPopupId = (id: string | null) => {
    if (id && typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches) { window.location.href = `/pms/reservations/${id}`; return }
    setPopupIdRaw(id)
  }
  const [popNote, setPopNote] = useState<string | null>(null)
  useEffect(() => {
    function onMsg(e: MessageEvent) {
      if (e.origin !== window.location.origin || (e.data as { type?: string })?.type !== 'esc-res-done') return
      setPopupId(null); load()
      setPopNote(String((e.data as { note?: string }).note ?? 'Saved'))
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [load])
  useEffect(() => { if (!popNote) return; const t = setTimeout(() => setPopNote(null), 6000); return () => clearTimeout(t) }, [popNote])
  useEffect(() => {
    if (!popupId) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setPopupId(null); load() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [popupId, load])

  const winFrom = data?.from ?? from
  // 10 / 20 / 30-day view: the day columns are sized so that many days fill the screen (remembered on this device).
  const [span, setSpan] = useState<number>(() => { try { const v = Number(localStorage.getItem('esc-cal-span')); return VIEWS.includes(v as 10) ? v : 20 } catch { return 20 } })
  const [boxW, setBoxW] = useState(0)
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth))
    ro.observe(el); setBoxW(el.clientWidth)
    return () => ro.disconnect()
  }, [!!data]) // eslint-disable-line react-hooks/exhaustive-deps
  // The room column is just wide enough for the longest room-type name on one line (11 px caps ≈ 7.6 px a letter).
  const labelW = Math.min(340, Math.max(150, Math.ceil(Math.max(0, ...(data?.roomTypes ?? []).map((t) => t.name.length)) * 7.6) + 20))
  const dates = Array.from({ length: DAYS }, (_, i) => addDays(winFrom, i))
  const DAY_W = boxW ? Math.max(26, Math.floor((boxW - labelW) / span)) : 44
  // Changing the view (or the window size) keeps the first day on screen where it was.
  const keepDay = useRef<string | null>(null)
  keepDay.current = viewDay
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !data || anchor.current || !keepDay.current) return
    el.scrollLeft = Math.max(0, Math.round(nightsBetween(winFrom, keepDay.current))) * DAY_W
  }, [DAY_W]) // eslint-disable-line react-hooks/exhaustive-deps
  function chooseSpan(n: number) { setSpan(n); try { localStorage.setItem('esc-cal-span', String(n)) } catch {} }

  // After each load, put the anchor day at the left edge (keeps the view still when a week block is added).
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !data || !anchor.current) return
    const idx = Math.max(0, Math.round(nightsBetween(data.from, anchor.current)))
    el.scrollLeft = idx * DAY_W
    setViewDay(anchor.current)
    anchor.current = null
  }, [data])

  function onScroll() {
    const el = scroller.current
    if (!el || !data) return
    const idx = Math.min(DAYS - 1, Math.max(0, Math.floor(el.scrollLeft / DAY_W)))
    setViewDay(dates[idx])
    if (loading.current) return
    const visible = Math.ceil((el.clientWidth - labelW) / DAY_W)
    if (idx < 5) { anchor.current = dates[idx]; setFrom(addDays(winFrom, -SHIFT)) }
    else if (idx + visible > DAYS - 5) { anchor.current = dates[idx]; setFrom(addDays(winFrom, SHIFT)) }
  }
  function goTo(day: string) {
    const el = scroller.current
    const idx = Math.round(nightsBetween(winFrom, day))
    const visible = el ? Math.ceil((el.clientWidth - labelW) / DAY_W) : 21
    if (el && data && idx >= 5 && idx + visible <= DAYS - 5) el.scrollTo({ left: idx * DAY_W, behavior: 'smooth' })
    else { anchor.current = day; setFrom(addDays(day, -SHIFT)) }
  }
  const scrollWeeks = (n: number) => scroller.current?.scrollBy({ left: n * 7 * DAY_W, behavior: 'smooth' })
  const [blockDraft, setBlockDraft] = useState<BlockDraft | null>(null)
  // Live: new OTA bookings, changes and cancellations appear by themselves — but never while you are
  // dragging, picking dates or have a popup open (it catches up on the next change or within 20 s).
  const busyRef = useRef(false)
  busyRef.current = !!(drag || move || pick || choice || blockDraft)
  const quietReload = useCallback(() => {
    if (busyRef.current || loading.current || anchor.current) return
    api<CalData>(`/api/pms/calendar?from=${from}&days=${DAYS}&today=${today}`).then((d) => { if (!busyRef.current) setData(d) }).catch(() => {})
  }, [from, today])

  async function removeBlock(id: string, label: string) {
    if (!window.confirm(`Remove this block (${label})? The room is for sale again on those dates.`)) return
    try { await api(`/api/pms/blocks?id=${id}`, { method: 'DELETE' }); load() } catch (e) { setError((e as Error).message) }
  }

  function blockBar(k: CalData['blocks'][number]) {
    const start = k.from < winFrom ? 0 : dates.indexOf(k.from)
    const endIdx = k.to > dates[DAYS - 1] ? DAYS : dates.indexOf(k.to)
    if (start < 0 || endIdx <= start) return null
    const why = BLOCK_REASONS[k.reason] ?? k.reason
    const label = `${why}${k.note ? ` · ${k.note}` : ''} · ${fmtDate(k.from)}–${fmtDate(k.to)}`
    return (
      <button key={k.id} type="button" onClick={() => removeBlock(k.id, label)}
        title={`Blocked: ${label}${k.by ? ` · by ${k.by}` : ''}. Click to remove.`}
        style={{ gridColumn: `${start + 2} / ${endIdx + 2}`, gridRow: 1, backgroundImage: 'repeating-linear-gradient(135deg, rgba(255,255,255,.10) 0 6px, transparent 6px 12px)' }}
        className={`relative z-10 mx-[2px] my-[3px] truncate rounded bg-[#5b5b62] px-1.5 text-left text-[11px] leading-[20px] text-white/90 ${drag ? 'pointer-events-none' : ''}`}>
        ⛔ {why}{k.note ? ` · ${k.note}` : ''}
      </button>
    )
  }

  async function saveMinStay(typeId: string, night: string, value: string, old: number) {
    const min = value.trim() === '' ? 1 : Math.floor(Number(value))
    if (!(min >= 1) || min > 365) { setError('Minimum nights must be 1–365'); load(); return }
    if (min === old) return
    try {
      await api('/api/pms/rates', { method: 'POST', body: JSON.stringify({ room_type_ids: [typeId], from: night, to: night, min_stay: min }) })
      load()
    } catch (e) { setError((e as Error).message) }
  }
  async function savePrice(typeId: string, night: string, value: string, old: number | null) {
    const v = value.replace(/[^0-9.]/g, '')
    const price = v === '' ? null : Math.round(Number(v) * 100) / 100
    if (price !== null && !(price >= 0)) { setError('Enter a valid price'); load(); return }
    if (price === old) return
    if (price === null && !window.confirm('Remove the price for this night? The room type stops selling that night.')) { load(); return }
    try {
      await api('/api/pms/rates', { method: 'POST', body: JSON.stringify({ room_type_ids: [typeId], from: night, to: night, price }) })
      load()
    } catch (e) { setError((e as Error).message) }
  }
  const cols = `${labelW}px repeat(${DAYS}, ${DAY_W}px)`

  function bar(b: Booking, key: string) {
    const start = b.checkIn < winFrom ? 0 : dates.indexOf(b.checkIn)
    const endIdx = b.checkOut > dates[DAYS - 1] ? DAYS : dates.indexOf(b.checkOut)
    if (start < 0 || endIdx <= start) return null
    const movable = b.status === 'confirmed' || b.status === 'checked_in'
    return (
      <a key={key} href={`/pms/reservations/${b.reservationId}`}
        draggable={false}
        onDragStart={(e) => e.preventDefault()}
        onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); if (!suppressClick.current) setPopupId(b.reservationId) }}
        onPointerDown={(e) => {
          if (!movable || e.button !== 0) return
          const rect = e.currentTarget.getBoundingClientRect()
          const span = endIdx - start
          const grabbed = Math.min(span - 1, Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * span)))
          const hidden = b.checkIn < winFrom ? nightsBetween(b.checkIn, winFrom) : 0
          pending.current = { b, offset: grabbed + hidden, x: e.clientX, y: e.clientY }
        }}
        title={`${b.guestName} · ${b.code} · ${SOURCES[b.source] ?? b.source} · ${fmtDate(b.checkIn)}–${fmtDate(b.checkOut)}`}
        // Hotel-style half days: the bar starts mid check-in day and ends mid check-out day, so the other half of
        // the check-out day stays free to click for a new arrival (and a booking arriving that day sits beside it).
        style={{
          gridColumn: `${start + 2} / ${(endIdx < DAYS ? endIdx + 1 : endIdx) + 2}`, gridRow: 1,
          marginLeft: b.checkIn < winFrom ? 2 : Math.round(DAY_W / 2) + 1,
          marginRight: endIdx < DAYS ? Math.round(DAY_W / 2) + 1 : 2,
        }}
        data-source={b.source} data-status={b.status}
        className={`esc-bar relative z-10 my-[3px] truncate rounded px-1.5 text-[11px] leading-[20px] text-white ${movable ? 'cursor-grab touch-none select-none active:cursor-grabbing' : ''} ${drag ? 'pointer-events-none' : ''} ${drag?.b.reservationRoomId === b.reservationRoomId ? 'opacity-40' : ''} ${SOURCE_BAR[b.source] ?? 'bg-[#555]'} ${b.status === 'checked_out' ? 'opacity-50' : ''} ${b.status === 'checked_in' ? 'ring-1 ring-emerald-300' : ''} ${b.status === 'pending_payment' ? 'opacity-70 ring-1 ring-dashed ring-amber-300' : ''}`}>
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
      // Picking dates: the check-in cell, the nights up to the hovered check-out, and the check-out cell.
      const inPick = pick?.rowKey === rowKey
      const isIn = inPick && d === pick!.checkIn
      const end = inPick && pickHover && pickHover > pick!.checkIn ? pickHover : null
      const isNight = inPick && end != null && d > pick!.checkIn && d < end
      const isOut = inPick && end === d
      return (
        <a key={d} href={`/pms/reservations/new?check_in=${d}&check_out=${addDays(d, 1)}&room_type_id=${roomTypeId}${roomId ? `&room_id=${roomId}` : ''}`}
          style={{ gridColumn: i + 2, gridRow: 1 }}
          data-cell={`${rowKey}|${d}`}
          draggable={false}
          title={inPick && d > pick!.checkIn ? `Check-out ${fmtDate(d)} · ${nightsBetween(pick!.checkIn, d)} night${nightsBetween(pick!.checkIn, d) === 1 ? '' : 's'}` : pick ? 'Click the check-in date' : 'Click the check-in date, then the check-out date'}
          onMouseEnter={() => { if (inPick) setPickHover(d) }}
          onClick={(e) => clickCell(e, roomTypeId, roomId, d)}
          className={`h-[26px] border-l border-line/60 hover:bg-white/5 ${isIn ? 'rounded-l-md bg-emerald-500/50' : isNight ? 'bg-emerald-500/25' : isOut ? 'rounded-r-md bg-emerald-500/40 ring-1 ring-inset ring-emerald-300/70' : lit ? 'bg-clay/30' : d === today ? 'bg-clay/10' : ''} ${[0, 6].includes(new Date(d + 'T12:00:00Z').getUTCDay()) ? 'bg-white/[0.02]' : ''}`} />
      )
    })
  }

  return (
    <div className="w-full">
      <LiveRefresh tables={['pms_reservations', 'pms_reservation_rooms', 'pms_blocks', 'pms_rates', 'pms_plan_rates', 'room_cleaning']} onChange={quietReload} pollMs={60000} />
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <h1 className="esc-h1 text-[20px] font-semibold leading-tight tracking-tight text-white">Calendar</h1>
        <span className="flex gap-2">
        <button type="button" onClick={() => setBlockDraft({ from: today, to: addDays(today, 1), roomIds: [] })}
          className="esc-block inline-flex items-center gap-1.5 rounded-md border border-line px-3 py-1 text-[13px] text-white hover:bg-white/5"><span aria-hidden>🛠</span>Block dates</button>
        <a href="/pms/reservations/new" className="esc-primary rounded-md bg-clay px-3 py-1 text-[13px] font-medium text-white hover:opacity-90"><span className="esc-plus" aria-hidden>+</span> New reservation</a>
        </span>
      </div>
      <PmsTabs active="calendar" />
      {data && (
        <div className="esc-kpis mb-3 flex flex-wrap gap-2 text-[12px]">
          {[
            ['Arrivals today', `${data.summary.arrived}/${data.summary.arrivals}`, '/pms/reservations?view=arrivals'],
            ['Departures today', `${data.summary.departed}/${data.summary.departures}`, '/pms/reservations?view=departures'],
            ['In house', String(data.summary.inHouse), '/pms/reservations?view=in_house'],
            ['Occupied tonight', `${data.summary.occupied}/${data.summary.totalRooms}`, null],
          ].map(([label, value, href]) => {
            const inner = (<><span className="esc-kpi-l text-navy/55">{label}</span> <span className="esc-kpi-v ml-1 font-semibold text-white">{value}</span></>)
            return href
              ? <a key={label} href={href} className="esc-kpi rounded-md border border-line bg-surface/40 px-2.5 py-1 hover:bg-white/5">{inner}</a>
              : <span key={label} className="esc-kpi rounded-md border border-line bg-surface/40 px-2.5 py-1">{inner}</span>
          })}
        </div>
      )}

      <div className="mb-2 flex min-h-[34px] flex-nowrap items-center gap-2">
        <span className="esc-seg flex shrink-0 items-center gap-2 whitespace-nowrap" role="group" aria-label="Dates">
          <button className={btnGhost} onClick={() => scrollWeeks(-1)}>‹ Week</button>
          <button className={`${btnGhost} esc-seg-on`} onClick={() => goTo(addDays(today, -2))}>Today</button>
          <button className={btnGhost} onClick={() => scrollWeeks(1)}>Week ›</button>
        </span>
        <span className="esc-seg flex shrink-0 items-center gap-1 whitespace-nowrap" role="group" aria-label="Days shown">
          {VIEWS.map((n) => (
            <button key={n} aria-pressed={span === n} className={`${btnGhost} ${span === n ? 'esc-seg-on' : ''}`} onClick={() => chooseSpan(n)}>{n} days</button>
          ))}
        </span>
        <input type="date" value={viewDay} onChange={(e) => e.target.value && goTo(e.target.value)}
          className="shrink-0 rounded-md border border-line bg-paper px-2 py-0.5 text-[12px] text-white" />
        {pick && (
          <span className="esc-pick ml-auto flex h-[26px] min-w-0 max-w-[460px] flex-1 items-center gap-2 rounded-md border border-emerald-400/40 bg-emerald-500/10 px-2 text-[11px] leading-none text-white">
            <span className="truncate">Check-in <b>{fmtDate(pick.checkIn)}</b>{pickHover && pickHover > pick.checkIn ? <> → check-out <b>{fmtDate(pickHover)}</b> · {nightsBetween(pick.checkIn, pickHover)} night{nightsBetween(pick.checkIn, pickHover) === 1 ? '' : 's'}</> : ' · now click check-out'}</span>
            <button className="ml-auto shrink-0 rounded px-1 text-[11px] text-navy/70 hover:bg-white/10" onClick={() => { setPick(null); setPickHover(null) }}>Cancel (Esc)</button>
          </span>
        )}
        {/* Full sync sits above the channel legend, at its right end (over "Walk-in/phone"). */}
        <span className={`${pick ? '' : 'ml-auto'} flex shrink-0 flex-col items-end gap-1`}>
            <button className={`${btnGhost} whitespace-nowrap`} title="Send every price, restriction and availability (next 500 days) to Channex"
              onClick={async () => {
                if (!confirm('Send ALL prices, restrictions and availability for the next 500 days to Channex now?\n\nUse it when the channels look out of step. Normal changes are sent automatically.')) return
                try {
                  const r = await api<{ sent: string[] }>('/api/pms/rates', { method: 'POST', body: JSON.stringify({ action: 'full' }) })
                  alert(`Full sync sent.\n\n${r.sent.join('\n')}`)
                } catch (e) { alert((e as Error).message) }
              }}>⟳ Full sync</button>
          <span className={`flex gap-2 text-[11px] text-navy/55 ${pick ? 'invisible' : ''} whitespace-nowrap`}>
            {Object.entries({ direct: 'Direct', booking_com: 'Booking.com', airbnb: 'Airbnb', expedia: 'Expedia', walk_in: 'Walk-in/phone' }).map(([k, l]) => (
              <span key={k} className="flex items-center gap-1"><span data-source={k} className={`esc-leg inline-block h-2 w-3 rounded-sm ${SOURCE_BAR[k]}`} />{l}</span>
            ))}
          </span>
        </span>
      </div>

      {error && <p className="mb-2 rounded-md bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{error}</p>}
      {!data && !error && <p className="text-[13px] text-navy/55">Loading…</p>}

      {data && (
        <div ref={scroller} onScroll={onScroll} className={`esc-cal esc-cal-scroll overflow-x-auto overscroll-x-contain rounded-lg border border-line ${drag ? 'cursor-grabbing select-none' : ''}`}>
          <div className="w-max min-w-full">
            <div className="grid border-b border-line bg-surface/60" style={{ gridTemplateColumns: cols }}>
              <div className="px-2 py-1 text-[11px] text-navy/55">Room</div>
              {dates.map((d) => (
                <div key={d} className={`border-l border-line/60 py-0.5 text-center text-[10px] leading-tight ${d === today ? 'esc-today bg-clay/20 text-white' : 'text-navy/60'}`}>
                  <div>{weekday(d)}</div><div className="font-semibold">{fmtDate(d)}</div>
                </div>
              ))}
            </div>
            {data.roomTypes.map((t) => {
              const typeRooms = data.rooms.filter((r) => r.room_type_id === t.id)
              const unassigned = lanes(data.bookings.filter((b) => b.roomTypeId === t.id && !b.roomId && b.status !== 'checked_out'))
              return (
                <div key={t.id}>
                  <div className="grid bg-white/[0.03]" style={{ gridTemplateColumns: cols }}>
                    <div title={t.name} className="truncate whitespace-nowrap px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-navy/70">{t.name}
                    </div>
                    {dates.map((d) => {
                      const r = data.rates.find((x) => x.room_type_id === t.id && x.night === d)
                      const price = r?.price != null ? Number(r.price) : null
                      return (
                        <div key={d} className={`border-l border-line/60 text-center ${r?.closed ? 'bg-red-500/10' : price == null ? 'bg-red-500/[0.06]' : ''}`}
                          title={price != null ? `${t.name} · ${d}: $${price.toLocaleString('en-US')} before tax${r?.closed ? ' · closed' : ''}. Click to change.` : `${t.name} · ${d}: no price — not for sale. Click to set one.`}>
                          <input key={`${d}-${price}`} defaultValue={price ?? ''} inputMode="decimal" placeholder="—"
                            onBlur={(e) => savePrice(t.id, d, e.target.value, price)}
                            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                            className={`w-full bg-transparent text-center text-[10px] font-semibold placeholder:text-red-300/60 focus:bg-white focus:text-[#23241f] focus:outline-none ${r?.closed ? 'text-red-300/70 line-through' : 'esc-price text-emerald-200/90'}`} />
                        </div>
                      )
                    })}
                  </div>
                  <div className="grid border-b border-line bg-white/[0.03]" style={{ gridTemplateColumns: cols }}>
                    <div className="px-2 text-[10.5px] text-navy/40">min nights →</div>
                    {dates.map((d) => {
                      const r = data.rates.find((x) => x.room_type_id === t.id && x.night === d)
                      const min = r?.min_stay ?? 1
                      return (
                        <div key={d} className={`border-l border-line/60 text-center ${r?.closed ? 'bg-red-500/10' : ''}`}
                          title={`${t.name} · ${d}: ${r?.price != null ? `$${r.price} before tax` : 'no price'}${r?.closed ? ' · closed' : ''} · min ${min} nights`}>
                          <input key={`${d}-${min}`} defaultValue={min} inputMode="numeric"
                            onBlur={(e) => saveMinStay(t.id, d, e.target.value, min)}
                            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                            className={`w-full bg-transparent text-center text-[10px] focus:bg-white focus:text-[#23241f] focus:outline-none ${min > 1 ? 'font-semibold text-amber-200' : 'text-navy/35'}`} />
                        </div>
                      )
                    })}
                  </div>
                  {typeRooms.map((r) => (
                    <div key={r.id} className="grid border-b border-line/60" style={{ gridTemplateColumns: cols }}>
                      <div style={{ gridColumn: 1, gridRow: 1 }} className="truncate px-2 text-[12px] leading-[26px] text-white">{r.name}</div>
                      {cells(t.id, r.id)}
                      {data.bookings.filter((b) => b.roomId === r.id).map((b) => bar(b, b.reservationRoomId))}
                      {(data.blocks ?? []).filter((k) => k.roomId === r.id).map(blockBar)}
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
      <p className="mt-2 text-[11px] text-navy/45">Click a check-in day, then the check-out day, then Continue for a reservation (preselected) or pick Block room first. Grey striped bars are blocked dates — click one to remove it. Drag a booking to another room, room type or day to move it. The number in each room-type row is the minimum nights for arrivals that day (click to change). The coloured edge shows where the booking came from; dark violet with IN = checked in; amber outline = waiting for online payment (released after 40 min if unpaid); faded = checked out.</p>
      {choice && data && (() => {
        const n = nightsBetween(choice.checkIn, choice.checkOut)
        const room = data.rooms.find((r) => r.id === choice.roomId)
        const type = data.roomTypes.find((t) => t.id === choice.roomTypeId)
        const href = `/pms/reservations/new?check_in=${choice.checkIn}&check_out=${choice.checkOut}&room_type_id=${choice.roomTypeId}${choice.roomId ? `&room_id=${choice.roomId}` : ''}`
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setChoice(null)}>
            <div className="w-full max-w-sm rounded-xl border border-line bg-surface p-4 text-[13px]" onClick={(e) => e.stopPropagation()}>
              <h2 className="text-[16px] font-semibold text-white">{room ? room.name : `Type ${type?.name ?? ''}`}</h2>
              <p className="mt-0.5 text-navy/70">{fmtDate(choice.checkIn)} → {fmtDate(choice.checkOut)} · {n} night{n === 1 ? '' : 's'}</p>
              {/* Reservation is preselected: one click (Continue) books, two clicks (Block room, Continue) block. */}
              <div className="mt-4 grid grid-cols-2 gap-2" role="radiogroup" aria-label="What to do">
                {([
                  { k: 'reservation' as const, label: 'Reservation', icon: '📅', ok: true },
                  { k: 'block' as const, label: 'Block room', icon: '🛠', ok: !!choice.roomId },
                ]).map((o) => {
                  const on = choiceMode === o.k
                  return (
                    <button key={o.k} type="button" role="radio" aria-checked={on} disabled={!o.ok}
                      title={o.ok ? undefined : "To block, pick the dates in a room's own row"}
                      onClick={() => setChoiceMode(o.k)}
                      className={`esc-choice flex flex-col items-center gap-1 rounded-xl border px-3 py-3 text-[13px] font-semibold disabled:opacity-40 ${on ? 'esc-choice-on border-emerald-400 bg-emerald-500/15 text-white' : 'border-line text-navy/70 hover:bg-white/5'}`}>
                      <span aria-hidden className="text-[18px] leading-none">{o.icon}</span>{o.label}
                    </button>
                  )
                })}
              </div>
              {choiceMode === 'block' && (
                <label className="mt-3 flex items-center justify-between gap-2 text-[12px] text-navy/70">Reason
                  <select value={choiceReason} onChange={(e) => setChoiceReason(e.target.value)}
                    className="rounded-md border border-line bg-paper px-2 py-1 text-[12px] text-white">
                    {Object.entries(BLOCK_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
              )}
              {choiceErr && <p className="mt-2 text-[12px] text-red-300">{choiceErr}</p>}
              <div className="mt-3 grid gap-2">
                <button type="button" autoFocus disabled={choiceBusy}
                  className="esc-primary flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-3 py-2.5 font-semibold text-white hover:bg-emerald-500"
                  onClick={() => {
                    if (choiceMode === 'block' && choice.roomId) {
                      // Block straight away: the room and dates are already chosen.
                      setChoiceBusy(true); setChoiceErr(null)
                      api('/api/pms/blocks', { method: 'POST', body: JSON.stringify({ roomIds: [choice.roomId], from: choice.checkIn, to: choice.checkOut, reason: choiceReason, note: '' }) })
                        .then(() => { setChoice(null); load() })
                        .catch((e) => setChoiceErr((e as Error).message))
                        .finally(() => setChoiceBusy(false))
                    } else window.location.href = href
                  }}>
                  {choiceBusy ? 'Blocking…' : choiceMode === 'block' ? 'Block room' : 'Continue'}
                </button>
                <button type="button" className="mt-1 text-[12px] text-navy/60 hover:text-white" onClick={() => setChoice(null)}>Cancel</button>
              </div>
            </div>
          </div>
        )
      })()}
      {blockDraft && data && (
        <BlockDialog draft={blockDraft} roomTypes={data.roomTypes} rooms={data.rooms}
          onClose={() => setBlockDraft(null)} onDone={() => { setBlockDraft(null); load() }} />
      )}
      {move && data && (
        <MoveDialog target={move} roomTypes={data.roomTypes} rooms={data.rooms}
          onClose={() => setMove(null)} onDone={() => { setMove(null); load() }} />
      )}
      {popupId && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-3 md:p-6" onClick={() => { setPopupId(null); load() }}>
          <div className="relative flex h-[88vh] w-full max-w-[980px] flex-col overflow-hidden rounded-lg border border-line bg-paper shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-1.5 text-[12px]">
              <a href={`/pms/reservations/${popupId}`} className="text-navy/60 no-underline hover:text-navy">Open full page ↗</a>
              <button onClick={() => { setPopupId(null); load() }} className="rounded px-2 py-0.5 text-[16px] leading-none text-navy/70 hover:bg-white/10" aria-label="Close">×</button>
            </div>
            <ResPopupFrame key={popupId} id={popupId} />
          </div>
        </div>
      )}
      {popNote && (
        <div className="fixed bottom-5 left-1/2 z-[95] -translate-x-1/2 rounded-md border border-line bg-surface px-4 py-2 text-[13px] text-navy shadow-lg">✓ {popNote}</div>
      )}
    </div>
  )
}
