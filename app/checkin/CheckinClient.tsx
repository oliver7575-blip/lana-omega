'use client'

import { useEffect, useRef, useState } from 'react'
import type { CheckinState, CheckinStay } from '@/lib/online-checkin'
import { CHECKIN_HOTELS, type CheckinHotel } from '@/lib/checkin-hotels'
import { toInternational, DIAL } from '@/lib/countries'
import Frame from './Frame'
import { TEXT, type Lang } from './text'

export interface StayText { dates: string; weekday: string; arrival: string }
type Field = 'name' | 'email' | 'phone' | 'country' | 'time'
type Country = { code: string; name: string }

const VERY_LATE = '23:59'
const HOURS = Array.from({ length: 16 }, (_, i) => `${String(i + 8).padStart(2, '0')}:00`) // 8 am … 11 pm
/** Mezcalería Gota Gorda: the check-in point of both hotels. */
const MAPS = 'https://maps.google.com/?cid=10007465474256923401'

/** "17:00" → "5 pm", "15:30" → "3:30 pm" */
function clock(t: string): string {
  const [h, m] = t.split(':').map(Number)
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`
}

export default function CheckinClient({ hotel, token, initialLang, state, stay, airbnb, text, countries }: {
  hotel: CheckinHotel
  token: string
  initialLang: Lang
  state: CheckinState['state']
  stay: CheckinStay | null
  /** Booked on Airbnb: email and phone are optional, and questions go to the Airbnb chat instead of WhatsApp. */
  airbnb: boolean
  text: Record<Lang, StayText> | null
  countries: Record<Lang, Country[]>
}) {
  const [lang, setLang] = useState<Lang>(initialLang)
  const [v, setV] = useState({ name: stay?.name ?? '', email: stay?.email ?? '', phone: stay?.phone ?? '', country: stay?.country ?? '', time: stay?.time ?? '' })
  const [bad, setBad] = useState<Partial<Record<Field, boolean>>>({})
  const [failure, setFailure] = useState<'failed' | 'tooMany' | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(Boolean(stay?.completed))
  const top = useRef<HTMLHeadingElement>(null)
  const moved = useRef(false)
  const t = TEXT[hotel][lang]
  const inHouse = Boolean(stay?.inHouse)
  /** The fields this guest gets. */
  const asked = (k: Field) => !(k === 'time' && inHouse)
  const optional = (k: Field) => airbnb && (k === 'email' || k === 'phone')

  useEffect(() => { document.documentElement.lang = lang }, [lang])
  // Moving between the form and the confirmation starts at its heading, for eyes and screen readers.
  useEffect(() => { if (moved.current) { window.scrollTo(0, 0); top.current?.focus() } }, [done])

  const set = (k: Field) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const value = e.target.value
    setV((o) => {
      const n = { ...o, [k]: value }
      // Show the number with its country code, so the guest sees exactly what we will use.
      if (k === 'country' && o.phone) n.phone = toInternational(o.phone, value) || o.phone
      return n
    })
    setBad((b) => ({ ...b, [k]: false }))
    setFailure(null)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    const phone = toInternational(v.phone, v.country)
    const wrong: Partial<Record<Field, boolean>> = {
      name: v.name.trim().length < 2,
      email: !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim()),
      phone: v.country ? !phone : v.phone.replace(/\D/g, '').length < 8,
      country: !v.country,
      time: !v.time,
    }
    for (const k of Object.keys(wrong) as Field[]) if (!asked(k) || (optional(k) && !v[k].trim())) wrong[k] = false
    setBad(wrong)
    const first = (['name', 'email', 'phone', 'country', 'time'] as Field[]).find((k) => wrong[k])
    if (first) { document.getElementById(`ck-${first}`)?.focus(); return }
    setBusy(true)
    setFailure(null)
    try {
      const r = await fetch(`/api/checkin/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...v, phone, lang }) })
      if (r.ok) { setV((o) => ({ ...o, phone: phone || o.phone })); moved.current = true; setDone(true) }
      else if (r.status === 400) setBad({ [v.phone ? 'phone' : 'name']: true })
      else setFailure(r.status === 429 ? 'tooMany' : 'failed')
    } catch {
      setFailure('failed')
    }
    setBusy(false)
  }

  const night = Boolean(v.time) && v.time < '06:00'
  const late = v.time > '21:00' || night
  const note = !v.time ? t.hours : v.time > '23:00' || night ? t.veryLate : late ? t.late : v.time < '15:00' ? t.early : t.hours
  const times = v.time && v.time !== VERY_LATE && !HOURS.includes(v.time) ? [...HOURS, v.time].sort() : HOURS
  const err = (k: Field) => bad[k] && <p className="ck-error" id={`ck-${k}-error`}>{t.errors[k]}</p>
  // Whatever the reservation doesn't have yet is marked in red (and in words) until it is filled in.
  const missing = (k: Field) => asked(k) && !optional(k) && !v[k].trim()
  const anyMissing = (Object.keys(v) as Field[]).some(missing)
  const box = (k: Field, extra = '') => `ck-field${extra}${missing(k) ? ' ck-missing' : ''}`
  const label = (k: Field, name: string) => <label htmlFor={`ck-${k}`}>{name}{missing(k) && <span className="ck-tag">{t.missing}</span>}{optional(k) && <span className="ck-tag ck-opt">{t.optional}</span>}</label>
  const aria = (k: Field) => ({ id: `ck-${k}`, 'aria-invalid': bad[k] || undefined, 'aria-describedby': bad[k] ? `ck-${k}-error` : undefined })
  // Opens the chat with Lana: the WhatsApp app on a phone, WhatsApp Web or the desktop app on a laptop.
  const chat = { href: `https://wa.me/${CHECKIN_HOTELS[hotel].whatsapp}?text=${encodeURIComponent(stay?.code ? t.helloAirbnb(stay.code) : t.hello)}`, target: '_blank', rel: 'noopener noreferrer' }

  return (
    <Frame hotel={hotel} lang={lang} setLang={setLang}>
        {!stay || !text ? (
          <div className="ck-col">
            <h1>{t.states[state === 'open' ? 'error' : state].title}</h1>
            <p className="ck-body">{t.states[state === 'open' ? 'error' : state].body} {airbnb && t.airbnbAsk}</p>
            {!airbnb && <a {...chat} className="ck-btn">{t.lana}</a>}
          </div>
        ) : done ? (
          <div className="ck-col">
            {inHouse ? (
              <>
                <h1 ref={top} tabIndex={-1} style={{ outline: 'none' }}>{t.enjoy} <em>{t.stay}, {v.name.trim().split(/\s+/)[0]}.</em></h1>
                <p className="ck-body">{airbnb ? t.saved : t.inHouse}</p>
              </>
            ) : (
              <>
                <h1 ref={top} tabIndex={-1} style={{ outline: 'none' }}>{t.seeYou} <em>{t.on(text[lang].arrival)}, {v.name.trim().split(/\s+/)[0]}.</em></h1>
                <p className="ck-body">{t.saved}{v.time && <> <strong>{t.arriving(v.time === VERY_LATE ? t.after11 : t.around(clock(v.time)))}</strong></>}</p>
                <p className="ck-body">{late || (v.time && v.time < '15:00') ? note : t.key}</p>
                <div className="ck-find">
                  <h2>{t.finding}</h2>
                  <p className="ck-body">{t.findingBody}</p>
                </div>
              </>
            )}
            <div className="ck-actions">
              <a href={MAPS} target="_blank" rel="noopener noreferrer" className="ck-btn">{t.maps}</a>
              <a {...chat} className="ck-btn ck-btn-line">{t.lana}</a>
            </div>
            <p className="ck-small"><button type="button" className="ck-link" onClick={() => { moved.current = true; setDone(false) }}>{t.change}</button></p>
          </div>
        ) : (
          <form className="ck-col" onSubmit={submit} noValidate>
            <div className="ck-head">
              <p className="ck-small">{text[lang].dates}{stay.room && `, ${stay.room}`}</p>
              <h1 ref={top} tabIndex={-1} style={{ outline: 'none' }}><span className="ck-nb">{t.title[0]}</span> <em className="ck-nb">{t.title[1]}</em></h1>
              <p className="ck-body">{anyMissing ? t.introMissing : t.introReady}</p>
            </div>
            <div className="ck-grid">
              <div className={box('name', ' ck-wide')}>
                {label('name', t.name)}
                <input {...aria('name')} autoComplete="name" maxLength={120} value={v.name} onChange={set('name')} placeholder={t.nameHint} />
                {err('name')}
              </div>
              <div className={box('email')}>
                {label('email', t.email)}
                <input {...aria('email')} type="email" inputMode="email" autoComplete="email" maxLength={200} value={v.email} onChange={set('email')} placeholder={t.emailHint} />
                {err('email')}
              </div>
              <div className={box('phone')}>
                {label('phone', t.phone)}
                <input {...aria('phone')} type="tel" autoComplete="tel" maxLength={30} value={v.phone} onChange={set('phone')} placeholder={`+${DIAL[v.country] ?? '52'}`}
                  onBlur={() => { if (v.country && v.phone) setV((o) => ({ ...o, phone: toInternational(o.phone, o.country) || o.phone })) }} />
                {err('phone')}
              </div>
              <div className={box('country')}>
                {label('country', t.country)}
                <select {...aria('country')} autoComplete="country" value={v.country} onChange={set('country')}>
                  <option value="">{t.choose}</option>
                  {countries[lang].map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                </select>
                {err('country')}
              </div>
              {!inHouse && <div className={box('time')}>
                {label('time', t.time(text[lang].weekday))}
                <select {...aria('time')} value={v.time} onChange={set('time')}>
                  <option value="">{t.choose}</option>
                  {times.map((x) => <option key={x} value={x}>{clock(x)}</option>)}
                  <option value={VERY_LATE}>{t.later}</option>
                </select>
                {err('time')}
              </div>}
            </div>
            {!inHouse && <p className="ck-small" aria-live="polite">{note}</p>}
            {failure && <p className="ck-error" role="alert">{t[failure]}</p>}
            <button type="submit" className="ck-btn" disabled={busy}>{busy ? t.sending : t.send}</button>
            <p className="ck-small">{airbnb ? t.airbnbForm : <>{t.wrong} <a {...chat}>{t.lana}</a></>}</p>
          </form>
        )}
    </Frame>
  )
}
