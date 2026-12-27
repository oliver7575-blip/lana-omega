import { headers } from 'next/headers'
import { airbnbCode, airbnbToken } from '@/lib/online-checkin'
import { CheckinWindow, Shell, guestLang } from '../../shared'
import CodeForm from '../../CodeForm'

export { metadata, viewport } from '../../shared'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Check-in for Airbnb guests: /checkin/airbnb/<confirmation code>, with the code filled in by Airbnb's scheduled
 * message. Without a usable code (Airbnb left it out or cut the link) the guest types it.
 */
export default async function Page({ params, searchParams }: { params: Promise<{ code?: string[] }>; searchParams: Promise<{ lang?: string }> }) {
  const [{ code: parts }, { lang: asked }, h] = await Promise.all([params, searchParams, headers()])
  const lang = await guestLang(asked)
  const raw = (parts ?? []).map((p) => { try { return decodeURIComponent(p) } catch { return p } }).join(' ').trim()
  const code = airbnbCode(raw)
  if (!code) return <Shell><CodeForm initialLang={lang} initialCode={raw.slice(0, 20)} problem={raw ? 'bad' : null} /></Shell>
  const r = await airbnbToken(code, (h.get('x-forwarded-for') ?? '').split(',')[0].trim())
  if ('problem' in r) return <Shell><CodeForm initialLang={lang} initialCode={code} problem={r.problem} /></Shell>
  return <CheckinWindow token={r.token} lang={lang} airbnbLink />
}
