import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import { Instrument_Sans, Instrument_Serif, JetBrains_Mono } from 'next/font/google'
import { CHECKIN_HOTELS, checkinHotel, type CheckinHotel } from '@/lib/checkin-hotels'
import { loadCheckin } from '@/lib/online-checkin'
import { countryOptions } from '@/lib/countries'
import { hotelToday } from '@/lib/tz'
import CheckinClient, { type StayText } from './CheckinClient'
import './checkin.css'

const serif = Instrument_Serif({ subsets: ['latin', 'latin-ext'], weight: '400', style: ['normal', 'italic'], variable: '--ck-serif' })
const sans = Instrument_Sans({ subsets: ['latin', 'latin-ext'], weight: ['400', '500', '700'], variable: '--ck-sans' })
// Lalo's labels; loaded only where they are used.
const mono = JetBrains_Mono({ subsets: ['latin', 'latin-ext'], weight: ['500'], variable: '--ck-mono', preload: false })

type Search = { lang?: string; hotel?: string }

/** The hotel by the address used: admin.lalozipo.mx is Lalo. "?hotel=" says it where the address can't (previews). */
export async function addressHotel(asked?: string): Promise<CheckinHotel> {
  if (((await headers()).get('host') ?? '').toLowerCase().includes('lalozipo')) return 'lalo'
  return checkinHotel(asked) ?? 'soiree'
}

export async function generateMetadata({ searchParams }: { searchParams: Promise<Search> }): Promise<Metadata> {
  const { name } = CHECKIN_HOTELS[await addressHotel((await searchParams).hotel)]
  return {
    title: `Online check-in · ${name}`,
    description: `Check in online for your stay at ${name}, Playa Zipolite.`,
    robots: { index: false, follow: false },
    // The address is private: never pass it on to the sites linked from the page.
    referrer: 'no-referrer',
  }
}
export const viewport: Viewport = { width: 'device-width', initialScale: 1 }

/** Dates in words, worked out here so the server and the browser always agree. */
function stayText(start: string, end: string, lang: 'en' | 'es'): StayText {
  const loc = lang === 'es' ? 'es-MX' : 'en-GB'
  const at = (d: string) => new Date(`${d}T12:00:00Z`)
  const f = (d: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(loc, { ...o, timeZone: 'UTC' }).format(at(d))
  const short = (d: string) => f(d, { weekday: 'short', day: 'numeric', month: 'short' })
  const weekday = f(start, { weekday: 'long' })
  const days = Math.round((at(start).getTime() - at(hotelToday()).getTime()) / 86400000)
  const date = f(start, { day: 'numeric', month: 'long' })
  return {
    dates: `${short(start)} – ${short(end)}`,
    weekday,
    // "Thursday" is only clear within the coming week; further off it needs the date.
    arrival: days >= 0 && days < 7 ? weekday : date,
  }
}

/** The guest's language: asked for in the address, else the browser's. */
export async function guestLang(asked?: string): Promise<'en' | 'es'> {
  if (asked === 'es' || asked === 'en') return asked
  return /^es\b/i.test(((await headers()).get('accept-language') ?? '').trim()) ? 'es' : 'en'
}

export function Shell({ hotel, children }: { hotel: CheckinHotel; children: React.ReactNode }) {
  return <div className={`ck ck-${hotel} ${serif.variable} ${sans.variable} ${mono.variable}`}>{children}</div>
}

/** The check-in window for one booking. The booking decides the hotel; the address only when there is no booking. */
export async function CheckinWindow({ address, token, lang, airbnbLink = false }: { address: CheckinHotel; token: string; lang: 'en' | 'es'; airbnbLink?: boolean }) {
  const result = await loadCheckin(token)
  const hotel = result.hotel ?? address
  const stay = result.state === 'open' ? result.stay : null
  return (
    <Shell hotel={hotel}>
      <CheckinClient
        hotel={hotel}
        token={token}
        initialLang={lang}
        state={result.state}
        stay={stay}
        airbnb={airbnbLink || Boolean(stay?.airbnb)}
        text={stay ? { en: stayText(stay.startDate, stay.endDate, 'en'), es: stayText(stay.startDate, stay.endDate, 'es') } : null}
        countries={{ en: countryOptions('en'), es: countryOptions('es') }}
      />
    </Shell>
  )
}
