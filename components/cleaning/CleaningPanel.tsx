'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import PropertyClock from '@/components/PropertyClock'
import LiveRefresh from '@/components/LiveRefresh'
import { fmtLocalDateTime } from '@/components/maintenance/shared'
import PanelSwitch from './PanelSwitch'
import CleaningStaffModal from './CleaningStaffModal'
import ChecklistModal from './ChecklistModal'
import WorkReport from './WorkReport'

type Occupancy = 'vacant' | 'occupied' | 'departing' | 'checked_out' | 'arriving' | 'arrived' | 'turnover'
type Need = 'checkout' | 'full' | 'half' | 'none'
interface Stay { reservationID: string; guestName: string; status: string; start: string; end: string }
interface Request {
  id: string
  kind: 'request' | 'escalation'
  room: string | null
  summary: string
  createdAt: string
  conversationId: string | null
  code?: string
  status?: string
  assignedName?: string | null
  assignedKind?: string | null
  dueAt?: string | null
  lastLog?: string | null
}
interface Room {
  id: string
  name: string
  typeName: string
  occupancy: Occupancy
  departure: Stay | null
  arrival: Stay | null
  stay: Stay | null
  need: Need
  doneToday: boolean
  declinedToday: boolean
  clean: boolean
  statusAt: string | null
  statusBy: string | null
  serviceToday: boolean
  stayDay: number | null
  scheduled: 'full' | 'half' | null
  skippedToday: boolean
  readyForArrival: boolean
  readyGuest: 'arrival' | 'stay' | null
  notified: boolean
  requests: Request[]
  cleaners: string[]
}
interface Board {
  workToday: { name: string; room_check: number; half: number; full: number; request: number }[]
  openTasks: { id: string; room_id: string; room_name: string | null; kind: 'room_check' | 'half' | 'full'; staff_name: string | null; created_at: string }[]
  today: string; rooms: Room[]; otherRequests: Request[]; staff: { id: string; name: string; clockedIn: boolean; clockedInAt: string | null }[]; events: { id: string; room_name: string; event_type: string; detail: string; created_at: string }[]; timezone: string }

const OCC: Record<Occupancy, { label: string; icon: string; cls: string }> = {
  vacant: { label: 'Vacant', icon: '○', cls: 'border-white/15 bg-white/[0.04] text-[#9fb3dc]' },
  occupied: { label: 'Occupied', icon: '●', cls: 'border-[#5b95f5]/40 bg-[#5b95f5]/15 text-[#a9c6ff]' },
  departing: { label: 'Leaving today', icon: '↗', cls: 'border-orange-400/40 bg-orange-500/15 text-orange-200' },
  checked_out: { label: 'Checked out', icon: '✓↗', cls: 'border-orange-400/30 bg-orange-500/10 text-orange-200/90' },
  arriving: { label: 'Arriving today', icon: '↘', cls: 'border-violet-400/40 bg-violet-500/15 text-violet-200' },
  arrived: { label: 'Checked in', icon: '✓↘', cls: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200' },
  turnover: { label: 'Out & in today', icon: '⇄', cls: 'border-fuchsia-400/40 bg-fuchsia-500/15 text-fuchsia-200' },
}

const FILTERS = [
  { key: 'all', label: 'All rooms' },
  { key: 'todo', label: 'To clean' },
  { key: 'arrivals', label: 'Arrivals' },
  { key: 'occupied', label: 'Occupied' },
  { key: 'requests', label: 'Requests' },
] as const

async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' })
  const text = await res.text()
  let json: unknown = {}
  try { json = text ? JSON.parse(text) : {} } catch { json = { error: text.slice(0, 200) } }
  if (!res.ok) throw new Error((json as { error?: string }).error ?? `Request failed (${res.status})`)
  return json as T
}

const KIND_LABEL = { room_check: 'Room check', half: 'Half clean', full: 'Full clean' } as const

function NeedBadge({ r }: { r: Room }) {
  if (r.declinedToday) return <span className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/[0.05] px-2 py-0.5 text-[12px] text-[#cfdcff]">🚫 Guest declined cleaning</span>
  if (r.need === 'none') {
    return <span className="text-[12px] text-[#9fb3dc]/70">{r.skippedToday ? '⏭ Skipped today' : '— No cleaning'}</span>
  }
  const label = r.need === 'half' ? 'Half clean' : r.need === 'full' ? 'Full clean · sheets & towels' : r.departure ? 'Full clean · check-out' : 'Full clean'
  const icon = r.need === 'half' ? '🧽' : '🛏'
  const cls = r.doneToday
    ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
    : r.need === 'half'
      ? 'border-sky-400/40 bg-sky-500/15 text-sky-200'
      : r.need === 'full'
        ? 'border-teal-400/40 bg-teal-500/15 text-teal-200'
        : 'border-amber-400/40 bg-amber-500/15 text-amber-200'
  return <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[12px] font-medium ${cls}`}>{r.doneToday ? '✓' : icon} {label}{r.doneToday ? ' · done' : ''}</span>
}

function StatusBadge({ r }: { r: Room }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[12px] font-semibold ${r.clean ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200' : 'border-red-400/40 bg-red-500/15 text-red-200'}`}>
        <span className={`h-2 w-2 rounded-full ${r.clean ? 'bg-emerald-400' : 'bg-red-400'}`} />
        {r.clean ? 'Clean' : 'Dirty'}
      </span>
      {r.readyGuest && (
        <span className="inline-flex items-center gap-1 rounded-md border border-violet-400/40 bg-violet-500/15 px-2 py-0.5 text-[12px] font-semibold text-violet-200">
          {r.readyGuest === 'arrival' ? '🔑 Ready for check-in' : '✨ Ready'}{r.notified ? ' · guest told ✓' : ''}
        </span>
      )}
    </span>
  )
}

function requestState(q: Request): string {
  if (q.status === 'accepted') return `✓ Accepted by ${q.assignedName} — on the way`
  if (q.status === 'notified') return q.assignedKind === 'maintenance' ? '⏳ No cleaner took it — sent to maintenance too, waiting for someone to accept' : '⏳ Sent to all cleaners on shift — first to accept gets it'
  if (q.status === 'held') return `🌙 Nobody available — goes to the team ${q.dueAt ? fmtLocalDateTime(q.dueAt) : 'in the morning'}; guest was told`
  return q.lastLog ?? 'Finding someone…'
}

function guestLine(r: Room) {
  const parts: string[] = []
  if (r.departure) parts.push(`↗ ${r.departure.guestName}`)
  if (r.arrival) parts.push(`↘ ${r.arrival.guestName}`)
  if (r.stay) parts.push(`● ${r.stay.guestName} · day ${r.stayDay ?? '?'} · until ${r.stay.end.slice(5).replace('-', '/')}`)
  return parts.join('   ')
}

export default function CleaningPanel({ onSwitch }: { onSwitch: (v: 'maintenance' | 'cleaning') => void }) {
  const [board, setBoard] = useState<Board | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['key']>('all')
  const [showStaff, setShowStaff] = useState(false)
  const [showChecklists, setShowChecklists] = useState(false)

  const load = useCallback(async () => {
    try {
      setBoard(await api<Board>('/api/cleaning'))
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load rooms')
    }
  }, [])
  useEffect(() => { load() }, [load])

  async function act(r: Room, action: string) {
    setBusy(r.id + action)
    try {
      const res = await api<{ guestNotice?: { sent: boolean; skipped?: string; error?: string; guestName?: string; channels?: string[] } }>(`/api/cleaning/rooms/${r.id}`, 'POST', { action })
      const n = res.guestNotice
      if (action === 'clean') {
        setFlash(r.arrival || r.stay ? `${r.name} marked clean — click "Tell guest it’s ready" when you want ${(r.arrival ?? r.stay)!.guestName} to know.` : `${r.name} marked clean.`)
      }
      if (action === 'notify') {
        setFlash(
          n
            ? n.sent
              ? `${r.name} is ready — Lana told ${n.guestName} (${(n.channels ?? []).join(' + ')}).${n.skipped ? ` Not sent: ${n.skipped}` : ''}`
              : `Guest not messaged: ${n.error ?? n.skipped}`
            : 'There is no guest to tell for this room today.'
        )
      }
    } catch (e) {
      setFlash(e instanceof Error ? e.message : 'Something went wrong')
    }
    setBusy(null)
    load()
  }

  async function closeReq(q: Request) {
    try { await api('/api/cleaning/requests', 'POST', { id: q.id, kind: q.kind }); if (q.kind === 'request') setFlash(`Request #${q.code} done — Lana told the guest.`) } catch (e) { setFlash(e instanceof Error ? e.message : 'Could not close the request') }
    load()
  }

  const rooms = board?.rooms ?? []
  const visible = useMemo(() => rooms.filter((r) => {
    if (filter === 'todo') return (r.need !== 'none' && !r.doneToday) || !r.clean
    if (filter === 'arrivals') return Boolean(r.arrival)
    if (filter === 'occupied') return ['occupied', 'departing', 'arrived'].includes(r.occupancy)
    if (filter === 'requests') return r.requests.length > 0
    return true
  }), [rooms, filter])

  const toClean = rooms.filter((r) => (r.need !== 'none' && !r.doneToday) || !r.clean).length
  const arrivals = rooms.filter((r) => r.arrival)
  const readyArrivals = arrivals.filter((r) => r.readyForArrival || r.occupancy === 'arrived').length
  const openRequests = rooms.reduce((s, r) => s + r.requests.length, 0) + (board?.otherRequests.length ?? 0)

  const card = (label: string, value: string | number, sub: string, color: string) => (
    <div className="rounded-xl border border-[#8fb4ff]/25 bg-[#16285c]/50 px-4 py-3">
      <p className="text-[10px] font-semibold uppercase tracking-[.12em] text-[#9fb3dc]">{label}</p>
      <p className="mt-1 text-[24px] font-semibold leading-none" style={{ color }}>{value}</p>
      <p className="mt-0.5 text-[11.5px] text-[#9fb3dc]">{sub}</p>
    </div>
  )

  const actions = (r: Room) => (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12.5px]">
      {!r.clean || (r.need !== 'none' && !r.doneToday) ? (
        <button
          disabled={busy !== null}
          onClick={() => act(r, 'clean')}
          className="rounded-full bg-gradient-to-b from-[#27ad86] to-[#1a8f6c] px-3 py-1 font-semibold text-white shadow disabled:opacity-50"
        >
          {busy === r.id + 'clean' ? 'Saving…' : '✓ Clean & ready'}
        </button>
      ) : (
        <button disabled={busy !== null} onClick={() => act(r, 'dirty')} className="text-red-300/90 hover:text-red-200">Mark dirty</button>
      )}
      {(!r.clean || (r.need !== 'none' && !r.doneToday)) && (
        <button disabled={busy !== null} onClick={() => act(r, 'declined')} className="text-[#cfdcff]/80 hover:text-white" title="Room counts as ready, no cleaning is recorded">
          Guest declined
        </button>
      )}
      {r.stay && !r.departure && (
        <button disabled={busy !== null} onClick={() => act(r, r.serviceToday ? 'service_off' : 'service_on')} className="text-sky-300 hover:text-sky-200">
          {r.serviceToday ? 'Skip today' : r.skippedToday ? 'Undo skip' : '+ Half clean today'}
        </button>
      )}
      {r.readyGuest && (
        <button
          disabled={busy !== null}
          onClick={() => act(r, 'notify')}
          className={r.notified ? 'text-violet-300/80 hover:text-violet-200' : 'rounded-full border border-violet-400/50 bg-violet-500/20 px-3 py-1 font-semibold text-violet-100 hover:bg-violet-500/30 disabled:opacity-50'}
        >
          {busy === r.id + 'notify' ? 'Sending…' : r.notified ? 'Tell guest again' : 'Tell guest it\u2019s ready'}
        </button>
      )}
    </div>
  )

  const requestChips = (r: Room) =>
    r.requests.map((q) => (
      <div key={q.id} className="mt-1.5 flex items-start gap-2 rounded-lg border border-amber-400/25 bg-amber-500/[0.08] px-2.5 py-1.5 text-[12px] text-amber-100">
        <span>🧻</span>
        <span className="min-w-0 flex-1">
          {q.code && <span className="mr-1.5 rounded bg-amber-400/20 px-1 font-mono text-[10.5px]">#{q.code}</span>}
          {q.summary} <span className="text-amber-200/60">· {fmtLocalDateTime(q.createdAt)}</span>
          {q.kind === 'request' && <span className="mt-0.5 block text-[11px] text-amber-200/80">{requestState(q)}</span>}
        </span>
        <button onClick={() => closeReq(q)} className="shrink-0 font-semibold text-emerald-300 hover:text-emerald-200">Done</button>
      </div>
    ))

  const cols = 'grid grid-cols-[minmax(0,0.9fr)_minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1.4fr)] items-start gap-3'

  return (
    <>
      <LiveRefresh tables={['room_cleaning', 'escalations', 'cleaning_requests', 'cleaning_staff', 'cleaning_tasks']} onChange={load} pollMs={60000} />
      <div className="mb-4 flex min-h-[56px] flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <PanelSwitch view="cleaning" onChange={onSwitch} />
            <span className="rounded-full border border-violet-400/25 bg-violet-400/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[.18em] text-violet-200">Beta</span>
            <PropertyClock tz={board?.timezone} />
          </div>
          <p className="mt-1.5 text-[11.5px] leading-4 text-[#9fb3dc]">Today&apos;s rooms. Mark a room clean, then choose whether to tell the guest it&apos;s ready.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
        <button onClick={() => setShowChecklists(true)} className="h-8 rounded-full border border-[#8fb4ff]/25 bg-white/[0.06] px-3.5 text-[12.5px] font-semibold text-[#eaf0fb] hover:bg-white/[0.12]">
          Checklists
        </button>
        <button onClick={() => setShowStaff(true)} className="h-8 rounded-full border border-[#8fb4ff]/25 bg-white/[0.06] px-3.5 text-[12.5px] font-semibold text-[#eaf0fb] hover:bg-white/[0.12]">
          Cleaning staff
        </button>
        </div>
      </div>

      {flash && (
        <div className="mb-3 flex items-center justify-between rounded-xl border border-[#8fb4ff]/25 bg-[#16285c]/60 px-4 py-2 text-[13px] text-[#eaf0fb]">
          <span>{flash}</span>
          <button onClick={() => setFlash(null)} className="text-[#9fb3dc] hover:text-white">×</button>
        </div>
      )}
      {error && <div className="mb-3 rounded-xl border border-red-400/30 bg-red-500/10 px-4 py-2 text-[13px] text-red-200">{error}</div>}

      {board && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="text-[#9fb3dc]">On shift:</span>
          {board.staff.length === 0 && <span className="text-[#9fb3dc]/70">No cleaning staff yet — add them under Cleaning staff.</span>}
          {board.staff.map((m) => (
            <span key={m.id} className={`rounded-full border px-2 py-0.5 ${m.clockedIn ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200' : 'border-white/10 bg-white/[0.04] text-[#9fb3dc]/70'}`}>
              {m.clockedIn ? '🟢' : '⚪'} {m.name}
            </span>
          ))}
          {board.staff.length > 0 && !board.staff.some((m) => m.clockedIn) && <span className="text-amber-200/90">Nobody clocked in — guest requests go to maintenance, or wait.</span>}
        </div>
      )}
      <p className="mb-3 text-[11.5px] text-[#9fb3dc]">
        Occupied rooms turn dirty every 2nd day: 🧽 half clean on the 2nd day, 🛏 full clean (new sheets &amp; towels) on the 4th, counted from arrival. Check-out day is always a 🛏 full clean.
      </p>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {card('To clean', toClean, 'Rooms still waiting', '#f0b548')}
        {card('Clean', rooms.filter((r) => r.clean).length, `of ${rooms.length} rooms`, '#3ccf8a')}
        {card('Arrivals ready', `${readyArrivals}/${arrivals.length}`, 'Guests arriving today', '#b9a4ff')}
        {card('Guest requests', openRequests, 'Towels, paper, supplies…', '#5b95f5')}
      </div>

      <section className="mb-4 rounded-2xl border border-[#8fb4ff]/25 bg-[#16285c]/60">
        <div className="flex flex-wrap items-center gap-2 px-4 pt-4">
          {FILTERS.map((f) => (
            <button key={f.key} onClick={() => setFilter(f.key)} className={`rounded-full border px-3 py-1 text-[12.5px] ${filter === f.key ? 'border-[#3ccf8a]/60 bg-[#3ccf8a]/20 font-semibold text-[#7be8b4]' : 'border-[#8fb4ff]/25 bg-white/[0.06] text-[#cfdcff] hover:border-[#8fb4ff]/50'}`}>
              {f.label}
            </button>
          ))}
          <span className="ml-auto text-[11.5px] text-[#9fb3dc]">{visible.length} shown</span>
        </div>

        {/* Phones: one card per room (cleaning staff) */}
        <div className="mt-3 divide-y divide-[#8fb4ff]/15 border-t border-[#8fb4ff]/25 md:hidden">
          {!board && !error && <p className="px-4 py-8 text-center text-sm text-[#9fb3dc]">Loading rooms…</p>}
          {visible.map((r) => (
            <div key={r.id} className={`px-4 py-3 ${!r.clean ? 'border-l-2 border-l-red-400/70' : ''}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-[15px] font-semibold text-white">{r.name}</p>
                  <p className="text-[11px] text-[#9fb3dc]">{r.typeName}{r.cleaners.length ? ` · 🧑 ${r.cleaners.join(', ')}` : ''}</p>
                </div>
                <StatusBadge r={r} />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[12px] ${OCC[r.occupancy].cls}`}>{OCC[r.occupancy].icon} {OCC[r.occupancy].label}</span>
                <NeedBadge r={r} />
              </div>
              {guestLine(r) && <p className="mt-1.5 text-[12px] text-[#cfdcff]">{guestLine(r)}</p>}
              {requestChips(r)}
              <div className="mt-2">{actions(r)}</div>
            </div>
          ))}
        </div>

        {/* Tablets and computers */}
        <div className="mt-3 hidden overflow-x-auto border-t border-[#8fb4ff]/25 md:block">
          <div className="min-w-[900px]">
            <div className={`${cols} border-b border-[#8fb4ff]/25 px-4 py-2 text-[10.5px] font-semibold uppercase tracking-[.13em] text-[#9fb3dc]`}>
              <span>Room</span><span>Occupancy</span><span>Guests</span><span>Cleaning today</span><span>Status</span><span>Action</span>
            </div>
            {!board && !error && <p className="px-4 py-8 text-center text-sm text-[#9fb3dc]">Loading rooms…</p>}
            {board && visible.length === 0 && <p className="px-4 py-8 text-center text-sm text-[#9fb3dc]">No rooms here.</p>}
            {visible.map((r) => (
              <div key={r.id} className={`border-b border-[#8fb4ff]/15 px-4 py-2.5 last:border-b-0 ${!r.clean ? 'border-l-2 border-l-red-400/70 bg-red-500/[0.04]' : 'hover:bg-white/[0.02]'}`}>
                <div className={cols}>
                  <div>
                    <p className="text-[14px] font-semibold text-white">{r.name}</p>
                    <p className="truncate text-[11px] text-[#9fb3dc]">{r.typeName}</p>
                    <p className="truncate text-[11px] text-[#7be8b4]/80">{r.cleaners.length ? `🧑 ${r.cleaners.join(', ')}` : <span className="text-[#9fb3dc]/50">No cleaner assigned</span>}</p>
                  </div>
                  <span className={`inline-flex w-fit items-center gap-1 rounded-md border px-2 py-0.5 text-[12px] ${OCC[r.occupancy].cls}`}>{OCC[r.occupancy].icon} {OCC[r.occupancy].label}</span>
                  <span className="text-[12.5px] leading-5 text-[#cfdcff]">{guestLine(r) || <span className="text-[#9fb3dc]/60">—</span>}</span>
                  <NeedBadge r={r} />
                  <div>
                    <StatusBadge r={r} />
                    {r.statusAt && <p className="mt-0.5 text-[10.5px] text-[#9fb3dc]/70">{fmtLocalDateTime(r.statusAt)}</p>}
                  </div>
                  {actions(r)}
                </div>
                {r.requests.length > 0 && <div className="mt-1 pl-[12%]">{requestChips(r)}</div>}
                {(board?.openTasks ?? []).filter((t) => t.room_id === r.id).map((t) => (
                  <div key={t.id} className="ml-[12%] mt-1 inline-flex items-center gap-1.5 rounded-lg border border-[#8fb4ff]/30 bg-[#16285c]/70 px-2.5 py-1 text-[12px] text-[#cfdcff]">
                    📝 Task: {KIND_LABEL[t.kind]} · {t.staff_name ?? '—'} · open
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      </section>

      {(board?.otherRequests.length ?? 0) > 0 && (
        <section className="mb-4 rounded-2xl border border-[#8fb4ff]/25 bg-[#16285c]/60 px-4 py-3">
          <h2 className="text-[14px] font-semibold text-white">Requests without a matching room</h2>
          {board!.otherRequests.map((q) => (
            <div key={q.id} className="mt-1.5 flex items-start gap-2 rounded-lg border border-amber-400/25 bg-amber-500/[0.08] px-2.5 py-1.5 text-[12px] text-amber-100">
              <span>🧻</span>
              <span className="min-w-0 flex-1">{q.room ? `Room ${q.room}: ` : ''}{q.summary} <span className="text-amber-200/60">· {fmtLocalDateTime(q.createdAt)}</span></span>
              <button onClick={() => closeReq(q)} className="shrink-0 font-semibold text-emerald-300">Done</button>
            </div>
          ))}
        </section>
      )}

      {showChecklists && <ChecklistModal onClose={() => setShowChecklists(false)} />}
      {showStaff && <CleaningStaffModal rooms={rooms.map((r) => ({ id: r.id, name: r.name, typeName: r.typeName }))} onClose={() => setShowStaff(false)} onChanged={load} />}

      <section className="mb-4 rounded-2xl border border-[#8fb4ff]/25 bg-[#16285c]/60 px-4 py-3">
        <h2 className="text-[14px] font-semibold text-white">Work today</h2>
        <p className="mb-2 text-[11.5px] text-[#9fb3dc]">Units of cleaning recorded per person today (cleaners are paid per unit). Past days: see the Work report below. &quot;Guest declined&quot; is not counted.</p>
        {(board?.workToday.length ?? 0) === 0 ? (
          <p className="text-[12.5px] text-[#9fb3dc]">Nothing recorded yet today.</p>
        ) : (
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-left text-[10.5px] uppercase tracking-[.12em] text-[#9fb3dc]">
                <th className="py-1 font-semibold">Staff</th><th className="py-1 text-right font-semibold">Room check</th><th className="py-1 text-right font-semibold">Half</th><th className="py-1 text-right font-semibold">Full</th><th className="py-1 text-right font-semibold">Guest tasks</th>
              </tr>
            </thead>
            <tbody>
              {board!.workToday.map((w) => (
                <tr key={w.name} className="border-t border-[#8fb4ff]/15 text-[#eaf0fb]">
                  <td className="py-1.5">{w.name}</td><td className="py-1.5 text-right">{w.room_check}</td><td className="py-1.5 text-right">{w.half}</td><td className="py-1.5 text-right">{w.full}</td><td className="py-1.5 text-right">{w.request}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <WorkReport />

      <section className="rounded-2xl border border-[#8fb4ff]/25 bg-[#16285c]/60 px-4 py-3">
        <h2 className="mb-2 text-[14px] font-semibold text-white">Activity</h2>
        {(board?.events.length ?? 0) === 0 && <p className="text-[12.5px] text-[#9fb3dc]">No cleaning activity yet.</p>}
        <div className="grid gap-1.5 lg:grid-cols-2">
          {board?.events.map((e) => (
            <div key={e.id} className="flex gap-2 rounded-lg border border-[#8fb4ff]/20 bg-[#0d1938]/40 px-3 py-1.5 text-[12px]">
              <span className="font-semibold text-white">{e.room_name}</span>
              <span className="min-w-0 flex-1 truncate text-[#cfdcff]">{e.detail}</span>
              <span className="shrink-0 text-[#8ea3cf]">{fmtLocalDateTime(e.created_at)}</span>
            </div>
          ))}
        </div>
      </section>
    </>
  )
}
