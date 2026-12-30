import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server'
import { bookingSlugForHost } from './lib/booking-domains'

export async function middleware(request: NextRequest, event: NextFetchEvent) {
  // Public API (/api/v1): authenticated by the hotel's API key in the route itself, never by a login.
  if (request.nextUrl.pathname.startsWith('/api/v1/')) return NextResponse.next()
  // The hotel's own booking address (e.g. book.escalon.mx): only the booking page, its API and payment pages.
  const bookingSlug = bookingSlugForHost(request.headers.get('host'))
  if (bookingSlug) {
    const p = request.nextUrl.pathname
    if (p.startsWith('/api/book/') || p.startsWith('/api/payments/') || p.startsWith('/pay/') || p.startsWith('/checkin/') || p.startsWith('/api/checkin/') || p.startsWith('/factura/') || p.startsWith('/api/factura/') || p.startsWith('/_next/')) return NextResponse.next()
    if (p.startsWith(`/book/${bookingSlug}`)) {
      // Old-style links on the own domain: drop the prefix.
      const url = request.nextUrl.clone()
      url.pathname = p.slice(`/book/${bookingSlug}`.length) || '/'
      return NextResponse.redirect(url)
    }
    const url = request.nextUrl.clone()
    url.pathname = p === '/done' ? `/book/${bookingSlug}/done` : `/book/${bookingSlug}`
    return NextResponse.rewrite(url)
  }
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet: { name: string; value: string; options?: Record<string, unknown> }[]) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const {
    data: { user },
  } = await supabase.auth.getUser()

  const isLoginPage = request.nextUrl.pathname.startsWith('/login')
  const isSignupPage = request.nextUrl.pathname.startsWith('/signup')
  const isForgotPasswordPage = request.nextUrl.pathname.startsWith('/forgot-password')
  const isResetPasswordPage = request.nextUrl.pathname.startsWith('/reset-password')
  const isResendConfirmationPage = request.nextUrl.pathname.startsWith('/resend-confirmation')
  const isWidgetTestPage = request.nextUrl.pathname.startsWith('/widget-test')
  // Cleaning staff have their own login page and their own area (/cleaner); they never see the admin panel.
  const path = request.nextUrl.pathname
  const isCleanerLogin = path.startsWith('/cleaner/login')
  const isCleanerArea = path === '/cleaner' || path.startsWith('/cleaner/')
  // Maintenance logins use the same staff app (read-only rooms, their maintenance tasks).
  const isCleaner = ['cleaner', 'maintenance'].includes(String((user?.app_metadata as { role?: string } | undefined)?.role ?? ''))
  const isApiRoute = request.nextUrl.pathname.startsWith('/api')
  const isAuthCallback = request.nextUrl.pathname.startsWith('/auth/callback')
  // Guests land here after paying on Stripe (no login).
  const isPayPage = path.startsWith('/pay/')
  // Public booking engine.
  const isBookingPage = path.startsWith('/book/')
  // Guests' online check-in (opened by their private link, no login).
  const isCheckinPage = path.startsWith('/checkin/')
  // Guests' self-service factura (private link, no login).
  const isFacturaPage = path.startsWith('/factura/')

  const isPublicPage =
    isLoginPage ||
    isSignupPage ||
    isForgotPasswordPage ||
    isResetPasswordPage ||
    isResendConfirmationPage ||
    isWidgetTestPage ||
    isCleanerLogin ||
    isAuthCallback ||
    isPayPage ||
    isBookingPage ||
    isCheckinPage ||
    isFacturaPage

  // Observer: sees everything an Admin sees but can change nothing. Every request that is not a plain read is refused here,
  // before any page or API route runs (a few per-person settings that change no hotel data are allowed).
  const isObserver = (user?.app_metadata as { role?: string } | undefined)?.role === 'observer'
  // Everything an Observer does is written to observer_activity_log (who, what, when). Background polling and prefetches are left out.
  const logObserver = (kind: 'page' | 'data' | 'blocked') => {
    try {
      event.waitUntil(
        fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/observer_activity_log`, {
          method: 'POST',
          headers: {
            apikey: process.env.SUPABASE_SECRET_KEY!,
            Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY!}`,
            'Content-Type': 'application/json',
            Prefer: 'return=minimal',
          },
          body: JSON.stringify({
            auth_uid: user?.id ?? null,
            email: user?.email ?? null,
            kind,
            method: request.method,
            path: path.slice(0, 300),
            query: request.nextUrl.search ? request.nextUrl.search.slice(0, 300) : null,
            ip: (request.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || null,
            user_agent: (request.headers.get('user-agent') ?? '').slice(0, 200) || null,
          }),
        }).catch(() => {}),
      )
    } catch {}
  }
  if (isObserver) {
    const isPrefetch = request.headers.get('next-router-prefetch') || request.headers.get('purpose') === 'prefetch'
    const noisy = ['/api/shell', '/api/push', '/api/item-reads', '/api/preferences', '/api/tenants'].some((p) => path === p || path.startsWith(p + '/'))
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS') {
      if (!noisy && !path.startsWith('/auth/')) logObserver('blocked')
    } else if (!isPrefetch && !noisy && request.method === 'GET') {
      logObserver(path.startsWith('/api/') ? 'data' : 'page')
    }
  }
  if (isObserver && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    const ok = ['/api/push/', '/api/item-reads', '/api/preferences', '/api/tenants', '/auth/'].some((p) => path === p.replace(/\/$/, '') || path.startsWith(p))
    if (!ok) {
      return NextResponse.json({ error: 'Observer accounts are read-only: nothing can be changed or sent.' }, { status: 403 })
    }
  }

  // Employee (below Admin): no Maintenance, Cleaning, Shifts & payroll, Staff, Settings, Costs, Templates,
  // Rooms & rate plans or Reports (PMS and bar) — pages or data. Rates still reads the room/plan setup.
  const isEmployee = (user?.app_metadata as { role?: string } | undefined)?.role === 'employee'
  if (isEmployee) {
    const pages = ['/maintenance', '/cleaning', '/shifts', '/staff', '/settings', '/costs', '/automations', '/pms/rooms', '/pms/reports', '/pos/reports']
    const apis = ['/api/maintenance', '/api/cleaning', '/api/hr', '/api/staff', '/api/costs', '/api/automations', '/api/pms/reports', '/api/pos/reports']
    const under = (b: string) => path === b || path.startsWith(b + '/')
    if (!path.startsWith('/api/') && pages.some(under)) {
      const url = request.nextUrl.clone()
      url.pathname = '/'
      url.search = ''
      return NextResponse.redirect(url)
    }
    const setupWrite = under('/api/pms/setup') && !['GET', 'HEAD'].includes(request.method)
    // The Dashboard is the same for every role: it may read today's cleaning board and today's takings.
    const isGet = request.method === 'GET'
    const q = request.nextUrl.searchParams
    const mxToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date())
    const mxYesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date(Date.now() - 86400000))
    // …and mark a room clean / needing cleaning from the Dashboard's Cleaning view.
    const dashMark = request.method === 'POST' && /^\/api\/cleaning\/rooms\/[^/]+$/.test(path)
    const dashRead = dashMark || isGet && (path === '/api/cleaning'
      || (path === '/api/pms/reports/payments' && q.get('from') === q.get('to') && [mxToday, mxYesterday].includes(q.get('from') ?? '')))
    if (!dashRead && (setupWrite || apis.some(under))) {
      return NextResponse.json({ error: 'Not available for Employee accounts.' }, { status: 403 })
    }
  }

  // Owner only: Costs, Templates and Rooms & rate plans (pages, their data, and changes to rooms/plans).
  // Rates still reads the room/plan setup, so only writes to it are refused.
  if (user && !isEmployee && (path.startsWith('/costs') || path.startsWith('/automations') || path.startsWith('/pms/rooms')
      || path.startsWith('/api/costs') || path.startsWith('/api/automations') || (path.startsWith('/api/pms/setup') && !['GET', 'HEAD'].includes(request.method)))) {
    const { data: tenantId } = await supabase.rpc('current_tenant_id')
    const { data: me } = await supabase.from('staff_users').select('role').eq('auth_uid', user.id).eq('tenant_id', tenantId as string).maybeSingle()
    // Observers keep their own read-only rules below; everyone else but the Owner is kept out.
    if (me && me.role !== 'owner' && me.role !== 'observer') {
      if (path.startsWith('/api/')) return NextResponse.json({ error: 'Only the Owner can open this.' }, { status: 403 })
      const url = request.nextUrl.clone()
      url.pathname = '/'
      url.search = ''
      return NextResponse.redirect(url)
    }
  }

  // Observers never see the Costs area (page or data).
  const observerBlockedPages = ['/settings', '/staff', '/email', '/email-inquiries', '/automations', '/integrations', '/escalations', '/payments', '/reviews', '/sales', '/observer-log']
  if (isObserver && !path.startsWith('/api/') && observerBlockedPages.some((b) => path === b || path.startsWith(b + '/'))) {
    const url = request.nextUrl.clone()
    url.pathname = '/'
    url.search = ''
    return NextResponse.redirect(url)
  }
  if (isObserver && (path === '/costs' || path.startsWith('/costs/') || path === '/api/costs' || path === '/api/sales' || path.startsWith('/api/observer-log') || path.startsWith('/api/costs/'))) {
    if (path.startsWith('/api/')) return NextResponse.json({ error: 'Not available for Observer accounts.' }, { status: 403 })
    const url = request.nextUrl.clone()
    url.pathname = '/'
    url.search = ''
    return NextResponse.redirect(url)
  }

  if (!user && !isPublicPage && !isApiRoute) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    return NextResponse.redirect(url)
  }

  // A cleaner signed in: only their own page (and the API it calls).
  if (user && isCleaner && !isApiRoute && (!isCleanerArea || isCleanerLogin)) {
    const url = request.nextUrl.clone()
    url.pathname = '/cleaner/hotel' // the cleaner's day starts on Hotel hoy (picking rooms)
    return NextResponse.redirect(url)
  }
  // Panel staff can't open the cleaner pages — except to preview them (?preview=1, remembered for an hour).
  const cleanerPreview = request.nextUrl.searchParams.get('preview') === '1' || request.cookies.get('cleaner_preview')?.value === '1'
  if (user && !isCleaner && isCleanerArea && !isCleanerLogin && cleanerPreview) {
    if (request.nextUrl.searchParams.get('preview') === '1') supabaseResponse.cookies.set('cleaner_preview', '1', { path: '/', maxAge: 3600, sameSite: 'lax' })
    return supabaseResponse
  }
  // Panel staff can't open the cleaner pages.
  if (user && !isCleaner && isCleanerArea && !isCleanerLogin) {
    const url = request.nextUrl.clone()
    url.pathname = '/cleaning'
    url.search = ''
    return NextResponse.redirect(url)
  }

  if (user && (isLoginPage || isSignupPage || isForgotPasswordPage || isResendConfirmationPage)) {
    const url = request.nextUrl.clone()
    url.pathname = '/' // start page after signing in (Dashview, or the Omega PMS calendar)
    return NextResponse.redirect(url)
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|sw\\.js|widget\\.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
