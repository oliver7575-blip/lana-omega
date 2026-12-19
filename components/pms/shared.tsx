'use client'

/** Shared bits for the Omega PMS pages (dense dark panel style, like the rest of Omega). */

const DAY = 86400000

/** Today's date at the hotel (Zipolite), not the browser's or the server's. */
export function hotelToday(tz = 'America/Mexico_City'): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

export function addDays(date: string, n: number): string {
  return new Date(new Date(date + 'T00:00:00Z').getTime() + n * DAY).toISOString().slice(0, 10)
}

export function nightsBetween(a: string, b: string): number {
  return Math.round((new Date(b + 'T00:00:00Z').getTime() - new Date(a + 'T00:00:00Z').getTime()) / DAY)
}

export function fmtDate(d: string, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }): string {
  return new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' })
}

export function weekday(d: string): string {
  return new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })
}

export function money(n: number | string | null | undefined): string {
  if (n == null || n === '') return '—'
  return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
}

export const SOURCES: Record<string, string> = {
  direct: 'Direct',
  walk_in: 'Walk-in',
  phone: 'Phone',
  booking_com: 'Booking.com',
  airbnb: 'Airbnb',
  expedia: 'Expedia',
  other: 'Other',
}

export const STATUS_STYLE: Record<string, string> = {
  pending_payment: 'bg-amber-500/15 text-amber-200',
  confirmed: 'bg-sky-500/15 text-sky-200',
  checked_in: 'bg-emerald-500/15 text-emerald-200',
  checked_out: 'bg-white/10 text-navy/70',
  cancelled: 'bg-red-500/15 text-red-300',
  no_show: 'bg-amber-500/15 text-amber-200',
}

export const SOURCE_BAR: Record<string, string> = {
  booking_com: 'bg-[#1f4fa3]',
  airbnb: 'bg-[#c9485b]',
  expedia: 'bg-[#b8860b]',
  direct: 'bg-[#2f7d5b]',
  walk_in: 'bg-[#6b5ca5]',
  phone: 'bg-[#6b5ca5]',
  other: 'bg-[#555]',
}

export function StatusPill({ status }: { status: string }) {
  return (
    <span className={`rounded px-1.5 py-0.5 text-[11px] ${STATUS_STYLE[status] ?? 'bg-white/10 text-navy/70'}`}>
      {status.replace(/_/g, ' ')}
    </span>
  )
}

export const input =
  'rounded-md border border-line bg-paper px-2 py-1 text-[13px] text-white placeholder:text-navy/40 focus:border-clay focus:outline-none'
export const btn = 'rounded-md bg-clay px-3 py-1 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50'
export const btnGhost = 'rounded-md border border-line px-3 py-1 text-[13px] text-navy hover:bg-white/5 disabled:opacity-50'

export function PmsTabs({ active }: { active: 'calendar' | 'reservations' | 'guests' | 'rates' | 'rooms' | 'channels' | 'reports' }) {
  const tabs: [string, string, string][] = [
    ['calendar', '/pms', 'Calendar'],
    ['reservations', '/pms/reservations', 'Reservations'],
    ['guests', '/pms/guests', 'Guests'],
    ['rates', '/pms/rates', 'Rates'],
    ['rooms', '/pms/rooms', 'Rooms & rate plans'],
    ['channels', '/pms/channels', 'Channels'],
    ['reports', '/pms/reports', 'Reports'],
  ]
  return (
    <div className="mb-4 flex gap-1 border-b border-line">
      {tabs.map(([key, href, label]) => (
        <a key={key} href={href}
          className={`-mb-px border-b-2 px-3 py-1.5 text-[13px] ${active === key ? 'border-clay text-white' : 'border-transparent text-navy/60 hover:text-white'}`}>
          {label}
        </a>
      ))}
    </div>
  )
}

export async function api<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((json as { error?: string }).error ?? `Request failed (${res.status})`)
  return json as T
}
