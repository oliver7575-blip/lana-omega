'use client'

import LiveRefresh from '@/components/LiveRefresh'
import { Suspense, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { PmsTabs, SOURCES, StatusPill, api, fmtDate, hotelToday, input, money, nightsBetween } from '@/components/pms/shared'

interface Row {
  id: string; code: string; status: string; source: string; channel_booking_id: string | null
  check_in: string; check_out: string; adults: number; children: number; guest_name: string
  guest_phone: string | null; total: number; ota_collects: boolean; estimated_arrival: string | null
  pms_reservation_rooms: { pms_room_types: { name: string } | null; pms_rooms: { name: string } | null }[]
  pms_rate_plans: { name: string } | null
}

const VIEWS: [string, string][] = [
  ['upcoming', 'Upcoming & in house'], ['arrivals', 'Arrivals today'], ['departures', 'Departures today'],
  ['in_house', 'In house'], ['past', 'Past'], ['cancelled', 'Cancelled'], ['all', 'All'],
]

function List() {
  const sp = useSearchParams()
  const today = useMemo(() => hotelToday(), [])
  const [view, setView] = useState(sp.get('view') || (sp.get('q') ? 'all' : 'upcoming'))
  const [q, setQ] = useState(sp.get('q') || '')
  const [rows, setRows] = useState<Row[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const t = setTimeout(() => {
      api<{ reservations: Row[] }>(`/api/pms/reservations?view=${view}&today=${today}&q=${encodeURIComponent(q)}`)
        .then((r) => { setRows(r.reservations); setError(null) }).catch((e) => setError(e.message))
    }, q ? 250 : 0)
    return () => clearTimeout(t)
  }, [view, q, today, tick])

  return (
    <div className="w-full">
      <LiveRefresh tables={['pms_reservations', 'pms_reservation_rooms', 'pms_folio_lines', 'pms_checkins']} onChange={() => setTick((n) => n + 1)} pollMs={60000} />
      <div className="mb-2 flex items-end justify-between">
        <h1 className="esc-h1 text-[20px] font-semibold leading-tight tracking-tight text-white">Reservations</h1>
        <a href="/pms/reservations/new" className="rounded-md bg-clay px-3 py-1 text-[13px] font-medium text-white hover:opacity-90">+ New reservation</a>
      </div>
      <PmsTabs active="reservations" />
      <div className="mb-3 flex flex-wrap items-center gap-1">
        {VIEWS.map(([k, l]) => (
          <button key={k} onClick={() => setView(k)}
            className={`rounded-md px-2.5 py-1 text-[12px] ${view === k ? 'bg-clay text-white' : 'text-navy/70 hover:bg-white/5'}`}>{l}</button>
        ))}
        <input className={`${input} mt-1 w-full md:ml-auto md:mt-0 md:w-64`} placeholder="Search name, code, phone, OTA number" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {error && <p className="mb-2 rounded-md bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{error}</p>}
      {!rows && !error && <p className="text-[13px] text-navy/55">Loading…</p>}
      {rows && rows.length === 0 && <p className="text-[13px] text-navy/55">No reservations.</p>}
      {rows && rows.length > 0 && (
        <>
        {/* Phones: one compact card per booking, no sideways scrolling. */}
        <div className="divide-y divide-line/60 rounded-lg border border-line md:hidden">
          {rows.map((r) => {
            const room = r.pms_reservation_rooms?.[0]
            return (
              <a key={r.id} href={`/pms/reservations/${r.id}`} className="block px-3 py-2 no-underline active:bg-white/5">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate text-[14px] text-white">{r.guest_name}<span className="text-navy/45"> · {r.adults + r.children}p</span></span>
                  <StatusPill status={r.status} />
                </div>
                <div className="mt-0.5 flex items-center justify-between gap-2 text-[12px] text-navy/70">
                  <span className="truncate">{fmtDate(r.check_in)} – {fmtDate(r.check_out)} ({nightsBetween(r.check_in, r.check_out)}n) · {room?.pms_rooms?.name ?? (room?.pms_room_types?.name ? `${room.pms_room_types.name} · unassigned` : '—')}</span>
                  <span className="shrink-0 text-white">{money(r.total)}</span>
                </div>
                <div className="truncate text-[11px] text-navy/45">{SOURCES[r.source] ?? r.source} · #{r.code}</div>
              </a>
            )
          })}
        </div>
        <div className="hidden overflow-x-auto rounded-lg border border-line md:block">
          <table className="w-full text-[12px]">
            <thead className="bg-surface/60 text-left text-navy/55">
              <tr>{['Guest', 'Code', 'Status', 'Dates', 'Room', 'Rate', 'Source', 'Total'].map((h) => <th key={h} className="px-2 py-1 font-normal">{h}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const room = r.pms_reservation_rooms?.[0]
                return (
                  <tr key={r.id} className="cursor-pointer border-t border-line/60 hover:bg-white/5" onClick={() => (window.location.href = `/pms/reservations/${r.id}`)}>
                    <td className="px-2 py-1 text-white">{r.guest_name}<span className="text-navy/45"> · {r.adults + r.children}p</span></td>
                    <td className="px-2 font-mono text-navy/70">{r.code}</td>
                    <td className="px-2"><StatusPill status={r.status} /></td>
                    <td className="px-2 text-navy/80">{fmtDate(r.check_in)} – {fmtDate(r.check_out)} <span className="text-navy/45">({nightsBetween(r.check_in, r.check_out)}n)</span></td>
                    <td className="px-2 text-navy/80">{room?.pms_rooms?.name ?? <span className="italic text-amber-200/80">{room?.pms_room_types?.name ? `Type ${room.pms_room_types.name} · unassigned` : '—'}</span>}</td>
                    <td className="px-2 text-navy/70">{r.pms_rate_plans?.name ?? '—'}</td>
                    <td className="px-2 text-navy/70">{SOURCES[r.source] ?? r.source}{r.channel_booking_id ? ` · ${r.channel_booking_id}` : ''}</td>
                    <td className="px-2 text-right text-white">{money(r.total)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  )
}

export default function Page() {
  return <Suspense fallback={null}><List /></Suspense>
}
