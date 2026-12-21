'use client'

import { Suspense, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { PmsTabs, SOURCES, addDays, api, btn, fmtDate, hotelToday, input, money, nightsBetween } from '@/components/pms/shared'

interface QuoteOption {
  roomTypeId: string; name: string; maxGuests: number; free: number
  freeRooms: { id: string; name: string }[]; problems: string[]
  plans: { kind: string; name: string; eligible: boolean; net: number; total: number }[]
}

function NewReservation() {
  const sp = useSearchParams()
  const today = useMemo(() => hotelToday(), [])
  const [checkIn, setCheckIn] = useState(sp.get('check_in') || today)
  const [checkOut, setCheckOut] = useState(sp.get('check_out') || addDays(sp.get('check_in') || today, 1))
  const [typeId, setTypeId] = useState(sp.get('room_type_id') || '')
  const [roomId, setRoomId] = useState(sp.get('room_id') || '')
  const [plan, setPlan] = useState('standard')
  const [source, setSource] = useState('direct')
  const [quote, setQuote] = useState<QuoteOption[] | null>(null)
  const [quoteErr, setQuoteErr] = useState<string | null>(null)
  const [f, setF] = useState({ first_name: '', last_name: '', guest_phone: '', guest_email: '', guest_country: '', adults: '2', children: '0', estimated_arrival: '', channel_booking_id: '', notes: '', total: '' })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // "New reservation for this guest" from a guest profile: fill in their details.
  const profileId = sp.get('guest')
  const [profileName, setProfileName] = useState<string | null>(null)
  useEffect(() => {
    if (!profileId) return
    api<{ guest: { name: string; phone: string | null; email: string | null; country: string | null } }>(`/api/pms/guests/${profileId}`)
      .then(({ guest: g }) => {
        setProfileName(g.name)
        setF((x) => ({ ...x, first_name: g.name.trim().split(/\s+/)[0] ?? '', last_name: g.name.trim().split(/\s+/).slice(1).join(' '), guest_phone: g.phone ?? '', guest_email: g.email ?? '', guest_country: g.country ?? '' }))
      }).catch(() => {})
  }, [profileId])

  useEffect(() => {
    if (!checkIn || !checkOut || checkOut <= checkIn) { setQuote(null); setQuoteErr('Check-out must be after check-in'); return }
    setQuoteErr(null)
    api<{ options: QuoteOption[] }>(`/api/pms/quote?check_in=${checkIn}&check_out=${checkOut}`)
      .then((q) => setQuote(q.options)).catch((e) => setQuoteErr(e.message))
  }, [checkIn, checkOut])

  const nights = checkOut > checkIn ? nightsBetween(checkIn, checkOut) : 0
  const selected = quote?.find((o) => o.roomTypeId === typeId)
  const selectedPlan = selected?.plans.find((p) => p.kind === plan)
  const isOta = ['booking_com', 'airbnb', 'expedia'].includes(source)

  // The room picked in the calendar may not be free for the new dates.
  useEffect(() => {
    if (selected && roomId && !selected.freeRooms.some((r) => r.id === roomId)) setRoomId('')
  }, [selected, roomId])

  async function save() {
    setError(null)
    if (!typeId) return setError('Pick a room type')
    if (!f.first_name.trim() || !f.last_name.trim()) return setError('First name and last name are required')
    if (!f.guest_email.trim() && !f.guest_phone.trim()) return setError('Enter an email or a phone number')
    if (f.guest_email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.guest_email.trim())) return setError('That email address doesn\'t look right')
    if (!f.guest_country.trim()) return setError('Country is required')
    if (!f.estimated_arrival) return setError('Estimated arrival time is required')
    if (isOta && !f.channel_booking_id.trim()) return setError(`Enter the ${SOURCES[source]} reservation number`)
    setSaving(true)
    try {
      const r = await api<{ id: string }>('/api/pms/reservations', {
        method: 'POST',
        body: JSON.stringify({ ...f, guest_name: `${f.first_name.trim()} ${f.last_name.trim()}`, check_in: checkIn, check_out: checkOut, room_type_id: typeId, room_id: roomId || undefined, rate_plan: plan, source, total: f.total || undefined, profile_id: profileId || undefined }),
      })
      window.location.href = `/pms/reservations/${r.id}`
    } catch (e) {
      setError((e as Error).message)
      setSaving(false)
    }
  }

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value })

  return (
    <div className="w-full max-w-5xl">
      <h1 className="mb-2 text-[20px] font-semibold leading-tight tracking-tight text-white">New reservation</h1>
      <PmsTabs active="reservations" />

      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <div className="space-y-4">
          <section className="rounded-lg border border-line bg-surface/40 p-3">
            <div className="flex flex-wrap items-end gap-3 text-[12px] text-navy/60">
              <label className="flex flex-col gap-1">Check-in<input type="date" className={input} value={checkIn} onChange={(e) => { setCheckIn(e.target.value); if (e.target.value >= checkOut) setCheckOut(addDays(e.target.value, 1)) }} /></label>
              <label className="flex flex-col gap-1">Check-out<input type="date" className={input} value={checkOut} min={addDays(checkIn, 1)} onChange={(e) => setCheckOut(e.target.value)} /></label>
              <span className="pb-1 text-[13px] text-white">{nights} night{nights === 1 ? '' : 's'}</span>
              <label className="flex flex-col gap-1">Source
                <select className={input} value={source} onChange={(e) => setSource(e.target.value)}>
                  {Object.entries(SOURCES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
            </div>
            {quoteErr && <p className="mt-2 text-[12px] text-red-300">{quoteErr}</p>}
            <p className="mt-2 text-[11px] text-navy/45">Prices below are for the whole stay, before tax (IVA 16% + ISH 3% are added — not for walk-ins).</p>

            <table className="mt-3 w-full text-[12px]">
              <thead><tr className="text-left text-navy/55">
                <th className="py-1 font-normal">Room type</th><th className="font-normal">Free</th>
                {quote?.[0]?.plans.map((p) => <th key={p.kind} className="font-normal">{p.name}</th>)}
              </tr></thead>
              <tbody>
                {quote?.map((o) => (
                  <tr key={o.roomTypeId} className={`border-t border-line/60 ${typeId === o.roomTypeId ? 'bg-clay/10' : ''}`}>
                    <td className="py-1">
                      <label className="flex cursor-pointer items-center gap-2 text-white">
                        <input type="radio" name="type" checked={typeId === o.roomTypeId} disabled={o.free <= 0} onChange={() => { setTypeId(o.roomTypeId); setRoomId('') }} />
                        {o.name} <span className="text-navy/45">· {o.maxGuests} guests</span>
                      </label>
                      {o.problems.length > 0 && <div className="pl-5 text-[11px] text-amber-200/80">{o.problems.slice(0, 2).join(' · ')}{o.problems.length > 2 ? ' …' : ''}</div>}
                    </td>
                    <td className={o.free > 0 ? 'text-white' : 'text-red-300'}>{o.free}</td>
                    {o.plans.map((p) => (
                      <td key={p.kind}>
                        {p.eligible ? (
                          <label className="flex cursor-pointer items-center gap-1 text-white">
                            <input type="radio" name="plan" disabled={o.free <= 0} checked={typeId === o.roomTypeId && plan === p.kind} onChange={() => { setTypeId(o.roomTypeId); setPlan(p.kind) }} />
                            {o.problems.some((x) => x.startsWith('no price')) ? '—' : <span title={`${money(p.net)} + taxes`}>{money(p.net)}</span>}
                          </label>
                        ) : <span className="text-navy/35">—</span>}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>

            {selected && (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-navy/60">
                Room
                <select className={input} value={roomId} onChange={(e) => setRoomId(e.target.value)}>
                  <option value="">First free room (automatic)</option>
                  {selected.freeRooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </div>
            )}
          </section>

          <section className="grid gap-2 rounded-lg border border-line bg-surface/40 p-3 text-[12px] text-navy/60 sm:grid-cols-2">
            <label className="flex flex-col gap-1">First name *<input className={input} value={f.first_name} onChange={set('first_name')} autoComplete="off" /></label>
            <label className="flex flex-col gap-1">Last name *<input className={input} value={f.last_name} onChange={set('last_name')} autoComplete="off" /></label>
            {profileName && <p className="-mt-1 text-[11px] text-emerald-300 sm:col-span-2">Linked to guest profile: {profileName}</p>}
            <label className="flex flex-col gap-1">Phone (WhatsApp) *<input className={input} value={f.guest_phone} onChange={set('guest_phone')} placeholder="+52 …" /></label>
            <label className="flex flex-col gap-1">Email *<input type="email" className={input} value={f.guest_email} onChange={set('guest_email')} /></label>
            <p className="-mt-1 text-[11px] text-navy/55 sm:col-span-2">* Phone or email — at least one of the two.</p>
            <label className="flex flex-col gap-1">Country *<input className={input} value={f.guest_country} onChange={set('guest_country')} /></label>
            <label className="flex flex-col gap-1">Estimated arrival *<input type="time" className={input} value={f.estimated_arrival} onChange={set('estimated_arrival')} /></label>
            <label className="flex flex-col gap-1">Adults<input type="number" min={1} className={input} value={f.adults} onChange={set('adults')} /></label>
            <label className="flex flex-col gap-1">Children<input type="number" min={0} className={input} value={f.children} onChange={set('children')} /></label>
            {(isOta || source === 'other') && (
              <label className="flex flex-col gap-1 sm:col-span-2">
                {isOta ? `${SOURCES[source]} reservation number *` : 'Source reservation number (optional)'}
                <input className={`${input} ${isOta && !f.channel_booking_id.trim() ? 'border-amber-300/60' : ''}`} value={f.channel_booking_id} onChange={set('channel_booking_id')}
                  placeholder={source === 'booking_com' ? 'e.g. 5123456789' : source === 'airbnb' ? 'e.g. HMABCD1234' : source === 'expedia' ? 'e.g. 1234567890' : ''} />
              </label>
            )}
            <label className="flex flex-col gap-1 sm:col-span-2">Notes<textarea rows={2} className={input} value={f.notes} onChange={set('notes')} /></label>
          </section>
        </div>

        <aside className="h-fit space-y-2 rounded-lg border border-line bg-surface/40 p-3 text-[13px]">
          <p className="font-semibold text-white">Summary</p>
          <p className="text-navy/70">{fmtDate(checkIn, { weekday: 'short', day: 'numeric', month: 'short' })} → {fmtDate(checkOut, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</p>
          <p className="text-navy/70">{selected ? `Type ${selected.name}` : 'No room type picked'}{roomId && selected ? ` · ${selected.freeRooms.find((r) => r.id === roomId)?.name}` : ''}</p>
          <p className="text-navy/70">{selectedPlan?.name ?? '—'}</p>
          {selectedPlan && (() => {
            const net = f.total ? Number(f.total) : selectedPlan.net
            const taxed = source !== 'walk_in' // walk-ins are charged without taxes
            const iva = taxed ? Math.round(net * 16) / 100 : 0
            const ish = taxed ? Math.round(net * 3) / 100 : 0
            return (
              <div className="space-y-0.5 text-[12px] text-navy/70">
                <div className="flex justify-between"><span>Room ({nights} night{nights === 1 ? '' : 's'})</span><span>{money(net)}</span></div>
                {taxed ? (<>
                  <div className="flex justify-between"><span>IVA 16%</span><span>{money(iva)}</span></div>
                  <div className="flex justify-between"><span>ISH 3%</span><span>{money(ish)}</span></div>
                </>) : <div className="text-[11px] text-navy/55">Walk-in: no taxes</div>}
                <div className="flex justify-between border-t border-line pt-1 text-[16px] font-semibold text-white"><span>Total</span><span>{money(net + iva + ish)}</span></div>
              </div>
            )
          })()}
          {!selectedPlan && <p className="text-[18px] font-semibold text-white">—</p>}
          {plan === 'non_refundable' && <p className="text-[11px] text-navy/55">Non-refundable: paid in full, no refund.</p>}
          {plan !== 'non_refundable' && selectedPlan && !isOta && (
            <p className="text-[11px] text-navy/55">Deposit 1 night at booking · free cancellation until 5 days before arrival.</p>
          )}
          {isOta && <p className="text-[11px] text-amber-200/80">{SOURCES[source]} collects payment — never ask the guest to pay.</p>}
          <label className="flex flex-col gap-1 text-[12px] text-navy/60">Override room price, before tax (optional)
            <input type="number" min={0} className={input} value={f.total} onChange={set('total')} placeholder="Use calculated price" />
          </label>
          {error && <p className="rounded-md bg-red-500/10 px-2 py-1 text-[12px] text-red-300">{error}</p>}
          <button className={`${btn} w-full`} disabled={saving || !selected} onClick={save}>{saving ? 'Saving…' : 'Create reservation'}</button>
        </aside>
      </div>
    </div>
  )
}

export default function Page() {
  return <Suspense fallback={null}><NewReservation /></Suspense>
}
