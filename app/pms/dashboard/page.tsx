'use client'

import LiveRefresh from '@/components/LiveRefresh'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { SOURCES, api, fmtDate, money } from '@/components/pms/shared'

interface Guest { id: string; code: string; kind: 'arrival' | 'departure' | 'stayover'; name: string; room: string; source: string; status: string; checkIn: string; checkOut: string; nights: number; eta: string | null; balance: number; roomReady: boolean | null }
interface Dash {
  hotel: string; today: string
  totals: { arrivals: number; departures: number; stayovers: number; rooms: number; occupied: number; blocked: number; free: number; pct: number }
  guests: { arrivals: Guest[]; departures: Guest[]; stayovers: Guest[] }
  needs: { emails: number; escalations: number; payments: number; balancesDue: number; roomsNotReady: number; urgentMaintenance: number }
  activity: { booked: number; cancelled: number; roomNights: number; revenue: number }
  next14: { night: string; occ: number; blocked: number; pct: number }[]
  avgRate: number | null
  channels: Record<string, number>
  coming: { id: string; code: string; name: string; checkIn: string; nights: number; room: string; source: string; due: boolean }[]
  bar: { openTabs: number; paidToday: number }
  checkins: { id: string; code: string; name: string; checkIn: string; room: string; status: 'done' | 'opened' | 'sent' | 'not_sent'; checkedIn: boolean }[]
  board: { id: string; name: string; state: 'occupied' | 'arriving' | 'departing' | 'turnover' | 'blocked' | 'free'; guest: string | null; reservationId: string | null; clean: string | null }[]
}
interface Weather { now: { temp: number; code: number }; days: { date: string; code: number; max: number; min: number; rain: number }[]; place?: string }
interface Cash { totals: { room: Record<string, number>; bar: Record<string, number>; ota: Record<string, number>; all: Record<string, number> } }

const VIOLET = 'var(--e-5e3d8f)', MAROON = 'var(--e-7b2333)', INK = 'var(--e-2a2333)', MUTE = 'var(--e-6b6478)', LINE = 'var(--e-e6dff0)', LAV = 'var(--e-ece6f5)', LAV_M = 'var(--e-f5e6e9)', LAV_RULE = 'var(--e-d6c9ea)'
const CHAN: Record<string, string> = { booking_com: 'var(--e-2f5fb5)', airbnb: 'var(--e-c94f5a)', expedia: 'var(--e-b8860b)', direct: 'var(--e-5e3d8f)', walk_in: 'var(--e-7d8a3c)', phone: 'var(--e-7d8a3c)', other: 'var(--e-8a8295)' }
// Sections, their width in the 4-column grid, and the default order.
const DEFAULT_ORDER = ['numbers', 'needs', 'money', 'rooms', 'arrivals', 'checkin', 'guests', 'nights', 'activity', 'channels', 'coming', 'weather']
const SPAN: Record<string, 'full' | 'half' | 'quarter'> = { numbers: 'full', rooms: 'full', arrivals: 'half', checkin: 'half', needs: 'half', money: 'half', guests: 'half', nights: 'half', activity: 'quarter', channels: 'quarter', coming: 'quarter', weather: 'quarter' }
// Money actually taken: OTA-collected and Pro Bono lines are not cash in hand.
const sum = (o?: Record<string, number>) => Object.entries(o ?? {}).filter(([k]) => k !== 'ota' && k !== 'pro_bono').reduce((s, [, n]) => s + Number(n || 0), 0)

function Card({ title, sub, children, accent, right }: { title: string; sub?: string; children: React.ReactNode; accent?: string; right?: React.ReactNode }) {
  return (
    // Editorial "lavender band": a soft violet title strip with a violet top rule (maroon for Needs you now), open body below.
    <section className="min-w-0">
      <div className="mb-1 flex min-h-[34px] items-center justify-between gap-2 px-2.5 py-1.5" style={{ background: accent === MAROON ? LAV_M : LAV, borderTop: `2px solid ${accent === MAROON ? MAROON : VIOLET}` }}>
        <h2 className="esc-band-title text-[15px]" style={{ color: INK }}>{title}</h2>
        {right ?? (sub && <span className="truncate text-[11.5px]" style={{ color: MUTE }}>{sub}</span>)}
      </div>
      <div className="px-2.5">{children}</div>
    </section>
  )
}

/** Dashboard: what needs you now and today's money (B), with the overview of Soirée's dashboard (A). */
export default function DashboardPage() {
  const [d, setD] = useState<Dash | null>(null)
  const [cash, setCash] = useState<Cash | null>(null)
  const [canMoney, setCanMoney] = useState(true)
  const [role, setRole] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [tab, setTab] = useState<'arrivals' | 'departures' | 'stayovers'>('arrivals')
  const [order, setOrder] = useState<string[]>(DEFAULT_ORDER)
  const [dragId, setDragId] = useState<string | null>(null)
  useEffect(() => {
    try { const l = JSON.parse(localStorage.getItem('esc-dashboard-order') ?? '[]'); if (Array.isArray(l) && l.length) setOrder(l.map(String)) } catch {}
    fetch('/api/preferences').then((r) => r.json()).then((j) => { const v = j.preferences?.pms_dashboard_order; if (Array.isArray(v) && v.length) setOrder(v.map(String)) }).catch(() => {})
  }, [])
  const [wx, setWx] = useState<Weather | null>(null)
  const [wxErr, setWxErr] = useState(false)
  const [note, setNote] = useState<Record<string, string>>({})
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
  useEffect(() => { fetch('/api/weather').then((r) => (r.ok ? r.json() : null)).then((j) => (j ? setWx(j) : setWxErr(true))).catch(() => setWxErr(true)) }, [])

  const load = useCallback(async () => {
    try {
      const dash = await api<Dash>('/api/pms/dashboard')
      setD(dash); setErr(null)
      // Money comes from the cash-up report — not for roles without Reports (Employee).
      const r = await fetch(`/api/pms/reports/payments?from=${dash.today}&to=${dash.today}&bar=1`)
      if (r.ok) { setCash(await r.json()); setCanMoney(true) } else setCanMoney(false)
    } catch (e) { setErr((e as Error).message) }
  }, [])
  useEffect(() => { load() }, [load]) // then LiveRefresh keeps it fresh (changes + every 30 s while visible)
  useEffect(() => { fetch('/api/shell').then((r) => r.json()).then((j) => setRole(j.role ?? null)).catch(() => {}) }, [])

  if (err) return <p className="text-sm text-red-600">{err}</p>
  if (!d) return <p className="text-sm" style={{ color: MUTE }}>Loading…</p>

  const emp = role === 'employee'
  const needs = [
    { n: d.needs.emails, label: 'Emails needing attention', icon: '✉', href: '/email' },
    { n: d.needs.escalations, label: 'Escalations', icon: '⚠', href: '/escalations' },
    { n: d.needs.payments, label: 'Payments to check', icon: '💳', href: '/payments' },
    { n: d.needs.balancesDue, label: 'Arrivals with a balance due', icon: '$', onClick: () => setTab('arrivals') },
    { n: d.needs.roomsNotReady, label: 'Arrival rooms not cleaned yet', icon: '✦', href: emp ? undefined : '/cleaning' },
    { n: d.needs.urgentMaintenance, label: 'Urgent maintenance', icon: '🛠', href: emp ? undefined : '/maintenance' },
  ]
  const needTotal = needs.reduce((s, x) => s + x.n, 0)
  const roomsToday = sum(cash?.totals.room)
  const barToday = sum(cash?.totals.bar)
  const tiles: { n: string | number; label: string; color: string; href?: string }[] = [
    { n: d.totals.arrivals, label: 'Arrivals', color: 'var(--e-2f7d4f)' },
    { n: d.totals.departures, label: 'Departures', color: 'var(--e-a8721a)' },
    { n: d.totals.stayovers, label: 'Stayovers', color: VIOLET },
    // Employees see the bar here instead of occupancy.
    ...(emp
      ? [{ n: money(d.bar.paidToday), label: 'Bar · paid today', color: INK }, { n: d.bar.openTabs, label: 'Open bar tabs', color: 'var(--e-2f7fb5)', href: '/pos' }]
      : [{ n: `${d.totals.occupied}/${d.totals.rooms}`, label: `Occupied tonight · ${d.totals.pct}%`, color: INK }, { n: d.totals.free, label: 'Free tonight', color: 'var(--e-2f7fb5)' }]),
  ]
  const list = d.guests[tab]
  const chanTotal = Object.values(d.channels).reduce((s, n) => s + n, 0)
  const long = new Date(`${d.today}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })

  const arrivalsByEta = [...d.guests.arrivals].sort((a, b) => (a.eta ?? '99:99').localeCompare(b.eta ?? '99:99'))
  const BOARD: Record<string, { bg: string; fg: string; label: string }> = {
    occupied: { bg: 'var(--e-ece6f5)', fg: VIOLET, label: 'In house' }, arriving: { bg: 'var(--e-e6f3ea)', fg: 'var(--e-27603d)', label: 'Arriving' },
    departing: { bg: 'var(--e-faf0dc)', fg: 'var(--e-7a5410)', label: 'Departing' }, turnover: { bg: 'var(--e-fdeedd)', fg: 'var(--e-8a4b12)', label: 'Out + in' },
    blocked: { bg: 'var(--e-efefef)', fg: '#555', label: 'Blocked' }, free: { bg: 'var(--e-f6f8f3)', fg: 'var(--e-4a5a22)', label: 'Free' },
  }
  const CK: Record<string, { bg: string; fg: string; label: string }> = {
    done: { bg: 'var(--e-e6f3ea)', fg: 'var(--e-27603d)', label: '✓ Done online' }, opened: { bg: 'var(--e-faf0dc)', fg: 'var(--e-7a5410)', label: 'Opened, not finished' },
    sent: { bg: 'var(--e-e8f0fb)', fg: 'var(--e-1f4f86)', label: 'Link sent' }, not_sent: { bg: 'var(--e-fbe9e9)', fg: 'var(--e-8f2a2f)', label: 'Not sent' },
  }
  const blocks: Record<string, React.ReactNode> = {
    rooms: (
      <Card title="Rooms today" right={<span className="text-[11.5px]" style={{ color: MUTE }}>{Object.entries(BOARD).map(([, v]) => v.label).join(' · ')}</span>}>
        <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8">
          {d.board.map((b, i) => {
            const st = BOARD[b.state]
            const inner = (
              <div className="h-full px-2 py-2" style={{ borderLeft: i % 8 === 0 ? 'none' : `1px solid ${LINE}`, borderBottom: `1px solid ${LINE}` }}>
                <div className="flex items-center justify-between gap-1">
                  <b className="truncate text-[13px]" style={{ color: INK }}>{b.name}</b>
                  {b.clean && <span title={`Cleaning: ${b.clean}`} className="text-[10.5px] font-medium" style={{ color: b.clean === 'clean' ? 'var(--e-27603d)' : b.clean === 'cleaning' ? 'var(--e-1f4f86)' : 'var(--e-8f2a2f)' }}>{b.clean === 'clean' ? '✓ clean' : b.clean === 'cleaning' ? '◐ cleaning' : '● dirty'}</span>}
                </div>
                <p className="mt-0.5 text-[11.5px] font-semibold" style={{ color: st.fg }}>{st.label}</p>
                <p className="truncate text-[11.5px]" style={{ color: MUTE }}>{b.guest ?? '—'}</p>
              </div>
            )
            return b.reservationId ? <Link key={b.id} href={`/pms/reservations/${b.reservationId}`} className="no-underline hover:opacity-90">{inner}</Link> : <div key={b.id}>{inner}</div>
          })}
        </div>
      </Card>
    ),
    arrivals: (
      <Card title="Arrival times · today" sub={`${arrivalsByEta.filter((a) => !a.eta).length} without a time`}>
        {arrivalsByEta.length === 0 ? <p className="py-1 text-[13px]" style={{ color: MUTE }}>No arrivals today.</p> : (
          <ul>
            {arrivalsByEta.map((g) => (
              <li key={g.id} className="flex items-center justify-between gap-2 py-1.5 text-[13px]" style={{ borderTop: `1px solid ${LINE}` }}>
                <span className="w-14 shrink-0 font-semibold" style={{ color: g.eta ? INK : 'var(--e-a8721a)' }}>{g.eta ?? '— : —'}</span>
                <Link href={`/pms/reservations/${g.id}`} className="min-w-0 flex-1 truncate no-underline hover:opacity-80" style={{ color: INK }}>{g.name} <span style={{ color: MUTE }}>· {g.room}</span></Link>
                {g.status === 'checked_in' ? <Pill bg="var(--e-e6f3ea)" fg="var(--e-27603d)">checked in</Pill>
                  : g.eta ? null
                  : note[g.id] ? <span className="text-[11.5px]" style={{ color: MUTE }}>{note[g.id]}</span>
                  : <button onClick={() => askEta(g.id)} className="shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium text-white" style={{ background: VIOLET }}>Ask time</button>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    ),
    checkin: (
      <Card title="Online check-in" sub="today and tomorrow">
        {d.checkins.length === 0 ? <p className="py-1 text-[13px]" style={{ color: MUTE }}>No arrivals today or tomorrow.</p> : (
          <ul>
            {d.checkins.map((c) => {
              const st = CK[c.status]
              return (
                <li key={c.id} className="flex items-center justify-between gap-2 py-1.5 text-[13px]" style={{ borderTop: `1px solid ${LINE}` }}>
                  <span className="w-12 shrink-0 text-[11.5px]" style={{ color: MUTE }}>{c.checkIn === d.today ? 'Today' : 'Tmrw'}</span>
                  <Link href={`/pms/reservations/${c.id}`} className="min-w-0 flex-1 truncate no-underline hover:opacity-80" style={{ color: INK }}>{c.name} <span style={{ color: MUTE }}>· {c.room}</span></Link>
                  <Pill bg={st.bg} fg={st.fg}>{c.checkedIn ? 'checked in' : st.label}</Pill>
                  {!c.checkedIn && c.status !== 'done' && (note[`ck-${c.id}`]
                    ? <span className="text-[11.5px]" style={{ color: MUTE }}>{note[`ck-${c.id}`]}</span>
                    : <button onClick={() => sendCheckin(c.id)} className="shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px]" style={{ border: `1px solid ${LINE}`, color: VIOLET }}>{c.status === 'not_sent' ? 'Send link' : 'Resend'}</button>)}
                </li>
              )
            })}
          </ul>
        )}
      </Card>
    ),
    numbers: (
      // Phone: one slim strip that scrolls sideways, so today's guests and the to-dos stay the main thing.
      <div className="flex overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:grid md:grid-cols-3 md:overflow-visible xl:grid-cols-5" style={{ background: LAV, borderTop: `2px solid ${VIOLET}` }}>
        {tiles.map((x, i) => {
          const body = (
            <div className="h-full min-w-[92px] shrink-0 px-3 py-2 md:min-w-0 md:px-4 md:py-3" style={{ borderLeft: i === 0 ? 'none' : `1px solid ${LAV_RULE}` }}>
              <p className="esc-figure text-[19px] leading-none md:text-[30px]" style={{ color: x.color }}>{x.n}</p>
              <p className="mt-1 truncate text-[10.5px] md:mt-1.5 md:text-[12px]" style={{ color: MUTE }}>{x.label}{x.href ? ' →' : ''}</p>
            </div>
          )
          return x.href ? <Link key={x.label} href={x.href} className="no-underline hover:opacity-90">{body}</Link> : <div key={x.label}>{body}</div>
        })}
      </div>
    ),
    needs: (
        <Card title="Needs you now" accent={MAROON} right={<span className="rounded-full px-2 text-[12px] font-semibold" style={{ background: needTotal ? 'var(--e-f5e6e9)' : 'var(--e-e9f4ec)', color: needTotal ? MAROON : 'var(--e-27603d)' }}>{needTotal || 'All clear ✓'}</span>}>
          <ul>
            {needs.map((x) => {
              const inner = (
                <>
                  <span className="flex items-center gap-2"><span aria-hidden className="w-4 text-center" style={{ color: x.n ? MAROON : 'var(--e-b3acbd)' }}>{x.icon}</span>{x.label}</span>
                  <b style={{ color: x.n ? MAROON : 'var(--e-b3acbd)' }}>{x.n}</b>
                </>
              )
              const cls = 'flex items-center justify-between py-1.5 text-[13px]'
              return (
                <li key={x.label} style={{ borderTop: `1px solid ${LINE}` }} className="first:border-t-0">
                  {x.href ? <Link href={x.href} className={`${cls} no-underline hover:opacity-80`} style={{ color: x.n ? INK : MUTE }}>{inner}</Link>
                    : x.onClick ? <button onClick={x.onClick} className={`${cls} w-full text-left`} style={{ color: x.n ? INK : MUTE }}>{inner}</button>
                    : <div className={cls} style={{ color: x.n ? INK : MUTE }}>{inner}</div>}
                </li>
              )
            })}
          </ul>
        </Card>
    ),
    money: (
        <Card title="Money today">
          <ul>
            <Tile label="Rooms · paid today" value={money(roomsToday)} />
            <Tile label="Bar · paid today" value={money(barToday)} />
            <Tile label="Total paid today" value={money(roomsToday + barToday)} />
            <Tile label="Open bar tabs" value={String(d.bar.openTabs)} href="/pos" />
          </ul>
        </Card>
    ),
    guests: (
        <Card title="Today's guests" right={
          <div className="flex rounded-full p-0.5 text-[12px]" style={{ border: `1px solid ${LINE}` }}>
            {(['arrivals', 'departures', 'stayovers'] as const).map((k) => (
              <button key={k} onClick={() => setTab(k)} className="rounded-full px-2.5 py-0.5 capitalize" style={tab === k ? { background: VIOLET, color: '#fff' } : { color: MUTE }}>{k} {d.guests[k].length}</button>
            ))}
          </div>
        }>
          {list.length === 0 ? <p className="py-2 text-[13px]" style={{ color: MUTE }}>No {tab} today.</p> : (
            <ul>
              {list.map((g) => (
                <li key={g.id} style={{ borderTop: `1px solid ${LINE}` }} className="first:border-t-0">
                  <Link href={`/pms/reservations/${g.id}`} className="flex items-center justify-between gap-2 py-1.5 text-[13px] no-underline hover:opacity-80" style={{ color: INK }}>
                    <span className="min-w-0 truncate"><b className="font-medium">{g.name}</b> <span style={{ color: MUTE }}>· {g.room} · {g.nights} n · {SOURCES[g.source] ?? g.source}</span></span>
                    <span className="flex shrink-0 gap-1">
                      {g.kind === 'arrival' && g.eta && <Pill bg="var(--e-e6f3ea)" fg="var(--e-27603d)">{g.status === 'checked_in' ? 'checked in' : `ETA ${g.eta}`}</Pill>}
                      {g.kind === 'arrival' && g.roomReady === false && <Pill bg="var(--e-fbe9e9)" fg="var(--e-8f2a2f)">room not ready</Pill>}
                      {g.kind === 'departure' && <Pill bg="var(--e-faf0dc)" fg="var(--e-7a5410)">{g.status === 'checked_out' ? 'checked out' : 'departs'}</Pill>}
                      {g.balance > 0 && <Pill bg="var(--e-fbe9e9)" fg="var(--e-8f2a2f)">due {money(g.balance)}</Pill>}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
    ),
    nights: (
        <Card title="Next 14 nights" sub={`${d.totals.rooms} rooms${d.avgRate ? ` · avg ${money(d.avgRate)} / night` : ''}`}>
          <div className="flex h-[110px] items-end gap-1">
            {d.next14.map((n) => (
              <div key={n.night} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${fmtDate(n.night, { weekday: 'short', day: 'numeric', month: 'short' })}: ${n.occ}/${d.totals.rooms} rooms${n.blocked ? `, ${n.blocked} blocked` : ''} (${n.pct}%)`}>
                <span className="text-[9.5px]" style={{ color: MUTE }}>{n.pct}%</span>
                <div className="w-full rounded-t" style={{ height: `${Math.max(3, n.pct)}%`, background: n.pct >= 100 ? MAROON : VIOLET, opacity: n.pct ? 1 : 0.25 }} />
                <span className="text-[9.5px]" style={{ color: MUTE }}>{Number(n.night.slice(8))}</span>
              </div>
            ))}
          </div>
        </Card>
    ),
    activity: (
        <Card title="Today's activity">
          <dl className="grid grid-cols-2 gap-y-1 text-[13px]">
            <dt style={{ color: MUTE }}>Booked today</dt><dd className="text-right font-medium">{d.activity.booked}</dd>
            <dt style={{ color: MUTE }}>Cancelled today</dt><dd className="text-right font-medium">{d.activity.cancelled}</dd>
            <dt style={{ color: MUTE }}>Room nights</dt><dd className="text-right font-medium">{d.activity.roomNights}</dd>
            {canMoney && <><dt style={{ color: MUTE }}>Booking value</dt><dd className="text-right font-medium">{money(d.activity.revenue)}</dd></>}
          </dl>
        </Card>
    ),
    channels: (
        <Card title="Where bookings come from" sub="next 30 days">
          {chanTotal === 0 ? <p className="text-[13px]" style={{ color: MUTE }}>No stays yet.</p> : (
            <>
              <div className="flex h-2.5 overflow-hidden rounded-full">
                {Object.entries(d.channels).map(([k, n]) => <div key={k} style={{ width: `${(n / chanTotal) * 100}%`, background: CHAN[k] ?? CHAN.other }} />)}
              </div>
              <ul className="mt-2 space-y-0.5 text-[12.5px]">
                {Object.entries(d.channels).sort((a, b) => b[1] - a[1]).map(([k, n]) => (
                  <li key={k} className="flex items-center justify-between"><span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: CHAN[k] ?? CHAN.other }} />{SOURCES[k] ?? k}</span><span style={{ color: MUTE }}>{n} · {Math.round((n / chanTotal) * 100)}%</span></li>
                ))}
              </ul>
            </>
          )}
        </Card>
    ),
    coming: (
        <Card title="Coming up" sub="next 14 days">
          {d.coming.length === 0 ? <p className="text-[13px]" style={{ color: MUTE }}>No arrivals.</p> : (
            <ul className="text-[12.5px]">
              {d.coming.slice(0, 7).map((c) => (
                <li key={c.id} style={{ borderTop: `1px solid ${LINE}` }} className="first:border-t-0">
                  <Link href={`/pms/reservations/${c.id}`} className="flex items-center justify-between gap-2 py-1 no-underline hover:opacity-80" style={{ color: INK }}>
                    <span className="min-w-0 truncate"><span style={{ color: MUTE }}>{fmtDate(c.checkIn, { weekday: 'short', day: 'numeric' })}</span> · {c.name} · {c.nights} n</span>
                    {c.due && <span title="Balance due" className="h-2 w-2 shrink-0 rounded-full" style={{ background: '#d6343b' }} />}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
    ),
    weather: (
        <Card title="Weather" sub={wx?.place ? wx.place : undefined}>
          {!wx ? <p className="text-[13px]" style={{ color: MUTE }}>{wxErr ? 'Weather is unavailable right now.' : 'Loading…'}</p> : (
            <>
              <div className="flex items-center gap-2">
                <span className="text-[26px] leading-none" aria-hidden>{sky(wx.now.code).icon}</span>
                <span><b className="text-[20px] font-semibold">{Math.round(wx.now.temp)}°</b> <span className="text-[12.5px]" style={{ color: MUTE }}>now · {sky(wx.now.code).text}</span></span>
              </div>
              <ul className="mt-2 text-[12.5px]">
                {wx.days.slice(1, 4).map((w) => (
                  <li key={w.date} className="flex items-center justify-between py-1" style={{ borderTop: `1px solid ${LINE}` }}>
                    <span className="w-20" style={{ color: MUTE }}>{fmtDate(w.date, { weekday: 'short', day: 'numeric' })}</span>
                    <span aria-hidden>{sky(w.code).icon}</span>
                    <span>{Math.round(w.max)}° <span style={{ color: MUTE }}>/ {Math.round(w.min)}°</span></span>
                    <span className="w-12 text-right" style={{ color: w.rain >= 40 ? 'var(--e-2f7fb5)' : MUTE }}>{w.rain}% 💧</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
    ),
  }
  // Employees don't get the money tiles, channel mix or coming up (bar takings are in their top row).
  const hidden = emp ? ['money', 'nights', 'channels', 'coming', 'checkin'] : []
  const ids = [...order.filter((id) => DEFAULT_ORDER.includes(id)), ...DEFAULT_ORDER.filter((id) => !order.includes(id))].filter((id) => !hidden.includes(id))
  function saveOrder(next: string[]) {
    setOrder(next)
    try { localStorage.setItem('esc-dashboard-order', JSON.stringify(next)) } catch {}
    fetch('/api/preferences', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'pms_dashboard_order', value: next }) }).catch(() => {})
  }
  function moveBlock(from: string, to: string) {
    if (from === to) return
    const next = ids.filter((x) => x !== from)
    next.splice(next.indexOf(to), 0, from)
    saveOrder(next)
  }
  function stepBlock(id: string, dir: -1 | 1) {
    const next = [...ids]; const i = next.indexOf(id); const j = i + dir
    if (j < 0 || j >= next.length) return
    ;[next[i], next[j]] = [next[j], next[i]]
    saveOrder(next)
  }

  return (
    <div className="w-full" style={{ color: INK }}>
      <LiveRefresh tables={['pms_reservations', 'pms_reservation_rooms', 'pms_blocks', 'room_cleaning', 'escalations', 'pms_checkins']} onChange={load} pollMs={30000} />
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="esc-title">Dashboard</h1>
          <p className="mt-2 text-[13px]" style={{ color: MUTE }}>{long}</p>
        </div>
        <button onClick={load} className="rounded-full px-3 py-1 text-[12.5px]" style={{ border: `1px solid ${LAV_RULE}`, background: LAV, color: VIOLET }}>↻ Refresh</button>
      </div>

      <p className="mb-2 text-[11.5px]" style={{ color: MUTE }}>Drag a section by its ⋮⋮ tab (or use ▲ ▼) to put it where you want. Your order is saved for you.</p>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {ids.map((id, i) => (
          <Movable key={id} id={id} span={SPAN[id]} first={i === 0} last={i === ids.length - 1} dragId={dragId} setDragId={setDragId} onMove={moveBlock} onStep={stepBlock}>
            {blocks[id]}
          </Movable>
        ))}
      </div>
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

/** A dashboard section with a tab on top: drag the ⋮⋮ to move it, or ▲ ▼ to step it. */
function Movable({ id, span, first, last, dragId, setDragId, onMove, onStep, children }: {
  id: string; span: 'full' | 'half' | 'quarter'; first: boolean; last: boolean; dragId: string | null; setDragId: (v: string | null) => void
  onMove: (from: string, to: string) => void; onStep: (id: string, dir: -1 | 1) => void; children: React.ReactNode
}) {
  const [over, setOver] = useState(false)
  const btn = 'flex h-5 w-5 items-center justify-center rounded-full text-[10px] leading-none hover:bg-black/5 disabled:opacity-25'
  const cols = span === 'full' ? 'md:col-span-2 xl:col-span-4' : span === 'half' ? 'md:col-span-2 xl:col-span-2' : ''
  return (
    <div
      // On a phone, today's guests and the to-do list come first, above the numbers strip.
      className={`group relative min-w-0 pt-2 ${cols} ${id === 'guests' || id === 'needs' ? 'max-md:-order-1' : ''} ${dragId === id ? 'opacity-50' : ''} [&>section]:h-full`}
      style={over && dragId && dragId !== id ? { outline: `2px dashed ${VIOLET}`, outlineOffset: 2, borderRadius: 14 } : undefined}
      onDragOver={(e) => { if (dragId) { e.preventDefault(); setOver(true) } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (dragId) onMove(dragId, id); setDragId(null) }}
    >
      <div className="absolute left-1/2 top-0 z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-full px-1.5 py-0.5 opacity-70 transition group-hover:opacity-100"
        style={{ background: 'var(--e-ece6f5)', color: VIOLET, border: '1px solid var(--e-d8cdea)' }}>
        <button disabled={first} onClick={() => onStep(id, -1)} className={btn} aria-label="Move up">▲</button>
        <span draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); setDragId(id) }} onDragEnd={() => setDragId(null)}
          title="Drag to move" className="cursor-grab select-none px-1 text-[12px] leading-none active:cursor-grabbing" aria-hidden="true">⋮⋮</span>
        <button disabled={last} onClick={() => onStep(id, 1)} className={btn} aria-label="Move down">▼</button>
      </div>
      {children}
    </div>
  )
}

function Tile({ label, value, href }: { label: string; value: string; href?: string }) {
  const body = (
    <span className="flex items-center justify-between py-1.5 text-[13px]" style={{ color: INK }}>
      <span>{label}{href ? ' →' : ''}</span><span className="esc-figure text-[18px]">{value}</span>
    </span>
  )
  return <li style={{ borderTop: `1px solid ${LINE}` }} className="first:border-t-0">{href ? <Link href={href} className="block no-underline hover:opacity-80">{body}</Link> : body}</li>
}

function Pill({ bg, fg, children }: { bg: string; fg: string; children: React.ReactNode }) {
  return <span className="rounded-full px-2 py-px text-[11px] font-medium" style={{ background: bg, color: fg }}>{children}</span>
}
