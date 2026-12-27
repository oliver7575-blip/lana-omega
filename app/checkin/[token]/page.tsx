import { CheckinWindow, addressHotel, guestLang } from '../shared'

export { generateMetadata, viewport } from '../shared'
export const dynamic = 'force-dynamic'
export const maxDuration = 30

/** A guest's private check-in link. */
export default async function Page({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ lang?: string; hotel?: string }> }) {
  const [{ token }, { lang, hotel }] = await Promise.all([params, searchParams])
  return <CheckinWindow address={await addressHotel(hotel)} token={token} lang={await guestLang(lang)} />
}
