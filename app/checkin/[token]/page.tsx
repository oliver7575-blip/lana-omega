import { CheckinWindow, guestLang } from '../shared'

export { metadata, viewport } from '../shared'
export const dynamic = 'force-dynamic'
export const maxDuration = 30

/** A guest's private check-in link. */
export default async function Page({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ lang?: string }> }) {
  const [{ token }, { lang }] = await Promise.all([params, searchParams])
  return <CheckinWindow token={token} lang={await guestLang(lang)} />
}
