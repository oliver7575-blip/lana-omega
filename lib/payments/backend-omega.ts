/**
 * Payments for hotels on Omega's own PMS: Stripe Checkout on the hotel's own Stripe account.
 *
 *  - Amounts always come from the guest bill (pms_folio_lines): balance = charges − payments.
 *  - Deposit = the rate plan's deposit nights (gross, incl. IVA + ISH) minus what is already paid.
 *    Non-refundable (prepay in full) offers the full balance only.
 *  - Only direct bookings get links. OTA bookings are paid on the platform; walk-ins and phone
 *    bookings are handled by staff (same rules as Soirée).
 *  - When Stripe reports the Checkout Session paid, the payment is written to the guest bill
 *    (one line per session, idempotent), so verification ("the bill shows it") follows at once.
 */
import { folioTotals } from '../pms-folio'
import { createServiceClient } from '../supabase/service'
import { stripe, stripeFor, toCents } from '../stripe'
import { round2, type Eligibility, type ReservationFacts } from './rules'
import type { CreateLinkResult, LinkState, PaymentBackend } from './backend'

type Json = Record<string, unknown>
const OTA = ['booking_com', 'airbnb', 'expedia']
const SOURCE_LABEL: Record<string, string> = { direct: 'Website/Booking Engine', walk_in: 'Walk-In', phone: 'Phone', booking_com: 'Booking.com', airbnb: 'Airbnb', expedia: 'Expedia', other: 'Other' }

/** Public address of this deployment (stable branch URL on previews). */
export function appHost(): string {
  return process.env.VERCEL_ENV === 'preview' && process.env.VERCEL_BRANCH_URL
    ? process.env.VERCEL_BRANCH_URL
    : process.env.VERCEL_PROJECT_PRODUCTION_URL || 'admin.soiree.mx'
}

/**
 * Creates a Stripe Checkout Session for a reservation (used by payment links and the booking engine).
 * Stripe accepts 30 minutes to 24 hours of validity.
 */
export async function createStripeCheckout(tenantId: string, o: {
  reservationUuid: string; code: string; amount: number; kind: 'deposit' | 'balance'; email?: string | null
  description: string; minutes: number; successUrl?: string; cancelUrl?: string
  /** Group booking: how the payment is split over the rooms. */
  group?: { reservationUuid: string; amount: number }[]
  /**
   * Booking-page holds last ~40 minutes: only instantly confirmed methods (cards incl. Apple/Google Pay, Link),
   * never OXXO or bank transfers that settle days later, after the rooms were released.
   */
  instantOnly?: boolean
  /** Checkout page language ('es' / 'en'); Stripe picks from the browser when left out. */
  locale?: 'es' | 'en'
}): Promise<CreateLinkResult> {
  const keys = await stripeFor(tenantId)
  if (!keys) return { ok: false, status: 400, message: 'Stripe is not connected — add the keys under Integrations → Payments (Stripe).' }
  const db = createServiceClient()
  const host = appHost()
  const { data: tenant } = await db.from('tenants').select('name').eq('id', tenantId).single()
  const minutes = Math.min(24 * 60, Math.max(31, Math.round(o.minutes)))
  // Computed once per call, so a retry of this exact request reuses it (Stripe requires identical parameters per key).
  const expiresAt = Math.floor(Date.now() / 1000) + minutes * 60 - 30
  const meta: Record<string, string> = { tenant_id: tenantId, reservation_uuid: o.reservationUuid, reservation_code: o.code, kind: o.kind }
  if (o.group && o.group.length > 1) meta.group = o.group.map((g) => `${g.reservationUuid}:${g.amount.toFixed(2)}`).join('|')
  try {
    const s = await stripe<{ id: string; url: string; expires_at: number }>(keys, 'POST', '/checkout/sessions', {
      mode: 'payment',
      line_items: [{
        quantity: 1,
        price_data: {
          currency: 'mxn',
          unit_amount: toCents(o.amount),
          product_data: { name: `${tenant?.name ?? 'Hotel'} · ${o.kind === 'deposit' ? 'Deposit' : 'Payment'} · #${o.code}${o.group && o.group.length > 1 ? ` · ${o.group.length} rooms` : ''}` },
        },
      }],
      customer_email: o.email || undefined,
      success_url: o.successUrl ?? `https://${host}/pay/thanks`,
      cancel_url: o.cancelUrl ?? `https://${host}/pay/thanks?cancelled=1`,
      expires_at: expiresAt,
      // payment_method_types is no longer accepted by Stripe: keep the Dashboard's methods, minus the ones that settle late.
      ...(o.instantOnly ? { excluded_payment_method_types: ['oxxo', 'customer_balance'] } : {}),
      ...(o.locale ? { locale: o.locale } : {}),
      metadata: meta,
      // Keep the card on file (Stripe holds it; we keep only references) for charges during the stay. The guest
      // sees why on the payment page.
      customer_creation: 'always',
      custom_text: { submit: { message: o.locale === 'es'
        ? `Guardaremos tu tarjeta de forma segura con Stripe para cargos durante tu estancia en ${tenant?.name ?? 'el hotel'} (saldo, bar, extras). Te enviaremos el recibo de cada cargo.`
        : `We'll keep your card securely with Stripe for charges during your stay at ${tenant?.name ?? 'the hotel'} (balance, bar, extras). You get a receipt for every charge.` } },
      payment_intent_data: { metadata: meta, description: `${o.description} · #${o.code}`, setup_future_usage: 'off_session' },
    }, `omega-${tenantId}-${o.reservationUuid}-${o.kind}-${toCents(o.amount)}-${expiresAt}`)
    return { ok: true, id: s.id, url: s.url, expiresAt: new Date(s.expires_at * 1000).toISOString() }
  } catch (e) {
    return { ok: false, status: 502, message: (e as Error).message }
  }
}

export function omegaPaymentBackend(tenantId: string): PaymentBackend {
  const db = createServiceClient()

  async function load(filter: { code?: string; id?: string; channel?: string }): Promise<Json | null> {
    let q = db.from('pms_reservations')
      .select('id, code, status, source, channel_booking_id, check_in, check_out, guest_name, guest_email, guest_phone, total, ota_collects, pms_rate_plans(name, kind, deposit_nights, prepay_full)')
      .eq('tenant_id', tenantId)
    if (filter.id) q = q.eq('id', filter.id)
    else if (filter.code) q = q.eq('code', filter.code)
    else if (filter.channel) q = q.eq('channel_booking_id', filter.channel)
    const { data } = await q.order('created_at', { ascending: false }).limit(1)
    const r = (data ?? [])[0] as Json | undefined
    if (!r) return null
    const { data: lines } = await db.from('pms_folio_lines').select('kind, amount, night').eq('tenant_id', tenantId).eq('reservation_id', r.id as string).eq('voided', false)
    const active = (lines ?? []) as { kind: string; amount: number; night: string | null }[]
    const { charges, paid } = folioTotals(active)
    const nights = active.filter((l) => l.kind === 'room').sort((a, b) => String(a.night).localeCompare(String(b.night)))
    const plan = r.pms_rate_plans as { deposit_nights?: number; prepay_full?: boolean } | null
    const depositGross = plan?.prepay_full ? charges : nights.slice(0, Math.max(0, Number(plan?.deposit_nights ?? 1))).reduce((s, l) => s + Number(l.amount), 0)
    return { ...r, _charges: round2(charges), _paid: round2(paid), _deposit: round2(depositGross), _prepay: !!plan?.prepay_full }
  }

  const facts = (raw: Json): ReservationFacts => ({
    reservationId: String(raw.code),
    guestName: String(raw.guest_name ?? ''),
    source: SOURCE_LABEL[String(raw.source)] ?? String(raw.source),
    sourceId: String(raw.source),
    thirdPartyId: OTA.includes(String(raw.source)) ? String(raw.channel_booking_id ?? 'ota') : '',
    status: String(raw.status),
    balance: round2(Number(raw._charges) - Number(raw._paid)),
    paid: Number(raw._paid),
    suggestedDeposit: Number(raw._deposit),
    startDate: String(raw.check_in),
    endDate: String(raw.check_out),
    currency: 'MXN',
  })

  async function sessionPaid(session: Json): Promise<void> {
    // Write the payment to the guest bill once (external_ref = session id; per room for group bookings).
    const meta = (session.metadata ?? {}) as Record<string, string>
    if (meta.tenant_id !== tenantId) return
    const total = Number(session.amount_total ?? 0) / 100
    if (!(total > 0)) return
    // Group booking: "uuid:amount|uuid:amount" splits one payment over the rooms.
    const parts = meta.group
      ? meta.group.split('|').map((x) => { const [id, amt] = x.split(':'); return { id, amount: Number(amt) } }).filter((x) => x.id && x.amount > 0)
      : meta.reservation_uuid ? [{ id: meta.reservation_uuid, amount: total }] : []
    // Which card paid (brand + last 4) for the bill line, so staff can match it to the guest's card. Best effort.
    type PI = { customer: string | null; setup_future_usage: string | null; payment_method: { id: string; type: string; card?: { brand: string; last4: string } } | null }
    let pi: PI | null = null
    if (session.payment_intent) {
      try {
        const keys = await stripeFor(tenantId)
        pi = keys ? await stripe<PI>(keys, 'GET', `/payment_intents/${encodeURIComponent(String(session.payment_intent))}`, { expand: ['payment_method'] }) : null
      } catch (e) {
        console.error('[stripe] could not read the payment method', (e as Error).message)
      }
    }
    const pm = pi?.payment_method
    const brand = pm?.card?.brand ? pm.card.brand.charAt(0).toUpperCase() + pm.card.brand.slice(1) : pm?.type && pm.type !== 'card' ? pm.type.toUpperCase() : ''
    const cardTag = brand ? ` · ${brand}${pm?.card?.last4 ? ` •••• ${pm.card.last4}` : ''}` : ''
    for (let i = 0; i < parts.length; i++) {
      const { id: resId, amount } = parts[i]
      const { error: lineErr } = await db.from('pms_folio_lines').upsert({
        tenant_id: tenantId, reservation_id: resId, kind: 'payment', method: 'stripe',
        description: `Stripe payment (${meta.kind ?? 'payment'})${cardTag}${parts.length > 1 ? ` · room ${i + 1}/${parts.length}` : ''}`, amount: -amount,
        external_ref: parts.length > 1 ? `${String(session.id)}:${i}` : String(session.id),
        stripe_payment_intent: String(session.payment_intent ?? '') || null, created_by: 'Stripe',
      }, { onConflict: 'tenant_id,external_ref', ignoreDuplicates: true })
      // Never confirm or report paid without the payment on the bill: surface the error so the check retries.
      if (lineErr) throw new Error(`Could not record the Stripe payment on the bill: ${lineErr.message}`)
      // A booking-engine booking holds its rooms until the deposit/prepayment is paid: confirm it now.
      const { data: confirmed } = await db.from('pms_reservations').update({ status: 'confirmed', updated_at: new Date().toISOString() })
        .eq('id', resId).eq('tenant_id', tenantId).eq('status', 'pending_payment').select('id')
      if (confirmed?.length) {
        await db.from('pms_reservation_events').insert({ tenant_id: tenantId, reservation_id: resId, event_type: 'confirmed', detail: 'Paid on the booking page', by_whom: 'Stripe' })
      }
    }
    // Card on file: remember Stripe's references (customer + payment method) on the reservation(s). Best effort.
    if (pi) {
      try {
        if (pi.customer && pi.payment_method && pi.setup_future_usage === 'off_session') {
          for (const { id: resId } of parts) {
            const { data: had } = await db.from('pms_reservations').select('stripe_payment_method').eq('id', resId).eq('tenant_id', tenantId).maybeSingle()
            if (had?.stripe_payment_method === pi.payment_method.id) continue
            await db.from('pms_reservations').update({
              stripe_customer: pi.customer, stripe_payment_method: pi.payment_method.id,
              card_brand: pi.payment_method.card?.brand ?? pi.payment_method.type, card_last4: pi.payment_method.card?.last4 ?? null,
              card_saved_at: new Date().toISOString(),
            }).eq('id', resId).eq('tenant_id', tenantId)
            await db.from('pms_reservation_events').insert({ tenant_id: tenantId, reservation_id: resId, event_type: 'card_saved',
              detail: `${pi.payment_method.card?.brand ?? pi.payment_method.type} •••• ${pi.payment_method.card?.last4 ?? ''} kept on file`, by_whom: 'Stripe' })
          }
        }
      } catch (e) {
        console.error('[stripe] could not save the card reference', (e as Error).message)
      }
    }
  }

  return {
    kind: 'omega',
    label: 'Stripe',
    canCancelLinks: true,

    getRaw: (code) => load({ code: code.trim().replace(/^#/, '').toUpperCase() }),
    async findRaw(number) {
      const n = number.trim().replace(/^#/, '')
      return (await load({ code: n.toUpperCase() })) ?? (await load({ channel: n }))
    },
    async findRawByPhone(phone) {
      const key = phone.replace(/\D/g, '').slice(-10)
      if (key.length < 7) return null
      const today = new Date().toISOString().slice(0, 10)
      const { data } = await db.from('pms_reservations').select('id, guest_phone').eq('tenant_id', tenantId)
        .in('status', ['confirmed', 'checked_in']).gte('check_out', today)
      const hits = (data ?? []).filter((r) => String(r.guest_phone ?? '').replace(/\D/g, '').slice(-10) === key)
      return hits.length === 1 ? load({ id: hits[0].id as string }) : null
    },
    async findRawByName(fullName) {
      const norm = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()
      const want = norm(fullName).split(' ').filter((w) => w.length >= 2)
      if (want.length < 2) return null // a first name alone is not enough
      const today = new Date().toISOString().slice(0, 10)
      const { data } = await db.from('pms_reservations').select('id, guest_name').eq('tenant_id', tenantId)
        .in('status', ['pending_payment', 'confirmed', 'checked_in']).gte('check_out', today)
      const hits = (data ?? []).filter((r) => { const words = norm(String(r.guest_name ?? '')).split(' '); return want.every((w) => words.includes(w)) })
      return hits.length === 1 ? load({ id: hits[0].id as string }) : null
    },
    async linkPhone(raw, phone) {
      if (raw.guest_phone || !/\d{8,}/.test(phone)) return
      await db.from('pms_reservations').update({ guest_phone: phone.startsWith('+') ? phone : `+${phone}` }).eq('tenant_id', tenantId).eq('id', raw.id as string).is('guest_phone', null)
    },
    phoneOf: (raw) => (raw.guest_phone ? String(raw.guest_phone) : null),
    facts,

    async evaluate(f, settings, today): Promise<Eligibility> {
      const no = (code: 'third_party' | 'walk_in' | 'manual_source' | 'inactive' | 'ended' | 'no_balance' | 'below_minimum', message: string): Eligibility => ({ eligible: false, code, message, facts: f })
      if (OTA.includes(f.sourceId)) return no('third_party', 'Booked through a travel platform: payment is handled by the platform, so no link is created.')
      // Direct, phone and walk-in bookings: the hotel collects, so a card link is fine (Oliver, 2027-01-01).
      if (!['direct', 'phone', 'walk_in', 'website', 'booking_engine'].includes(f.sourceId)) return no('manual_source', `Source "${f.source}" is not a hotel-collected booking — handled manually by Billing.`)
      if (!['pending_payment', 'confirmed', 'checked_in'].includes(f.status)) return no('inactive', `The reservation is ${f.status.replace('_', ' ')}.`)
      if (f.endDate && f.endDate < today) return no('ended', 'The stay has already ended.')
      if (f.balance <= 0) return no('no_balance', 'There is no balance to pay.')
      if (f.balance < settings.minAmount) return no('below_minimum', `The balance is below the minimum payment (${settings.minAmount.toFixed(2)} MXN).`)
      const options: { kind: 'deposit' | 'balance'; amount: number }[] = [{ kind: 'balance', amount: round2(f.balance) }]
      const depositLeft = round2(Math.max(0, f.suggestedDeposit - f.paid))
      if (depositLeft >= settings.minAmount && depositLeft < f.balance - 0.01) options.unshift({ kind: 'deposit', amount: depositLeft })
      return { eligible: true, options, facts: f }
    },

    async createLink(p): Promise<CreateLinkResult> {
      const raw = await load({ code: p.facts.reservationId })
      if (!raw) return { ok: false, status: 404, message: 'Reservation not found' }
      return createStripeCheckout(tenantId, {
        reservationUuid: String(raw.id), code: p.facts.reservationId, amount: p.amount, kind: p.kind,
        email: raw.guest_email ? String(raw.guest_email) : null, description: p.description, minutes: p.expiresAfterDays * 24 * 60,
      })
    },

    async linkState(sessionId): Promise<LinkState> {
      const keys = await stripeFor(tenantId)
      if (!keys) return { ok: false, status: 400, message: 'Stripe is not connected' }
      try {
        const s = await stripe<Json>(keys, 'GET', `/checkout/sessions/${encodeURIComponent(sessionId)}`)
        if (s.payment_status === 'paid' || s.payment_status === 'no_payment_required') {
          await sessionPaid(s)
          return { ok: true, state: 'paid', raw: String(s.payment_status), readyForPayment: false }
        }
        if (s.status === 'expired') return { ok: true, state: 'expired', raw: 'expired', readyForPayment: false }
        return { ok: true, state: 'open', raw: String(s.status), readyForPayment: true }
      } catch (e) {
        return { ok: false, status: 502, message: (e as Error).message }
      }
    },

    async paidNow(code) {
      const raw = await load({ code })
      if (!raw) return null
      // A group booking is paid as one: count every room of the group.
      const { data: group } = await db.from('pms_reservations').select('id').eq('tenant_id', tenantId).eq('group_code', code)
      const ids = (group ?? []).map((g) => g.id as string)
      if (ids.length <= 1) return Number(raw._paid)
      const { data: lines } = await db.from('pms_folio_lines').select('amount').eq('tenant_id', tenantId).in('reservation_id', ids).eq('kind', 'payment').eq('voided', false)
      return round2(-(lines ?? []).reduce((t, l) => t + Number(l.amount), 0))
    },
  }
}
