'use client'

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
  bar: { openTabs: number }
}
interface Weather { now: { temp: number; code: number }; days: { date: string; code: number; max: number; min: number; rain: number }[]; place?: string }
interface Cash { totals: { room: Record<string, number>; bar: Record<string, number>; ota: Record<string, number>; all: Record<string, number> } }

const VIOLET = '#5e3d8f', MAROON = '#7b2333', INK = '#2a2333', MUTE = '#6b6478', LINE = '#e6e0d6', CARD = '#ffffff'
const CHAN: Record<string, string> = { booking_com: '#2f5fb5', airbnb: '#c94f5a', expedia: '#b8860b', direct: '#5e3d8f', walk_in: '#7d8a3c', phone: '#7d8a3c', other: '#8a8295' }
const sum = (o?: Record<string, number>) => Object.values(o ?? {}).reduce((s, n) => s + Number(n || 0), 0)

function Card({ title, sub, children, accent, right }: { title: string; sub?: string; children: React.ReactNode; accent?: string; right?: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl p-4" style={{ background: CARD, border: `1px solid ${LINE}`, ...(accent ? { borderLeft: `4px solid ${accent}` } : {}) }}>
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 className="text-[13.5px] font-semibold" style={{ color: INK }}>{title}</h2>
        {right ?? (sub && <span className="truncate text-[11.5px]" style={{ color: MUTE }}>{sub}</span>)}
      </div>
      {children}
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
  const [wx, setWx] = useState<Weather | null>(null)
  const [wxErr, setWxErr] = useState(false)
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
  useEffect(() => { load(); const t = setInterval(load, 60_000); return () => clearInterval(t) }, [load])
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
  const tiles = [
    { n: d.totals.arrivals, label: 'Arrivals', color: '#2f7d4f' },
    { n: d.totals.departures, label: 'Departures', color: '#a8721a' },
    { n: d.totals.stayovers, label: 'Stayovers', color: VIOLET },
    { n: `${d.totals.occupied}/${d.totals.rooms}`, label: `Occupied tonight · ${d.totals.pct}%`, color: INK },
    { n: d.totals.free, label: 'Free tonight', color: '#2f7fb5' },
  ]
  const list = d.guests[tab]
  const chanTotal = Object.values(d.channels).reduce((s, n) => s + n, 0)
  const long = new Date(`${d.today}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })

  return (
    <div className="w-full" style={{ color: INK }}>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="esc-h1 text-[20px] font-semibold leading-tight tracking-tight">Dashboard</h1>
          <p className="text-[12.5px]" style={{ color: MUTE }}>{long} · updates every minute</p>
        </div>
        <button onClick={load} className="rounded-full px-3 py-1 text-[12.5px]" style={{ border: `1px solid ${LINE}`, background: CARD }}>↻ Refresh</button>
      </div>

      {/* B: needs you now + money */}
      <div className="grid gap-3 lg:grid-cols-2">
        <Card title="Needs you now" accent={MAROON} right={<span className="rounded-full px-2 text-[12px] font-semibold" style={{ background: needTotal ? '#f5e6e9' : '#e9f4ec', color: needTotal ? MAROON : '#27603d' }}>{needTotal || 'All clear ✓'}</span>}>
          <ul>
            {needs.map((x) => {
              const inner = (
                <>
                  <span className="flex items-center gap-2"><span aria-hidden className="w-4 text-center" style={{ color: x.n ? MAROON : '#b3acbd' }}>{x.icon}</span>{x.label}</span>
                  <b style={{ color: x.n ? MAROON : '#b3acbd' }}>{x.n}</b>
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
        <div className="grid grid-cols-2 gap-3">
          {canMoney ? (
            <>
              <Tile label="Rooms · paid today" value={money(roomsToday)} />
              <Tile label="Bar · paid today" value={money(barToday)} />
              <Tile label="Total paid today" value={money(roomsToday + barToday)} />
              <Tile label="Open bar tabs" value={String(d.bar.openTabs)} href="/pos" />
            </>
          ) : (
            <>
              <Tile label="Arrivals · Departures" value={`${d.totals.arrivals} · ${d.totals.departures}`} />
              <Tile label="In house" value={String(d.totals.stayovers + d.totals.arrivals)} />
              <Tile label="Free tonight" value={String(d.totals.free)} />
              <Tile label="Open bar tabs" value={String(d.bar.openTabs)} href="/pos" />
            </>
          )}
        </div>
      </div>

      {/* A: today's numbers */}
      <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {tiles.map((x) => (
          <div key={x.label} className="rounded-xl px-4 py-3" style={{ background: CARD, border: `1px solid ${LINE}` }}>
            <p className="text-[26px] font-semibold leading-none" style={{ color: x.color }}>{x.n}</p>
            <p className="mt-1.5 truncate text-[12px]" style={{ color: MUTE }}>{x.label}</p>
          </div>
        ))}
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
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
                      {g.kind === 'arrival' && g.eta && <Pill bg="#e6f3ea" fg="#27603d">{g.status === 'checked_in' ? 'checked in' : `ETA ${g.eta}`}</Pill>}
                      {g.kind === 'arrival' && g.roomReady === false && <Pill bg="#fbe9e9" fg="#8f2a2f">room not ready</Pill>}
                      {g.kind === 'departure' && <Pill bg="#faf0dc" fg="#7a5410">{g.status === 'checked_out' ? 'checked out' : 'departs'}</Pill>}
                      {g.balance > 0 && <Pill bg="#fbe9e9" fg="#8f2a2f">due {money(g.balance)}</Pill>}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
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
      </div>

      <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <Card title="Today's activity">
          <dl className="grid grid-cols-2 gap-y-1 text-[13px]">
            <dt style={{ color: MUTE }}>Booked today</dt><dd className="text-right font-medium">{d.activity.booked}</dd>
            <dt style={{ color: MUTE }}>Cancelled today</dt><dd className="text-right font-medium">{d.activity.cancelled}</dd>
            <dt style={{ color: MUTE }}>Room nights</dt><dd className="text-right font-medium">{d.activity.roomNights}</dd>
            {canMoney && <><dt style={{ color: MUTE }}>Booking value</dt><dd className="text-right font-medium">{money(d.activity.revenue)}</dd></>}
          </dl>
        </Card>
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
                    <span className="w-12 text-right" style={{ color: w.rain >= 40 ? '#2f7fb5' : MUTE }}>{w.rain}% 💧</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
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

function Tile({ label, value, href }: { label: string; value: string; href?: string }) {
  const body = (
    <div className="h-full rounded-xl px-4 py-3" style={{ background: CARD, border: `1px solid ${LINE}` }}>
      <p className="text-[12px]" style={{ color: MUTE }}>{label}</p>
      <p className="mt-1 text-[22px] font-semibold leading-tight" style={{ color: INK }}>{value}</p>
    </div>
  )
  return href ? <Link href={href} className="no-underline hover:opacity-90">{body}</Link> : body
}

function Pill({ bg, fg, children }: { bg: string; fg: string; children: React.ReactNode }) {
  return <span className="rounded-full px-2 py-px text-[11px] font-medium" style={{ background: bg, color: fg }}>{children}</span>
}
