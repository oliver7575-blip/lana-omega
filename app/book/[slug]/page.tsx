'use client'

import { Suspense, use, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { T, money, pickLang, type Lang } from './i18n'

interface Rate { kind: string; name: string; total: number; net: number; refundable: boolean; freeCancelDays: number | null; depositNights: number; prepayFull: boolean }
interface Room { roomTypeId: string; name: string; description: string | null; photos: string[]; maxGuests: number; maxAdults: number; free: number; available: boolean; reason: string | null; rates: Rate[] }
interface Avail { hotel: { name: string; today: string }; checkIn?: string; checkOut?: string; nights?: number; multiRoom?: boolean; roomsNeeded?: number; rooms?: Room[]; error?: string }
interface Item { room: Room; rate: Rate }

/** Spreads the party over the chosen rooms: one adult per room first, then fill up to each room's size. */
function distribute(cart: Item[], adults: number, children: number): { adults: number; children: number }[] | null {
  if (adults < cart.length) return null
  const out = cart.map(() => ({ adults: 1, children: 0 }))
  let a = adults - cart.length
  let c = children
  cart.forEach((it, i) => {
    const addA = Math.min(a, it.room.maxAdults - 1, it.room.maxGuests - 1)
    out[i].adults += addA; a -= addA
    const addC = Math.min(c, it.room.maxGuests - out[i].adults)
    out[i].children += addC; c -= addC
  })
  return a === 0 && c === 0 ? out : null
}

/** Due now for one room: full amount (non-refundable) or its deposit nights. */
const dueFor = (rate: Rate, nights: number) => rate.prepayFull ? rate.total : Math.round((rate.total / Math.max(1, nights)) * Math.min(nights, Math.max(1, rate.depositNights)) * 100) / 100

const OLIVE = '#5c6b3c'
const addDays = (d: string, n: number) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10)
const field = 'mt-1 block h-11 w-full min-w-0 rounded-lg border border-stone-300 bg-white px-3 text-[15px] text-stone-900 focus:border-stone-500 focus:outline-none'
// Date fields: a little less side padding so the whole date (dd/mm/yyyy) always fits, Safari included.
const dateField = `${field} appearance-none px-2 text-center text-[17px] leading-[2.6rem] tabular-nums [&::-webkit-date-and-time-value]:text-center [&::-webkit-date-and-time-value]:leading-[2.6rem] [&::-webkit-datetime-edit]:inline-flex [&::-webkit-datetime-edit]:h-full [&::-webkit-datetime-edit]:items-center [&::-webkit-datetime-edit]:justify-center [&::-webkit-datetime-edit]:p-0`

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
  const [cart, setCart] = useState<Item[]>([])
  const [details, setDetails] = useState(false)
  const [g, setG] = useState({ first_name: '', last_name: '', guest_email: '', guest_phone: '', guest_country: '', arrival: '', notes: '' })
  const [accept, setAccept] = useState(false)
  const [paying, setPaying] = useState(false)

  // Links from Lana / the website can carry the stay: ?check_in=2027-01-10 or 20270110, &check_out=…, &adults=2, &children=0, &lang=es
  const [autoSearch, setAutoSearch] = useState(false)
  useEffect(() => {
    const day = (v: string | null) => {
      const d = (v ?? '').replace(/-/g, '')
      return /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null
    }
    fetch(`/api/book/${slug}`).then(async (r) => {
      if (r.status === 404) return setNotFound(true)
      const j = (await r.json()) as Avail
      setHotel(j.hotel)
      const ci = day(sp.get('check_in'))
      const co = day(sp.get('check_out'))
      const validIn = ci && ci >= j.hotel.today ? ci : null
      setCheckIn(validIn || j.hotel.today)
      setCheckOut(validIn && co && co > validIn ? co : addDays(validIn || j.hotel.today, 2))
      const a = Number(sp.get('adults')); if (a >= 1 && a <= 8) setAdults(Math.floor(a))
      const c = Number(sp.get('children')); if (c >= 0 && c <= 6) setChildren(Math.floor(c))
      if (validIn && co && co > validIn) setAutoSearch(true)
    }).catch(() => setNotFound(true))
  }, [slug, sp])

  async function search() {
    setLoading(true); setError(null); setCart([]); setDetails(false)
    try {
      const r = await fetch(`/api/book/${slug}?check_in=${checkIn}&check_out=${checkOut}&adults=${adults}&children=${children}`)
      const j = (await r.json()) as Avail
      if (!r.ok) throw new Error(j.error ?? 'Error')
      setAvail(j)
    } catch (e) { setError((e as Error).message); setAvail(null) } finally { setLoading(false) }
  }

  // Dates came with the link: show the rooms straight away.
  useEffect(() => {
    if (autoSearch && checkIn && checkOut) { setAutoSearch(false); search() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSearch, checkIn, checkOut])

  async function pay() {
    if (!cart.length || !avail || !split) return
    setPaying(true); setError(null)
    try {
      const r = await fetch(`/api/book/${slug}/reserve`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...g, guest_name: `${g.first_name.trim()} ${g.last_name.trim()}`, check_in: avail.checkIn, check_out: avail.checkOut, accept_policy: accept, lang,
          rooms: cart.map((it, i) => ({ room_type_id: it.room.roomTypeId, rate: it.rate.kind, adults: split[i].adults, children: split[i].children })),
        }),
      })
      const j = (await r.json()) as { url?: string; error?: string }
      if (!r.ok || !j.url) throw new Error(j.error ?? 'Error')
      window.location.href = j.url
    } catch (e) { setError((e as Error).message); setPaying(false) }
  }

  const nights = avail?.nights ?? 0
  const split = useMemo(() => (cart.length ? distribute(cart, adults, children) : null), [cart, adults, children])
  const capacity = cart.reduce((n, it) => n + it.room.maxGuests, 0)
  const total = Math.round(cart.reduce((t, it) => t + it.rate.total, 0) * 100) / 100
  const dueNow = Math.round(cart.reduce((t, it) => t + dueFor(it.rate, nights), 0) * 100) / 100
  const countOf = (typeId: string) => cart.filter((it) => it.room.roomTypeId === typeId).length
  const multi = !!avail?.multiRoom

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

      <section className="grid grid-cols-2 gap-3 rounded-2xl bg-white p-4 shadow-sm sm:grid-cols-[minmax(160px,1.4fr)_minmax(160px,1.4fr)_minmax(70px,.7fr)_minmax(70px,.7fr)_auto]">
        <label className="text-[12px] text-stone-500 sm:col-span-1">{t.checkIn}<input type="date" className={dateField} min={hotel.today} value={checkIn} onChange={(e) => { setCheckIn(e.target.value); if (e.target.value >= checkOut) setCheckOut(addDays(e.target.value, 1)) }} /></label>
        <label className="text-[12px] text-stone-500 sm:col-span-1">{t.checkOut}<input type="date" className={dateField} min={addDays(checkIn || hotel.today, 1)} value={checkOut} onChange={(e) => setCheckOut(e.target.value)} /></label>
        <label className="text-[12px] text-stone-500">{t.adults}<select className={field} value={adults} onChange={(e) => setAdults(Number(e.target.value))}>{[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n}>{n}</option>)}</select></label>
        <label className="text-[12px] text-stone-500">{t.children}<select className={field} value={children} onChange={(e) => setChildren(Number(e.target.value))}>{[0, 1, 2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}</select></label>
        <button onClick={search} disabled={loading || !checkIn || !checkOut} className="col-span-2 h-11 self-end whitespace-nowrap rounded-lg px-5 text-[15px] font-medium text-white disabled:opacity-50 sm:col-span-1" style={{ background: OLIVE }}>{loading ? '…' : t.search}</button>
      </section>

      {error && <p className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-[14px] text-red-800">{error}</p>}

      {avail?.rooms && !details && (
        <section className={`mt-6 space-y-4 ${multi && cart.length ? 'pb-40' : ''}`}>
          <p className="text-[14px] text-stone-600">{t.nights(nights)} · {adults + children} {lang === 'es' ? 'huéspedes' : 'guests'}</p>
          {multi && <p className="rounded-lg px-4 py-3 text-[14px] text-white" style={{ background: OLIVE }}>{t.needRooms(adults + children, avail.roomsNeeded ?? 2)}</p>}
          {avail.rooms.filter((r) => r.available).length === 0 && <p className="rounded-lg bg-white px-4 py-6 text-center text-stone-600 shadow-sm">{t.noRooms}</p>}
          {avail.rooms.map((room) => (
            <article key={room.roomTypeId} className={`overflow-hidden rounded-2xl bg-white shadow-sm ${room.available ? '' : 'opacity-60'}`}>
              {room.photos[0] && <img src={room.photos[0]} alt="" className="h-48 w-full object-cover" />}
              <div className="p-4">
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="font-serif text-[22px] text-stone-900">{room.name}</h2>
                  <span className="text-[13px] text-stone-500">{t.guests(room.maxGuests)}{multi && room.available ? ` · ${t.left(room.free - countOf(room.roomTypeId))}` : ''}</span>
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
                        {multi ? (
                          <button onClick={() => setCart([...cart, { room, rate }])} disabled={countOf(room.roomTypeId) >= room.free}
                            className="rounded-lg border px-4 py-2 text-[14px] font-medium disabled:opacity-40" style={{ borderColor: OLIVE, color: OLIVE }}>+ {t.addRoom}</button>
                        ) : (
                          <button onClick={() => { setCart([{ room, rate }]); setDetails(true) }} className="rounded-lg px-4 py-2 text-[14px] font-medium text-white" style={{ background: OLIVE }}>{t.select}</button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </article>
          ))}
        </section>
      )}

      {multi && cart.length > 0 && !details && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-stone-200 bg-white/95 px-4 py-3 shadow-lg backdrop-blur">
          <div className="mx-auto max-w-3xl">
            <p className="text-[13px] font-semibold text-stone-800">{t.yourRooms}</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {cart.map((it, i) => (
                <span key={i} className="flex items-center gap-2 rounded-full bg-stone-100 px-3 py-1 text-[13px] text-stone-700">
                  {it.room.name} · {it.rate.name} · {money(it.rate.total)}
                  <button onClick={() => setCart(cart.filter((_, j) => j !== i))} className="text-stone-400" aria-label={t.remove}>✕</button>
                </span>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className={`text-[13px] ${capacity >= adults + children && split ? 'text-stone-600' : 'text-amber-700'}`}>
                {t.placed(Math.min(capacity, adults + children), adults + children)}{capacity >= adults + children && !split ? ` · ${t.oneAdultEach}` : ''}
              </span>
              <span className="text-[15px] font-semibold text-stone-900">{money(total)}</span>
              <button onClick={() => setDetails(true)} disabled={!split} className="rounded-lg px-5 py-2 text-[14px] font-medium text-white disabled:opacity-40" style={{ background: OLIVE }}>{t.continue}</button>
            </div>
          </div>
        </div>
      )}

      {details && cart.length > 0 && avail && (
        <section className="mt-6 grid gap-4 sm:grid-cols-[1fr_280px]">
          <div className="space-y-3 rounded-2xl bg-white p-4 shadow-sm">
            <h2 className="font-serif text-[22px] text-stone-900">{t.yourDetails}</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              {([['first_name', t.firstName, 'given-name'], ['last_name', t.lastName, 'family-name']] as const).map(([k, label, ac]) => (
                <label key={k} className="block text-[13px] text-stone-600">{label} *
                  <input type="text" autoComplete={ac} className={field} value={g[k]} onChange={(e) => setG({ ...g, [k]: e.target.value })} />
                </label>
              ))}
            </div>
            {([['guest_email', t.email, 'email'], ['guest_phone', t.phone, 'tel'], ['guest_country', t.country, 'text'], ['arrival', t.arrival, 'time']] as const).map(([k, label, type]) => (
              <label key={k} className="block text-[13px] text-stone-600">{label} *
                <input type={type} className={field} value={g[k]} onChange={(e) => setG({ ...g, [k]: e.target.value })} />
              </label>
            ))}
            <label className="block text-[13px] text-stone-600">{t.notes}<textarea rows={2} className={field} value={g.notes} onChange={(e) => setG({ ...g, notes: e.target.value })} /></label>
            <label className="flex items-start gap-2 text-[13px] text-stone-700">
              <input type="checkbox" className="mt-1" checked={accept} onChange={(e) => setAccept(e.target.checked)} />{t.accept}
            </label>
          </div>
          <aside className="h-fit space-y-2 rounded-2xl bg-white p-4 text-[14px] shadow-sm">
            {cart.map((it, i) => (
              <div key={i} className={i ? 'border-t border-stone-100 pt-2' : ''}>
                <p className="font-serif text-[18px] text-stone-900">{cart.length > 1 ? `${t.roomN(i + 1)} · ` : ''}{it.room.name}</p>
                <p className="text-stone-600">{it.rate.name}{split?.[i] ? ` · ${split[i].adults + split[i].children} ${lang === 'es' ? 'huésp.' : 'guests'}` : ''} · {money(it.rate.total)}</p>
                <p className="text-[12px] text-stone-500">{it.rate.prepayFull ? t.nonRefundable : `${t.freeCancel(it.rate.freeCancelDays)}. ${t.deposit(it.rate.depositNights)}.`}</p>
              </div>
            ))}
            <p className="text-stone-600">{avail.checkIn} → {avail.checkOut} · {t.nights(nights)}</p>
            <div className="border-t border-stone-100 pt-2">
              <div className="flex justify-between text-stone-900"><span>{t.total}</span><span className="font-semibold">{money(total)}</span></div>
              <p className="text-[11px] text-stone-500">{t.taxes}</p>
              <div className="mt-2 flex justify-between" style={{ color: OLIVE }}><span>{t.payNow}</span><span className="font-semibold">{money(dueNow)}</span></div>
              {dueNow < total - 0.005 && <div className="flex justify-between text-stone-500"><span>{t.payLater}</span><span>{money(Math.round((total - dueNow) * 100) / 100)}</span></div>}
            </div>
            <button onClick={pay} disabled={paying || !accept || !split || !g.first_name.trim() || !g.last_name.trim() || !g.guest_email || !g.guest_phone || !g.guest_country.trim() || !g.arrival}
              className="mt-2 w-full rounded-lg px-4 py-3 text-[15px] font-medium text-white disabled:opacity-50" style={{ background: OLIVE }}>
              {paying ? t.processing : t.pay(money(dueNow))}
            </button>
            <button onClick={() => { setDetails(false); if (!multi) setCart([]) }} className="w-full py-1 text-[13px] text-stone-500">{t.back}</button>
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
