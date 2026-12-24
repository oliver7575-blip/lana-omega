/**
 * Channex sync for hotels on Omega's own PMS.
 *
 *  - setup:   create the property, one Channex room type per PMS room type and one Channex
 *             rate plan per (room type × rate plan), plus the booking webhook. Idempotent.
 *  - ARI:     push availability (rooms free per type and night) and rates/restrictions per
 *             rate plan. Rates are sent BEFORE tax, exactly as in the Rates calendar; the
 *             derived plans (non-refundable, weekly, monthly) are calculated here.
 *  - bookings: pull unacknowledged booking revisions, store them raw, apply them to the PMS
 *             (new / modified / cancelled), and acknowledge only what was applied.
 *
 * Everything runs with the service client and an explicit tenantId (also used by the webhook).
 */
import { channelTax, netFromChannel, type OtaTax } from './pms-channel-tax'
import { randomBytes } from 'crypto'
import { syncOtaPayment } from './pms-ota-payment'
import { createServiceClient } from './supabase/service'
import { decryptCredentials, encryptCredentials, type EncryptedPayload } from './crypto'
import { channex, channexBase, type ChannexConn } from './channex'

type DB = ReturnType<typeof createServiceClient>
const DAY = 86400000
const iso = (t: number) => new Date(t).toISOString().slice(0, 10)
const addDays = (d: string, n: number) => iso(new Date(d + 'T00:00:00Z').getTime() + n * DAY)

/** How far ahead availability and prices are kept in Channex. */
export const ARI_DAYS = 500

export function hotelToday(tz = 'America/Mexico_City'): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

interface Integration {
  id: string
  credentials: EncryptedPayload
  config: Record<string, string> | null
}

export async function channexFor(db: DB, tenantId: string): Promise<{ conn: ChannexConn; row: Integration } | null> {
  const { data } = await db.from('tenant_integrations').select('id, credentials, config, status')
    .eq('tenant_id', tenantId).eq('integration_type', 'channel_channex').maybeSingle()
  if (!data || data.status !== 'connected' || !data.credentials) return null
  const creds = decryptCredentials<{ api_key: string }>(data.credentials as EncryptedPayload)
  const cfg = (data.config ?? {}) as Record<string, string>
  return {
    row: data as unknown as Integration,
    conn: { base: channexBase(cfg.environment), apiKey: creds.api_key, propertyId: cfg.property_id?.trim() || null },
  }
}

export async function logChannex(db: DB, tenantId: string, kind: string, ok: boolean, detail: string) {
  await db.from('pms_channex_log').insert({ tenant_id: tenantId, kind, ok, detail: detail.slice(0, 2000) })
}

/* ------------------------------------------------------------------ setup */

export async function setupChannex(tenantId: string, appOrigin: string): Promise<string[]> {
  const db = createServiceClient()
  const cx = await channexFor(db, tenantId)
  if (!cx) throw new Error('Channex is not connected (Integrations)')
  const { conn, row } = cx
  const steps: string[] = []

  const { data: tenant } = await db.from('tenants').select('name, timezone, booking_config').eq('id', tenantId).single()
  const bc = (tenant?.booking_config ?? {}) as { currency?: string; country?: string }
  const currency = bc.currency || 'MXN'
  const typeTitle = (n: string) => (/^[A-Z0-9]{1,2}$/.test(n) ? `Type ${n}` : n)

  // Property
  if (!conn.propertyId) {
    const res = await channex<{ data: { id: string } }>(conn, '/properties', {
      method: 'POST',
      body: JSON.stringify({
        property: {
          title: tenant?.name ?? 'Hotel',
          currency,
          timezone: tenant?.timezone ?? 'America/Mexico_City',
          property_type: 'hotel',
          country: bc.country || 'MX',
          // Omega's minimum stay is "minimum nights for arrivals that day".
          settings: { min_stay_type: 'arrival' },
        },
      }),
    })
    conn.propertyId = res.data.id
    await db.from('tenant_integrations').update({ config: { ...(row.config ?? {}), property_id: conn.propertyId } }).eq('id', row.id)
    steps.push(`Property created (${conn.propertyId})`)
  } else {
    steps.push('Property already exists')
  }

  // Room types
  const { data: types } = await db.from('pms_room_types').select('id, name, max_adults, max_children, channex_room_type_id')
    .eq('tenant_id', tenantId).eq('active', true).order('sort_order')
  const { data: rooms } = await db.from('pms_rooms').select('room_type_id').eq('tenant_id', tenantId).eq('active', true)
  for (const t of types ?? []) {
    const count = (rooms ?? []).filter((r) => r.room_type_id === t.id).length
    const body = {
      room_type: {
        property_id: conn.propertyId,
        title: typeTitle(t.name as string),
        count_of_rooms: Math.max(1, count),
        occ_adults: Math.max(1, Number(t.max_adults)),
        occ_children: Number(t.max_children) || 0,
        occ_infants: 0,
        default_occupancy: Math.max(1, Number(t.max_adults)),
        room_kind: 'room',
      },
    }
    if (!t.channex_room_type_id) {
      const res = await channex<{ data: { id: string } }>(conn, '/room_types', { method: 'POST', body: JSON.stringify(body) })
      await db.from('pms_room_types').update({ channex_room_type_id: res.data.id }).eq('id', t.id)
      t.channex_room_type_id = res.data.id
      steps.push(`Room type ${t.name} created`)
    } else {
      await channex(conn, `/room_types/${t.channex_room_type_id}`, { method: 'PUT', body: JSON.stringify(body) })
      steps.push(`Room type ${t.name} updated`)
    }
  }

  // Rate plans: one per room type × plan (manual rates; Omega calculates the discounts).
  const { data: plans } = await db.from('pms_rate_plans').select('id, name, kind, min_nights, channex_rate_plan_ids')
    .eq('tenant_id', tenantId).eq('active', true).order('min_nights')
  for (const p of plans ?? []) {
    const ids = { ...((p.channex_rate_plan_ids ?? {}) as Record<string, string>) }
    for (const t of types ?? []) {
      if (ids[t.id] || !t.channex_room_type_id) continue
      const res = await channex<{ data: { id: string } }>(conn, '/rate_plans', {
        method: 'POST',
        body: JSON.stringify({
          rate_plan: {
            title: `${p.name} · ${typeTitle(t.name as string)}`,
            property_id: conn.propertyId,
            room_type_id: t.channex_room_type_id,
            currency,
            sell_mode: 'per_room',
            rate_mode: 'manual',
            options: [{ occupancy: Math.max(1, Number(t.max_adults)), is_primary: true, rate: 0 }],
            min_stay_arrival: Math.max(1, Number(p.min_nights)),
          },
        }),
      })
      ids[t.id] = res.data.id
      steps.push(`Rate plan ${p.name} · ${typeTitle(t.name as string)} created`)
    }
    await db.from('pms_rate_plans').update({ channex_rate_plan_ids: ids }).eq('id', p.id)
  }

  // Booking webhook (shared secret header, checked by /api/webhooks/channex/[tenantId]).
  const creds = decryptCredentials<{ api_key: string; webhook_secret?: string; webhook_id?: string; message_webhook_id?: string }>(row.credentials)
  // A webhook ID saved for another hotel (e.g. credentials copied from another hotel) doesn't count:
  // ours call back to this hotel's own URL.
  const myUrl = `${appOrigin}/api/webhooks/channex/${tenantId}`
  type Hook = { id: string; attributes?: { callback_url?: string; event_mask?: string; property_id?: string } }
  let hooks: Hook[] | null = null
  const allHooks = async () => {
    if (hooks) return hooks
    hooks = []
    for (let page = 1; page <= 10; page++) {
      const r = await channex<{ data?: Hook[] }>(conn, `/webhooks?pagination[page]=${page}&pagination[limit]=100`).catch(() => ({ data: [] as Hook[] }))
      hooks.push(...(r.data ?? []))
      if ((r.data ?? []).length < 100) break
    }
    return hooks
  }
  const isMine = (h: Hook | undefined, mask: string) => !!h && (h.attributes?.callback_url ?? '').endsWith(`/api/webhooks/channex/${tenantId}`) && h.attributes?.event_mask === mask
  const findMine = async (mask: string) => (await allHooks()).find((h) => isMine(h, mask))
  const fixed = { ...creds }
  for (const [key, mask] of [['webhook_id', 'booking'], ['message_webhook_id', 'message']] as const) {
    const saved = fixed[key] ? (await allHooks()).find((h) => h.id === fixed[key]) : undefined
    // Ours and pointing at this property (a new Channex property for the hotel needs its webhooks moved).
    if (isMine(saved, mask) && (!saved!.attributes?.property_id || saved!.attributes.property_id === conn.propertyId)) continue
    // Not ours (or gone): adopt this hotel's existing webhook if Channex already has one, else forget it.
    const existing = await findMine(mask)
    if (existing && fixed.webhook_secret) {
      await channex(conn, `/webhooks/${existing.id}`, { method: 'PUT', body: JSON.stringify({ webhook: { callback_url: myUrl, property_id: conn.propertyId, headers: { 'x-omega-secret': fixed.webhook_secret }, is_active: true } }) }).catch(() => {})
      fixed[key] = existing.id
    } else {
      delete fixed[key]
    }
  }
  if (fixed.webhook_id !== creds.webhook_id || fixed.message_webhook_id !== creds.message_webhook_id) {
    await db.from('tenant_integrations').update({ credentials: encryptCredentials(fixed) }).eq('id', row.id)
    creds.webhook_id = fixed.webhook_id
    creds.message_webhook_id = fixed.message_webhook_id
  }
  if (!creds.webhook_id) {
    const secret = randomBytes(24).toString('hex')
    const res = await channex<{ data: { id: string } }>(conn, '/webhooks', {
      method: 'POST',
      body: JSON.stringify({
        webhook: {
          property_id: conn.propertyId,
          callback_url: `${appOrigin}/api/webhooks/channex/${tenantId}`,
          event_mask: 'booking',
          headers: { 'x-omega-secret': secret },
          is_active: true,
          send_data: false,
        },
      }),
    })
    await db.from('tenant_integrations').update({
      credentials: encryptCredentials({ ...creds, webhook_secret: secret, webhook_id: res.data.id }),
    }).eq('id', row.id)
    steps.push(`Booking webhook created → ${appOrigin}`)
  } else {
    steps.push('Booking webhook already exists')
  }

  // Guest chat webhook (Booking.com / Airbnb / Expedia messages → Lana). Same secret header; send_data so the
  // message text arrives in the webhook. Needs the Channex "Messages" app installed on the property.
  const creds2 = decryptCredentials<{ api_key: string; webhook_secret?: string; webhook_id?: string; message_webhook_id?: string }>(
    (await db.from('tenant_integrations').select('credentials').eq('id', row.id).single()).data?.credentials as EncryptedPayload
  )
  if (!creds2.message_webhook_id && creds2.webhook_secret) {
    try {
      const res = await channex<{ data: { id: string } }>(conn, '/webhooks', {
        method: 'POST',
        body: JSON.stringify({
          webhook: {
            property_id: conn.propertyId,
            callback_url: `${appOrigin}/api/webhooks/channex/${tenantId}`,
            event_mask: 'message',
            headers: { 'x-omega-secret': creds2.webhook_secret },
            is_active: true,
            send_data: true,
          },
        }),
      })
      await db.from('tenant_integrations').update({ credentials: encryptCredentials({ ...creds2, message_webhook_id: res.data.id }) }).eq('id', row.id)
      steps.push(`Guest chat webhook created → ${appOrigin}`)
    } catch (e) {
      steps.push(`Guest chat webhook NOT created: ${(e as Error).message}`)
    }
  } else if (creds2.message_webhook_id) {
    steps.push('Guest chat webhook already exists')
  }

  await logChannex(db, tenantId, 'setup', true, steps.join(' · '))
  return steps
}

/* -------------------------------------------------------------------- ARI */

interface RestrictionValue {
  property_id: string; rate_plan_id: string; date_from: string; date_to: string
  rate?: string; min_stay_arrival: number; closed_to_arrival: boolean; closed_to_departure: boolean; stop_sell: boolean
}
interface AvailabilityValue { property_id: string; room_type_id: string; date_from: string; date_to: string; availability: number }

/** Merge consecutive dates with identical values into one date range. */
function ranges<T extends { date_from: string; date_to: string }>(items: { date: string; key: string; value: Omit<T, 'date_from' | 'date_to'> }[]): T[] {
  const out: T[] = []
  let cur: (T & { _k: string }) | null = null
  for (const it of items) {
    if (cur && cur._k === it.key && addDays(cur.date_to, 1) === it.date) {
      cur.date_to = it.date
    } else {
      if (cur) { const { _k, ...rest } = cur; void _k; out.push(rest as unknown as T) }
      cur = { ...(it.value as object), date_from: it.date, date_to: it.date, _k: it.key } as T & { _k: string }
    }
  }
  if (cur) { const { _k, ...rest } = cur; void _k; out.push(rest as unknown as T) }
  return out
}

/**
 * Pushes availability + rates/restrictions for [from, to] (inclusive). Defaults to today + ARI_DAYS.
 * Returns a short summary. Throws only on setup problems; Channex warnings are logged.
 */
export interface AriScope {
  availability?: boolean
  rates?: boolean
  /** Only these nights (inside from–to). Omitted = every night in the range. */
  dates?: Set<string>
  /** Only these room types. Omitted / null = all. */
  typeIds?: Set<string> | null
  /** Exact changes as "roomTypeId|ratePlanId|date" ('*' = any). When set, only matching values are sent. */
  keys?: Set<string>
  /** Only these restriction fields changed (Channex names: rate, min_stay_arrival, max_stay, closed_to_arrival,
   *  closed_to_departure, stop_sell). Omitted / null = send them all (full sync, setup). */
  fields?: Set<string> | null
  /** Per change: "roomTypeId|ratePlanId|date" ('*' = any) → the fields that changed (null = all). Wins over `fields`. */
  fieldsOf?: Map<string, Set<string> | null>
}

export async function pushAri(tenantId: string, from?: string, to?: string, scope: AriScope = { availability: true, rates: true }): Promise<string> {
  const db = createServiceClient()
  const cx = await channexFor(db, tenantId)
  if (!cx || !cx.conn.propertyId) return 'Channex not set up'
  const { conn } = cx
  const today = hotelToday()
  const start = !from || from < today ? today : from
  const last = addDays(today, ARI_DAYS - 1) // ARI_DAYS nights, today included
  const end = to && to < last ? to : last
  if (end < start) return 'Nothing to send (past dates)'

  const [types, rooms, rates, sold, plans, planRates] = await Promise.all([
    db.from('pms_room_types').select('id, name, channex_room_type_id').eq('tenant_id', tenantId).eq('active', true),
    db.from('pms_rooms').select('room_type_id').eq('tenant_id', tenantId).eq('active', true),
    db.from('pms_rates').select('room_type_id, night, price, min_stay, max_stay, rooms_to_sell, closed, closed_to_arrival, closed_to_departure')
      .eq('tenant_id', tenantId).gte('night', start).lte('night', end).limit(20000),
    db.from('pms_room_nights').select('room_type_id, night').eq('tenant_id', tenantId).gte('night', start).lte('night', end).limit(50000),
    db.from('pms_rate_plans').select('id, kind, discount_pct, min_nights, channex_rate_plan_ids').eq('tenant_id', tenantId).eq('active', true),
    db.from('pms_plan_rates').select('rate_plan_id, room_type_id, night, price, min_stay, max_stay, closed, closed_to_arrival, closed_to_departure')
      .eq('tenant_id', tenantId).gte('night', start).lte('night', end).limit(50000),
  ])
  const err = types.error || rooms.error || rates.error || sold.error || plans.error || planRates.error
  if (err) throw new Error(err.message)

  const rateOf = new Map((rates.data ?? []).map((r) => [`${r.room_type_id}|${r.night}`, r]))
  // A rate plan's own price / restrictions for a night override the room type's.
  const planOf = new Map((planRates.data ?? []).map((r) => [`${r.rate_plan_id}|${r.room_type_id}|${r.night}`, r]))
  const soldOf = new Map<string, number>()
  for (const s of sold.data ?? []) soldOf.set(`${s.room_type_id}|${s.night}`, (soldOf.get(`${s.room_type_id}|${s.night}`) ?? 0) + 1)

  const dates: string[] = []
  for (let d = start; d <= end; d = addDays(d, 1)) if (!scope.dates || scope.dates.has(d)) dates.push(d)
  if (!dates.length) return 'Nothing to send'

  const avail: AvailabilityValue[] = []
  const restr: RestrictionValue[] = []
  for (const t of types.data ?? []) {
    if (!t.channex_room_type_id) continue
    if (scope.typeIds && !scope.typeIds.has(t.id as string)) continue
    const units = (rooms.data ?? []).filter((r) => r.room_type_id === t.id).length
    const k = scope.keys
    const hit = (plan: string, d: string) => !k || k.has(`${t.id}|${plan}|${d}`) || k.has(`*|${plan}|${d}`) || (plan !== '*' && (k.has(`${t.id}|*|${d}`) || k.has(`*|*|${d}`)))
    const typeDates = k ? dates.filter((d) => hit('*', d)) : dates
    if (scope.availability && typeDates.length) avail.push(...ranges<AvailabilityValue>(typeDates.map((d) => {
      const cap = rateOf.get(`${t.id}|${d}`)?.rooms_to_sell
      // "Rooms to sell" caps what the channels may sell; never more than the rooms really free.
      const free = Math.max(0, Math.min(cap ?? units, units) - (soldOf.get(`${t.id}|${d}`) ?? 0))
      return { date: d, key: String(free), value: { property_id: conn.propertyId!, room_type_id: t.channex_room_type_id!, availability: free } }
    })))
    for (const p of scope.rates ? plans.data ?? [] : []) {
      const rp = ((p.channex_rate_plan_ids ?? {}) as Record<string, string>)[t.id]
      if (!rp) continue
      const planDates = k ? dates.filter((d) => hit(p.id as string, d)) : dates
      if (!planDates.length) continue
      restr.push(...ranges<RestrictionValue>(planDates.map((d) => {
        const r = rateOf.get(`${t.id}|${d}`)
        const o = planOf.get(`${p.id}|${t.id}|${d}`)
        const price = o?.price != null ? Number(o.price)
          : r?.price != null ? Math.round(Number(r.price) * (1 - Number(p.discount_pct) / 100) * 100) / 100 : null
        // No price or closed → not for sale on the channels.
        const stop = !price || price <= 0 || !!(o?.closed ?? r?.closed)
        const maxStay = o?.max_stay ?? r?.max_stay ?? null
        const v = {
          property_id: conn.propertyId!, rate_plan_id: rp,
          ...(price && price > 0 ? { rate: price.toFixed(2) } : {}),
          min_stay_arrival: Math.max(Number(o?.min_stay ?? r?.min_stay ?? 1), Number(p.min_nights)),
          max_stay: maxStay ? Number(maxStay) : 0,
          closed_to_arrival: !!(o?.closed_to_arrival ?? r?.closed_to_arrival),
          closed_to_departure: !!(o?.closed_to_departure ?? r?.closed_to_departure),
          stop_sell: stop,
        }
        // A delta carries only what changed (Channex certification); a night with no price is stop-sold instead.
        let f: Set<string> | null | undefined = scope.fields
        if (scope.fieldsOf) {
          f = new Set()
          for (const key of [`${t.id}|${p.id}|${d}`, `*|${p.id}|${d}`, `${t.id}|*|${d}`, `*|*|${d}`]) {
            if (!scope.fieldsOf.has(key)) continue
            const g = scope.fieldsOf.get(key)
            if (g == null) { f = null; break }
            for (const x of g) f.add(x)
          }
          if (f && f.size === 0) f = null
        }
        const out = !f ? v : {
          property_id: v.property_id, rate_plan_id: v.rate_plan_id,
          ...(f.has('rate') ? (v.rate ? { rate: v.rate } : { stop_sell: true }) : {}),
          ...(f.has('min_stay_arrival') ? { min_stay_arrival: v.min_stay_arrival } : {}),
          ...(f.has('max_stay') ? { max_stay: v.max_stay } : {}),
          ...(f.has('closed_to_arrival') ? { closed_to_arrival: v.closed_to_arrival } : {}),
          ...(f.has('closed_to_departure') ? { closed_to_departure: v.closed_to_departure } : {}),
          ...(f.has('stop_sell') ? { stop_sell: v.stop_sell } : {}),
        }
        return { date: d, key: JSON.stringify(out), value: out as typeof v }
      })))
    }
  }

  const warnings: string[] = []
  const tasks: string[] = []
  for (const [path, values] of [['/availability', avail], ['/restrictions', restr]] as const) {
    if (!values.length) continue
    // One call per kind (Channex certification); very large full syncs are split in big chunks.
    for (let i = 0; i < values.length; i += 2000) {
      const res = await channex<{ data?: { id?: string }[]; meta?: { warnings?: unknown[] } }>(conn, path, { method: 'POST', body: JSON.stringify({ values: values.slice(i, i + 2000) }) })
      for (const t of res.data ?? []) if (t?.id) tasks.push(`${path.slice(1)} task ${t.id}`)
      for (const w of res.meta?.warnings ?? []) warnings.push(JSON.stringify(w).slice(0, 200))
    }
  }
  const summary = `${start} → ${end}: ${avail.length} availability + ${restr.length} rate ranges sent${tasks.length ? ` · ${tasks.join(' · ')}` : ''}${warnings.length ? ` · ${warnings.length} warnings: ${warnings.slice(0, 3).join(' | ')}` : ''}`
  await logChannex(db, tenantId, 'ari', warnings.length === 0, summary)
  return summary
}

/**
 * Sends a change to Channex after something changed in the PMS (never throws).
 * kind: 'availability' (bookings, blocks), 'rates' (prices, restrictions) or 'all'.
 * `to` is inclusive for rates; for availability give the stay's check-out (the last night is the day before).
 * Changes are queued until 12 s pass without a new one, then merged, so several edits close together become one call per kind,
 * with only the changed nights (Channex certification). Without dates: a full push of every night (setup).
 */
export async function pushAriSafe(tenantId: string, from?: string, to?: string, kind: 'availability' | 'rates' | 'all' = 'all', typeIds?: string[], planIds?: string[], hold = false, fields?: string[]) {
  const db = createServiceClient()
  try {
    if (!from || !to) { await pushAri(tenantId); return }
    const kinds = kind === 'all' ? (['availability', 'rates'] as const) : [kind]
    const { data: mine } = await db.from('channex_ari_queue').insert(kinds.map((k) => ({
      tenant_id: tenantId, kind: k, date_from: from, date_to: to < from ? from : to, room_type_ids: typeIds?.length ? typeIds : null,
      rate_plan_ids: planIds?.length ? planIds : null,
      fields: k === 'rates' && fields?.length ? fields : null,
    }))).select('id')
    // Held: staff send everything queued in one call later ("Send to Channex" on the Rates page).
    if (hold) return
    const myLast = Math.max(...(mine ?? []).map((r) => Number(r.id)))
    // Wait for a quiet moment: while more changes keep arriving, the last one sends everything in one call.
    await new Promise((r) => setTimeout(r, 12000))
    const { data: newer } = await db.from('channex_ari_queue').select('id').eq('tenant_id', tenantId).gt('id', myLast).limit(1)
    if (newer?.length) return
    await flushAri(tenantId)
  } catch (e) {
    await logChannex(db, tenantId, 'ari', false, (e as Error).message).catch(() => {})
  }
}

/** Takes every queued change of the hotel (atomically) and sends them: at most one call per kind. */
export async function flushAri(tenantId: string): Promise<string[]> {
  const db = createServiceClient()
  const out: string[] = []
  const { data: rows } = await db.from('channex_ari_queue').delete().eq('tenant_id', tenantId).select('kind, date_from, date_to, room_type_ids, rate_plan_ids, fields')
  if (!rows?.length) return out // another request already sent them
  for (const kind of ['availability', 'rates'] as const) {
    const mine = rows.filter((r) => r.kind === kind)
    if (!mine.length) continue
    // Exactly what changed: room type × rate plan × night (not every combination of them).
    const dates = new Set<string>()
    const keys = new Set<string>()
    const fieldsOf = new Map<string, Set<string> | null>()
    let typeIds: Set<string> | null = new Set()
    for (const r of mine) {
      const ts = (r.room_type_ids as string[] | null) ?? ['*']
      const ps = kind === 'rates' ? ((r.rate_plan_ids as string[] | null) ?? ['*']) : ['*']
      for (let d = r.date_from as string; d <= (r.date_to as string); d = addDays(d, 1)) {
        dates.add(d)
        for (const t of ts) for (const pl of ps) {
          const key = `${t}|${pl}|${d}`
          keys.add(key)
          const fs = r.fields as string[] | null
          const prev = fieldsOf.get(key)
          if (!fs || prev === null) fieldsOf.set(key, null)
          else fieldsOf.set(key, new Set([...(prev ?? []), ...fs]))
        }
      }
      if (!r.room_type_ids) typeIds = null
      else if (typeIds) for (const t of r.room_type_ids as string[]) typeIds.add(t)
    }
    const sorted = [...dates].sort()
    out.push(await pushAri(tenantId, sorted[0], sorted[sorted.length - 1], { availability: kind === 'availability', rates: kind === 'rates', dates, typeIds, keys, fieldsOf: kind === 'rates' ? fieldsOf : undefined }))
  }
  return out
}

/* --------------------------------------------------------------- bookings */

interface Revision {
  id: string
  booking_id: string
  status: 'new' | 'modified' | 'cancelled'
  ota_name?: string
  ota_reservation_code?: string
  unique_id?: string
  arrival_date: string
  departure_date: string
  amount?: string
  currency?: string
  notes?: string | null
  customer?: { name?: string; surname?: string; mail?: string; phone?: string; country?: string }
  rooms?: {
    room_type_id: string; rate_plan_id: string; checkin_date: string; checkout_date: string; amount?: string
    occupancy?: { adults?: number; children?: number; infants?: number }
    taxes?: OtaTax[] | null
    collected_taxes?: (OtaTax & { is_withheld?: boolean })[] | null
  }[]
  /** Who collects the money: 'ota' (guest paid the platform), 'property' (guest pays at the hotel), null ≈ property. */
  payment_collect?: 'ota' | 'property' | null
}

function sourceOf(ota?: string): string {
  const o = (ota ?? '').toLowerCase()
  if (o.includes('booking')) return 'booking_com'
  if (o.includes('airbnb')) return 'airbnb'
  if (o.includes('expedia')) return 'expedia'
  return 'other'
}

function flatten(item: { id?: string; attributes?: Record<string, unknown> } & Record<string, unknown>): Revision {
  return { ...(item.attributes ?? item), id: (item.id ?? item.attributes?.id) as string } as unknown as Revision
}

/**
 * After a channel booking is created or replaced: who collects the money (Booking.com "pay at the property" leaves a
 * balance for the hotel to collect) and what the platform said about taxes, written to the booking history.
 */
async function noteChannelMoney(db: DB, tenantId: string, resId: string, rev: Revision, room: NonNullable<Revision['rooms']>[number], net: number, who: string) {
  if (rev.payment_collect === 'ota' || rev.payment_collect === 'property') {
    await db.from('pms_reservations').update({ ota_collects: rev.payment_collect === 'ota' }).eq('id', resId).eq('tenant_id', tenantId)
  }
  const fmt = (x: OtaTax) => `${x.name ?? x.type ?? 'tax'} ${Number(x.total_price ?? 0).toFixed(2)} ${x.is_inclusive ? 'included' : 'excluded'}`
  const parts = [
    `${rev.ota_name ?? 'Channel'} amount ${Number(room.amount ?? rev.amount ?? 0).toFixed(2)} ${rev.currency ?? ''} → net ${net.toFixed(2)}`,
    room.taxes?.length ? `taxes: ${room.taxes.map(fmt).join(', ')}` : 'no taxes sent',
    room.collected_taxes?.length ? `withheld by ${rev.ota_name ?? 'the platform'}: ${room.collected_taxes.map(fmt).join(', ')}` : null,
    rev.payment_collect === 'property' ? 'guest pays at the hotel' : rev.payment_collect === 'ota' ? 'paid to the platform' : null,
  ].filter(Boolean)
  await db.from('pms_reservation_events').insert({ tenant_id: tenantId, reservation_id: resId, event_type: 'channel_amount', detail: parts.join(' · ').slice(0, 500), by_whom: who })
}

/** Applies one revision. Returns the PMS reservation ids it touched. */
async function applyRevision(db: DB, tenantId: string, rev: Revision): Promise<string[]> {
  const { data: types } = await db.from('pms_room_types').select('id, channex_room_type_id').eq('tenant_id', tenantId)
  const { data: plans } = await db.from('pms_rate_plans').select('kind, channex_rate_plan_ids').eq('tenant_id', tenantId)
  const typeOf = (cxId: string) => (types ?? []).find((t) => t.channex_room_type_id === cxId)?.id
  const planOf = (cxId: string) => (plans ?? []).find((p) => Object.values((p.channex_rate_plan_ids ?? {}) as Record<string, string>).includes(cxId))?.kind ?? 'standard'
  const { data: tenant } = await db.from('tenants').select('booking_config').eq('id', tenantId).single()
  const cfg = (tenant?.booking_config ?? {}) as { tax_iva_pct?: number; tax_ish_pct?: number }
  const ivaPct = Number(cfg.tax_iva_pct ?? 16), ishPct = Number(cfg.tax_ish_pct ?? 3)
  // Per channel: does the platform's amount include taxes, and who pays ISH (PMS → Channels → Taxes per channel).
  const tax = channelTax(cfg as Record<string, unknown>, sourceOf(rev.ota_name))

  const { data: existing } = await db.from('pms_reservations').select('id, status, channex_booking_id')
    .eq('tenant_id', tenantId).like('channex_booking_id', `${rev.booking_id}%`)
  const mine = (existing ?? []).filter((r) => r.status !== 'cancelled')
  const who = `Channex · ${rev.ota_name ?? 'channel'}`

  if (rev.status === 'cancelled') {
    for (const r of mine) {
      const { error } = await db.rpc('pms_cancel_reservation', { p_tenant: tenantId, p_res: r.id, p_by: who })
      if (error) throw new Error(error.message)
      await syncOtaPayment(db, tenantId, r.id, who)
    }
    return mine.map((r) => r.id)
  }

  const guestName = [rev.customer?.name, rev.customer?.surname].filter(Boolean).join(' ') || 'Guest'
  const rooms = rev.rooms ?? []
  const ids: string[] = []

  for (let i = 0; i < rooms.length; i++) {
    const room = rooms[i]
    const typeId = typeOf(room.room_type_id)
    if (!typeId) throw new Error(`Unknown Channex room type ${room.room_type_id}`)
    // The platform's amount → our net price (the bill then adds IVA, and ISH when we pay it).
    const gross = Number(room.amount ?? (rooms.length === 1 ? rev.amount : 0) ?? 0)
    const net = netFromChannel(gross, tax, ivaPct, ishPct, room.taxes)
    const cxKey = rooms.length > 1 ? `${rev.booking_id}:${i}` : rev.booking_id
    const current = mine.find((r) => r.channex_booking_id === cxKey)
    const checkIn = room.checkin_date ?? rev.arrival_date
    const checkOut = room.checkout_date ?? rev.departure_date

    if (!current) {
      const { data, error } = await db.rpc('pms_create_reservation', {
        p_tenant: tenantId,
        p: {
          room_type_id: typeId, check_in: checkIn, check_out: checkOut, rate_plan: planOf(room.rate_plan_id),
          source: sourceOf(rev.ota_name), channel_booking_id: rev.ota_reservation_code ?? rev.unique_id ?? '',
          adults: String(room.occupancy?.adults ?? 1), children: String((room.occupancy?.children ?? 0) + (room.occupancy?.infants ?? 0)),
          guest_name: guestName, guest_email: rev.customer?.mail ?? '', guest_phone: rev.customer?.phone ?? '',
          guest_country: rev.customer?.country ?? '', notes: rev.notes ?? '', total: gross > 0 ? String(net) : '',
          created_by: who,
        },
      })
      if (error) throw new Error(error.message)
      const resId = (data as { id: string }).id
      await db.from('pms_reservations').update({ channex_booking_id: cxKey }).eq('id', resId)
      await noteChannelMoney(db, tenantId, resId, rev, room, net, who)
      await syncOtaPayment(db, tenantId, resId, who)
      ids.push(resId)
    } else {
      // Modified: same reservation (and number) — new dates / stay length / room type, the channel's price, fresh guest details.
      const { data: cur } = await db.from('pms_reservations').select('check_in, check_out, pms_reservation_rooms(room_type_id, room_id)').eq('id', current.id).single()
      const rr = (cur?.pms_reservation_rooms as { room_type_id: string; room_id: string | null }[] | undefined)?.[0]
      const sameType = rr?.room_type_id === typeId
      const { error } = await db.rpc('pms_move_reservation', {
        p_tenant: tenantId, p_res: current.id, p_type: typeId, p_room: sameType ? rr?.room_id ?? null : null,
        p_check_in: checkIn, p_check_out: checkOut, p_mode: gross > 0 ? 'custom' : 'keep', p_net: gross > 0 ? net : null, p_by: who,
      })
      if (error) throw new Error(error.message)
      await db.from('pms_reservations').update({
        guest_name: guestName, guest_email: rev.customer?.mail || null, guest_phone: rev.customer?.phone || null,
        adults: room.occupancy?.adults ?? 1, children: (room.occupancy?.children ?? 0) + (room.occupancy?.infants ?? 0),
        updated_at: new Date().toISOString(),
      }).eq('id', current.id)
      if (gross > 0) await noteChannelMoney(db, tenantId, current.id, rev, room, net, who)
      await syncOtaPayment(db, tenantId, current.id, who)
      ids.push(current.id)
    }
  }
  // Rooms removed from a modified multi-room booking.
  for (const r of mine) {
    if (!ids.includes(r.id) && rev.status === 'modified') {
      await db.rpc('pms_cancel_reservation', { p_tenant: tenantId, p_res: r.id, p_by: who })
      await syncOtaPayment(db, tenantId, r.id, who)
    }
  }
  return ids
}

/**
 * Pulls every unacknowledged booking revision of the property, applies them oldest first,
 * and acknowledges the applied ones. Failed ones stay unacknowledged (Channex keeps them in
 * the feed) and show on PMS → Channels.
 */
export async function pullBookings(tenantId: string): Promise<string> {
  const db = createServiceClient()
  const cx = await channexFor(db, tenantId)
  if (!cx || !cx.conn.propertyId) return 'Channex not set up'
  const { conn } = cx
  const feed = await channex<{ data?: ({ id?: string; attributes?: Record<string, unknown> } & Record<string, unknown>)[] }>(
    conn, `/booking_revisions/feed?filter[property_id]=${conn.propertyId}&order[inserted_at]=asc`)
  const revs = (feed.data ?? []).map(flatten)
  let applied = 0
  let failed = 0
  const newBookings: string[] = []
  let minDate: string | null = null
  let maxDate: string | null = null

  for (const rev of revs) {
    // Store raw first — guest contact details disappear from Channex after the ack.
    await db.from('pms_channex_revisions').upsert({
      tenant_id: tenantId, revision_id: rev.id, booking_id: rev.booking_id, status: rev.status,
      ota_name: rev.ota_name ?? null, ota_reservation_code: rev.ota_reservation_code ?? null, payload: rev as unknown as object,
    }, { onConflict: 'tenant_id,revision_id', ignoreDuplicates: true })
    const { data: stored } = await db.from('pms_channex_revisions').select('result').eq('tenant_id', tenantId).eq('revision_id', rev.id).single()

    if (stored?.result !== 'applied') {
      try {
        // The stay's old dates free up when a booking changes: send those nights too.
        const { data: before } = await db.from('pms_reservations').select('check_in, check_out').eq('tenant_id', tenantId)
          .like('channex_booking_id', `${rev.booking_id}%`).neq('status', 'cancelled')
        for (const r of before ?? []) {
          if (!minDate || r.check_in < minDate) minDate = r.check_in
          if (!maxDate || r.check_out > maxDate) maxDate = r.check_out
        }
        const ids = await applyRevision(db, tenantId, rev)
        if (rev.status === 'new') newBookings.push(...ids)
        await db.from('pms_channex_revisions').update({ result: 'applied', error: null, reservation_ids: ids, processed_at: new Date().toISOString() })
          .eq('tenant_id', tenantId).eq('revision_id', rev.id)
        applied++
      } catch (e) {
        await db.from('pms_channex_revisions').update({ result: 'failed', error: (e as Error).message, processed_at: new Date().toISOString() })
          .eq('tenant_id', tenantId).eq('revision_id', rev.id)
        failed++
        continue
      }
    }
    await channex(conn, `/booking_revisions/${rev.id}/ack`, { method: 'POST' })
    await db.from('pms_channex_revisions').update({ acked: true }).eq('tenant_id', tenantId).eq('revision_id', rev.id)
    if (!minDate || rev.arrival_date < minDate) minDate = rev.arrival_date
    if (!maxDate || rev.departure_date > maxDate) maxDate = rev.departure_date
  }

  // Bookings change availability on every channel: push the affected dates back out.
  if (minDate && maxDate) await pushAriSafe(tenantId, minDate, addDays(maxDate, -1), 'availability')
  // New OTA bookings: Lana welcomes the guest in the Booking.com / Airbnb chat (once per booking).
  if (newBookings.length) {
    const { sendOtaWelcome } = await import('./channex-messages')
    for (const id of newBookings) {
      try {
        await sendOtaWelcome(tenantId, id)
      } catch (e) {
        await logChannex(db, tenantId, 'message', false, `Welcome failed: ${(e as Error).message}`)
      }
    }
  }
  const summary = `${revs.length} revision${revs.length === 1 ? '' : 's'} · ${applied} applied · ${failed} failed`
  if (revs.length) await logChannex(db, tenantId, 'pull', failed === 0, summary)
  return summary
}

export async function webhookSecret(tenantId: string): Promise<string | null> {
  const db = createServiceClient()
  const cx = await channexFor(db, tenantId)
  if (!cx) return null
  return decryptCredentials<{ webhook_secret?: string }>(cx.row.credentials).webhook_secret ?? null
}

/** YYYY-MM-DD plus n days (exported for the API routes). */
export const addDaysIso = addDays
