'use client'

import { Suspense, use, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { T, money, pickLang } from '../i18n'

interface Status {
  hotel: string
  payment: { status: string; amount: number }
  reservation: { code: string; status: string; checkIn: string; checkOut: string; firstName: string; total: number; roomType: string | null; rate: string | null; groupTotal?: number; rooms?: { code: string; total: number; guests: number; roomType: string | null; rate: string | null }[] } | null
}

const OLIVE = '#5c6b3c'

function Done({ slug }: { slug: string }) {
  const sp = useSearchParams()
  const t = T[pickLang(sp.get('lang'))]
  const [s, setS] = useState<Status | null>(null)
  const [tries, setTries] = useState(0)

  useEffect(() => {
    const sessionId = sp.get('session_id')
    if (!sessionId) return
    let stop = false
    const check = async () => {
      const r = await fetch(`/api/book/${slug}/status?session_id=${encodeURIComponent(sessionId)}`)
      if (!r.ok || stop) return
      const j = (await r.json()) as Status
      setS(j)
      setTries((n) => n + 1)
      // Stripe confirms within seconds; keep checking for about a minute.
      if (j.reservation?.status === 'pending_payment' && !stop) setTimeout(check, 3000)
    }
    check()
    return () => { stop = true }
  }, [slug, sp])

  const confirmed = s?.reservation && s.reservation.status !== 'pending_payment' && s.reservation.status !== 'cancelled'
  return (
    <div className="mx-auto max-w-md px-4 pt-16 text-center">
      {!confirmed && (tries < 20 ? <p className="text-stone-600">{t.doneWait}</p> : <p className="text-stone-700">{t.doneFail}</p>)}
      {confirmed && s?.reservation && (
        <div className="rounded-2xl bg-white p-6 shadow-sm">
          <p className="text-[40px]">✅</p>
          <h1 className="font-serif text-[28px] text-stone-900">{t.doneTitle}</h1>
          <p className="mt-1 text-stone-600">{t.doneThanks(s.reservation.firstName)}</p>
          <p className="mt-4 text-[13px] uppercase tracking-[0.15em] text-stone-500">{t.doneCode}</p>
          <p className="font-mono text-[26px]" style={{ color: OLIVE }}>{s.reservation.code}</p>
          <div className="mt-4 space-y-1 text-[14px] text-stone-700">
            {(s.reservation.rooms?.length ?? 0) > 1 ? (
              <>
                <p>{s.hotel}</p>
                {s.reservation.rooms!.map((r) => <p key={r.code} className="text-[13px]">{r.roomType} · {r.rate} · <span className="font-mono">{r.code}</span></p>)}
              </>
            ) : (
              <p>{s.hotel}{s.reservation.roomType ? ` · ${s.reservation.roomType}` : ''}{s.reservation.rate ? ` · ${s.reservation.rate}` : ''}</p>
            )}
            <p>{s.reservation.checkIn} → {s.reservation.checkOut}</p>
            <p>{t.total}: {money(s.reservation.groupTotal ?? s.reservation.total)} · {t.payNow}: {money(s.payment.amount)} ✓</p>
          </div>
          <a href={`/book/${slug}`} className="mt-6 inline-block text-[14px] underline" style={{ color: OLIVE }}>{t.newSearch}</a>
        </div>
      )}
    </div>
  )
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params)
  return <main className="min-h-screen bg-[#f5f2ec]"><Suspense fallback={null}><Done slug={slug} /></Suspense></main>
}
