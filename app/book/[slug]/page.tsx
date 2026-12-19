'use client'

import { Suspense, use, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { T, money, pickLang, type Lang } from './i18n'

interface Rate { kind: string; name: string; total: number; net: number; refundable: boolean; freeCancelDays: number | null; depositNights: number; prepayFull: boolean }
interface Room { roomTypeId: string; name: string; description: string | null; photos: string[]; maxGuests: number; available: boolean; reason: string | null; rates: Rate[] }
interface Avail { hotel: { name: string; today: string }; checkIn?: string; checkOut?: string; nights?: number; rooms?: Room[]; error?: string }

const OLIVE = '#5c6b3c'
const addDays = (d: string, n: number) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10)
const field = 'w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-[15px] text-stone-900 focus:border-stone-500 focus:outline-none'

function Booking({ slug }: { slug: string }) {
  const sp = useSearchParams()
  const [lang, setLang] = useState<Lang>('en')
  useEffect(() => setLang(pickLang(sp.get('lang'))), [sp])
  const t = T[lang]

  const [hotel, setHotel] = useState<{ name: string; today: string } | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [checkIn, setCheckIn] = useState('')
  const [checkOut, setCheckOut] = useState('')
  const [adults, setAdults] = useState(2)
  const [children, setChildren] = useState(0)
  const [avail, setAvail] = useState<Avail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pick, setPick] = useState<{ room: Room; rate: Rate } | null>(null)
  const [g, setG] = useState({ guest_name: '', guest_email: '', guest_phone: '', guest_country: '', arrival: '', notes: '' })
  const [accept, setAccept] = useState(false)
  const [paying, setPaying] = useState(false)

  useEffect(() => {
    fetch(`/api/book/${slug}`).then(async (r) => {
      if (r.status === 404) return setNotFound(true)
      const j = (await r.json()) as Avail
      setHotel(j.hotel)
      setCheckIn(sp.get('check_in') || j.hotel.today)
      setCheckOut(sp.get('check_out') || addDays(sp.get('check_in') || j.hotel.today, 2))
    }).catch(() => setNotFound(true))
  }, [slug, sp])

  async function search() {
    setLoading(true); setError(null); setPick(null)
    try {
      const r = await fetch(`/api/book/${slug}?check_in=${checkIn}&check_out=${checkOut}&adults=${adults}&children=${children}`)
      const j = (await r.json()) as Avail
      if (!r.ok) throw new Error(j.error ?? 'Error')
      setAvail(j)
    } catch (e) { setError((e as Error).message); setAvail(null) } finally { setLoading(false) }
  }

  async function pay() {
    if (!pick || !avail) return
    setPaying(true); setError(null)
    try {
      const r = await fetch(`/api/book/${slug}/reserve`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...g, check_in: avail.checkIn, check_out: avail.checkOut, room_type_id: pick.room.roomTypeId, rate: pick.rate.kind, adults, children, accept_policy: accept, lang }),
      })
      const j = (await r.json()) as { url?: string; error?: string }
      if (!r.ok || !j.url) throw new Error(j.error ?? 'Error')
      window.location.href = j.url
    } catch (e) { setError((e as Error).message); setPaying(false) }
  }

  const nights = avail?.nights ?? 0
  const dueNow = useMemo(() => {
    if (!pick) return 0
    if (pick.rate.prepayFull) return pick.rate.total
    return Math.round((pick.rate.total / Math.max(1, nights)) * Math.min(nights, Math.max(1, pick.rate.depositNights)) * 100) / 100
  }, [pick, nights])

  if (notFound) return <p className="p-10 text-center text-stone-600">{t.notFound}</p>
  if (!hotel) return <p className="p-10 text-center text-stone-400">…</p>

  return (
    <div className="mx-auto max-w-3xl px-4 pb-16 pt-8">
      <header className="mb-6 flex items-center justify-between">
        <div>
          <p className="text-[13px] uppercase tracking-[0.2em] text-stone-500">{t.book}</p>
          <h1 className="font-serif text-[34px] leading-tight text-stone-900">{hotel.name}</h1>
        </div>
        <div className="flex gap-1 text-[13px]">
          {(['en', 'es'] as Lang[]).map((l) => (
            <button key={l} onClick={() => setLang(l)} className={`rounded px-2 py-1 ${lang === l ? 'text-white' : 'text-stone-500'}`} style={lang === l ? { background: OLIVE } : {}}>{l.toUpperCase()}</button>
          ))}
        </div>
      </header>

      {sp.get('cancelled') && !avail && <p className="mb-4 rounded-lg bg-amber-50 px-4 py-3 text-[14px] text-amber-900">{t.cancelled}</p>}

      <section className="grid grid-cols-2 gap-3 rounded-2xl bg-white p-4 shadow-sm sm:grid-cols-5">
        <label className="text-[12px] text-stone-500 sm:col-span-1">{t.checkIn}<input type="date" className={field} min={hotel.today} value={checkIn} onChange={(e) => { setCheckIn(e.target.value); if (e.target.value >= checkOut) setCheckOut(addDays(e.target.value, 1)) }} /></label>
        <label className="text-[12px] text-stone-500 sm:col-span-1">{t.checkOut}<input type="date" className={field} min={addDays(checkIn || hotel.today, 1)} value={checkOut} onChange={(e) => setCheckOut(e.target.value)} /></label>
        <label className="text-[12px] text-stone-500">{t.adults}<select className={field} value={adults} onChange={(e) => setAdults(Number(e.target.value))}>{[1, 2, 3, 4].map((n) => <option key={n}>{n}</option>)}</select></label>
        <label className="text-[12px] text-stone-500">{t.children}<select className={field} value={children} onChange={(e) => setChildren(Number(e.target.value))}>{[0, 1, 2, 3].map((n) => <option key={n}>{n}</option>)}</select></label>
        <button onClick={search} disabled={loading || !checkIn || !checkOut} className="col-span-2 self-end rounded-lg px-4 py-2.5 text-[15px] font-medium text-white disabled:opacity-50 sm:col-span-1" style={{ background: OLIVE }}>{loading ? '…' : t.search}</button>
      </section>

      {error && <p className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-[14px] text-red-800">{error}</p>}

      {avail?.rooms && !pick && (
        <section className="mt-6 space-y-4">
          <p className="text-[14px] text-stone-600">{t.nights(nights)} · {adults + children} {lang === 'es' ? 'huéspedes' : 'guests'}</p>
          {avail.rooms.filter((r) => r.available).length === 0 && <p className="rounded-lg bg-white px-4 py-6 text-center text-stone-600 shadow-sm">{t.noRooms}</p>}
          {avail.rooms.map((room) => (
            <article key={room.roomTypeId} className={`overflow-hidden rounded-2xl bg-white shadow-sm ${room.available ? '' : 'opacity-60'}`}>
              {room.photos[0] && <img src={room.photos[0]} alt="" className="h-48 w-full object-cover" />}
              <div className="p-4">
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="font-serif text-[22px] text-stone-900">{room.name}</h2>
                  <span className="text-[13px] text-stone-500">{t.guests(room.maxGuests)}</span>
                </div>
                {room.description && <p className="mt-1 text-[14px] text-stone-600">{room.description}</p>}
                {!room.available && <p className="mt-2 text-[14px] text-stone-500">{room.reason === 'Sold out' ? t.soldOut : room.reason}</p>}
                <div className="mt-3 divide-y divide-stone-100">
                  {room.rates.map((rate) => (
                    <div key={rate.kind} className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div>
                        <p className="text-[15px] font-medium text-stone-900">{rate.name}</p>
                        <p className="text-[13px] text-stone-500">{rate.prepayFull ? t.nonRefundable : t.freeCancel(rate.freeCancelDays)}</p>
                      </div>
                      <div className="flex items-center gap-3">
                        <div className="text-right">
                          <p className="text-[17px] font-semibold text-stone-900">{money(rate.total)}</p>
                          <p className="text-[11px] text-stone-500">{t.taxes}</p>
                        </div>
                        <button onClick={() => setPick({ room, rate })} className="rounded-lg px-4 py-2 text-[14px] font-medium text-white" style={{ background: OLIVE }}>{t.select}</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </article>
          ))}
        </section>
      )}

      {pick && avail && (
        <section className="mt-6 grid gap-4 sm:grid-cols-[1fr_280px]">
          <div className="space-y-3 rounded-2xl bg-white p-4 shadow-sm">
            <h2 className="font-serif text-[22px] text-stone-900">{t.yourDetails}</h2>
            {([['guest_name', t.name, 'text'], ['guest_email', t.email, 'email'], ['guest_phone', t.phone, 'tel'], ['guest_country', t.country, 'text'], ['arrival', t.arrival, 'time']] as const).map(([k, label, type]) => (
              <label key={k} className="block text-[13px] text-stone-600">{label}
                <input type={type} className={field} value={g[k]} onChange={(e) => setG({ ...g, [k]: e.target.value })} />
              </label>
            ))}
            <label className="block text-[13px] text-stone-600">{t.notes}<textarea rows={2} className={field} value={g.notes} onChange={(e) => setG({ ...g, notes: e.target.value })} /></label>
            <label className="flex items-start gap-2 text-[13px] text-stone-700">
              <input type="checkbox" className="mt-1" checked={accept} onChange={(e) => setAccept(e.target.checked)} />{t.accept}
            </label>
          </div>
          <aside className="h-fit space-y-2 rounded-2xl bg-white p-4 text-[14px] shadow-sm">
            <p className="font-serif text-[20px] text-stone-900">{pick.room.name}</p>
            <p className="text-stone-600">{pick.rate.name}</p>
            <p className="text-stone-600">{avail.checkIn} → {avail.checkOut} · {t.nights(nights)}</p>
            <p className="text-[13px] text-stone-500">{pick.rate.prepayFull ? t.nonRefundable : `${t.freeCancel(pick.rate.freeCancelDays)}. ${t.deposit(pick.rate.depositNights)}.`}</p>
            <div className="border-t border-stone-100 pt-2">
              <div className="flex justify-between"><span>{t.total}</span><span className="font-semibold">{money(pick.rate.total)}</span></div>
              <p className="text-[11px] text-stone-500">{t.taxes}</p>
              <div className="mt-2 flex justify-between" style={{ color: OLIVE }}><span>{t.payNow}</span><span className="font-semibold">{money(dueNow)}</span></div>
              {!pick.rate.prepayFull && <div className="flex justify-between text-stone-500"><span>{t.payLater}</span><span>{money(Math.round((pick.rate.total - dueNow) * 100) / 100)}</span></div>}
            </div>
            <button onClick={pay} disabled={paying || !accept || !g.guest_name || !g.guest_email || !g.guest_phone}
              className="mt-2 w-full rounded-lg px-4 py-3 text-[15px] font-medium text-white disabled:opacity-50" style={{ background: OLIVE }}>
              {paying ? t.processing : t.pay(money(dueNow))}
            </button>
            <button onClick={() => setPick(null)} className="w-full py-1 text-[13px] text-stone-500">{t.back}</button>
          </aside>
        </section>
      )}
    </div>
  )
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params)
  return (
    <main className="min-h-screen bg-[#f5f2ec]">
      <Suspense fallback={null}><Booking slug={slug} /></Suspense>
    </main>
  )
}
