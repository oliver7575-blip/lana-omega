'use client'

import { useEffect, useState } from 'react'
import { visibleInterval } from '@/lib/visible-interval'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import LiveRefresh from './LiveRefresh'
import EnableNotifications from './EnableNotifications'
import { setTheme, syncThemeFromAccount, useTheme } from '@/lib/theme'
import { HOLO_BG } from '@/components/cloudbeds/ui'
import {
  AlertIcon,
  DollarIcon,
  BedIcon,
  HammerIcon,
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
const BARE = ['/login', '/signup', '/forgot-password', '/reset-password', '/resend-confirmation', '/widget-test', '/cleaner', '/checkin']
// Older pages with plain markup get Beta's dark theme through .legacy-dark.
const LEGACY = ['/settings', '/staff', '/waitlist', '/integrations', '/automations']

interface ShellInfo {
  email: string
  readOnly?: boolean
  role?: string
  tenantName: string
  tenantId?: string
  tenants?: { id: string; name: string }[]
  pms?: 'cloudbeds' | 'lodgify' | null
  brand?: string
  unreadReservations: number
  unreadEmails: number
  unreadReviews: number
  paymentsAttention: number
  newEscalations: number
}

export default function AppFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const [info, setInfo] = useState<ShellInfo | null>(null)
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
          // Per-hotel look (Lalo = brand green); remembered so the next page load has no flash.
          const brand = (j as { brand?: string }).brand ?? ''
          if (brand) document.documentElement.dataset.brand = brand
          else delete document.documentElement.dataset.brand
          try { if (brand) localStorage.setItem('brand', brand); else localStorage.removeItem('brand') } catch {}
        }
      } catch {
        // The sidebar still works without the badge.
      }
    }
    load()
    const t = visibleInterval(load, 60000)
    return () => {
      stop = true
      t()
    }
  }, [bare, pathname, tick])

  useEffect(() => setOpen(false), [pathname])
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

  if (pathname.startsWith('/login') || pathname.startsWith('/cleaner') || pathname.startsWith('/checkin')) return <>{children}</>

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
  const selfStyled = pathname.startsWith('/cloudbeds') || pathname.startsWith('/reservations') || pathname.startsWith('/maintenance')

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
      window.location.assign('/cloudbeds')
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

  // Settings and Integrations: Owner only. Admins see them greyed out, with no link.
  const notOwner = !!info && info.role !== 'owner'
  const ownerItem = (href: string, label: string, Icon: typeof MailIcon, active: boolean) => notOwner ? (
    <span title="Owner only" aria-disabled="true" className="flex cursor-not-allowed select-none items-center gap-3 rounded-lg px-3 py-2 text-sm text-navy/30">
      <Icon className="shrink-0 opacity-40" />
      <span className="flex-1">{label}</span>
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
    </span>
  ) : item(href, label, Icon, active)
  const ownerBlocked = notOwner && (pathname.startsWith('/settings') || pathname.startsWith('/integrations'))
  const item = (href: string, label: string, Icon: typeof MailIcon, active: boolean, badge?: number) => (
    <Link
      href={href}
      className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${
        active ? 'bg-white/[0.05] text-white' : 'text-navy/80 hover:bg-white/[0.03] hover:text-navy'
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

  const sub = (href: string, label: string, active: boolean, badge?: number) => (
    <Link
      href={href}
      className={`flex items-center justify-between rounded-lg py-1 pl-3 pr-3 text-[12px] transition ${
        active ? 'text-white' : 'text-navy/70 hover:text-navy'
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
    <nav className={`flex h-full flex-col ${focus ? 'pb-5 pl-[11px] pr-3 pt-[15px]' : 'px-3 py-6'}`}>
      {focus ? (
        // Same hotel wordmark (the current hotel's name), in the same spot, as the calendar header underneath (centred over its 149px room column).
        <div className="mb-4 flex h-10 shrink-0 items-center justify-center" style={{ width: 165 }}>
          <Link href="/cloudbeds" className="font-display text-[40px] font-semibold italic leading-none tracking-tight text-white">{info?.tenantName ?? '\u00a0'}</Link>
        </div>
      ) : null}
      <div className={`${focus ? 'mb-4' : 'mb-8'} text-center`}>
        {!focus && <p className="font-display text-base italic text-clay">Lana · admin</p>}
        {!focus && (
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

      <div className="space-y-1">
        {item('/cloudbeds', 'PMS', BedIcon, pathname.startsWith('/cloudbeds'))}
        <div className="ml-8 border-l border-line pl-2">
          {sub('/cloudbeds', 'Dashboard', pathname === '/cloudbeds')}
          {sub('/cloudbeds/calendar', 'Calendar', pathname.startsWith('/cloudbeds/calendar'))}
          {sub('/reservations', 'Reservations', isReservations, info?.unreadReservations)}
        </div>
        {item('/inbox', 'Messages', MailIcon, isInbox)}
        {!info?.readOnly && item('/email', 'Email', MailIcon, pathname === '/email', info?.unreadEmails)}
        {!info?.readOnly && item('/escalations', 'Escalations', AlertIcon, pathname.startsWith('/escalations'), info?.newEscalations)}
        {!info?.readOnly && item('/payments', 'Payments', CardIcon, pathname.startsWith('/payments'), info?.paymentsAttention)}
        {!info?.readOnly && item('/automations', 'Templates', TemplateIcon, pathname.startsWith('/automations'))}
        {!info?.readOnly && ownerItem('/integrations', 'Integrations', ShareIcon, pathname.startsWith('/integrations'))}
        {info?.brand === 'lalo'
          ? !info?.readOnly && item('/sales', 'Sales', DollarIcon, pathname.startsWith('/sales'))
          : !info?.readOnly && item('/reviews', 'Reviews', StarIcon, pathname.startsWith('/reviews'), info?.unreadReviews)}
        {info?.brand !== 'lalo' && !info?.readOnly && item('/sales', 'Sales', DollarIcon, pathname.startsWith('/sales'))}
        {item('/maintenance', 'Maintenance/Cleaning', HammerIcon, pathname.startsWith('/maintenance'))}
      </div>

      <div className="my-4 border-t border-line" />

      <div className="space-y-1">
        {item('/waitlist', 'Waitlist', ListIcon, pathname.startsWith('/waitlist'))}
        {!info?.readOnly && item('/staff', 'Staff', UsersIcon, pathname.startsWith('/staff'))}
        {!info?.readOnly && item('/costs', 'Costs', DollarIcon, pathname.startsWith('/costs'))}
        {!info?.readOnly && ownerItem('/settings', 'Settings', SettingsIcon, pathname.startsWith('/settings'))}
        <EnableNotifications compact />
        <div className="flex justify-center pb-2 pt-2" role="group" aria-label="Theme">
          <div className="inline-flex rounded-full border border-line p-[2px]">
            {([['dark', 'Dark'], ['light', 'Light']] as const).map(([v, label]) => (
              <button key={v} onClick={() => setTheme(v)} aria-pressed={theme === v} title={`${label} mode`}
                className={`flex h-[22px] items-center rounded-full px-3 text-[11px] transition ${theme === v ? 'bg-white/10 font-semibold text-white' : 'text-navy/60 hover:text-navy'}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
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
        <p className="font-display text-lg italic text-clay">
          Lana · admin{info?.tenants && info.tenants.length > 1 ? ` · ${info.tenantName}` : ''}
        </p>
        <button
          onClick={() => setOpen(true)}
          aria-label="Open menu"
          className="relative flex h-11 w-11 items-center justify-center rounded-full border border-blue-400/50 bg-blue-500/15 text-blue-500 active:scale-95"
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

      <div className={`min-w-0 flex-1 ${pinned ? 'md:pl-[192px]' : ''}`}>
        {ownerBlocked ? (
          <div className="p-2 md:p-3"><div className="min-h-[calc(100vh-1.5rem)] rounded-2xl p-5" style={{ background: HOLO_BG }}>
            <div className="mx-auto mt-16 max-w-md text-center">
              <p className="text-lg font-semibold text-white">Owner only</p>
              <p className="mt-1 text-sm text-navy/60">Settings and Integrations can only be opened by the hotel&apos;s Owner.</p>
            </div>
          </div></div>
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
