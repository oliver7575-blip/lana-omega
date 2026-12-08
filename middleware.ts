import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

export async function middleware(request: NextRequest) {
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

  const isPublicPage =
    isLoginPage ||
    isSignupPage ||
    isForgotPasswordPage ||
    isResetPasswordPage ||
    isResendConfirmationPage ||
    isWidgetTestPage ||
    isCleanerLogin ||
    isAuthCallback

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
  // Panel staff can't open the cleaner pages.
  if (user && !isCleaner && isCleanerArea && !isCleanerLogin) {
    const url = request.nextUrl.clone()
    url.pathname = '/maintenance'
    url.search = '?view=cleaning'
    return NextResponse.redirect(url)
  }

  if (user && (isLoginPage || isSignupPage || isForgotPasswordPage || isResendConfirmationPage)) {
    const url = request.nextUrl.clone()
    url.pathname = '/cloudbeds' // the Dashview is the start page after signing in
    return NextResponse.redirect(url)
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|sw\\.js|widget\\.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
