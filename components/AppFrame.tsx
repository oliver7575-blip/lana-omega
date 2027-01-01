'use client'

import { Suspense, useEffect, useLayoutEffect, useState } from 'react'
import { visibleInterval } from '@/lib/visible-interval'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import LiveRefresh from './LiveRefresh'
import EnableNotifications from './EnableNotifications'
import WaitlistCalendar from './WaitlistCalendar'
import { applyEscalonTheme, setTheme, syncThemeFromAccount, useTheme } from '@/lib/theme'
import { HOLO_BG } from '@/components/cloudbeds/ui'
import {
  AlertIcon,
  DollarIcon,
  BedIcon,
  HammerIcon,
  SparkleIcon,
  ChatIcon,
  CalendarClockIcon,
  StarIcon,
  CardIcon,
  ListIcon,
  MailIcon,
  MenuIcon,
  SettingsIcon,
  ShareIcon,
  TemplateIcon,
  UsersIcon,
} from './Icons'

// Pages shown without the sidebar.
const BARE = ['/book/', '/pay/', '/checkin/', '/factura/', '/pms/invoices/', '/login', '/signup', '/forgot-password', '/reset-password', '/resend-confirmation', '/widget-test', '/cleaner']
// Older pages with plain markup get Beta's dark theme through .legacy-dark.
const LEGACY = ['/settings', '/staff', '/waitlist', '/integrations', '/automations']

interface ShellInfo {
  email: string
  readOnly?: boolean
  role?: string
  tenantName: string
  town?: string
  tenantId?: string
  tenants?: { id: string; name: string }[]
  pms?: 'cloudbeds' | 'lodgify' | 'omega' | null
  brand?: string
  pos?: boolean
  logoMode?: 'name' | 'logo' | 'both'
  logoV?: string
  unreadReservations: number
  unreadEmails: number
  unreadReviews: number
  paymentsAttention: number
  newEscalations: number
}

/** Phones, in Messages: a Dashboard button, and while a conversation is open a way back to the list. */
function MessagesNav({ dashHref, calHref }: { dashHref: string; calHref: string }) {
  const pathname = usePathname()
  const sp = useSearchParams()
  const q = sp.get('q')
  const pill = 'flex h-11 items-center rounded-full border border-line px-4 text-[15px] font-medium text-white no-underline active:scale-95'
  return (
    <div className="flex items-center gap-2">
      {pathname !== dashHref && <Link href={dashHref} className={pill}>Dashboard</Link>}
      {(pathname === '/pms/reservations' || pathname === '/reservations' || pathname === dashHref) && <Link href={calHref} className={pill}>Calendar</Link>}
      {pathname === '/inbox' && sp.get('c') && <Link href={q ? `/inbox?q=${encodeURIComponent(q)}` : '/inbox'} className={pill}>← Inbox</Link>}
    </div>
  )
}

export default function AppFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  // If React has to re-render the page from scratch it drops the attributes the head script put on <html>;
  // put the hotel's look back before the first paint (no flash of the Soirée blue).
  useLayoutEffect(() => {
    try {
      const el = document.documentElement
      let b = localStorage.getItem('brand') || ''
      if (location.hostname.indexOf('escalon') > -1) b = 'escalon'
      if (b && el.dataset.brand !== b) el.dataset.brand = b
      if (b === 'escalon') applyEscalonTheme(location.pathname)
    } catch {}
  }, [])
  // Escalón: moving between the panel (dark) and the Bar POS (light base) switches the base on the way.
  useEffect(() => { if (document.documentElement.dataset.brand === 'escalon') applyEscalonTheme(pathname) }, [pathname])
  const router = useRouter()
  const [info, setInfo] = useState<ShellInfo | null>(null)
  // Last menu seen in this browser, shown at once on the next page load (no flash of another hotel's menu).
  useEffect(() => {
    try { const c = sessionStorage.getItem('shell-cache'); if (c) setInfo((cur) => cur ?? (JSON.parse(c) as ShellInfo)) } catch {}
  }, [])
  const [open, setOpen] = useState(false)
  const [tick, setTick] = useState(0)
  const [switching, setSwitching] = useState(false)
  const theme = useTheme()
  const [peek, setPeek] = useState(false) // calendar full-screen: side menu slid out by hovering the left edge

  const bare = BARE.some((p) => pathname.startsWith(p))

  useEffect(() => {
    if (bare) return
    let stop = false
    const load = async () => {
      try {
        const res = await fetch('/api/shell', { cache: 'no-store' })
        if (res.ok && !stop) {
          const j = await res.json()
          setInfo(j)
          try { sessionStorage.setItem('shell-cache', JSON.stringify(j)) } catch {}
          // Per-hotel look (Lalo = brand green); remembered so the next page load has no flash.
          const brand = (j as { brand?: string }).brand ?? ''
          if (brand) document.documentElement.dataset.brand = brand
          else delete document.documentElement.dataset.brand
          // Escalón: dark D1 panel, light base kept for the Bar POS (the theme switch is hidden for it).
          if (brand === 'escalon') {
            applyEscalonTheme(window.location.pathname)
          } else {
            // Back from Escalón to another hotel: the staff member's own Dark / Light choice again.
            let saved = 'dark'
            try { saved = localStorage.getItem('theme') === 'light' ? 'light' : 'dark' } catch {}
            if (document.documentElement.dataset.theme !== saved && (saved === 'light' || document.documentElement.dataset.theme === 'light')) {
              document.documentElement.dataset.theme = saved
              window.dispatchEvent(new Event('soiree-theme'))
            }
          }
          try { if (brand) localStorage.setItem('brand', brand); else localStorage.removeItem('brand') } catch {}
        }
      } catch {
        // The sidebar still works without the badge.
      }
    }
    load()
    const t = visibleInterval(load, 60000)
    window.addEventListener('panel-brand-changed', load)
    return () => {
      window.removeEventListener('panel-brand-changed', load)
      stop = true
      t()
    }
  }, [bare, pathname, tick])

  useEffect(() => setOpen(false), [pathname])
  const [waitOpen, setWaitOpen] = useState(false)
  useEffect(() => { if (!bare) syncThemeFromAccount() }, [bare])

  // Full-screen calendar: the side menu slides out when the pointer touches the left edge of the window
  // and tucks away again once the pointer moves off it. It is a rounded panel inset like the calendar card, covering just the strip the calendar's
  // room column (and the Soirée wordmark above it) occupies, so it covers only that space.
  const isCalendar = pathname.startsWith('/cloudbeds/calendar')
  const focus = !bare
  // The reservations list and the dashboard keep the panel pinned open and moves the page content over instead.
  // Observers (laptop view) keep it pinned on the calendar too; mobile is unchanged.
  const pinned = !bare && (!isCalendar || !!info?.readOnly)
  useEffect(() => {
    if (!focus || pinned) { setPeek(false); return }
    const onMove = (e: MouseEvent) => {
      if (e.clientX <= 10) setPeek(true)
      else if (e.clientX > 180) setPeek(false)
    }
    const onLeave = () => setPeek(false)
    window.addEventListener('mousemove', onMove)
    document.documentElement.addEventListener('mouseleave', onLeave)
    return () => { window.removeEventListener('mousemove', onMove); document.documentElement.removeEventListener('mouseleave', onLeave) }
  }, [focus, pinned])

  // Guest-facing pages (booking page, payment pages) never show the staff panel.
  // Reservation slip opened as a popup over the calendar: just the page, no side menu.
  if (pathname.startsWith('/pms/reservations/') && pathname.endsWith('/popup')) return <div className="panel-content min-h-screen p-4">{children}</div>
  if (pathname.startsWith('/login') || pathname.startsWith('/cleaner') || pathname.startsWith('/book/') || pathname.startsWith('/pay/') || pathname.startsWith('/checkin/') || pathname.startsWith('/factura/') || pathname.startsWith('/pms/invoices/')) return <>{children}</>

  if (bare) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-paper px-6 py-10">
        <div className="w-full max-w-md">
          <div className="mb-8 text-center">
            <p className="mb-1 font-display italic text-clay">Lana · staff access</p>
            <h1 className="font-display text-4xl uppercase italic tracking-tight text-navy">Lana</h1>
          </div>
          <div className="legacy-panel rounded-2xl border border-line bg-white p-6 shadow-sm">{children}</div>
        </div>
      </main>
    )
  }

  const isInbox = pathname.startsWith('/inbox') || pathname.startsWith('/conversations')
  const isReservations = pathname.startsWith('/reservations')
  const legacy = LEGACY.some((p) => pathname.startsWith(p))
  // Pages that already draw their own Soirée-blue card.
  const selfStyled = pathname.startsWith('/cloudbeds') || pathname.startsWith('/reservations') || pathname.startsWith('/maintenance') || pathname.startsWith('/cleaning')

  // Multi-hotel logins: switch hotel, then reload so every page and the live
  // updates follow the newly selected hotel.
  async function switchHotel(tenantId: string) {
    if (!tenantId || tenantId === info?.tenantId) return
    setSwitching(true)
    try {
      const res = await fetch('/api/tenants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenantId }),
      })
      if (!res.ok) {
        const text = await res.text()
        let msg = 'Could not switch hotel'
        try {
          msg = (JSON.parse(text) as { error?: string }).error ?? msg
        } catch {}
        alert(msg)
        setSwitching(false)
        return
      }
      // Hotel-specific pages (a conversation, a task…) don't exist in the other hotel, so always land on the Dashboard.
      window.location.assign('/')
    } catch {
      alert('Could not switch hotel')
      setSwitching(false)
    }
  }

  async function signOut() {
    await createClient().auth.signOut()
    router.push('/login')
    router.refresh()
  }

  // Settings, Integrations, Templates, Costs, Rooms & rate plans: Owner only — hidden for everyone else.
  const notOwner = !!info && info.role !== 'owner'
  // Employee: below Admin — no Maintenance, Cleaning, Shifts & payroll, Staff, Settings, Costs, Templates, Rooms & rate plans or Reports.
  const isEmployee = info?.role === 'employee'
  const ownerBlocked = notOwner && (pathname.startsWith('/settings') || pathname.startsWith('/integrations') || pathname.startsWith('/developers') || pathname.startsWith('/pms/channels'))
  const ownerOnlyNote = (
    <div className="mx-auto mt-16 max-w-md text-center">
      <p className="text-lg font-semibold text-white">Owner only</p>
      <p className="mt-1 text-sm text-navy/60">Settings and Integrations can only be opened by the hotel&apos;s Owner.</p>
    </div>
  )
  const item = (href: string, label: string, Icon: typeof MailIcon, active: boolean, badge?: number) => (
    <Link
      href={href}
      className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${
        active ? 'esc-nav-on bg-white/[0.05] text-white' : 'text-navy/80 hover:bg-white/[0.03] hover:text-navy'
      }`}
    >
      <Icon className="shrink-0 opacity-80" />
      {/* A long "A/B" label (e.g. Maintenance/Cleaning) goes on two tidy lines instead of being squeezed. */}
      {label.includes('/') ? (
        <span className="flex-1 leading-[1.15]">
          <span className="block">{label.split('/')[0]} /</span>
          <span className="block">{label.split('/').slice(1).join('/')}</span>
        </span>
      ) : (
        <span className="flex-1">{label}</span>
      )}
      {badge ? (
        <span className="min-w-[1.25rem] rounded-full bg-[#ef4d3f] px-1.5 text-center text-[11px] font-semibold leading-5 text-white">
          {badge}
        </span>
      ) : null}
    </Link>
  )

  // Escalón's editorial menu link: plain text, violet edge + violet text on the open page.
  const escItem = (href: string, label: string, active: boolean, badge?: number) => (
    <Link key={href} href={href} className={`esc-menu-item ${active ? 'esc-menu-on' : ''}`}>
      <span>{label}</span>
      {badge ? <span className="flex h-[18px] min-w-[1.1rem] items-center justify-center rounded-full bg-[#ef4d3f] px-1.5 text-[10.5px] font-semibold text-white">{badge}</span> : null}
    </Link>
  )
  const sub = (href: string, label: string, active: boolean, badge?: number) => (
    <Link
      href={href}
      className={`flex items-center justify-between rounded-lg py-1 pl-3 pr-3 text-[12px] transition ${
        active ? 'esc-sub-on text-white' : 'text-navy/70 hover:text-navy'
      }`}
    >
      <span>{label}</span>
      {badge ? (
        <span className="flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-[#ef4d3f] px-1.5 text-[11px] font-semibold text-white">
          {badge}
        </span>
      ) : null}
    </Link>
  )

  const sidebar = (
    <nav className={`flex h-full flex-col overflow-y-auto overscroll-contain [scrollbar-width:thin] ${focus ? 'pb-5 pl-[11px] pr-3 pt-[15px]' : 'px-3 py-6'}`}>
      {focus ? (
        // Same hotel wordmark (the current hotel's name), in the same spot, as the calendar header underneath (centred over its 149px room column).
        <div className={`mb-4 flex shrink-0 items-center justify-center ${info?.logoMode && info.logoMode !== 'name' && info.logoV ? 'w-full px-2 pt-1' : 'h-10'}`} style={info?.logoMode && info.logoMode !== 'name' && info.logoV ? undefined : { width: 165 }}>
          {info?.logoMode && info.logoMode !== 'name' && info.logoV ? (
            // The hotel's own logo (Settings → Panel logo): alone, or beside the name.
            <Link href="/" className="flex w-full items-center justify-center gap-2 no-underline">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/panel-logo-img?v=${info.logoV}`} alt={info.logoMode === 'logo' ? info.tenantName : ''}
                className={info.logoMode === 'logo' ? 'h-auto max-h-[64px] w-auto max-w-[78%] object-contain' : 'h-10 max-w-[48px] shrink-0 object-contain'} />
              {info.logoMode === 'both' && <span className="truncate font-display text-[24px] font-semibold italic leading-none tracking-tight text-white">{info.tenantName}</span>}
            </Link>
          ) : (
            <Link href="/" className="font-display text-[40px] font-semibold italic leading-none tracking-tight text-white">{info?.tenantName ?? '\u00a0'}</Link>
          )}
        </div>
      ) : null}
      <div className={`${focus ? 'mb-4' : 'mb-8'} text-center`}>
        {/* Escalón (Violeta look): maroon mark + the name in its serif, left-aligned. */}
        {!focus && info?.brand === 'escalon' && (
          <Link href="/" className="esc-logo flex items-center gap-2.5 px-2 text-left">
            {info.logoMode === 'logo' && info.logoV ? (
              // Logo only: it takes the whole spot.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/panel-logo-img?v=${info.logoV}`} alt={info.tenantName} className="max-h-[52px] max-w-[190px] object-contain" />
            ) : (
              <>
                {info.logoMode === 'both' && info.logoV ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`/api/panel-logo-img?v=${info.logoV}`} alt="" className="h-[38px] max-w-[64px] shrink-0 object-contain" />
                ) : (
                  <span aria-hidden className="h-[34px] w-[34px] shrink-0 rounded-md" style={{ background: '#7b2333', border: '2px solid #5e3d8f' }} />
                )}
                <span>
                  <span className="block font-display text-[20px] leading-tight text-white">{info.tenantName}</span>
                  <span className="block text-[11px] text-navy/60">{info.town ?? ''} · PMS</span>
                </span>
              </>
            )}
          </Link>
        )}
        {!focus && info?.brand !== 'escalon' && <p className="font-display text-base italic text-clay">Lana · admin</p>}
        {!focus && info?.brand !== 'escalon' && (
          <p className="font-display text-[23px] uppercase italic tracking-tight text-white">
            {info?.tenantName ?? '\u00a0'}
          </p>
        )}
        {info?.tenants && (info.tenants.length > 1 || info.readOnly) && (
          <select
            aria-label="Switch hotel"
            value={info.tenantId ?? ''}
            disabled={switching}
            onChange={(e) => switchHotel(e.target.value)}
            className="mt-2 w-full rounded-md border border-line bg-paper px-2 py-1 text-[12px] text-navy focus:outline-none"
          >
            {info.tenants.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
            {info.readOnly && (
              <option value="" disabled>
                Escalón
              </option>
            )}
          </select>
        )}
        {switching && <p className="mt-1 text-[11px] text-navy/60">Switching…</p>}
      </div>

      {!info ? (
        // Until we know which hotel this is, show no menu rather than another hotel's.
        <div className="min-h-[200px]" aria-busy="true" />
      ) : info.brand === 'escalon' ? (
        // Escalón: the editorial menu — groups under lavender bands (like the dashboard's sections), plain links, violet edge on the open page.
        <div className="esc-menu">
          {[
            { band: 'PMS', items: [
              escItem('/pms/dashboard', 'Dashboard', pathname.startsWith('/pms/dashboard')),
              escItem('/pms', 'Calendar', pathname === '/pms'),
              escItem('/pms/reservations', 'Reservations', pathname.startsWith('/pms/reservations')),
              escItem('/pms/guests', 'Guests', pathname.startsWith('/pms/guests')),
              escItem('/pms/rates', 'Rates', pathname.startsWith('/pms/rates')),
              !notOwner && escItem('/pms/rooms', 'Rooms & rate plans', pathname.startsWith('/pms/rooms')),
              !isEmployee && escItem('/pms/reports', 'Reports', pathname.startsWith('/pms/reports')),
              escItem('/pms/facturas', 'Facturas', pathname.startsWith('/pms/facturas')),
            ] },
            { band: 'Guests', items: [
              escItem('/inbox', 'Messages', isInbox),
              !info?.readOnly && escItem('/email', 'Email', pathname === '/email', info?.unreadEmails),
              !info?.readOnly && escItem('/escalations', 'Escalations', pathname.startsWith('/escalations'), info?.newEscalations),
              !info?.readOnly && escItem('/reviews', 'Reviews', pathname.startsWith('/reviews'), info?.unreadReviews),
              <button key="waitlist" type="button" onClick={() => { setOpen(false); setWaitOpen(true) }} className={`esc-menu-item ${waitOpen || pathname.startsWith('/waitlist') ? 'esc-menu-on' : ''}`}><span>Waitlist</span></button>,
            ] },
            { band: 'Operations', items: [
              !info?.readOnly && escItem('/payments', 'Payments', pathname.startsWith('/payments'), info?.paymentsAttention),
              !info?.readOnly && info?.pos && escItem('/pos', 'Bar POS', pathname.startsWith('/pos')),
              !isEmployee && escItem('/maintenance', 'Maintenance', pathname.startsWith('/maintenance')),
              !isEmployee && escItem('/cleaning', 'Cleaning', pathname.startsWith('/cleaning')),
              !info?.readOnly && !isEmployee && escItem('/shifts', 'Shifts & payroll', pathname.startsWith('/shifts')),
            ] },
            { band: 'Admin', items: [
              !info?.readOnly && !notOwner && escItem('/automations', 'Templates', pathname.startsWith('/automations')),
              !info?.readOnly && !notOwner && escItem('/integrations', 'Integrations', pathname.startsWith('/integrations')),
              !info?.readOnly && !notOwner && escItem('/pms/channels', 'Channels', pathname.startsWith('/pms/channels')),
              !info?.readOnly && !isEmployee && escItem('/staff', 'Staff', pathname.startsWith('/staff')),
              !info?.readOnly && !notOwner && escItem('/costs', 'Costs', pathname.startsWith('/costs')),
              !info?.readOnly && !notOwner && escItem('/settings', 'Settings', pathname.startsWith('/settings')),
            ] },
          ].map((g) => {
            const items = g.items.filter(Boolean)
            if (!items.length) return null
            return (
              <div key={g.band} className="mb-3">
                <div className="esc-menu-band">{g.band}</div>
                {items}
              </div>
            )
          })}
        </div>
      ) : (
      <>
      <div className="space-y-1">
        {info?.pms === 'omega' ? (
          <>
            {/* The PMS menu lives only here (no tab row on the pages). */}
            {item('/pms', 'PMS', BedIcon, false)}
            <div className="ml-8 border-l border-line pl-2">
              {sub('/pms/dashboard', 'Dashboard', pathname.startsWith('/pms/dashboard'))}
              {sub('/pms', 'Calendar', pathname === '/pms')}
              {sub('/pms/reservations', 'Reservations', pathname.startsWith('/pms/reservations'))}
              {sub('/pms/guests', 'Guests', pathname.startsWith('/pms/guests'))}
              {sub('/pms/rates', 'Rates', pathname.startsWith('/pms/rates'))}
              {!notOwner && sub('/pms/rooms', 'Rooms & rate plans', pathname.startsWith('/pms/rooms'))}
              {!isEmployee && sub('/pms/reports', 'Reports', pathname.startsWith('/pms/reports'))}
              {sub('/pms/facturas', 'Facturas', pathname.startsWith('/pms/facturas'))}
            </div>
          </>
        ) : (
          <>
            {item('/cloudbeds', info?.pms === 'lodgify' ? 'Lodgify' : 'Cloudbeds', BedIcon, pathname.startsWith('/cloudbeds'))}
            <div className="ml-8 border-l border-line pl-2">
              {sub('/cloudbeds', 'Dashboard', pathname === '/cloudbeds')}
              {sub('/cloudbeds/calendar', 'Calendar', pathname.startsWith('/cloudbeds/calendar'))}
              {sub('/reservations', 'Reservations', isReservations, info?.unreadReservations)}
            </div>
          </>
        )}
        {item('/inbox', 'Messages', ChatIcon, isInbox)}
        {!info?.readOnly && item('/email', 'Email', MailIcon, pathname === '/email', info?.unreadEmails)}
        {!info?.readOnly && item('/escalations', 'Escalations', AlertIcon, pathname.startsWith('/escalations'), info?.newEscalations)}
        {!info?.readOnly && item('/payments', 'Payments', CardIcon, pathname.startsWith('/payments'), info?.paymentsAttention)}
        {!info?.readOnly && !notOwner && item('/automations', 'Templates', TemplateIcon, pathname.startsWith('/automations'))}
        {/* Integrations (and Channels under it): Owner only — hidden for every other role. */}
        {!info?.readOnly && !notOwner && item('/integrations', 'Integrations', ShareIcon, pathname.startsWith('/integrations'))}
        {!info?.readOnly && !notOwner && info?.pms === 'omega' && <div className="ml-8 border-l border-line pl-2">
          {sub('/pms/channels', 'Channels', pathname.startsWith('/pms/channels'))}
        </div>}
        {info?.brand === 'lalo'
          ? !info?.readOnly && item('/sales', 'Sales', DollarIcon, pathname.startsWith('/sales'))
          : !info?.readOnly && item('/reviews', 'Reviews', StarIcon, pathname.startsWith('/reviews'), info?.unreadReviews)}
        {!isEmployee && item('/maintenance', 'Maintenance', HammerIcon, pathname.startsWith('/maintenance'))}
        {!isEmployee && item('/cleaning', 'Cleaning', SparkleIcon, pathname.startsWith('/cleaning'))}
        {!info?.readOnly && !isEmployee && info?.pms === 'omega' && item('/shifts', 'Shifts & payroll', CalendarClockIcon, pathname.startsWith('/shifts'))}
        {!info?.readOnly && info?.pos && item('/pos', 'Bar POS', DollarIcon, pathname.startsWith('/pos'))}
      </div>

      <div className="my-4 border-t border-line" />
      </>
      )}

      <div className="space-y-1">
        {info?.brand !== 'escalon' && <>
        {/* Waitlist opens as a popup calendar (the /waitlist page shows the same thing). */}
        <button type="button" onClick={() => { setOpen(false); setWaitOpen(true) }}
          className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition ${waitOpen || pathname.startsWith('/waitlist') ? 'esc-nav-on bg-white/[0.05] text-white' : 'text-navy/80 hover:bg-white/[0.03] hover:text-navy'}`}>
          <ListIcon className="shrink-0 opacity-80" />
          <span className="flex-1">Waitlist</span>
        </button>
        {!info?.readOnly && !isEmployee && item('/staff', 'Staff', UsersIcon, pathname.startsWith('/staff'))}
        {!info?.readOnly && !notOwner && item('/costs', 'Costs', DollarIcon, pathname.startsWith('/costs'))}
        {!info?.readOnly && !notOwner && item('/settings', 'Settings', SettingsIcon, pathname.startsWith('/settings'))}
        </>}
        <EnableNotifications compact />
        {info?.brand !== 'escalon' && <div className="flex justify-center pb-2 pt-2" role="group" aria-label="Theme">
          <div className="inline-flex rounded-full border border-line p-[2px]">
            {([['dark', 'Dark'], ['light', 'Light']] as const).map(([v, label]) => (
              <button key={v} onClick={() => setTheme(v)} aria-pressed={theme === v} title={`${label} mode`}
                className={`flex h-[22px] items-center rounded-full px-3 text-[11px] transition ${theme === v ? 'bg-white/10 font-semibold text-white' : 'text-navy/60 hover:text-navy'}`}>
                {label}
              </button>
            ))}
          </div>
        </div>}
      </div>

      <div className="mt-auto border-t border-line pt-5">
        <p className="truncate text-xs text-navy/70">{info?.email ?? ''}</p>
        <button onClick={signOut} className="mt-1.5 text-xs text-clay hover:underline">
          Sign out
        </button>
      </div>
    </nav>
  )

  return (
    <div className="min-h-screen bg-paper md:flex">
      <LiveRefresh tables={['messages', 'escalations']} onChange={() => setTick((t) => t + 1)} pollMs={60000} />
      {/* Mobile top bar */}
      <div className="flex items-center justify-between border-b border-line px-4 py-3 md:hidden">
        {['/inbox', '/pms', '/cloudbeds/calendar', '/pms/reservations', '/reservations', '/pms/dashboard', '/cloudbeds'].includes(pathname) ? (
          <Suspense fallback={null}><MessagesNav dashHref={info?.pms === 'omega' ? '/pms/dashboard' : '/cloudbeds'} calHref={info?.pms === 'omega' ? '/pms' : '/cloudbeds/calendar'} /></Suspense>
        ) : info?.brand === 'escalon' ? (
          <Link href="/" className="flex items-center gap-2">
            {info.logoMode !== 'name' && info.logoV ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/panel-logo-img?v=${info.logoV}`} alt={info.logoMode === 'logo' ? info.tenantName : ''} className="h-[28px] max-w-[120px] object-contain" />
            ) : (
              <span aria-hidden className="h-[26px] w-[26px] rounded-md" style={{ background: '#7b2333', border: '2px solid #5e3d8f' }} />
            )}
            {info.logoMode !== 'logo' && <span className="font-display text-[19px] text-white">{info.tenantName}</span>}
          </Link>
        ) : (
          <p className="font-display text-lg italic text-clay">
            Lana · admin{info?.tenants && info.tenants.length > 1 ? ` · ${info.tenantName}` : ''}
          </p>
        )}
        <button
          onClick={() => setOpen(true)}
          aria-label="Open menu"
          className="esc-menu-btn relative flex h-11 w-11 items-center justify-center rounded-full border border-blue-400/50 bg-blue-500/15 text-blue-500 active:scale-95"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="4" y="4" width="6" height="6" rx="1.5" />
            <rect x="14" y="4" width="6" height="6" rx="1.5" />
            <rect x="4" y="14" width="6" height="6" rx="1.5" />
            <rect x="14" y="14" width="6" height="6" rx="1.5" />
          </svg>
          {(info?.unreadReservations ?? 0) + (info?.unreadEmails ?? 0) + (info?.unreadReviews ?? 0) + (info?.paymentsAttention ?? 0) + (info?.newEscalations ?? 0) > 0 && (
            <span className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-paper bg-red-500" />
          )}
        </button>
      </div>
      {open && <div className="fixed inset-0 z-30 bg-black/60 md:hidden" onClick={() => setOpen(false)} />}
      {waitOpen && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-3" onClick={(e) => { if (e.target === e.currentTarget) setWaitOpen(false) }}>
          <WaitlistCalendar onClose={() => setWaitOpen(false)} />
        </div>
      )}
      {focus && (
        <span className={`pointer-events-none fixed left-0 top-1/2 z-50 h-16 w-[3px] -translate-y-1/2 rounded-r-full bg-white/30 transition-opacity ${peek || pinned ? 'opacity-0' : 'opacity-100'}`} aria-hidden="true" />
      )}
      <aside
        style={focus ? { background: HOLO_BG } : undefined}
        className={`fixed inset-y-0 left-0 z-40 w-72 border-r border-line bg-surface transition-transform duration-200 ${
          focus
            ? // On the calendar the menu is a floating panel with the same rounded shape as the calendar card:
              // inset 12px from the window edge, 161px wide (just the room-column strip), sliding in over it.
              `md:inset-y-3 md:left-3 md:z-50 md:w-[178px] md:overflow-hidden md:rounded-2xl md:border md:border-[#8fb4ff]/25 ${
                peek || pinned ? 'md:translate-x-0 md:shadow-[0_18px_50px_rgba(0,0,0,.5)]' : 'md:-translate-x-[calc(100%+24px)]'
              } ${open ? 'translate-x-0' : '-translate-x-full'}`
            : `md:sticky md:top-0 md:h-screen md:w-52 md:shrink-0 md:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`
        }`}
      >
        {sidebar}
      </aside>

      {/* overflow-x-clip: nothing on a page can make the whole screen wider than the phone (wide tables scroll inside their own box). */}
      <div className={`panel-content min-w-0 flex-1 overflow-x-clip ${pinned ? 'md:pl-[192px]' : ''}`}>
        {ownerBlocked ? (
          <div className="p-2 md:p-3"><div className="min-h-[calc(100vh-1.5rem)] rounded-2xl p-5" style={{ background: HOLO_BG }}>{ownerOnlyNote}</div></div>
        ) : selfStyled ? (
          children
        ) : (
          // Every other page sits in the same Soirée-blue card as the calendar.
          <div className="p-2 md:p-3">
            <div className={`min-h-[calc(100vh-1.5rem)] min-w-0 rounded-2xl p-4 text-[#eaf0fb] antialiased md:p-5 ${legacy ? 'legacy-dark' : ''}`} style={{ background: HOLO_BG }}>
              {children}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
