import './globals.css'
import './theme-light.css'
import './brand-lalo.css'
import './brand-escalon.css'
import './brand-escalon-dark.css'
import { Bodoni_Moda, Fraunces, Inter, Playfair_Display, Tenor_Sans, Work_Sans } from 'next/font/google'
import { headers } from 'next/headers'
import AppFrame from '@/components/AppFrame'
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

export const metadata = {
  title: 'Lana Admin',
  description: "Conversation and reservation admin panel for Lana, the hotel concierge.",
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
        <style dangerouslySetInnerHTML={{ __html: "html[data-brand='escalon']:not([data-theme='light']){--holo-bg:#121019;--body-bg:#121019;--paper:18 16 25;--surface:26 23 35;--line:42 37 53;--navy:236 235 242;--clay:139 106 214}html[data-brand='escalon']:not([data-theme='light']) body{background:#121019}html[data-brand='escalon']:not([data-theme='light']) aside{background:#0d0b12!important}" }} />
      </head>
      <body className={`${inter.variable} ${playfair.variable} ${fraunces.variable} ${bodoni.variable} ${workSans.variable} ${tenor.variable} font-body`}>
        {bookingDomain ? children : <AppFrame>{children}</AppFrame>}
      </body>
    </html>
  )
}
