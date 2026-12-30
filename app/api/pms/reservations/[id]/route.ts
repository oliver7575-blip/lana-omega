import { syncOtaPayment } from '@/lib/pms-ota-payment'
import { NextResponse, after } from 'next/server'
import { addDaysIso, pushAriSafe } from '@/lib/pms-channex'
import { stripe, stripeFor, toCents } from '@/lib/stripe'
import { cleaningBoard } from '@/lib/cleaning'
import { folioTotals } from '@/lib/pms-folio'
import { sendPaymentLink } from '@/lib/payment-link-notify'
import { dbError, forbidReadOnly, minStayError, pmsCaller, type PmsCaller, otaNumberError } from '@/lib/pms-staff'

type Ctx = { params: Promise<{ id: string }> }

async function load(c: PmsCaller, id: string) {
  const { data, error } = await c.db
    .from('pms_reservations')
    .select('*, pms_reservation_rooms(id, room_type_id, room_id, price_total, pms_room_types(name), pms_rooms(name)), pms_rate_plans(name, kind, refundable, free_cancel_days, deposit_nights, prepay_full)')
    .eq('tenant_id', c.tenantId)
    .eq('id', id)
    .maybeSingle()
  return { data, error }
}

export async function GET(_req: Request, ctx: Ctx) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const { id } = await ctx.params
  const { data, error } = await load(c, id)
  if (error) return dbError(error, 500)
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const profileId = (data as { profile_id?: string | null }).profile_id ?? null
  const [lines, events, profile] = await Promise.all([
    c.db.from('pms_folio_lines').select('id, kind, description, amount, tax_amount, iva_amount, ish_amount, method, night, voided, created_by, created_at, stripe_payment_intent, pos_charge_id')
      .eq('tenant_id', c.tenantId).eq('reservation_id', id).order('created_at'),
    c.db.from('pms_reservation_events').select('event_type, detail, by_whom, created_at')
      .eq('tenant_id', c.tenantId).eq('reservation_id', id).order('created_at', { ascending: false }),
    profileId
      ? c.db.from('guest_profiles').select('id, name, language, preferences, notes, tags, vip, do_not_rebook, pms_reservations(id, status)').eq('id', profileId).maybeSingle()
      : Promise.resolve({ data: null }),
  ])
  const pr = profile.data as (Record<string, unknown> & { pms_reservations?: { id: string; status: string }[] }) | null
  const guestProfile = pr
    ? { ...pr, pms_reservations: undefined, other_stays: (pr.pms_reservations ?? []).filter((r) => r.id !== id && r.status !== 'cancelled').length }
    : null
  const totals = folioTotals(lines.data ?? [])
  const { data: tcfg } = await c.db.from('tenants').select('booking_config').eq('id', c.tenantId).single()
  const bc = (tcfg?.booking_config ?? {}) as { tax_iva_pct?: number; tax_ish_pct?: number }
  return NextResponse.json({
    reservation: data,
    tax: { iva: Number(bc.tax_iva_pct ?? 16), ish: Number(bc.tax_ish_pct ?? 3) },
    profile: guestProfile,
    folio: lines.data ?? [],
    events: events.data ?? [],
    totals,
  })
}

/**
 * Actions: { action: 'edit' | 'assign_room' | 'check_in' | 'check_out' | 'cancel' | 'no_show' | 'add_line' | 'void_line', ... }
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const { id } = await ctx.params
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const { data: res, error: loadErr } = await load(c, id)
  if (loadErr) return dbError(loadErr, 500)
  if (!res) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const event = (event_type: string, detail?: string) =>
    c.db.from('pms_reservation_events').insert({ tenant_id: c.tenantId, reservation_id: id, event_type, detail: detail ?? null, by_whom: c.who })
  const now = new Date().toISOString()
  const today = String(b.today || now.slice(0, 10))

  switch (b.action) {
    case 'send_pay_link': {
      // Email + WhatsApp the deposit / balance link the staff just made (Templates → Payment links).
      const { data: pr } = await c.db.from('payment_requests').select('kind, amount, link_url, reservation_id')
        .eq('tenant_id', c.tenantId).eq('id', String(b.request_id ?? '')).maybeSingle()
      if (!pr || pr.reservation_id !== res.code || !pr.link_url) return NextResponse.json({ error: 'Payment link not found' }, { status: 404 })
      const rr = (res.pms_reservation_rooms?.[0] ?? null) as { pms_room_types?: { name?: string } | null } | null
      const sent = await sendPaymentLink(c.db, c.tenantId, {
        code: res.code, guestName: res.guest_name, email: res.guest_email, phone: res.guest_phone, country: res.guest_country,
        checkIn: res.check_in, checkOut: res.check_out, roomType: rr?.pms_room_types?.name ?? '',
      }, pr.kind === 'deposit' ? 'deposit' : 'balance', Number(pr.amount), pr.link_url as string)
      if (sent.channels.length) await event('payment_link_sent', `${pr.kind} link ${Number(pr.amount).toFixed(2)} → ${sent.channels.join(' + ')}`)
      return NextResponse.json({ ok: true, ...sent })
    }
    case 'edit': {
      const keys = ['guest_name', 'guest_email', 'guest_phone', 'guest_country', 'estimated_arrival', 'notes', 'adults', 'children', 'channel_booking_id']
      const fields: Record<string, unknown> = {}
      for (const k of keys) if (k in b) fields[k] = b[k] === '' ? null : b[k]
      if ('guest_name' in fields && !String(fields.guest_name ?? '').trim()) return NextResponse.json({ error: 'Guest name is required' }, { status: 400 })
      if ('channel_booking_id' in fields) {
        if (typeof fields.channel_booking_id === 'string') fields.channel_booking_id = fields.channel_booking_id.trim() || null
        const otaErr = await otaNumberError(c, String(res.source), fields.channel_booking_id, id)
        if (otaErr) return NextResponse.json({ error: otaErr }, { status: 400 })
      }
      const { error } = await c.db.from('pms_reservations').update({ ...fields, updated_at: now }).eq('id', id).eq('tenant_id', c.tenantId)
      if (error) return dbError(error)
      await event('edited', Object.keys(fields).join(', '))
      break
    }
    case 'assign_room': {
      const rr = String(b.reservation_room_id ?? res.pms_reservation_rooms?.[0]?.id ?? '')
      const { error } = await c.db.rpc('pms_assign_room', { p_tenant: c.tenantId, p_rr: rr, p_room: b.room_id || null, p_by: c.who })
      if (error) return dbError(error)
      break
    }
    case 'check_in': {
      if (res.status !== 'confirmed') return NextResponse.json({ error: `Reservation is ${res.status.replace('_', ' ')}` }, { status: 400 })
      if (res.check_in > today) return NextResponse.json({ error: 'Check-in date has not arrived yet' }, { status: 400 })
      const rooms = (res.pms_reservation_rooms ?? []) as { room_id: string | null }[]
      if (rooms.some((r) => !r.room_id)) return NextResponse.json({ error: 'Assign a room first' }, { status: 400 })
      // Same rule as Soirée: no check-in into a room housekeeping hasn't marked clean.
      {
        const { data: t } = await c.db.from('tenants').select('timezone').eq('id', c.tenantId).single()
        const board = await cleaningBoard(c.db, c.tenantId, { omega: { tenantId: c.tenantId } }, (t?.timezone as string) || 'America/Mexico_City').catch(() => null)
        const ids = new Set(rooms.map((r) => r.room_id as string))
        const dirty = (board?.rooms ?? []).filter((r) => ids.has(r.id) && !r.clean)
        if (dirty.length) {
          return NextResponse.json({ error: `${dirty.map((d) => d.name).join(', ')} is not clean yet — mark it clean in Maintenance/Cleaning first`, code: 'dirty' }, { status: 409 })
        }
      }
      // Only one checked-in reservation per room at a time.
      for (const r of rooms) {
        const { data: other } = await c.db.from('pms_reservation_rooms')
          .select('reservation_id, pms_reservations!inner(code, guest_name, status)')
          .eq('tenant_id', c.tenantId).eq('room_id', r.room_id as string).neq('reservation_id', id)
          .eq('pms_reservations.status', 'checked_in').limit(1)
        const o = other?.[0] as unknown as { pms_reservations: { code: string; guest_name: string } } | undefined
        if (o) return NextResponse.json({ error: `Room is still checked in for ${o.pms_reservations.guest_name} (${o.pms_reservations.code}) — check them out first` }, { status: 400 })
      }
      const { error } = await c.db.from('pms_reservations').update({ status: 'checked_in', checked_in_at: now, updated_at: now }).eq('id', id)
      if (error) return dbError(error)
      await event('checked_in')
      break
    }
    case 'check_out': {
      if (res.status !== 'checked_in') return NextResponse.json({ error: 'Guest is not checked in' }, { status: 400 })
      const { error } = await c.db.from('pms_reservations').update({ status: 'checked_out', checked_out_at: now, updated_at: now }).eq('id', id)
      if (error) return dbError(error)
      await event('checked_out')
      break
    }
    case 'check_back_in': {
      // A guest who checked out before their check-out date can be checked back in (Oliver 2026-12-19).
      if (res.status !== 'checked_out') return NextResponse.json({ error: 'Guest is not checked out' }, { status: 400 })
      if (today >= res.check_out) return NextResponse.json({ error: 'The stay has already ended — check back in is only possible before the check-out date' }, { status: 400 })
      for (const r of (res.pms_reservation_rooms ?? []) as { room_id: string | null }[]) {
        if (!r.room_id) continue
        const { data: other } = await c.db.from('pms_reservation_rooms')
          .select('reservation_id, pms_reservations!inner(code, guest_name, status)')
          .eq('tenant_id', c.tenantId).eq('room_id', r.room_id).neq('reservation_id', id)
          .eq('pms_reservations.status', 'checked_in').limit(1)
        const o = other?.[0] as unknown as { pms_reservations: { code: string; guest_name: string } } | undefined
        if (o) return NextResponse.json({ error: `Room is checked in for ${o.pms_reservations.guest_name} (${o.pms_reservations.code}) — check them out first` }, { status: 400 })
      }
      const { error } = await c.db.from('pms_reservations').update({ status: 'checked_in', checked_out_at: null, updated_at: now }).eq('id', id)
      if (error) return dbError(error)
      await event('checked_back_in')
      break
    }
    case 'undo_check_in': {
      if (res.status !== 'checked_in') return NextResponse.json({ error: 'Guest is not checked in' }, { status: 400 })
      const { error } = await c.db.from('pms_reservations').update({ status: 'confirmed', checked_in_at: null, updated_at: now }).eq('id', id)
      if (error) return dbError(error)
      await event('check_in_undone')
      break
    }
    case 'move': {
      // Calendar drag & drop: new room type / room / first night; price 'keep' | 'recalc' | 'custom' (net = before tax).
      const mode = String(b.mode ?? '')
      const newType = String(b.room_type_id ?? '')
      const newIn = b.check_in ? String(b.check_in) : res.check_in
      const oldType = res.pms_reservation_rooms?.[0]?.room_type_id
      if (newIn !== res.check_in || newType !== oldType) {
        const n = Math.round((new Date(res.check_out + 'T00:00:00Z').getTime() - new Date(res.check_in + 'T00:00:00Z').getTime()) / 86400000)
        const out = new Date(new Date(newIn + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10)
        const minErr = await minStayError(c, newType, newIn, out)
        if (minErr) return NextResponse.json({ error: minErr }, { status: 400 })
      }
      const { data: oldRooms } = await c.db.from('pms_reservation_rooms').select('room_type_id').eq('reservation_id', id)
      const oldTypes = [...new Set((oldRooms ?? []).map((r) => r.room_type_id as string))]
      const { data: moved, error } = await c.db.rpc('pms_move_reservation', {
        p_tenant: c.tenantId,
        p_res: id,
        p_type: String(b.room_type_id ?? ''),
        p_room: b.room_id ? String(b.room_id) : null,
        p_check_in: b.check_in ? String(b.check_in) : null,
        p_mode: mode,
        p_net: mode === 'custom' ? Number(b.net) : null,
        p_by: c.who,
      })
      if (error) return dbError(error)
      {
        const nights = Math.round((new Date(res.check_out + 'T00:00:00Z').getTime() - new Date(res.check_in + 'T00:00:00Z').getTime()) / 86400000)
        const newOut = new Date(new Date(newIn + 'T00:00:00Z').getTime() + nights * 86400000).toISOString().slice(0, 10)
        // Exactly the old nights (old room type) and the new nights (new room type), not the days in between.
        const newType = String(b.room_type_id ?? '')
        after(async () => {
          await pushAriSafe(c.tenantId, res.check_in, addDaysIso(res.check_out, -1), 'availability', oldTypes, undefined, true)
          await pushAriSafe(c.tenantId, newIn, addDaysIso(newOut, -1), 'availability', newType ? [newType] : oldTypes)
        })
      }
      return NextResponse.json({ ok: true, ...(moved as object) })
    }
    case 'cancel': {
      const { error } = await c.db.rpc('pms_cancel_reservation', { p_tenant: c.tenantId, p_res: id, p_by: c.who })
      if (error) return dbError(error)
      after(async () => pushAriSafe(c.tenantId, res.check_in, addDaysIso(res.check_out, -1), 'availability', await typesOf(c.db, id)))
      break
    }
    case 'no_show': {
      if (res.status !== 'confirmed') return NextResponse.json({ error: 'Only a confirmed booking can be a no-show' }, { status: 400 })
      const { error } = await c.db.rpc('pms_cancel_reservation', { p_tenant: c.tenantId, p_res: id, p_by: c.who })
      if (error) return dbError(error)
      await c.db.from('pms_reservations').update({ status: 'no_show' }).eq('id', id)
      after(async () => pushAriSafe(c.tenantId, res.check_in, addDaysIso(res.check_out, -1), 'availability', await typesOf(c.db, id)))
      await event('no_show')
      break
    }
    case 'add_line': {
      const kind = String(b.kind ?? '')
      const amount = Math.abs(Number(b.amount))
      if (!['payment', 'extra', 'refund', 'adjustment'].includes(kind) || !(amount > 0)) {
        return NextResponse.json({ error: 'Pick a type and an amount' }, { status: 400 })
      }
      // Payments reduce the balance (negative); charges, refunds paid back and adjustments increase it.
      const signed = kind === 'payment' ? -amount : amount
      const METHOD_LABEL: Record<string, string> = { cash: 'Cash', card: 'Credit Card', booking_com: 'Booking.com', airbnb: 'Airbnb', pro_bono: 'Pro Bono', transfer: 'Transfer', stripe: 'Stripe' }
      const mLabel = METHOD_LABEL[String(b.method ?? 'cash')] ?? String(b.method ?? 'cash')
      const description = String(b.description ?? '').trim() || (kind === 'payment' ? `Payment · ${mLabel}` : kind === 'refund' ? `Refund · ${mLabel}` : kind)
      // An extra charge with IVA / ISH chosen by staff: taxes are added here (the tax trigger leaves it alone).
      let taxes: Record<string, unknown> = {}
      let gross = signed
      if (kind === 'extra' && (typeof b.iva === 'boolean' || typeof b.ish === 'boolean')) {
        const { data: t } = await c.db.from('tenants').select('booking_config').eq('id', c.tenantId).single()
        const cfg = (t?.booking_config ?? {}) as { tax_iva_pct?: number; tax_ish_pct?: number }
        const iva = b.iva ? Math.round(amount * Number(cfg.tax_iva_pct ?? 16)) / 100 : 0
        const ish = b.ish ? Math.round(amount * Number(cfg.tax_ish_pct ?? 3)) / 100 : 0
        gross = Math.round((amount + iva + ish) * 100) / 100
        taxes = { iva_amount: iva, ish_amount: ish, tax_amount: Math.round((iva + ish) * 100) / 100, tax_manual: true }
      }
      const { error } = await c.db.from('pms_folio_lines').insert({
        tenant_id: c.tenantId, reservation_id: id, kind, description, amount: gross, ...taxes,
        method: kind === 'payment' || kind === 'refund' ? String(b.method ?? 'cash') : null, created_by: c.who,
      })
      if (error) return dbError(error)
      await event('folio', `${kind} ${gross.toFixed(2)}`)
      break
    }
    case 'stripe_refund': {
      // Refund (part of) a Stripe payment back to the guest's card; the refund is added to the bill.
      const { data: line } = await c.db.from('pms_folio_lines').select('id, amount, stripe_payment_intent, voided, kind')
        .eq('tenant_id', c.tenantId).eq('reservation_id', id).eq('id', String(b.line_id ?? '')).maybeSingle()
      if (!line || line.kind !== 'payment' || line.voided || !line.stripe_payment_intent) {
        return NextResponse.json({ error: 'Pick a Stripe payment to refund' }, { status: 400 })
      }
      const { data: refunds } = await c.db.from('pms_folio_lines').select('amount').eq('tenant_id', c.tenantId)
        .eq('reservation_id', id).eq('kind', 'refund').eq('stripe_payment_intent', line.stripe_payment_intent).eq('voided', false)
      const left = Math.round((-Number(line.amount) - (refunds ?? []).reduce((s, r) => s + Number(r.amount), 0)) * 100) / 100
      const amount = Math.round(Number(b.amount) * 100) / 100
      if (!(amount > 0) || amount > left + 0.001) return NextResponse.json({ error: `Refund between 0.01 and ${left.toFixed(2)}` }, { status: 400 })
      const keys = await stripeFor(c.tenantId)
      if (!keys) return NextResponse.json({ error: 'Stripe is not connected' }, { status: 400 })
      try {
        const r = await stripe<{ id: string; status: string }>(keys, 'POST', '/refunds', {
          payment_intent: line.stripe_payment_intent, amount: toCents(amount),
          metadata: { tenant_id: c.tenantId, reservation_uuid: id, by: c.who },
        }, `refund-${line.id}-${amount.toFixed(2)}-${left.toFixed(2)}`)
        await c.db.from('pms_folio_lines').upsert({
          tenant_id: c.tenantId, reservation_id: id, kind: 'refund', method: 'stripe', amount,
          description: `Stripe refund${b.reason ? ` · ${String(b.reason).slice(0, 80)}` : ''}`,
          external_ref: r.id, stripe_payment_intent: line.stripe_payment_intent, created_by: c.who,
        }, { onConflict: 'tenant_id,external_ref', ignoreDuplicates: true })
        await event('stripe_refund', `${amount.toFixed(2)} (${r.status})`)
      } catch (e) {
        return NextResponse.json({ error: (e as Error).message }, { status: 502 })
      }
      break
    }
    case 'charge_card': {
      // Charge the card kept on file (guest consented at payment). Off-session: the guest is not there.
      if (!res.stripe_payment_method || !res.stripe_customer) return NextResponse.json({ error: 'No card on file for this reservation' }, { status: 400 })
      const amount = Math.round(Number(b.amount) * 100) / 100
      if (!(amount > 0) || amount > 500000) return NextResponse.json({ error: 'Enter an amount to charge' }, { status: 400 })
      const keys = await stripeFor(c.tenantId)
      if (!keys) return NextResponse.json({ error: 'Stripe is not connected' }, { status: 400 })
      const op = typeof b.op === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(b.op) ? b.op : crypto.randomUUID()
      const meta = { tenant_id: c.tenantId, reservation_uuid: id, reservation_code: String(res.code), kind: 'card_on_file', by: c.who }
      let pi: { id: string; status: string }
      try {
        pi = await stripe<{ id: string; status: string }>(keys, 'POST', '/payment_intents', {
          amount: toCents(amount), currency: 'mxn', customer: res.stripe_customer, payment_method: res.stripe_payment_method,
          off_session: true, confirm: true, description: `${String(b.reason || 'Charge')} · #${res.code}`.slice(0, 200), metadata: meta,
        }, `card-on-file-${id}-${op}`)
      } catch (e) {
        const msg = (e as Error).message
        await event('card_charge_failed', `${amount.toFixed(2)} · ${msg.slice(0, 160)}`)
        // Declined, or the bank wants the guest to approve it: staff send a payment link instead.
        return NextResponse.json({ error: `The card could not be charged: ${msg.replace(/^Stripe \d+: /, '')}. Send the guest a payment link instead.`, needs_link: true }, { status: 402 })
      }
      if (pi.status !== 'succeeded') {
        await event('card_charge_failed', `${amount.toFixed(2)} · status ${pi.status}`)
        return NextResponse.json({ error: `The bank needs the guest to approve this charge (${pi.status}). Send the guest a payment link instead.`, needs_link: true }, { status: 402 })
      }
      const { error: lineErr } = await c.db.from('pms_folio_lines').upsert({
        tenant_id: c.tenantId, reservation_id: id, kind: 'payment', method: 'stripe',
        description: `Card on file${res.card_last4 ? ` •••• ${res.card_last4}` : ''}${b.reason ? ` · ${String(b.reason).slice(0, 80)}` : ''}`,
        amount: -amount, external_ref: pi.id, stripe_payment_intent: pi.id, created_by: c.who,
      }, { onConflict: 'tenant_id,external_ref', ignoreDuplicates: true })
      if (lineErr) return NextResponse.json({ error: `Charged ${amount.toFixed(2)} at Stripe (${pi.id}) but could not add it to the bill: ${lineErr.message}` }, { status: 500 })
      await event('card_charged', `${amount.toFixed(2)} (${pi.id})`)
      break
    }
    case 'forget_card': {
      // Remove the card from Stripe and from the reservation.
      if (res.stripe_payment_method) {
        const keys = await stripeFor(c.tenantId)
        if (keys) await stripe(keys, 'POST', `/payment_methods/${encodeURIComponent(String(res.stripe_payment_method))}/detach`).catch(() => null)
      }
      await c.db.from('pms_reservations').update({ stripe_payment_method: null, card_brand: null, card_last4: null, updated_at: new Date().toISOString() })
        .eq('id', id).eq('tenant_id', c.tenantId)
      await event('card_removed', res.card_last4 ? `•••• ${res.card_last4}` : undefined)
      break
    }
    case 'void_line': {
      const { data: vl } = await c.db.from('pms_folio_lines').select('stripe_payment_intent').eq('tenant_id', c.tenantId).eq('id', String(b.line_id ?? '')).maybeSingle()
      if (vl?.stripe_payment_intent) return NextResponse.json({ error: 'Stripe lines cannot be voided — use Refund' }, { status: 400 })
      const { error } = await c.db.from('pms_folio_lines').update({ voided: true })
        .eq('tenant_id', c.tenantId).eq('reservation_id', id).eq('id', String(b.line_id ?? ''))
      if (error) return dbError(error)
      await event('folio_void', String(b.line_id ?? ''))
      break
    }
    default:
      return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  }
  // Booking.com / Airbnb: keep the room shown as paid through the platform (and refunded when cancelled).
  if (['cancel', 'move', 'edit'].includes(String(b.action))) await syncOtaPayment(c.db, c.tenantId, id, c.who)
  return NextResponse.json({ ok: true })
}

/** The room types a reservation holds (availability changes only for those). */
async function typesOf(db: { from: (t: string) => any }, reservationId: string): Promise<string[] | undefined> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const { data } = await db.from('pms_reservation_rooms').select('room_type_id').eq('reservation_id', reservationId)
  const ids = [...new Set(((data ?? []) as { room_type_id: string }[]).map((r) => r.room_type_id))]
  return ids.length ? ids : undefined
}
