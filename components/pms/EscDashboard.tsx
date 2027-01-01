'use client'

import ResPopupFrame from '@/components/pms/ResPopupFrame'
import LiveRefresh from '@/components/LiveRefresh'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { SOURCES, api, fmtDate, money } from '@/components/pms/shared'

interface Guest { id: string; code: string; kind: 'arrival' | 'departure' | 'stayover'; name: string; room: string; source: string; status: string; checkIn: string; checkOut: string; nights: number; eta: string | null; balance: number; roomReady: boolean | null }
interface Dash {
  hotel: string; today: string
  totals: { arrivals: number; departures: number; stayovers: number; rooms: number; occupied: number; blocked: number; free: number; pct: number }
  guests: { arrivals: Guest[]; departures: Guest[]; stayovers: Guest[] }
  escalations?: { id: string; conversationId: string | null; category: string; urgency: string; summary: string; room: string | null; createdAt: string }[]
  needs: { emails: number; escalations: number; payments: number; balancesDue: number; roomsNotReady: number; urgentMaintenance: number }
  activity: { booked: number; cancelled: number; roomNights: number; revenue: number }
  next14: { night: string; occ: number; blocked: number; pct: number }[]
  avgRate: number | null
  channels: Record<string, number>
  coming: { id: string; code: string; name: string; checkIn: string; nights: number; room: string; source: string; due: boolean }[]
  tomorrow?: { date: string; occ: number; pct: number; arrivals: TmrArr[]; departures: { id: string; name: string; room: string; balance: number }[] }
  bar: { openTabs: number; paidToday: number; tabs?: { id: string; kind: 'table' | 'room'; slot: number; guest: string | null; label: string | null; openedAt: string | null; items: number; total: number }[] }
  checkins: { id: string; code: string; name: string; checkIn: string; room: string; status: 'done' | 'opened' | 'sent' | 'not_sent'; checkedIn: boolean }[]
  board: { id: string; name: string; state: 'occupied' | 'arriving' | 'departing' | 'turnover' | 'blocked' | 'free'; guest: string | null; reservationId: string | null; clean: string | null }[]
}
interface TmrArr { id: string; name: string; room: string; nights: number; source: string; eta: string | null; balance: number; checkin: string }
interface Waiting { id: string; channel: string; name: string; preview: string; since: string; reason: 'escalation' | 'handed_over' }
interface CleanRoom { statusAt?: string | null; statusBy?: string | null; stay?: { guestName: string } | null; id: string; name: string; need: 'checkout' | 'full' | 'half' | 'none'; doneToday: boolean; declinedToday: boolean; clean: boolean; occupancy: string; arrival: unknown; cleaners: string[]; requests: { id: string; summary: string }[] }
interface Weather { now: { temp: number; code: number }; days: { date: string; code: number; max: number; min: number; rain: number }[]; place?: string }
interface Cash { totals: { room: Record<string, number>; bar: Record<string, number>; ota: Record<string, number>; all: Record<string, number> } }

// Escalón's dashboard: the 8 rooms are the main thing (B · "room board first"), the to-dos and numbers sit beside them.
const C = {
  page: '#1d1730', panel: '#272039', line: '#3b3152', text: '#ecebf2', mute: '#8a8597', soft: '#a29db0', faint: '#c9c3d6',
  yellow: '#f2c94c', violet: '#7867ad', lilac: '#b9a8e4', amber: '#e6b84f', violetDot: '#a98bf0',
}
const SERIF = { fontFamily: "var(--font-esc-display, Georgia, 'Times New Roman', serif)" }
const STATE: Record<string, { bg: string; label: string; dashed?: boolean }> = {
  arriving: { bg: '#2f5a48', label: 'Arriving' }, occupied: { bg: '#3a2f57', label: 'In house' }, checked_in: { bg: '#4a2f86', label: 'Checked in' },
  departing: { bg: '#5a4320', label: 'Leaving' }, turnover: { bg: '#5a3a20', label: 'Out + in' }, blocked: { bg: '#34303d', label: 'Blocked' },
  free: { bg: '#262037', label: 'Free', dashed: true },
}
const CHAN: Record<string, string> = { booking_com: '#6f9cf0', airbnb: '#f07a90', expedia: '#e6b84f', direct: '#5fbf95', walk_in: '#b0a6d8', phone: '#b0a6d8', other: '#8a8597' }
// Money actually taken: OTA-collected and Pro Bono lines are not cash in hand.
const sum = (o?: Record<string, number>) => Object.entries(o ?? {}).filter(([k]) => k !== 'ota' && k !== 'pro_bono').reduce((s, [, n]) => s + Number(n || 0), 0)

function Panel({ title, accent, right, children }: { title: string; accent?: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded p-2.5" style={{ background: C.panel, boxShadow: accent ? `inset 0 2px 0 ${accent}` : undefined }}>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <p role="heading" aria-level={2} className="text-[10.5px] font-medium uppercase tracking-[0.15em]" style={{ color: accent ?? C.mute }}>{title}</p>
        {right}
      </div>
      {children}
    </section>
  )
}
function Row({ children, onClick, href }: { children: React.ReactNode; onClick?: () => void; href?: string }) {
  const cls = 'flex w-full items-center justify-between gap-2 py-1.5 text-left text-[12.5px] no-underline'
  const st = { borderTop: `1px solid ${C.line}`, color: C.text }
  if (href) return <Link href={href} className={`${cls} hover:opacity-80 first:!border-t-0`} style={st}>{children}</Link>
  if (onClick) return <button onClick={onClick} className={`${cls} hover:opacity-80 first:!border-t-0`} style={st}>{children}</button>
  return <div className={`${cls} first:!border-t-0`} style={st}>{children}</div>
}

export default function EscDashboard({ forceView }: { forceView?: 'cleaning' } = {}) {
  const [d, setD] = useState<Dash | null>(null)
  const [cash, setCash] = useState<Cash | null>(null)
  const [canMoney, setCanMoney] = useState(true)
  const [role, setRole] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [wx, setWx] = useState<Weather | null>(null)
  const [note, setNote] = useState<Record<string, string>>({})
  const [waiting, setWaiting] = useState<{ list: Waiting[]; total: number } | null>(null)
  const [cleaning, setCleaning] = useState<CleanRoom[] | null>(null)
  // Hotel / Cleaning switch (remembered per browser).
  const [view, setViewState] = useState<'hotel' | 'cleaning'>(forceView ?? 'hotel')
  useEffect(() => { if (forceView) return; try { if (localStorage.getItem('esc-dash-view') === 'cleaning') setViewState('cleaning') } catch {} }, [forceView])
  const setView = (v: 'hotel' | 'cleaning') => { setViewState(v); try { localStorage.setItem('esc-dash-view', v) } catch {} }
  const [cleanExtra, setCleanExtra] = useState<{ events: { id: string; room_name: string | null; event_type: string; detail: string | null; created_at: string }[]; workToday: { name: string; room_check: number; half: number; full: number; request: number }[]; otherRequests: { id: string; summary: string; room_name?: string | null }[] } | null>(null)
  const [markRoom, setMarkRoom] = useState<CleanRoom | null>(null)
  // Phones: the open bar tabs fold into one line; tap it to see the list.
  const [barList, setBarList] = useState(false)
  const [marking, setMarking] = useState(false)
  // Escalations: a reminder popup once each time the Dashboard opens (not on every live refresh).
  const [escPop, setEscPop] = useState(false)
  const escShown = useRef(false)
  async function askEta(id: string) {
    setNote((n) => ({ ...n, [id]: 'Asking…' }))
    const r = await fetch('/api/pms/dashboard/ask-eta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reservationId: id }) })
    const j = await r.json().catch(() => ({}))
    setNote((n) => ({ ...n, [id]: j.message ?? j.error ?? (r.ok ? 'Asked' : 'Could not ask') }))
  }
  async function sendCheckin(id: string) {
    setNote((n) => ({ ...n, [`ck-${id}`]: 'Sending…' }))
    const r = await fetch(`/api/pms/reservations/${id}/checkin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'email' }) })
    const j = await r.json().catch(() => ({}))
    setNote((n) => ({ ...n, [`ck-${id}`]: r.ok ? 'Link emailed ✓' : j.error ?? 'Could not send' }))
  }
  useEffect(() => { fetch('/api/weather').then((r) => (r.ok ? r.json() : null)).then((j) => (j ? setWx(j) : null)).catch(() => {}) }, [])

  const load = useCallback(async () => {
    try {
      const dash = await api<Dash>('/api/pms/dashboard')
      setD(dash); setErr(null)
      if (!escShown.current) { escShown.current = true; if ((dash.escalations ?? []).length > 0) setEscPop(true) }
      // Money comes from the cash-up report — not for roles without Reports (Employee).
      const r = await fetch(`/api/pms/reports/payments?from=${dash.today}&to=${dash.today}&bar=1`)
      if (r.ok) { setCash(await r.json()); setCanMoney(true) } else setCanMoney(false)
      fetch('/api/pms/dashboard/messages').then((x) => (x.ok ? x.json() : null)).then((j) => setWaiting(j ? { list: j.waiting ?? [], total: j.total ?? 0 } : null)).catch(() => {})
      fetch('/api/cleaning').then((x) => (x.ok ? x.json() : null)).then((j) => { setCleaning(j?.rooms ?? null); setCleanExtra(j ? { events: j.events ?? [], workToday: j.workToday ?? [], otherRequests: j.otherRequests ?? [] } : null) }).catch(() => {})
    } catch (e) { setErr((e as Error).message) }
  }, [])
  useEffect(() => { load() }, [load]) // then LiveRefresh keeps it fresh (changes + every 30 s while visible)
  useEffect(() => { fetch('/api/shell').then((r) => r.json()).then((j) => setRole(j.role ?? null)).catch(() => {}) }, [])

  // A room or booking opens as a popup (the same one as on the calendar); an action in it saves and closes it.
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
    if (!escPop) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setEscPop(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [escPop])
  useEffect(() => {
    if (!popupId) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setPopupId(null); load() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [popupId, load])

  if (err) return <p className="text-sm text-red-400">{err}</p>
  if (!d) return <p className="text-sm" style={{ color: C.mute }}>Loading…</p>

  const emp = role === 'employee'
  const all = [...d.guests.arrivals, ...d.guests.departures, ...d.guests.stayovers]
  const byRes = new Map(all.map((g) => [g.id, g]))
  const long = new Date(`${d.today}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
  const short = (x: string) => fmtDate(x, { weekday: 'short', day: 'numeric' })

  const ago = (iso: string) => { const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000)); return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60}` : ''}` : `${Math.floor(m / 1440)} d` }

  // ── To do: everything that needs a person, one line each ──
  type Todo = { key: string; label: React.ReactNode; right?: React.ReactNode; onClick?: () => void; href?: string }
  const todo: Todo[] = []
  const escs = d.escalations ?? []
  const escHref = (e: { conversationId: string | null }) => (e.conversationId ? `/inbox?c=${e.conversationId}` : '/escalations')
  for (const e of escs.slice(0, 5)) {
    todo.push({ key: `esc-${e.id}`, label: <><span className="mr-1.5 rounded px-1 text-[10px] font-semibold" style={{ background: '#ef4d3f', color: '#fff' }}>!</span>{e.room ? `${e.room} · ` : ''}{e.summary}</>, right: <span style={{ color: '#ff8a7a' }}>{ago(e.createdAt)}</span>, href: escHref(e) })
  }
  if (escs.length > 5) todo.push({ key: 'esc-more', label: `${escs.length - 5} more escalations`, right: <b style={{ color: C.yellow }}>{escs.length - 5}</b>, href: role === 'observer' ? undefined : '/escalations' })
  for (const g of d.guests.arrivals) {
    if (g.balance > 0.004) todo.push({ key: `bal-${g.id}`, label: <>Collect balance · {g.room}</>, right: <span style={{ color: C.yellow }}>{money(g.balance)}</span>, onClick: () => setPopupId(g.id) })
  }
  for (const g of d.guests.arrivals) {
    if (!g.eta && g.status !== 'checked_in') todo.push({ key: `eta-${g.id}`, label: <>Ask arrival time · {g.room}</>, right: note[g.id] ? <span style={{ color: C.mute }}>{note[g.id]}</span> : <span style={{ color: C.lilac }}>Ask →</span>, onClick: note[g.id] ? undefined : () => askEta(g.id) })
  }
  for (const c of d.checkins) {
    if (c.checkedIn || c.status === 'done') continue
    const k = `ck-${c.id}`
    todo.push({ key: k, label: <>{c.status === 'not_sent' ? 'Send' : 'Resend'} check-in link · {c.name.split(' ')[0]}{c.checkIn === d.today ? '' : ' (tmrw)'}</>, right: note[k] ? <span style={{ color: C.mute }}>{note[k]}</span> : <span style={{ color: C.lilac }}>Send →</span>, onClick: note[k] ? undefined : () => sendCheckin(c.id) })
  }
  const counts: [number, string, string | undefined][] = [
    [d.needs.roomsNotReady, 'Arrival rooms not cleaned yet', emp ? undefined : '/cleaning'],
    [d.needs.emails, 'Emails needing attention', '/email'],
    [d.needs.payments, 'Payments to check', '/payments'],
    [d.needs.urgentMaintenance, 'Urgent maintenance', emp ? undefined : '/maintenance'],
  ]
  for (const [n, label, href] of counts) if (n > 0) todo.push({ key: label, label, right: <b style={{ color: C.yellow }}>{n}</b>, href })

  const roomsToday = sum(cash?.totals.room)
  const barToday = sum(cash?.totals.bar)
  const barTabs = d.bar.tabs ?? []
  const barOpen = barTabs.reduce((n, t) => n + t.total, 0)
  const chanTotal = Object.values(d.channels).reduce((s, n) => s + n, 0)
  const nextFor = (room: string) => d.coming.find((c) => c.room === room)

  // ── Cleaning today: every room with work today (check-out, stay-over clean, guest request) ──
  const NEED: Record<string, string> = { checkout: '🛏 full · check-out', full: '🛏 full clean', half: '🧽 half clean' }
  const cleanItems = (cleaning ?? []).flatMap((r) => {
    const out: { key: string; room: string; what: string; who: string; done: boolean }[] = []
    if (r.need !== 'none') out.push({ key: r.id, room: r.name, what: NEED[r.need] + (r.arrival && r.need === 'checkout' ? ' · arrival' : ''), who: r.cleaners[0] ?? '—', done: r.doneToday || r.declinedToday })
    for (const q of r.requests) out.push({ key: q.id, room: r.name, what: q.summary, who: r.cleaners[0] ?? '—', done: false })
    return out
  })
  const cleanDone = cleanItems.filter((x) => x.done).length
  const CHN: Record<string, string> = { whatsapp: 'WhatsApp', instagram: 'Instagram', email: 'Email', widget: 'Website', messenger: 'Messenger' }
  const tm = d.tomorrow

  // ── One tile per room ──
  function tile(b: Dash['board'][number]) {
    const g = b.reservationId ? byRes.get(b.reservationId) : undefined
    const state = b.state === 'occupied' && g?.status === 'checked_in' ? 'checked_in' : b.state
    const st = STATE[state] ?? STATE.free
    let line2 = ''
    const tags: { text: string; bg: string; fg: string }[] = []
    if (b.state === 'arriving' && g) line2 = `${g.nights} n · ${SOURCES[g.source] ?? g.source}${g.eta ? ` · ${g.eta}` : ''}`
    else if (b.state === 'occupied' && g) line2 = `→ ${short(g.checkOut)}`
    else if (b.state === 'departing') line2 = 'leaves today'
    else if (b.state === 'turnover') { const out = d!.guests.departures.find((x) => x.room === b.name); line2 = out ? `${out.name.split(' ')[0]} out → ${(g?.name ?? b.guest ?? '').split(' ')[0]} in` : 'out + in today' }
    else if (b.state === 'free') { const n = nextFor(b.name); line2 = n ? `next: ${n.name.split(' ')[0]} ${short(n.checkIn)}` : 'ready' }
    else if (b.state === 'blocked') line2 = 'not for sale'
    if (g && g.balance > 0.004 && (b.state === 'arriving' || b.state === 'turnover')) tags.push({ text: 'balance due', bg: C.yellow, fg: '#3a2a00' })
    if (b.clean && b.clean !== 'clean' && b.state !== 'free') tags.push({ text: b.clean === 'cleaning' ? 'cleaning' : 'needs cleaning', bg: '#2a2242', fg: C.faint })
    if (b.state === 'arriving' && g && !g.eta) tags.push({ text: 'time?', bg: '#2a2242', fg: C.faint })
    const inner = (
      <div className="flex h-full min-h-[96px] flex-col rounded p-3 text-left xl:min-h-[132px]" style={{ background: st.bg, border: st.dashed ? `1px dashed ${C.line}` : undefined }}>
        <div className="flex items-start justify-between gap-1">
          <span className="text-[26px] leading-none" style={SERIF}>{b.name.replace(/^Room\s*/i, '')}</span>
          <span className="text-[10.5px]" style={{ color: C.faint }}>{st.label}</span>
        </div>
        <p className="mt-2 truncate text-[13.5px] font-medium">{b.guest ?? '\u00a0'}</p>
        <p className="truncate text-[11px]" style={{ color: C.soft }}>{line2}</p>
        {tags.length > 0 && <div className="mt-auto flex flex-wrap gap-1 pt-1.5">{tags.map((t) => <span key={t.text} className="rounded px-1.5 text-[10px]" style={{ background: t.bg, color: t.fg }}>{t.text}</span>)}</div>}
      </div>
    )
    return b.reservationId
      ? <button key={b.id} onClick={() => setPopupId(b.reservationId)} className="block h-full w-full hover:brightness-110" title={`Open ${b.guest ?? b.name}`}>{inner}</button>
      : <div key={b.id}>{inner}</div>
  }

  // ── Cleaning view: the same 8 rooms, coloured by cleaning state; click a room to mark it ready ──
  async function markClean(r: CleanRoom, action: 'clean' | 'dirty') {
    setMarking(true)
    const res = await fetch(`/api/cleaning/rooms/${r.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) })
    const j = await res.json().catch(() => ({}))
    setMarking(false); setMarkRoom(null)
    setPopNote(res.ok ? (action === 'clean' ? `${r.name} is clean and ready` : `${r.name} needs cleaning`) : j.error ?? 'Could not save')
    load()
  }
  const CL = {
    red: { bg: '#4a2433', edge: '#f07a90', label: 'Full clean' },
    yellow: { bg: '#4a3b1c', edge: '#e6b84f', label: 'Half clean' },
    green: { bg: '#1f3a33', edge: '#5fbf95', label: 'Ready' },
  }
  const cleanColor = (r: CleanRoom): keyof typeof CL => {
    const pending = !r.clean || (r.need !== 'none' && !r.doneToday)
    if (!pending) return 'green'
    return r.need === 'half' ? 'yellow' : 'red'
  }
  const hhmm = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' }) : '')
  const who = (x?: string | null) => (x ? x.split('@')[0].split(' ')[0] : '')
  const arrByRoom = new Map(d.guests.arrivals.map((a) => [a.room, a]))
  const depByRoom = new Map(d.guests.departures.map((a) => [a.room, a]))
  // Until the full cleaning board arrives (it can take a few seconds), the tiles show straight away from the dashboard's own room states.
  // Same order as the Hotel view and the Calendar (by room type), whichever source the rooms came from.
  const boardOrder = new Map(d.board.map((b, i) => [b.id, i]))
  const byBoard = (list: CleanRoom[]) => [...list].sort((a, b) => (boardOrder.get(a.id) ?? 99) - (boardOrder.get(b.id) ?? 99))
  const cRooms: CleanRoom[] = cleaning ? byBoard(cleaning) : d.board.map((b) => {
    const dirty = b.clean ? b.clean !== 'clean' : b.state === 'departing' || b.state === 'turnover'
    return {
      id: b.id, name: b.name, stay: b.guest ? { guestName: b.guest } : null, statusAt: null, statusBy: null,
      need: dirty ? (b.state === 'occupied' ? 'half' : 'checkout') : 'none', doneToday: false, declinedToday: false, clean: !dirty,
      occupancy: b.state, arrival: null, cleaners: [], requests: [],
    }
  })
  const cReady = cRooms.filter((r) => cleanColor(r) === 'green').length
  const cFull = cRooms.filter((r) => cleanColor(r) === 'red').length
  const cHalf = cRooms.filter((r) => cleanColor(r) === 'yellow').length
  const beforeArr = cRooms.filter((r) => arrByRoom.has(r.name) && arrByRoom.get(r.name)!.status !== 'checked_in' && cleanColor(r) !== 'green')
    .sort((a, b) => (arrByRoom.get(a.name)!.eta ?? '99').localeCompare(arrByRoom.get(b.name)!.eta ?? '99'))
  const reqs = [
    ...cRooms.flatMap((r) => r.requests.map((q) => ({ id: q.id, summary: q.summary, room: r.name }))),
    ...(cleanExtra?.otherRequests ?? []).map((q) => ({ id: q.id, summary: q.summary, room: q.room_name ?? '' })),
  ]
  const dayStartMs = Date.parse(`${d.today}T06:00:00Z`)
  const events = (cleanExtra?.events ?? []).filter((e) => Date.parse(e.created_at) >= dayStartMs).slice(0, 8)
  const work = (cleanExtra?.workToday ?? []).map((w) => ({ name: w.name, n: w.full + w.half + w.room_check, req: w.request })).filter((w) => w.n + w.req > 0)
  const cleanTile = (r: CleanRoom) => {
    const c = CL[cleanColor(r)]
    const a = arrByRoom.get(r.name), dep = depByRoom.get(r.name)
    const line = cleanColor(r) === 'green'
      ? (r.statusAt && Date.parse(r.statusAt) >= dayStartMs ? `${who(r.statusBy)} · ${hhmm(r.statusAt)}` : 'Clean')
      : dep ? (r.occupancy === 'checked_out' || r.occupancy === 'turnover' ? 'Checked out' : 'Leaves today') : r.stay ? 'Guest in house' : 'Empty'
    return (
      <button key={r.id} onClick={() => setMarkRoom(r)} className="flex min-h-[96px] flex-col rounded p-3 text-left hover:brightness-110 xl:min-h-[132px]" style={{ background: c.bg, borderLeft: `4px solid ${c.edge}` }}>
        <span className="flex w-full items-start justify-between gap-1">
          <span className="text-[26px] leading-none" style={SERIF}>{r.name.replace(/^Room\s*/i, '')}</span>
          <span className="text-[10.5px]" style={{ color: C.faint }}>{c.label}</span>
        </span>
        <span className="mt-2 truncate text-[13px]">{r.stay?.guestName ?? (a ? a.name : '\u00a0')}</span>
        <span className="truncate text-[11px]" style={{ color: C.soft }}>{line}</span>
        <span className="mt-auto flex flex-wrap gap-1 pt-1.5">
          {a && a.status !== 'checked_in' && <span className="rounded px-1.5 text-[10px]" style={{ background: C.yellow, color: '#3a2a00' }}>arrival {a.eta ?? 'today'}</span>}
          {r.requests.length > 0 && <span className="rounded px-1.5 text-[10px]" style={{ background: '#2a2242', color: C.faint }}>request</span>}
        </span>
      </button>
    )
  }
  const cleanLeft = (
    <>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{cRooms.map(cleanTile)}</div>
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10.5px]" style={{ color: C.mute }}>
        {Object.values(CL).map((c) => <span key={c.label} className="flex items-center gap-1"><i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: c.edge }} />{c.label}</span>)}
        <span>· Click a room to mark it ready</span>
        <a href="/cleaner/hotel?preview=1" target="_blank" rel="noreferrer" className="ml-auto no-underline" style={{ color: C.lilac }}>Cleaner app preview ↗</a>
      </div>
      <div className="mt-3 grid gap-2.5 md:grid-cols-3">
        <Panel title={`Progress · ${cReady} / ${cRooms.length}`}>
          <div className="my-1 h-1.5 rounded-full" style={{ background: C.line }}><div className="h-1.5 rounded-full" style={{ width: `${cRooms.length ? Math.round((cReady / cRooms.length) * 100) : 0}%`, background: '#5fbf95' }} /></div>
          <p className="text-[12px]" style={{ color: C.soft }}>{cFull + cHalf === 0 ? 'Everything is ready ✓' : `${cFull} full · ${cHalf} half left`}</p>
        </Panel>
        <Panel title="Who cleaned today">
          {work.length === 0 ? <p className="text-[12.5px]" style={{ color: C.mute }}>Nothing yet.</p>
            : work.map((w) => <Row key={w.name}><span>{w.name}</span><span style={{ color: C.mute }}>{w.n} room{w.n === 1 ? '' : 's'}{w.req ? ` · ${w.req} req` : ''}</span></Row>)}
        </Panel>
        <Panel title="Tomorrow">
          {!tm ? null : <>
            <Row><span>Arrivals</span><span>{tm.arrivals.length}</span></Row>
            <Row><span>Check-outs</span><span>{tm.departures.length}</span></Row>
            {tm.arrivals.length > 0 && <p className="pt-1 text-[10.5px]" style={{ color: C.mute }}>Prepare: {tm.arrivals.map((a) => a.room).join(', ')}</p>}
          </>}
        </Panel>
      </div>
    </>
  )
  const cleanRight = (
    <>
      <Panel title={`Before arrivals${beforeArr.length ? ` · ${beforeArr.length}` : ''}`} accent={beforeArr.length ? '#f07a90' : undefined}>
        {beforeArr.length === 0 ? <p className="py-1 text-[12.5px]" style={{ color: C.mute }}>Every arriving room is ready ✓</p>
          : beforeArr.map((r) => { const a = arrByRoom.get(r.name)!; return (
            <Row key={r.id} onClick={() => setMarkRoom(r)}><span className="min-w-0 truncate">{r.name} · {a.name}</span><span style={{ color: '#ff8a7a' }}>{a.eta ?? 'today'}</span></Row>
          ) })}
      </Panel>
      <Panel title={`Guest requests${reqs.length ? ` · ${reqs.length}` : ''}`}>
        {reqs.length === 0 ? <p className="py-1 text-[12.5px]" style={{ color: C.mute }}>No open requests.</p>
          : reqs.map((q) => <Row key={q.id}><span className="min-w-0 truncate">{q.room ? `${q.room} · ` : ''}{q.summary}</span></Row>)}
      </Panel>
      <Panel title="Today's cleaning">
        {events.length === 0 ? <p className="py-1 text-[12.5px]" style={{ color: C.mute }}>Nothing yet today.</p>
          : events.map((e) => <Row key={e.id}><span className="min-w-0 truncate"><span style={{ color: C.mute }}>{hhmm(e.created_at)}</span> {e.room_name ? `${e.room_name} · ` : ''}{e.detail ?? e.event_type}</span></Row>)}
      </Panel>
    </>
  )

  return (
    <div className="w-full" style={{ color: C.text }}>
      <LiveRefresh tables={['pms_reservations', 'pms_reservation_rooms', 'pms_blocks', 'room_cleaning', 'escalations', 'pms_checkins', 'conversations', 'cleaning_tasks']} onChange={load} pollMs={30000} />
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          {forceView ? (
            // Same Maintenance / Cleaning toggle as the Maintenance page.
            <div role="group" aria-label="Maintenance or cleaning" className="inline-flex rounded p-0.5 text-[15px]" style={{ background: C.panel, border: `1px solid ${C.line}` }}>
              <Link href="/maintenance" className="rounded px-4 py-1.5 font-medium no-underline hover:brightness-125" style={{ color: C.soft }}>🔧 Maintenance</Link>
              <span aria-current="page" className="rounded px-4 py-1.5 font-semibold" style={{ background: '#5fbf95', color: '#0e2a20' }}>🧹 Cleaning</span>
            </div>
          ) : <h1 className="esc-title">Dashboard</h1>}
          <p className="mt-2 text-[13px]" style={{ color: C.mute }}>
            {long}
          </p>
        </div>
        <div className="flex items-end gap-5 text-right">
          {!forceView && <div role="group" aria-label="Dashboard view" className="flex self-center rounded p-0.5 text-[12px]" style={{ background: C.panel, border: `1px solid ${C.line}` }}>
            {(['hotel', 'cleaning'] as const).map((v) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className="rounded px-2.5 py-0.5 font-medium" style={view === v ? { background: C.yellow, color: '#2a2000' } : { color: C.soft }}>{v === 'hotel' ? 'Hotel' : 'Cleaning'}</button>
            ))}
          </div>}
          <Link href="/pos" className="self-center rounded px-2.5 py-1 text-[12px] font-medium no-underline hover:brightness-110" style={{ background: C.yellow, color: '#2a2000' }}>🍹 Bar POS</Link>
          {[[d.totals.arrivals, 'arriving'], [d.totals.departures, 'leaving'], [d.totals.stayovers, 'staying']].map(([n, l]) => (
            <div key={String(l)}><div className="text-[24px] leading-none" style={SERIF}>{n}</div><div className="mt-1 text-[11.5px]" style={{ color: C.mute }}>{l}</div></div>
          ))}
          <button onClick={load} className="rounded px-2.5 py-1 text-[12px]" style={{ border: `1px solid ${C.line}`, color: C.lilac }}>↻</button>
        </div>
      </div>

      <div className="grid gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(260px,1.25fr)]">
        {/* Rooms: the main thing */}
        <div className="min-w-0 max-xl:order-2">{view === 'cleaning' ? cleanLeft : <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{d.board.map(tile)}</div>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10.5px]" style={{ color: C.mute }}>
            {['arriving', 'occupied', 'checked_in', 'departing', 'turnover', 'free'].map((k) => (
              <span key={k} className="flex items-center gap-1"><i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: STATE[k].bg, border: STATE[k].dashed ? `1px dashed ${C.line}` : undefined }} />{STATE[k].label}</span>
            ))}
          </div>
          {/* Under the rooms: messages, cleaning, tomorrow */}
          <div className="mt-3 grid gap-2.5 md:grid-cols-3">
            <Panel title={`Guest messages waiting${waiting?.total ? ` · ${waiting.total}` : ''}`} right={<Link href="/inbox" className="text-[10.5px] no-underline" style={{ color: C.lilac }}>Inbox →</Link>}>
              {!waiting ? <p className="text-[12.5px]" style={{ color: C.mute }}>Loading…</p>
                : waiting.list.length === 0 ? <p className="text-[12.5px]" style={{ color: C.mute }}>Nobody waiting ✓</p>
                : waiting.list.map((m) => (
                  <Link key={m.id} href={`/inbox?c=${m.id}`} className="block py-1.5 no-underline hover:opacity-80 [&:not(:first-child)]:border-t" style={{ borderColor: C.line, color: C.text }}>
                    <span className="flex items-center justify-between gap-2 text-[12.5px]">
                      <span className="min-w-0 truncate"><b className="font-medium">{m.name}</b> <span style={{ color: C.mute }}>· {CHN[m.channel] ?? m.channel}</span></span>
                      <span className="shrink-0 text-[11.5px]" style={{ color: Date.now() - Date.parse(m.since) > 3600_000 ? C.yellow : C.mute }}>{ago(m.since)}</span>
                    </span>
                    <span className="block truncate text-[11.5px]" style={{ color: C.faint }}>{m.preview || '—'}</span>
                    <span className="block text-[10.5px]" style={{ color: C.mute }}>{m.reason === 'escalation' ? 'escalated to staff' : 'Leo handed over'}</span>
                  </Link>
                ))}
            </Panel>
            <Panel title={`Cleaning today${cleanItems.length ? ` · ${cleanDone} / ${cleanItems.length} done` : ''}`} right={emp ? undefined : <Link href="/cleaning" className="text-[10.5px] no-underline" style={{ color: C.lilac }}>Cleaning →</Link>}>
              {cleaning === null ? <p className="text-[12.5px]" style={{ color: C.mute }}>Not available.</p>
                : cleanItems.length === 0 ? <p className="text-[12.5px]" style={{ color: C.mute }}>Nothing to clean today ✓</p>
                : <>
                  <div className="mb-1 h-1 rounded-full" style={{ background: C.line }}><div className="h-1 rounded-full" style={{ width: `${Math.round((cleanDone / cleanItems.length) * 100)}%`, background: '#5fbf95' }} /></div>
                  {cleanItems.map((x) => (
                    <Row key={x.key}>
                      <span className="min-w-0 truncate"><b className="font-medium">{x.room.replace(/^Room\s*/i, 'Rm ')}</b> <span style={{ color: C.soft }}>{x.what}</span></span>
                      <span className="flex shrink-0 items-center gap-1.5"><span className="text-[11px]" style={{ color: C.mute }}>{x.who}</span>
                        <span className="rounded px-1.5 text-[10px]" style={x.done ? { background: '#1f3a2e', color: '#7fd1ad' } : { background: '#3a2a20', color: '#f2b37a' }}>{x.done ? 'done' : 'to do'}</span></span>
                    </Row>
                  ))}
                </>}
            </Panel>
            <Panel title={tm ? `Tomorrow · ${fmtDate(tm.date, { weekday: 'short', day: 'numeric', month: 'short' })}` : 'Tomorrow'} right={tm ? <span className="text-[10.5px]" style={{ color: C.mute }}>{tm.occ}/{d.totals.rooms} · {tm.pct}%</span> : undefined}>
              {!tm ? null : tm.arrivals.length === 0 && tm.departures.length === 0 ? <p className="text-[12.5px]" style={{ color: C.mute }}>No arrivals or departures.</p> : <>
                {tm.arrivals.map((a) => (
                  <Row key={`a-${a.id}`} onClick={() => setPopupId(a.id)}>
                    <span className="min-w-0 truncate"><span className="mr-1.5 text-[10.5px]" style={{ color: '#7fd1ad' }}>IN</span>{a.name} <span style={{ color: C.mute }}>· {a.room} · {a.nights} n · {SOURCES[a.source] ?? a.source}</span></span>
                    <span className="flex shrink-0 gap-1 text-[10px]">
                      {!a.eta && <span className="rounded px-1" style={{ background: '#2a2242', color: C.faint }}>time?</span>}
                      {a.checkin !== 'done' && <span className="rounded px-1" style={{ background: '#2a2242', color: C.faint }}>check-in</span>}
                      {a.balance > 0.004 && <span className="rounded px-1" style={{ background: C.yellow, color: '#3a2a00' }}>{money(a.balance)}</span>}
                    </span>
                  </Row>
                ))}
                {tm.departures.map((x) => (
                  <Row key={`d-${x.id}`} onClick={() => setPopupId(x.id)}>
                    <span className="min-w-0 truncate"><span className="mr-1.5 text-[10.5px]" style={{ color: '#f2b37a' }}>OUT</span>{x.name} <span style={{ color: C.mute }}>· {x.room}</span></span>
                    {x.balance > 0.004 && <span className="rounded px-1 text-[10px]" style={{ background: C.yellow, color: '#3a2a00' }}>{money(x.balance)}</span>}
                  </Row>
                ))}
                {tm.arrivals.length > 0 && <p className="pt-1 text-[10.5px]" style={{ color: C.mute }}>Prepare: {tm.arrivals.map((a) => a.room).join(', ')}</p>}
              </>}
            </Panel>
          </div>
          {/* Below the rooms: the rest */}
          <div className={`mt-3 grid gap-2.5 md:grid-cols-2 ${emp ? '' : '2xl:grid-cols-4'}`}>
            <Panel title="Coming up" right={<span className="text-[10.5px]" style={{ color: C.mute }}>next 14 days</span>}>
              {d.coming.length === 0 ? <p className="text-[12.5px]" style={{ color: C.mute }}>No arrivals.</p>
                : d.coming.slice(0, 6).map((c) => (
                  <Row key={c.id} onClick={() => setPopupId(c.id)}>
                    <span className="min-w-0 truncate"><span style={{ color: C.mute }}>{short(c.checkIn)}</span> · {c.name} · {c.nights} n</span>
                    {c.due && <span className="text-[11px]" style={{ color: C.yellow }}>due</span>}
                  </Row>
                ))}
            </Panel>
            {/* Employee: no booking sources or activity — Weather takes their place beside Coming up. */}
            {!emp && <>
            <Panel title="Where bookings come from" right={<span className="text-[10.5px]" style={{ color: C.mute }}>next 30 days</span>}>
              {chanTotal === 0 ? <p className="text-[12.5px]" style={{ color: C.mute }}>No stays yet.</p>
                : Object.entries(d.channels).sort((a, b) => b[1] - a[1]).map(([k, n]) => (
                  <Row key={k}>
                    <span className="flex items-center gap-1.5"><i className="inline-block h-2 w-2 rounded-sm" style={{ background: CHAN[k] ?? CHAN.other }} />{SOURCES[k] ?? k}</span>
                    <span style={{ color: C.mute }}>{n} · {Math.round((n / chanTotal) * 100)}%</span>
                  </Row>
                ))}
            </Panel>
            <Panel title="Today's activity">
              <Row><span>Booked today</span><span>{d.activity.booked}</span></Row>
              <Row><span>Cancelled</span><span>{d.activity.cancelled}</span></Row>
              <Row><span>Room nights</span><span>{d.activity.roomNights}</span></Row>
              {canMoney && <Row><span>Booking value</span><span>{money(d.activity.revenue)}</span></Row>}
            </Panel>
            </>}
            <Panel title="Weather" right={wx?.place ? <span className="text-[10.5px]" style={{ color: C.mute }}>{wx.place}</span> : undefined}>
              {!wx ? <p className="text-[12.5px]" style={{ color: C.mute }}>Loading…</p> : (
                <>
                  <div className="flex items-center gap-2 pb-1">
                    <span className="text-[24px] leading-none" aria-hidden>{sky(wx.now.code).icon}</span>
                    <span><span className="text-[20px]" style={SERIF}>{Math.round(wx.now.temp)}°</span> <span className="text-[12px]" style={{ color: C.mute }}>now · {sky(wx.now.code).text}</span></span>
                  </div>
                  {wx.days.slice(1, 4).map((w) => (
                    <Row key={w.date}>
                      <span className="w-16" style={{ color: C.mute }}>{short(w.date)}</span>
                      <span aria-hidden>{sky(w.code).icon}</span>
                      <span>{Math.round(w.max)}° <span style={{ color: C.mute }}>/ {Math.round(w.min)}°</span></span>
                      <span className="w-12 text-right" style={{ color: w.rain >= 40 ? '#6f9cf0' : C.mute }}>{w.rain}% 💧</span>
                    </Row>
                  ))}
                </>
              )}
            </Panel>
          </div>
        </>}</div>

        {/* The whole right-hand column: open bar tabs and to do */}
        <div className="flex min-w-0 flex-col gap-2.5 max-xl:order-1">
          {/* Open bar tabs: the quick overview of the bar, with today's takings and a way into the POS. */}
          {view === 'cleaning' ? cleanRight : <Panel title={`Open bar tabs${barTabs.length ? ` · ${barTabs.length}` : ''}`} accent={C.amber} right={barTabs.length ? <span className="text-[13px]" style={SERIF}>{money(barOpen)}</span> : undefined}>
            {barTabs.length > 0 && (
              <button type="button" onClick={() => setBarList(!barList)} aria-expanded={barList}
                className="flex w-full items-center justify-between gap-2 py-1.5 text-left md:hidden">
                <span className="text-[17px]" style={SERIF}>{barTabs.length} open tab{barTabs.length === 1 ? '' : 's'}</span>
                <span className="text-[13px]" style={{ color: C.amber }}>{barList ? 'Hide ▴' : 'Show ▾'}</span>
              </button>
            )}
            <div className={`${barList ? '' : 'hidden'} md:block`}>
            {barTabs.length === 0 ? <p className="py-1 text-[12.5px]" style={{ color: C.mute }}>No open tabs.</p>
              : <div>{barTabs.slice(0, 12).map((t) => (
                <Row key={t.id} href="/pos">
                  <span className="flex min-w-0 items-center gap-1.5 truncate">
                    <i className="inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: t.kind === 'room' ? C.violetDot : C.amber }} />
                    {t.kind === 'room' ? (t.label ?? `Room ${t.slot}`) : `Table ${t.slot}`}
                    {t.guest && <span className="truncate" style={{ color: C.mute }}>· {t.guest}</span>}
                  </span>
                  <span className="shrink-0 text-[14px]" style={SERIF}>{money(t.total)}</span>
                </Row>
              ))}{barTabs.length > 12 && <p className="pt-1 text-[11px]" style={{ color: C.mute }}>+ {barTabs.length - 12} more</p>}</div>}
            <div className="mt-1.5 flex items-center justify-between gap-2 border-t pt-1.5 text-[11.5px]" style={{ borderColor: C.line }}>
              <span style={{ color: C.mute }}>Paid today · rooms {canMoney ? money(roomsToday) : '—'} · bar {money(canMoney ? barToday : d.bar.paidToday)}</span>
              <Link href="/pos" className="shrink-0 no-underline" style={{ color: C.amber }}>＋ New order →</Link>
            </div>
            </div>
          </Panel>}
          <Panel title={`To do${todo.length ? ` · ${todo.length}` : ''}`} accent={C.yellow}>
            {todo.length === 0 ? <p className="py-1 text-[12.5px]" style={{ color: C.mute }}>All clear ✓</p>
              : <div>{todo.map((t) => <Row key={t.key} onClick={t.onClick} href={t.href}><span className="min-w-0 truncate">{t.label}</span>{t.right}</Row>)}</div>}
          </Panel>
        </div>
      </div>

      {markRoom && (() => {
        const r = markRoom
        const ready = cleanColor(r) === 'green'
        return (
          <div className="fixed inset-0 z-[95] flex items-start justify-center bg-black/50 p-4 pt-[15vh]" onClick={() => setMarkRoom(null)}>
            <div role="dialog" aria-modal="true" aria-label={r.name} className="w-full max-w-[360px] rounded p-4 shadow-2xl" style={{ background: C.panel, border: `1px solid ${C.line}`, color: C.text }} onClick={(e) => e.stopPropagation()}>
              <p className="text-[18px]" style={SERIF}>{r.name}</p>
              <p className="mt-0.5 text-[12px]" style={{ color: C.mute }}>{CL[cleanColor(r)].label}{r.stay ? ` · ${r.stay.guestName}` : ''}</p>
              <div className="mt-4 flex justify-end gap-2">
                <button type="button" onClick={() => setMarkRoom(null)} className="rounded px-3 py-1.5 text-[12.5px]" style={{ border: `1px solid ${C.line}`, color: C.soft }}>Cancel</button>
                {ready
                  ? <button type="button" disabled={marking} onClick={() => markClean(r, 'dirty')} className="rounded px-3 py-1.5 text-[12.5px] font-semibold disabled:opacity-50" style={{ background: '#4a2433', color: '#ffd0d8' }}>{marking ? 'Saving…' : 'Needs cleaning'}</button>
                  : <button type="button" disabled={marking} onClick={() => markClean(r, 'clean')} className="rounded px-3 py-1.5 text-[12.5px] font-semibold disabled:opacity-50" style={{ background: '#5fbf95', color: '#0e2a20' }}>{marking ? 'Saving…' : '✓ Clean & ready'}</button>}
              </div>
            </div>
          </div>
        )
      })()}
      {escPop && escs.length > 0 && (
        <div className="fixed inset-0 z-[95] flex items-start justify-center bg-black/50 p-4 pt-[12vh]" onClick={() => setEscPop(false)}>
          <div role="dialog" aria-modal="true" aria-label="Escalations waiting" className="w-full max-w-[440px] rounded p-4 shadow-2xl" style={{ background: C.panel, border: '1px solid #ef4d3f', color: C.text }} onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-[15px] font-semibold"><span className="mr-2 inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-[11px] text-white" style={{ background: '#ef4d3f' }}>{escs.length}</span>{escs.length === 1 ? 'An escalation is waiting' : 'Escalations are waiting'}</p>
              <button type="button" aria-label="Close" onClick={() => setEscPop(false)} className="px-1 text-[18px] leading-none" style={{ color: C.mute }}>×</button>
            </div>
            <div className="max-h-[50vh] overflow-y-auto">
              {escs.map((e) => (
                <Link key={e.id} href={escHref(e)} className="block rounded px-2 py-2 no-underline hover:bg-white/[0.05] [&:not(:first-child)]:border-t" style={{ borderColor: C.line, color: C.text }}>
                  <span className="flex items-center justify-between gap-2 text-[11px]" style={{ color: C.mute }}>
                    <span>{e.room ? `${e.room} · ` : ''}{e.category}{e.urgency === 'high' || e.urgency === 'urgent' ? <span className="ml-1.5 rounded px-1" style={{ background: '#ef4d3f', color: '#fff' }}>urgent</span> : null}</span>
                    <span>{ago(e.createdAt)} ago</span>
                  </span>
                  <span className="mt-0.5 block text-[13px] leading-snug">{e.summary}</span>
                </Link>
              ))}
            </div>
            <div className="mt-3 flex items-center justify-end gap-2">
              <button type="button" onClick={() => setEscPop(false)} className="rounded px-3 py-1.5 text-[12.5px]" style={{ border: `1px solid ${C.line}`, color: C.soft }}>Dismiss</button>
              {role !== 'observer' && <Link href="/escalations" className="rounded px-3 py-1.5 text-[12.5px] font-semibold no-underline" style={{ background: C.yellow, color: '#2a1f00' }}>All escalations →</Link>}
            </div>
          </div>
        </div>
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
      {popNote && <div className="fixed bottom-5 left-1/2 z-[95] -translate-x-1/2 rounded-md border border-line bg-surface px-4 py-2 text-[13px] text-navy shadow-lg">✓ {popNote}</div>}
    </div>
  )
}

function sky(code: number): { icon: string; text: string } {
  if (code === 0) return { icon: '☀️', text: 'Sunny' }
  if (code === 1) return { icon: '🌤️', text: 'Mostly sunny' }
  if (code === 2) return { icon: '⛅', text: 'Partly cloudy' }
  if (code === 3) return { icon: '☁️', text: 'Cloudy' }
  if (code === 45 || code === 48) return { icon: '🌫️', text: 'Fog' }
  if (code >= 51 && code <= 57) return { icon: '🌦️', text: 'Drizzle' }
  if (code >= 61 && code <= 67) return { icon: '🌧️', text: 'Rain' }
  if (code >= 80 && code <= 82) return { icon: '🌦️', text: 'Showers' }
  if (code >= 95) return { icon: '⛈️', text: 'Thunderstorm' }
  return { icon: '🌤️', text: 'Fair' }
}

