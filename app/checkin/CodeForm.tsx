'use client'

import { useEffect, useState } from 'react'
import Frame from './Frame'
import type { CheckinHotel } from '@/lib/checkin-hotels'
import { TEXT, type Lang } from './text'

type Problem = 'bad' | 'not_found' | 'blocked' | 'error'

/** Asks an Airbnb guest for their confirmation code when the link didn't carry a usable one. */
export default function CodeForm({ hotel, initialLang, initialCode, problem }: { hotel: CheckinHotel; initialLang: Lang; initialCode: string; problem: Problem | null }) {
  const [lang, setLang] = useState<Lang>(initialLang)
  const [code, setCode] = useState(initialCode)
  const [issue, setIssue] = useState<Problem | null>(problem)
  const [busy, setBusy] = useState(false)
  const t = TEXT[hotel][lang].code
  useEffect(() => { document.documentElement.lang = lang }, [lang])

  function open(e: React.FormEvent) {
    e.preventDefault()
    const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (!/^HM[A-Z0-9]{8}$/.test(clean)) { setIssue('bad'); document.getElementById('ck-code')?.focus(); return }
    setBusy(true)
    window.location.assign(`/checkin/airbnb/${clean}?lang=${lang}&hotel=${hotel}`)
  }

  return (
    <Frame hotel={hotel} lang={lang} setLang={setLang}>
      <form className="ck-col" onSubmit={open} noValidate>
        <div className="ck-head">
          <h1>{t.title[0]} <em>{t.title[1]}</em></h1>
          <p className="ck-body">{t.body}</p>
        </div>
        <div className="ck-field">
          <label htmlFor="ck-code">{t.label}</label>
          <input id="ck-code" value={code} onChange={(e) => { setCode(e.target.value); setIssue(null) }} placeholder="HMABC12345" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={20}
            aria-invalid={issue ? true : undefined} aria-describedby={issue ? 'ck-code-error' : undefined} />
          {issue && <p className="ck-error" id="ck-code-error" role="alert">{t[issue]}</p>}
        </div>
        <button type="submit" className="ck-btn" disabled={busy}>{busy ? t.opening : t.open}</button>
      </form>
    </Frame>
  )
}
