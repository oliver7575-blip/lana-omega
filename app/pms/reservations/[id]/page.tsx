'use client'

import FacturaLinkPanel from '@/components/pms/FacturaLinkPanel'
import { Fragment, use, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import QRCode from 'qrcode'
import InvoicesPanel from '@/components/pms/InvoicesPanel'
import OnlineCheckinPanel from '@/components/pms/OnlineCheckinPanel'
import ExtendStay from '@/components/pms/ExtendStay'
import { PmsTabs, SOURCES, StatusPill, api, btn, btnGhost, fmtDate, hotelToday, input, money, nightsBetween } from '@/components/pms/shared'

interface Detail {
  reservation: {
    id: string; code: string; status: string; source: string; channel_booking_id: string | null
    check_in: string; check_out: string; adults: number; children: number
    guest_name: string; guest_email: string | null; guest_phone: string | null; guest_country: string | null
    stripe_payment_method?: string | null; card_brand?: string | null; card_last4?: string | null; card_saved_at?: string | null
    estimated_arrival: string | null; notes: string | null; total: number; ota_collects: boolean; created_at: string
    pms_reservation_rooms: { id: string; room_type_id: string; room_id: string | null; pms_room_types: { name: string } | null; pms_rooms: { name: string } | null }[]
    pms_rate_plans: { name: string; kind: string; refundable: boolean; free_cancel_days: number | null; deposit_nights: number; prepay_full: boolean } | null
  }
  folio: { id: string; kind: string; description: string; amount: number; night?: string | null; iva_amount: number; ish_amount: number; stripe_payment_intent: string | null; method: string | null; voided: boolean; created_by: string | null; created_at: string; pos_charge_id?: string | null }[]
  events: { event_type: string; detail: string | null; by_whom: string | null; created_at: string }[]
  totals: { charges: number; paid: number; refunded: number; balance: number; iva: number; ish: number }
  tax?: { iva: number; ish: number }
  profile: { id: string; name: string; language: string | null; preferences: string | null; notes: string | null; tags: string[]; vip: boolean; do_not_rebook: boolean; other_stays: number } | null
}

type FolioLine = Detail['folio'][number]

// Stripe = a card payment link (deposit / balance / any amount) sent to the guest, not a line typed in by hand.
const PAY_METHODS = [['cash', 'Cash'], ['stripe', 'Stripe'], ['booking_com', 'Booking.com'], ['airbnb', 'Airbnb'], ['pro_bono', 'Pro Bono']] as const
const METHOD_NAME: Record<string, string> = { ...Object.fromEntries(PAY_METHODS), card: 'Credit Card', transfer: 'Transfer', stripe: 'Stripe' }
/** Bill rows in order; the lines of one bar bill (same POS charge) come together under one "Bar" row. */
function billRows(folio: FolioLine[]): ({ type: 'line'; line: FolioLine } | { type: 'bar'; key: string; lines: FolioLine[] })[] {
  const out: ({ type: 'line'; line: FolioLine } | { type: 'bar'; key: string; lines: FolioLine[] })[] = []
  const bars = new Map<string, FolioLine[]>()
  for (const l of folio) {
    if (l.kind === 'pos' && l.pos_charge_id) {
      const g = bars.get(l.pos_charge_id)
      if (g) { g.push(l); continue }
      const lines = [l]
      bars.set(l.pos_charge_id, lines)
      out.push({ type: 'bar', key: `bar-${l.pos_charge_id}`, lines })
    } else out.push({ type: 'line', line: l })
  }
  return out
}

// Same receipt paper as the bar POS bill.
const PAPER = { bg: '#f4f1e4', ink: '#1d2014', mute: '#6b6a58', faint: '#a9a690', rule: '#9c9a84', paid: '#2f6b3a', refund: '#8a5a00', font: 'ui-monospace, SFMono-Regular, Menlo, monospace' }

// What the calendar says after an action taken in the popup.
const NOTE: Record<string, string> = {
  check_in: 'Checked in', check_out: 'Checked out', undo_check_in: 'Check-in undone', check_back_in: 'Checked back in', no_show: 'Marked as no-show',
  cancel: 'Reservation cancelled', assign_room: 'Room changed', edit: 'Reservation saved', void_line: 'Line voided', stripe_refund: 'Refund sent',
  add_line: 'Added to the bill', charge_card: 'Card charged', forget_card: 'Card removed',
}

export default function ReservationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  // Opened as a popup over the calendar: every action saves, then closes the popup and refreshes the calendar.
  const popup = (usePathname() ?? '').endsWith('/popup')
  const done = useCallback((note: string) => {
    if (popup && window.parent !== window) window.parent.postMessage({ type: 'esc-res-done', note }, window.location.origin)
  }, [popup])
  const today = useMemo(() => hotelToday(), [])
  const [d, setD] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<Record<string, string> | null>(null)
  const [freeRooms, setFreeRooms] = useState<{ id: string; name: string }[]>([])
  const [customLink, setCustomLink] = useState<string | null>(null)
  // The amount row is for a link sent to the guest ('send') or a QR code shown on screen ('qr').
  const [customMode, setCustomMode] = useState<'send' | 'qr'>('send')
  const [line, setLine] = useState({ kind: 'payment', amount: '', method: 'cash', description: '' })
  // Extra charge: which taxes go on top (IVA on by default, except walk-ins; ISH off).
  const [tax, setTax] = useState<{ iva: boolean; ish: boolean } | null>(null)
  const [links, setLinks] = useState<{ id: string; kind: string; amount: number; status: string; link_url: string | null; created_at: string; error: string | null }[]>([])
  const [linkMsg, setLinkMsg] = useState<string | null>(null)

  const loadLinks = useCallback((code: string) => {
    api<{ requests: { id: string; reservation_id: string; kind: string; amount: number; status: string; link_url: string | null; created_at: string; error: string | null }[] }>('/api/payments')
      .then((r) => setLinks(r.requests.filter((x) => x.reservation_id === code))).catch(() => setLinks([]))
  }, [])
  useEffect(() => { if (d?.reservation.code) loadLinks(d.reservation.code) }, [d, loadLinks])

  // QR code of a payment link, for the guest to scan at the desk (like the bar POS).
  const [qr, setQr] = useState<{ url: string; img: string; amount: number } | null>(null)
  async function makeLink(kind: 'deposit' | 'balance', amount?: number, show: 'send' | 'qr' = 'send') {
    if (!d) return
    setBusy(true); setError(null); setLinkMsg(null)
    try {
      const r = await api<{ request: { id: string; link_url: string; amount: number }; reused: boolean }>('/api/payments', { method: 'POST', body: JSON.stringify({ reservationId: d.reservation.code, kind, ...(amount !== undefined ? { amount } : {}) }) })
      if (show === 'qr') {
        const img = await QRCode.toDataURL(r.request.link_url, { width: 560, margin: 2, errorCorrectionLevel: 'M' })
        setQr({ url: r.request.link_url, img, amount: r.request.amount })
        loadLinks(d.reservation.code)
        return
      }
      const made = `${r.reused ? 'Existing' : 'New'} ${amount !== undefined ? 'payment' : kind} link for ${money(r.request.amount)}`
      setLinkMsg(`${made} — sending it to the guest…`)
      // Send it straight away to the email and WhatsApp on file.
      try {
        const s = await api<{ channels: string[]; problems: string[] }>(`/api/pms/reservations/${id}`, { method: 'PATCH', body: JSON.stringify({ action: 'send_pay_link', request_id: r.request.id }) })
        const msg = `${made} — ${s.channels.length ? `sent by ${s.channels.join(' and ')}` : 'not sent'}.${s.problems.length ? ` Not sent: ${s.problems.join('; ')}.` : ''}`
        setLinkMsg(msg)
        if (s.channels.length && !s.problems.length) done(msg)
      } catch (e) {
        setLinkMsg(`${made} — could not send it: ${(e as Error).message}. Copy it and send it to the guest.`)
      }
      loadLinks(d.reservation.code)
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  async function recheck(reqId: string) {
    setBusy(true)
    try { await api(`/api/payments/${reqId}`, { method: 'PATCH', body: JSON.stringify({ action: 'recheck' }) }); load() } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  const load = useCallback(() => {
    api<Detail>(`/api/pms/reservations/${id}`).then((x) => { setD(x); setError(null) }).catch((e) => setError(e.message))
  }, [id])
  useEffect(load, [load])

  // Rooms of the booked type that are free for the whole stay (plus the one it already has).
  useEffect(() => {
    if (!d) return
    const r = d.reservation
    const rr = r.pms_reservation_rooms[0]
    if (!rr || ['cancelled', 'checked_out', 'no_show'].includes(r.status)) return
    api<{ options: { roomTypeId: string; freeRooms: { id: string; name: string }[] }[] }>(`/api/pms/quote?check_in=${r.check_in}&check_out=${r.check_out}`)
      .then((q) => {
        const list = q.options.find((o) => o.roomTypeId === rr.room_type_id)?.freeRooms ?? []
        if (rr.room_id && rr.pms_rooms && !list.some((x) => x.id === rr.room_id)) list.unshift({ id: rr.room_id, name: rr.pms_rooms.name })
        setFreeRooms(list)
      }).catch(() => setFreeRooms([]))
  }, [d])

  async function act(body: Record<string, unknown>, confirmText?: string) {
    if (confirmText && !confirm(confirmText)) return
    setBusy(true)
    setError(null)
    try {
      await api(`/api/pms/reservations/${id}`, { method: 'PATCH', body: JSON.stringify({ today, ...body }) })
      setEdit(null)
      load()
      done(NOTE[String(body.action)] ?? 'Saved')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  // What the guest owes now: the deposit while arrival is more than 5 days away, the full balance after that.
  const due = useMemo(() => {
    if (!d) return null
    const r = d.reservation
    const balance = Math.max(0, Math.round(d.totals.balance * 100) / 100)
    if (r.source === 'booking_com' || r.source === 'airbnb') {
      const via = r.source === 'airbnb' ? 'Airbnb' : 'Booking.com'
      return { amount: 0, label: r.status === 'cancelled' ? `Refunded via ${via}` : balance > 0.004 ? `Room paid via ${via} · extras due ${money(balance)}` : `Paid via ${via}` }
    }
    if (r.ota_collects || balance <= 0.004) return { amount: 0, label: 'Nothing due' }
    const daysAway = Math.round((Date.parse(r.check_in + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000)
    const plan = r.pms_rate_plans
    if (daysAway > 5 && plan && !plan.prepay_full) {
      const nightsArr = d.folio.filter((l) => l.kind === 'room' && !l.voided).sort((a, b) => String(a.night).localeCompare(String(b.night)))
      const deposit = nightsArr.slice(0, Math.max(1, Number(plan.deposit_nights ?? 1))).reduce((t, l) => t + Number(l.amount), 0)
      const left = Math.round(Math.max(0, Math.min(balance, deposit - d.totals.paid - d.totals.refunded)) * 100) / 100
      return left > 0.004 ? { amount: left, label: 'Deposit due' } : { amount: 0, label: 'Deposit paid · balance due 5 days before arrival' }
    }
    return { amount: balance, label: 'Balance due' }
  }, [d, today])
  // Preset the amount whenever the Payment tab is open and the field is empty (also after each payment is added).
  // Fill it once per tab switch / new amount due, so staff can still clear the field and type their own.
  const presetFor = useRef('')
  useEffect(() => {
    const key = `${line.kind}|${due?.amount ?? 0}`
    if (presetFor.current === key) return
    presetFor.current = key
    if (due && line.kind === 'payment' && line.amount === '' && due.amount > 0) setLine((l) => ({ ...l, amount: due.amount.toFixed(2) }))
  }, [due, line.kind, line.amount])

  if (!d) return <div className="text-[13px] text-navy/55">{error ?? 'Loading…'}</div>
  const r = d.reservation
  const rr = r.pms_reservation_rooms[0]
  const nights = nightsBetween(r.check_in, r.check_out)
  const isOta = r.ota_collects
  const taxPct = d.tax ?? { iva: 16, ish: 3 }
  // How much of a Stripe payment can still be refunded (payment minus refunds already made on it).
  const refundLeft = (p: { amount: number; stripe_payment_intent: string | null }) => Math.round((-Number(p.amount) - d.folio
    .filter((x) => x.kind === 'refund' && !x.voided && x.stripe_payment_intent === p.stripe_payment_intent)
    .reduce((s, x) => s + Number(x.amount), 0)) * 100) / 100
  // Platform bookings carry the platform's own reservation number.
  const hasSourceNo = ['booking_com', 'airbnb', 'expedia', 'other'].includes(r.source)
  const open = !['cancelled', 'checked_out', 'no_show'].includes(r.status)
  const plan = r.pms_rate_plans
  const freeCancelUntil = plan?.free_cancel_days != null
    ? new Date(new Date(r.check_in + 'T00:00:00Z').getTime() - plan.free_cancel_days * 86400000).toISOString().slice(0, 10) : null

  const field = (k: string, label: string, type = 'text') => (
    <label className="flex flex-col gap-1 text-[12px] text-navy/60">{label}
      <input type={type} className={input} value={edit?.[k] ?? ''} onChange={(e) => setEdit({ ...(edit ?? {}), [k]: e.target.value })} />
    </label>
  )

  return (
    <div className="w-full max-w-5xl">
      <h1 className="esc-h1 mb-2 text-[20px] font-semibold leading-tight tracking-tight text-white">Reservation</h1>
      <PmsTabs active="reservations" />

      {d.profile && (d.profile.preferences || d.profile.notes || d.profile.do_not_rebook || d.profile.language || d.profile.tags.length > 0) && (
        <div className="mb-3 rounded-lg border border-[var(--e-8fb4ff)]/25 bg-[var(--e-card)]/[0.04] px-3 py-2 text-[12.5px] text-navy/85">
          <span className="mr-2 text-[11px] uppercase tracking-wide text-navy/50">Guest profile</span>
          {d.profile.do_not_rebook && <span className="mr-2 font-semibold text-red-300">Do not rebook.</span>}
          {d.profile.language && <span className="mr-2">Speaks {d.profile.language.toUpperCase()}.</span>}
          {d.profile.tags.map((t) => <span key={t} className="mr-1 rounded bg-[var(--e-card)]/10 px-1 text-[11px]">{t}</span>)}
          {d.profile.preferences && <p className="mt-0.5"><span className="text-navy/50">Preferences:</span> {d.profile.preferences}</p>}
          {d.profile.notes && <p className="mt-0.5"><span className="text-navy/50">Staff notes:</span> {d.profile.notes}</p>}
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="esc-plain esc-guest-name text-[28px] leading-tight font-bold" style={{ color: '#f2c94c' }}>
          {d.profile ? <a href={`/pms/guests/${d.profile.id}`} className="hover:underline" title="Open guest profile">{r.guest_name}</a> : r.guest_name}
        </h2>
        {d.profile?.vip && <span className="rounded bg-amber-400/20 px-1.5 text-[11px] font-semibold text-amber-200">VIP</span>}
        {d.profile && d.profile.other_stays > 0 && <span className="rounded bg-emerald-400/15 px-1.5 text-[11px] text-emerald-200">Returning · {d.profile.other_stays} other stay{d.profile.other_stays > 1 ? 's' : ''}</span>}
        <span className="font-mono text-[13px] text-navy/60">{r.code}</span>
        <StatusPill status={r.status} />
        <span className="text-[12px] text-navy/55">{SOURCES[r.source] ?? r.source}{r.channel_booking_id ? ` · ${r.channel_booking_id}` : ''}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          {(r.status === 'confirmed' || r.status === 'checked_in') && <ExtendStay reservationId={r.id} isOta={['booking_com', 'airbnb', 'expedia'].includes(r.source)} onDone={() => { load(); done('Stay extended') }} />}
          {r.status === 'confirmed' && <button className={btn} disabled={busy || r.check_in > today} title={r.check_in > today ? 'Check-in date has not arrived yet' : ''} onClick={() => act({ action: 'check_in' })}>Check in</button>}
          {r.status === 'checked_in' && (
            <button className={btn} disabled={busy}
              onClick={() => act({ action: 'check_out' }, !isOta && d.totals.balance > 0 ? `Balance due ${money(d.totals.balance)}. Check out anyway?` : undefined)}>Check out</button>
          )}
          {r.status === 'checked_in' && <button className={btnGhost} disabled={busy} onClick={() => act({ action: 'undo_check_in' }, 'Undo the check-in?')}>Undo check-in</button>}
          {r.status === 'checked_out' && today < r.check_out && (
            <button className={btn} disabled={busy} onClick={() => act({ action: 'check_back_in' }, 'Check the guest back in?')}>Check back in</button>
          )}
          {r.status === 'confirmed' && r.check_in <= today && <button className={btnGhost} disabled={busy} onClick={() => act({ action: 'no_show' }, 'Mark as no-show? The room nights are released.')}>No-show</button>}
          {r.status !== 'cancelled' && (
            <button className="rounded-md border border-red-500/40 px-3 py-1 text-[13px] text-red-300 hover:bg-red-500/10 disabled:opacity-50" disabled={busy}
              onClick={() => act({ action: 'cancel' }, [
                'Cancel this reservation? The room nights are released and the room charges on the bill are voided.',
                ['checked_in', 'checked_out'].includes(r.status) ? `The guest is ${r.status.replace('_', ' ')} — payments and other charges on the bill stay; refund them separately if needed.` : '',
                isOta ? `This does NOT cancel it on ${SOURCES[r.source]}. Cancel it there too, otherwise the channel still counts it as booked.` : '',
              ].filter(Boolean).join('\n\n'))}>Cancel</button>
          )}
        </div>
      </div>
      {error && <p className="mb-3 rounded-md bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{error}</p>}
      {r.status === 'pending_payment' && <p className="mb-3 rounded-md bg-amber-500/10 px-3 py-1.5 text-[12px] text-amber-200">Booked on the booking page — waiting for the online payment. Confirmed automatically when paid; released after 40 minutes if not.</p>}
      {isOta && open && <p className="mb-3 rounded-md bg-amber-500/10 px-3 py-1.5 text-[12px] text-amber-200">{SOURCES[r.source]} collects payment for this booking — never ask the guest to pay. Cancelling here does not cancel it on {SOURCES[r.source]}.</p>}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-line bg-surface/40 p-3 text-[13px]">
          <div className="mb-2 flex items-center justify-between">
            <p className="font-semibold text-white">Stay</p>
          </div>
          <dl className="grid grid-cols-[110px_1fr] gap-y-1 text-navy/80">
            <dt className="text-navy/50">Dates</dt><dd className="font-semibold text-white">{fmtDate(r.check_in, { weekday: 'short', day: 'numeric', month: 'short' })} → {fmtDate(r.check_out, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} · {nights} night{nights === 1 ? '' : 's'}</dd>
            <dt className="text-navy/50">Room type</dt><dd>{rr?.pms_room_types?.name ?? '—'}</dd>
            <dt className="text-navy/50">Room</dt>
            <dd>
              {open ? (
                <select className={input} value={rr?.room_id ?? ''} disabled={busy || r.status === 'checked_in'}
                  onChange={(e) => act({ action: 'assign_room', reservation_room_id: rr?.id, room_id: e.target.value || null })}>
                  <option value="">Unassigned</option>
                  {freeRooms.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              ) : (rr?.pms_rooms?.name ?? '—')}
            </dd>
            <dt className="text-navy/50">Guests</dt><dd>{r.adults} adult{r.adults === 1 ? '' : 's'}{r.children ? `, ${r.children} child${r.children === 1 ? '' : 'ren'}` : ''}</dd>
            <dt className="text-navy/50">Rate</dt><dd>{plan?.name ?? '—'} · <b className="font-semibold text-white">{money(r.total)}</b> <span className="text-[11px] text-navy/45">{r.source === 'walk_in' ? 'walk-in, no taxes' : 'incl. IVA + ISH'}</span></dd>
            <dt className="text-navy/50">Policy</dt>
            <dd className="text-[12px]">{isOta ? `Set by ${SOURCES[r.source]}` : plan?.prepay_full ? 'Non-refundable, paid in full' : `Deposit ${plan?.deposit_nights ?? 1} night · free cancellation until ${freeCancelUntil ? fmtDate(freeCancelUntil, { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}`}</dd>
            <dt className="text-navy/50">Arrival</dt><dd>{r.estimated_arrival?.slice(0, 5) ?? '—'}</dd>
            {(hasSourceNo || r.channel_booking_id) && (
              <>
                <dt className="text-navy/50">{SOURCES[r.source] ?? 'Source'} no.</dt>
                <dd>
                  {r.channel_booking_id ? (
                    <span className="inline-flex items-center gap-2">
                      <span className="font-mono text-white">{r.channel_booking_id}</span>
                      <button type="button" className="text-[11px] text-navy/50 hover:text-white" onClick={() => navigator.clipboard?.writeText(r.channel_booking_id ?? '')}>copy</button>
                    </span>
                  ) : <span className="text-amber-200">Missing — add it under Guest → Edit</span>}
                </dd>
              </>
            )}
          </dl>
        </section>

        <section className="rounded-lg border border-line bg-surface/40 p-3 text-[13px]">
          <div className="mb-2 flex items-center justify-between">
            <p className="font-semibold text-white">Guest</p>
            {!edit && <button className={btnGhost} onClick={() => setEdit({
              guest_name: r.guest_name, guest_phone: r.guest_phone ?? '', guest_email: r.guest_email ?? '', guest_country: r.guest_country ?? '',
              estimated_arrival: r.estimated_arrival?.slice(0, 5) ?? '', adults: String(r.adults), children: String(r.children),
              channel_booking_id: r.channel_booking_id ?? '', notes: r.notes ?? '',
            })}>Edit</button>}
          </div>
          {!edit ? (
            <dl className="grid grid-cols-[110px_1fr] gap-y-1 text-navy/80">
              <dt className="text-navy/50">Phone</dt><dd>{r.guest_phone ?? '—'}</dd>
              <dt className="text-navy/50">Email</dt><dd className="break-all">{r.guest_email ?? '—'}</dd>
              <dt className="text-navy/50">Country</dt><dd>{r.guest_country ?? '—'}</dd>
              <dt className="text-navy/50">Notes</dt><dd className="whitespace-pre-wrap">{r.notes ?? '—'}</dd>
            </dl>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="sm:col-span-2">{field('guest_name', 'Name')}</div>
              {field('guest_phone', 'Phone')}{field('guest_email', 'Email')}
              {field('guest_country', 'Country')}{field('estimated_arrival', 'Estimated arrival', 'time')}
              {field('adults', 'Adults', 'number')}{field('children', 'Children', 'number')}
              {hasSourceNo && <div className="sm:col-span-2">{field('channel_booking_id', ['booking_com', 'airbnb', 'expedia'].includes(r.source) ? `${SOURCES[r.source]} reservation number *` : 'Source reservation number')}</div>}
              <label className="flex flex-col gap-1 text-[12px] text-navy/60 sm:col-span-2">Notes
                <textarea rows={2} className={input} value={edit.notes ?? ''} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} />
              </label>
              <div className="flex gap-2 sm:col-span-2">
                <button className={btn} disabled={busy} onClick={() => act({ action: 'edit', ...edit, adults: Number(edit.adults) || 1, children: Number(edit.children) || 0 })}>Save</button>
                <button className={btnGhost} onClick={() => setEdit(null)}>Cancel</button>
              </div>
            </div>
          )}
        </section>

        <div className="lg:col-span-2">
          <OnlineCheckinPanel reservationId={r.id} guestName={r.guest_name} guestPhone={r.guest_phone} guestEmail={r.guest_email}
            closed={['cancelled', 'no_show', 'checked_out'].includes(r.status)} onChange={load} />
        </div>

        <section className="rounded-lg border border-line bg-surface/40 p-3 text-[13px] lg:col-span-2">
          {/* The guest bill as a printed receipt — same paper look as the bar POS bill. Colours are inline so the panel theme can't recolour the paper. */}
          <div className="mx-auto w-full max-w-[640px] rounded-2xl px-4 pb-4 pt-3 shadow-lg" style={{ background: PAPER.bg, color: PAPER.ink, fontFamily: PAPER.font }}>
            <div className="text-center">
              <p className="text-[11px] font-bold uppercase" style={{ letterSpacing: '0.3em' }}>Guest bill</p>
              <p className="mt-0.5 text-[16px] font-bold">{r.guest_name}</p>
              <p className="text-[11px]" style={{ color: PAPER.mute }}>
                {r.code} · {fmtDate(r.check_in)} – {fmtDate(r.check_out)} · {nightsBetween(r.check_in, r.check_out)} night{nightsBetween(r.check_in, r.check_out) === 1 ? '' : 's'}
                {r.pms_reservation_rooms.some((x) => x.pms_rooms) ? ` · ${r.pms_reservation_rooms.map((x) => x.pms_rooms?.name).filter(Boolean).join(', ')}` : ''}
              </p>
            </div>
            <div className="my-2 border-t border-dashed" style={{ borderColor: PAPER.rule }} />
            <table className="w-full table-fixed text-[11.5px] tabular-nums">
              <colgroup>
                <col style={{ width: 46 }} /><col /><col className="hidden sm:table-column" style={{ width: 64 }} /><col className="hidden sm:table-column" style={{ width: 54 }} /><col className="hidden sm:table-column" style={{ width: 46 }} /><col style={{ width: 72 }} /><col style={{ width: 58 }} />
              </colgroup>
              <thead>
                <tr className="text-left text-[10px] font-bold uppercase" style={{ color: PAPER.mute }}>
                  <th className="py-1">Date</th>
                  <th>Item</th>
                  <th className="hidden sm:table-cell text-right">Net</th>
                  <th className="hidden sm:table-cell text-right">IVA</th>
                  <th className="hidden sm:table-cell text-right">ISH</th>
                  <th className="text-right">Total</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {d.folio.length === 0 && <tr><td colSpan={7} className="py-3 text-center" style={{ color: PAPER.mute }}>Nothing on the bill yet.</td></tr>}
                {billRows(d.folio).map((row) => {
                  const day = (x: { night?: string | null; created_at: string }) => new Date(x.night ? `${x.night}T12:00:00` : x.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
                  const net = (amt: number, iva: number, ish: number) => money(Math.round((amt - iva - ish) * 100) / 100)
                  if (row.type === 'bar') {
                    // One "Bar" line for a bill moved over from the bar POS, then its items underneath.
                    const live = row.lines.filter((l) => !l.voided)
                    const amt = live.reduce((t, l) => t + Number(l.amount), 0), iva = live.reduce((t, l) => t + Number(l.iva_amount ?? 0), 0)
                    return (
                      <Fragment key={row.key}>
                        <tr className="font-semibold" style={{ color: live.length ? PAPER.ink : PAPER.faint }}>
                          <td className="pt-1.5" style={{ color: PAPER.mute }}>{day(row.lines[0])}</td>
                          <td className="truncate pt-1.5" title="Bill moved over from the bar POS">
                            Bar bill<span className="font-normal" style={{ color: PAPER.mute }}> · {row.lines.reduce((t, l) => t + (parseInt(l.description) || 1), 0)} items · {new Date(row.lines[0].created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' })}</span>
                          </td>
                          <td className="hidden sm:table-cell pt-1.5 text-right">{net(amt, iva, 0)}</td>
                          <td className="hidden sm:table-cell pt-1.5 text-right" style={{ color: PAPER.mute }}>{money(iva)}</td>
                          <td className="hidden sm:table-cell pt-1.5 text-right" style={{ color: PAPER.mute }}>{money(0)}</td>
                          <td className="pt-1.5 text-right">{money(amt)}</td>
                          <td />
                        </tr>
                        {row.lines.map((l) => (
                          <tr key={l.id} style={{ color: l.voided ? PAPER.faint : PAPER.mute, textDecoration: l.voided ? 'line-through' : undefined }}>
                            <td />
                            <td className="truncate pl-3" title={`Bar · ${l.description}`}>
                              <span className="mr-1 rounded px-1 text-[9px] font-bold" style={{ background: '#e3dfcb', color: PAPER.ink }}>BAR</span>{l.description}
                            </td>
                            <td className="hidden sm:table-cell" /><td className="hidden sm:table-cell" /><td className="hidden sm:table-cell" />
                            <td className="text-right">{money(Number(l.amount))}</td>
                            <td className="text-right" style={{ textDecoration: 'none' }}>
                              {!l.voided && <button className="text-[10.5px] hover:underline" style={{ color: '#a8322a' }} disabled={busy} onClick={() => act({ action: 'void_line', line_id: l.id }, 'Void this line?')}>void</button>}
                            </td>
                          </tr>
                        ))}
                      </Fragment>
                    )
                  }
                  const l = row.line
                  const isCharge = ['room', 'extra', 'pos', 'adjustment'].includes(l.kind)
                  const iva = Number(l.iva_amount ?? 0), ish = Number(l.ish_amount ?? 0)
                  // Payments and refunds: how they were paid, in short, after the description.
                  const tag = l.kind === 'payment' || l.kind === 'refund' ? (l.stripe_payment_intent ? 'Stripe' : METHOD_NAME[l.method ?? ''] ?? l.method ?? '') : ''
                  return (
                  <tr key={l.id} style={{ color: l.voided ? PAPER.faint : PAPER.ink, textDecoration: l.voided ? 'line-through' : undefined }}>
                    <td className="pt-1.5" style={{ color: l.voided ? PAPER.faint : PAPER.mute }}>{day(l)}</td>
                    <td className="truncate pt-1.5" title={`${l.description}${tag ? ` · ${tag}` : ''}`}>{l.description}{tag ? <span style={{ color: PAPER.mute }}> · {tag}</span> : null}</td>
                    <td className="hidden sm:table-cell pt-1.5 text-right">{isCharge ? net(Number(l.amount), iva, ish) : ''}</td>
                    <td className="hidden sm:table-cell pt-1.5 text-right" style={{ color: PAPER.mute }}>{isCharge ? money(iva) : ''}</td>
                    <td className="hidden sm:table-cell pt-1.5 text-right" style={{ color: PAPER.mute }}>{isCharge ? money(ish) : ''}</td>
                    <td className="pt-1.5 text-right font-semibold" style={{ color: l.voided ? PAPER.faint : l.kind === 'payment' ? PAPER.paid : l.kind === 'refund' ? PAPER.refund : PAPER.ink }}>
                      {l.kind === 'payment' ? `−${money(-l.amount)}` : l.kind === 'refund' ? `+${money(l.amount)}` : money(l.amount)}
                    </td>
                    <td className="pt-1.5 text-right" style={{ textDecoration: 'none' }}>
                      {!l.voided && l.kind !== 'room' && !l.stripe_payment_intent && <button className="text-[10.5px] hover:underline" style={{ color: '#a8322a' }} disabled={busy} onClick={() => act({ action: 'void_line', line_id: l.id }, 'Void this line?')}>void</button>}
                      {!l.voided && l.kind === 'payment' && l.stripe_payment_intent && refundLeft(l) > 0.004 && (
                        <button className="rounded-full px-2 py-0.5 text-[10.5px] font-bold hover:opacity-80" style={{ color: '#fff', background: PAPER.refund, textDecoration: 'none' }} disabled={busy} onClick={() => {
                          const v = prompt(`Refund how much to the guest's card? (max ${refundLeft(l).toFixed(2)})`, refundLeft(l).toFixed(2))
                          if (v && Number(v) > 0) act({ action: 'stripe_refund', line_id: l.id, amount: Number(v) }, `Refund ${money(Number(v))} to the guest's card via Stripe? This cannot be undone.`)
                        }}>Refund</button>
                      )}
                    </td>
                  </tr>
                )})}
              </tbody>
            </table>
            <div className="my-2 border-t border-dashed" style={{ borderColor: PAPER.rule }} />
            <dl className="ml-auto max-w-[300px] space-y-0.5 text-[12px] tabular-nums">
              <div className="flex justify-between"><dt>Subtotal</dt><dd>{money(Math.round((d.totals.charges - d.totals.iva - d.totals.ish) * 100) / 100)}</dd></div>
              <div className="flex justify-between"><dt>IVA {taxPct.iva}%</dt><dd>{money(d.totals.iva)}</dd></div>
              <div className="flex justify-between"><dt>ISH {taxPct.ish}%</dt><dd>{money(d.totals.ish)}</dd></div>
              <div className="flex justify-between font-bold"><dt>Charges</dt><dd>{money(d.totals.charges)}</dd></div>
              <div className="flex justify-between" style={{ color: PAPER.paid }}><dt>Paid</dt><dd>−{money(d.totals.paid + d.totals.refunded)}</dd></div>
              {d.totals.refunded > 0 && <div className="flex justify-between" style={{ color: PAPER.refund }}><dt>Refunded</dt><dd>+{money(d.totals.refunded)}</dd></div>}
            </dl>
            <div className="ml-auto mt-2 flex max-w-[300px] items-baseline justify-between border-t-2 pt-2 text-[18px] font-bold" style={{ borderColor: PAPER.ink }}>
              <span>{d.totals.balance < -0.004 ? 'IN CREDIT' : 'BALANCE'}</span>
              <span className="tabular-nums" style={{ color: !isOta && d.totals.balance > 0.004 ? '#8a5a00' : PAPER.ink }}>{money(Math.abs(d.totals.balance))} <span className="text-[11px] font-normal">MXN</span></span>
            </div>
            <p className="mt-3 text-center text-[10.5px]" style={{ color: PAPER.mute }}>
              {isOta ? `Paid via ${SOURCES[r.source] ?? r.source} · ` : ''}IVA {taxPct.iva}% · ISH {taxPct.ish}% on rooms · bar incl. IVA
            </p>
          </div>
          {r.status !== 'cancelled' && (
            <div className="esc-paybar mt-3 border-t border-line pt-3">
              <div className="mb-2.5 flex flex-wrap items-center gap-3">
                <div className="inline-flex overflow-hidden rounded-full border border-[var(--e-d6c9ea)] bg-[var(--e-card)]">
                  {([['payment', 'Payment'], ['extra', 'Extra charge'], ['refund', 'Refund'], ['adjustment', 'Adjustment']] as const).map(([k, label]) => (
                    <button key={k} type="button" onClick={() => { presetFor.current = ''; setLine({ ...line, kind: k, amount: '', method: k !== 'payment' && line.method === 'stripe' ? 'cash' : line.method }) }}
                      className={`px-3.5 py-1.5 text-[13px] ${line.kind === k ? 'bg-[var(--e-5e3d8f)] text-white' : 'text-[var(--e-5b5466)] hover:bg-[var(--e-ece6f5)]'}`}>{label}</button>
                  ))}
                </div>
                {line.kind === 'payment' && due && (
                  <span className="text-[12px] text-[var(--e-5e3d8f)]">{due.label}{due.amount > 0 ? ` · ${money(due.amount)}` : ''}</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex w-44 items-center gap-1 rounded border border-[var(--e-d6c9ea)] bg-[var(--e-card)] px-2.5 py-1.5 text-[13px]">
                  <span className="text-[var(--e-2a2333)]">$</span>
                  <input type="number" min={0} step="0.01" className="w-full bg-transparent tabular-nums outline-none" placeholder={line.kind === 'extra' && (tax?.iva ?? r.source !== 'walk_in') || (line.kind === 'extra' && tax?.ish) ? 'Before tax' : 'Amount'} value={line.amount} onChange={(e) => setLine({ ...line, amount: e.target.value })} />
                  <span className="text-[11px] text-[var(--e-9a93a3)]">MXN</span>
                </label>
                {(line.kind === 'payment' || line.kind === 'refund') && (
                  <select aria-label="Method of payment" value={line.method} onChange={(e) => setLine({ ...line, method: e.target.value, ...(e.target.value === 'stripe' ? { amount: Math.max(0, Math.round(d.totals.balance * 100) / 100).toFixed(2) } : {}) })}
                    className="rounded border border-[var(--e-d6c9ea)] bg-[var(--e-card)] px-2.5 py-1.5 text-[13px] text-[var(--e-2a2333)] outline-none focus:border-[var(--e-5e3d8f)]">
                    {PAY_METHODS.filter(([v]) => v !== 'stripe' || (line.kind === 'payment' && !r.ota_collects)).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                  </select>
                )}
                {line.kind === 'extra' && (() => {
                  const t = tax ?? { iva: r.source !== 'walk_in', ish: false }
                  const a = Number(line.amount) || 0
                  const total = Math.round(a * (100 + (t.iva ? taxPct.iva : 0) + (t.ish ? taxPct.ish : 0))) / 100
                  return (
                    <span className="flex items-center gap-3 text-[12.5px] text-[var(--e-2a2333)]">
                      <label className="flex cursor-pointer items-center gap-1.5"><input type="checkbox" checked={t.iva} onChange={(e) => setTax({ ...t, iva: e.target.checked })} />+ IVA {taxPct.iva}%</label>
                      <label className="flex cursor-pointer items-center gap-1.5"><input type="checkbox" checked={t.ish} onChange={(e) => setTax({ ...t, ish: e.target.checked })} />+ ISH {taxPct.ish}%</label>
                      {a > 0 && (t.iva || t.ish) && <span className="text-[11.5px] text-navy/60">= {money(total)}</span>}
                    </span>
                  )
                })()}
                <input className="min-w-[160px] flex-1 rounded border border-[var(--e-d6c9ea)] bg-[var(--e-card)] px-2.5 py-1.5 text-[13px] outline-none" placeholder="Note (optional)" value={line.description} onChange={(e) => setLine({ ...line, description: e.target.value })} />
                <button className="rounded bg-[var(--e-5e3d8f)] px-4 py-1.5 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50" disabled={busy || !(Number(line.amount) > 0)}
                  onClick={async () => {
                    // Stripe: send the guest a card payment link for this amount (like "Other amount…"); the payment lands on the bill once paid.
                    if (line.kind === 'payment' && line.method === 'stripe') { await makeLink('balance', Math.round(Number(line.amount) * 100) / 100); return }
                    const t = tax ?? { iva: r.source !== 'walk_in', ish: false }
                    await act({ action: 'add_line', ...line, amount: Number(line.amount), ...(line.kind === 'extra' ? t : {}) }); presetFor.current = ''; setLine({ ...line, amount: '', description: '' }); setTax(null)
                  }}>
                  {line.kind === 'payment' && line.method === 'stripe' ? 'Create & send link' : line.kind === 'payment' ? 'Add payment' : line.kind === 'extra' ? 'Add charge' : line.kind === 'refund' ? 'Add refund' : 'Add adjustment'}
                </button>
              </div>
            </div>
          )}
        </section>

        {qr && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" onClick={() => setQr(null)}>
            <div className="w-full max-w-[340px] rounded-lg bg-white p-5 text-center text-[#1d2014] shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <p className="text-[11px] uppercase tracking-[0.25em] text-[#6b6a58]">Scan to pay</p>
              <p className="mt-1 text-[22px] font-semibold">{money(qr.amount)} <span className="text-[12px] font-normal text-[#6b6a58]">MXN</span></p>
              <img src={qr.img} alt="QR code to pay by card" width={260} height={260} className="mx-auto my-3 block h-[260px] w-[260px]" style={{ imageRendering: 'pixelated' }} />
              <p className="text-[12px] text-[#6b6a58]">The guest scans this with their phone camera and pays by card. The payment appears on the bill by itself.</p>
              <div className="mt-3 flex justify-center gap-2">
                <button className="rounded border border-[#c9c3b0] px-3 py-1.5 text-[13px]" onClick={() => { navigator.clipboard?.writeText(qr.url).catch(() => {}) }}>Copy link</button>
                <button className="rounded bg-[#1d2014] px-4 py-1.5 text-[13px] text-white" onClick={() => setQr(null)}>Done</button>
              </div>
            </div>
          </div>
        )}

        {!r.ota_collects && (
          <section className="rounded-lg border border-line bg-surface/40 p-3 text-[13px] lg:col-span-2">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <p className="font-semibold text-white">Card payment</p>
              {open && d.totals.balance > 0 && (<>
                {plan && !plan.prepay_full && (() => {
                  // The deposit still owed: the first night(s) of the stay, less what has been paid.
                  const nightsArr = d.folio.filter((l) => l.kind === 'room' && !l.voided).sort((a, b) => String(a.night).localeCompare(String(b.night)))
                  const dep = nightsArr.slice(0, Math.max(1, Number(plan.deposit_nights ?? 1))).reduce((t, l) => t + Number(l.amount), 0)
                  const left = Math.round(Math.max(0, Math.min(d.totals.balance, dep - d.totals.paid - d.totals.refunded)) * 100) / 100
                  return left > 0.004 ? <button className={btnGhost} disabled={busy} onClick={() => makeLink('deposit')}>Deposit link ({money(left)})</button> : null
                })()}
                <button className={btnGhost} disabled={busy} onClick={() => makeLink('balance')}>Balance link ({money(d.totals.balance)})</button>
                <button className={`${btnGhost} ${customLink !== null && customMode === 'send' ? 'border-[var(--e-5e3d8f)] text-[var(--e-5e3d8f)]' : ''}`} disabled={busy}
                  onClick={() => { if (customLink !== null && customMode === 'send') setCustomLink(null); else { setCustomMode('send'); setCustomLink((due && due.amount > 0 ? due.amount : d.totals.balance).toFixed(2)) } }}>Other amount…</button>
                <button className={`${btnGhost} ${customLink !== null && customMode === 'qr' ? 'border-[var(--e-5e3d8f)] text-[var(--e-5e3d8f)]' : ''}`} disabled={busy} title="Choose an amount, then show a QR code the guest scans with their phone to pay"
                  onClick={() => { if (customLink !== null && customMode === 'qr') setCustomLink(null); else { setCustomMode('qr'); setCustomLink((due && due.amount > 0 ? due.amount : d.totals.balance).toFixed(2)) } }}>▦ QR code…</button>
              </>)}
            </div>
            {open && d.totals.balance > 0 && customLink !== null && (
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <label className="flex w-44 items-center gap-1 rounded border border-[var(--e-d6c9ea)] bg-[var(--e-card)] px-2.5 py-1.5 text-[13px]">
                  <span>$</span>
                  <input type="number" min={0} step="0.01" max={d.totals.balance} aria-label="Amount for the payment link" autoFocus
                    className="w-full bg-transparent tabular-nums outline-none" value={customLink} onChange={(e) => setCustomLink(e.target.value)} />
                  <span className="text-[11px] text-[var(--e-9a93a3)]">MXN</span>
                </label>
                <button className="rounded bg-[var(--e-5e3d8f)] px-3 py-1.5 text-[13px] font-medium text-white disabled:opacity-50"
                  disabled={busy || !(Number(customLink) > 0) || Number(customLink) > d.totals.balance + 0.005}
                  onClick={async () => { await makeLink('balance', Math.round(Number(customLink) * 100) / 100, customMode); setCustomLink(null) }}>{customMode === 'qr' ? '▦ Show QR code' : <>Create &amp; send link</>}</button>
                <span className="text-[12px] text-navy/55">Up to the balance of {money(d.totals.balance)}. {customMode === 'qr' ? 'The guest scans the code with their phone and pays by card.' : 'The link is sent to the guest by email and WhatsApp.'}</span>
              </div>
            )}
            {r.stripe_payment_method && (
              <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-emerald-400/25 bg-emerald-400/[0.06] px-3 py-2">
                <span className="text-[12.5px] text-white">
                  Card on file: <span className="font-semibold capitalize">{r.card_brand ?? 'card'}</span>{r.card_last4 ? ` •••• ${r.card_last4}` : ''}
                </span>
                {r.status !== 'cancelled' && (
                  <button className={btn} disabled={busy} onClick={() => {
                    const v = prompt(`Charge how much to the card${r.card_last4 ? ` •••• ${r.card_last4}` : ''}? (MXN)`, d.totals.balance > 0 ? d.totals.balance.toFixed(2) : '')
                    if (!v || !(Number(v) > 0)) return
                    const reason = prompt('What for? (shows on the bill, optional)', d.totals.balance > 0 && Number(v) === d.totals.balance ? 'Balance' : '') ?? ''
                    act({ action: 'charge_card', amount: Number(v), reason, op: crypto.randomUUID() }, `Charge ${money(Number(v))} to the guest's card now?`)
                  }}>Charge card</button>
                )}
                <button className="text-[12px] text-navy/55 hover:text-red-300" disabled={busy}
                  onClick={() => act({ action: 'forget_card' }, 'Remove the saved card? You will need a payment link for any further charges.')}>Remove card</button>
              </div>
            )}
            {linkMsg && <p className="mb-2 text-[12px] text-emerald-300">{linkMsg}</p>}
            {links.length === 0 ? <p className="text-[12px] text-navy/55">No payment links yet. Lana can also send them to the guest on WhatsApp.</p> : (
              <table className="w-full text-[12px]">
                <tbody>
                  {links.map((l) => (
                    <tr key={l.id} className="border-t border-line/60 text-navy/80">
                      <td className="py-1 pr-2 text-navy/50">{new Date(l.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                      <td className="pr-2">{l.kind}</td>
                      <td className="pr-2 text-white">{money(l.amount)}</td>
                      <td className="pr-2">{l.status.replace('_', ' ')}{l.error ? <span className="text-red-300"> · {l.error}</span> : null}</td>
                      <td className="text-right">
                        {l.link_url && ['link_active'].includes(l.status) && (
                          <button className="mr-2 text-clay hover:underline" onClick={() => navigator.clipboard.writeText(l.link_url!).then(() => setLinkMsg('Link copied'))}>copy link</button>
                        )}
                        {['link_active', 'paid_unverified'].includes(l.status) && <button className="text-navy/70 hover:underline" disabled={busy} onClick={() => recheck(l.id)}>check now</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        )}

        <InvoicesPanel reservationId={r.id} guest={{ name: r.guest_name, email: r.guest_email }} />
        <FacturaLinkPanel reservationId={r.id} guestEmail={r.guest_email} country={r.guest_country} />

        <section className="rounded-lg border border-line bg-surface/40 p-3 text-[12px] lg:col-span-2">
          <p className="mb-1 font-semibold text-white">History</p>
          {d.events.map((e, i) => (
            <p key={i} className="text-navy/70">
              <span className="text-navy/45">{new Date(e.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>{' '}
              {e.event_type.replace(/_/g, ' ')}{e.detail ? ` · ${e.detail}` : ''}{e.by_whom ? <span className="text-navy/45"> — {e.by_whom}</span> : null}
            </p>
          ))}
        </section>
      </div>
    </div>
  )
}
