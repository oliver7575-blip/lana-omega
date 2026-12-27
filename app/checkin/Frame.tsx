import { CHECKIN_HOTELS, type CheckinHotel } from '@/lib/checkin-hotels'
import type { Lang } from './text'
import { TEXT } from './text'

/** The window's picture side, with the logo and the language switch, and the content beside it. */
export default function Frame({ hotel, lang, setLang, children }: { hotel: CheckinHotel; lang: Lang; setLang: (l: Lang) => void; children: React.ReactNode }) {
  return (
    <div className="ck-split" lang={lang}>
      <div className="ck-photo">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={CHECKIN_HOTELS[hotel].photo} alt={TEXT[hotel][lang].photo} />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={CHECKIN_HOTELS[hotel].logo} alt={CHECKIN_HOTELS[hotel].name} className="ck-logo" />
        <div className="ck-lang" role="group" aria-label="Language / Idioma">
          {(['es', 'en'] as Lang[]).map((l) => <button key={l} type="button" lang={l} aria-label={l === 'es' ? 'Español' : 'English'} aria-pressed={lang === l} onClick={() => setLang(l)}>{l.toUpperCase()}</button>)}
        </div>
      </div>
      <main className="ck-main">{children}</main>
    </div>
  )
}
