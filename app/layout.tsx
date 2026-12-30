import './globals.css'
import './theme-light.css'
import './brand-lalo.css'
import './brand-escalon.css'
import './brand-escalon-dark.css'
import { Bodoni_Moda, Fraunces, Inter, Playfair_Display, Tenor_Sans, Work_Sans } from 'next/font/google'
import { headers } from 'next/headers'
import AppFrame from '@/components/AppFrame'
import AssistantNameSwap from '@/components/AssistantNameSwap'
import { bookingSlugForHost } from '@/lib/booking-domains'

const inter = Inter({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-inter' })
const playfair = Playfair_Display({
  subsets: ['latin'],
  style: ['normal', 'italic'],
  variable: '--font-playfair',
})
// Escalón's serif (headings and big numbers in its Violeta look).
const fraunces = Fraunces({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-fraunces' })
// Escalón's fonts: Bodoni Moda (wordmark, headings, big numbers) + Work Sans (everything else).
const bodoni = Bodoni_Moda({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-bodoni' })
const tenor = Tenor_Sans({ subsets: ['latin'], weight: '400', variable: '--font-tenor' })
const workSans = Work_Sans({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-work' })

// Escalón's assistant is Leo; the other hotels' is Lana.
export async function generateMetadata() {
  const host = ((await headers()).get('host') ?? '').toLowerCase()
  const ai = host.includes('escalon') ? 'Leo' : 'Lana'
  return {
    title: `${ai} Admin`,
    description: `Conversation and reservation admin panel for ${ai}, the hotel concierge.`,
  }
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const host = ((await headers()).get('host') ?? '').toLowerCase()
  const icon = host.includes('lalozipo') ? 'lalo' : 'soiree'
  // The hotel's own booking domain (book.escalon.mx): guests only ever see the booking page, never the staff panel.
  const bookingDomain = !!bookingSlugForHost(host)
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {!bookingDomain && <link rel="manifest" href="/api/manifest" />}
        <link rel="apple-touch-icon" href={`/icons/${icon}-180.png`} />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-title" content={icon === 'lalo' ? 'Lalo' : 'Soirée'} />
        <meta name="theme-color" content={icon === 'lalo' ? '#0f2d1e' : '#141418'} />
        {/* Apply the saved theme before the first paint so there is no flash. */}
        <script dangerouslySetInnerHTML={{ __html: "try{var t=localStorage.getItem('theme');if(t==='light')document.documentElement.dataset.theme='light';var b=localStorage.getItem('brand');if(location.hostname.indexOf('escalon')>-1)b='escalon';if(b)document.documentElement.dataset.brand=b;if(b==='escalon'){if(/^\/(pos|checkin|book|pay|cleaner|factura|login|forgot-password|reset-password|signup|auth|resend-confirmation|widget-test)(\/|$)/.test(location.pathname))document.documentElement.dataset.theme='light';else delete document.documentElement.dataset.theme}}catch(e){}" }} />
        {/* Escalón dark panel: its base colours before the stylesheets arrive (no flash of the Soirée blue). */}
        <style dangerouslySetInnerHTML={{ __html: "html[data-brand='escalon']:not([data-theme='light']){background:#1d1730;color-scheme:dark;--holo-bg:transparent;--body-bg:#1d1730;--paper:29 23 48;--surface:39 32 57;--line:59 49 82;--navy:236 235 242;--clay:139 106 214}html[data-brand='escalon']:not([data-theme='light']) body{background:radial-gradient(1200px 600px at 10% -10%, #3a2c58 0%, transparent 60%), radial-gradient(900px 500px at 100% 0%, #2f2448 0%, transparent 55%), #1d1730;background-attachment:fixed}html[data-brand='escalon']:not([data-theme='light']) aside{background:#17122a!important}" }} />
      </head>
      <body className={`${inter.variable} ${playfair.variable} ${fraunces.variable} ${bodoni.variable} ${workSans.variable} ${tenor.variable} font-body`}>
        <AssistantNameSwap />
        {bookingDomain ? children : <AppFrame>{children}</AppFrame>}
      </body>
    </html>
  )
}
