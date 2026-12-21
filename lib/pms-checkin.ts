/**
 * Online (digital) check-in for hotels on Omega's own PMS.
 * Each reservation gets one private link (/checkin/<token>). The guest fills in their details, may add an
 * ID / passport photo (optional, kept in a private bucket), accepts the house rules and can pay the balance.
 * Staff see the result on the reservation and still press "Check in" when the guest arrives.
 */
import { randomBytes } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { folioTotals } from './pms-folio'

type DB = SupabaseClient

export const CHECKIN_BUCKET = 'checkin-ids'

export interface CheckinRow {
  id: string; tenant_id: string; reservation_id: string; token: string; language: string | null
  sent_at: string | null; sent_via: string | null; opened_at: string | null; submitted_at: string | null
  full_name: string | null; nationality: string | null; birth_date: string | null; id_type: string | null; id_number: string | null
  arrival_time: string | null; adults: number | null; children: number | null; phone: string | null; email: string | null; address: string | null
  id_photo_path: string | null; rules_accepted_at: string | null; signature: string | null; created_at: string; updated_at: string
}

/** The reservation's check-in row, created (with a new private token) the first time. */
export async function ensureCheckin(db: DB, tenantId: string, reservationId: string): Promise<CheckinRow> {
  const { data: existing } = await db.from('pms_checkins').select('*').eq('tenant_id', tenantId).eq('reservation_id', reservationId).maybeSingle()
  if (existing) return existing as CheckinRow
  const token = randomBytes(18).toString('base64url') // 24 characters, unguessable
  const { data, error } = await db.from('pms_checkins').insert({ tenant_id: tenantId, reservation_id: reservationId, token }).select('*').single()
  if (error) {
    // Two staff at once: the other insert won, read it back.
    const { data: again } = await db.from('pms_checkins').select('*').eq('tenant_id', tenantId).eq('reservation_id', reservationId).maybeSingle()
    if (again) return again as CheckinRow
    throw new Error(error.message)
  }
  return data as CheckinRow
}

/** Public address of the check-in page (the app's own host; works on the hotel's booking domain too). */
export function checkinUrl(host: string, token: string): string {
  return `https://${host}/checkin/${token}`
}

/** The app's public host for links sent from a cron (no request): the branch / production URL Vercel gives us. */
export function appHost(): string {
  return process.env.PUBLIC_APP_HOST || process.env.VERCEL_BRANCH_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || 'localhost:3000'
}

export interface CheckinRules { en: string; es: string }
const DEFAULT_RULES: CheckinRules = {
  en: 'I confirm that the details above are correct and I agree to the house rules of the hotel and the cancellation policy of my booking.',
  es: 'Confirmo que los datos anteriores son correctos y acepto el reglamento interno del hotel y la política de cancelación de mi reserva.',
}

/** House rules shown on the check-in page; the hotel's own text (booking_config.checkin_rules) when it has one. */
export function rulesFrom(bookingConfig: Record<string, unknown> | null | undefined): CheckinRules & { custom: boolean } {
  const r = (bookingConfig?.checkin_rules ?? null) as Partial<CheckinRules> | null
  const en = (r?.en ?? '').trim(), es = (r?.es ?? '').trim()
  return { en: en || DEFAULT_RULES.en, es: es || DEFAULT_RULES.es, custom: !!(en || es) }
}

/** Everything the guest's check-in page shows, looked up by the private token. Null when the link is unknown. */
export async function loadCheckinByToken(db: DB, token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null
  const { data: ck } = await db.from('pms_checkins').select('*').eq('token', token).maybeSingle()
  if (!ck) return null
  const row = ck as CheckinRow
  const [{ data: res }, { data: tenant }, { data: folio }] = await Promise.all([
    db.from('pms_reservations')
      .select('id, code, status, source, check_in, check_out, adults, children, guest_name, guest_email, guest_phone, guest_country, estimated_arrival, ota_collects, pms_reservation_rooms(pms_room_types(name), pms_rooms(name))')
      .eq('id', row.reservation_id).eq('tenant_id', row.tenant_id).maybeSingle(),
    db.from('tenants').select('name, slug, booking_config').eq('id', row.tenant_id).single(),
    db.from('pms_folio_lines').select('kind, amount, iva_amount, ish_amount, voided').eq('tenant_id', row.tenant_id).eq('reservation_id', row.reservation_id),
  ])
  if (!res) return null
  const totals = folioTotals((folio ?? []) as { kind: string; amount: number; iva_amount: number | null; ish_amount: number | null; voided: boolean }[])
  return { checkin: row, reservation: res as Record<string, unknown> & { id: string; code: string; status: string; ota_collects: boolean; guest_email: string | null }, tenant: tenant as { name: string; slug: string; booking_config: Record<string, unknown> | null }, totals }
}

/** Bilingual email with the check-in link (sent by the daily job and by staff from the reservation). */
export function checkinEmail(hotel: string, guestName: string, checkIn: string, url: string, lang: 'en' | 'es') {
  const first = (guestName || '').trim().split(/\s+/)[0] || ''
  const date = new Date(`${checkIn}T12:00:00`).toLocaleDateString(lang === 'es' ? 'es-MX' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
  const t = lang === 'es'
    ? { subject: `${hotel}: haz tu check-in en línea`, hi: `Hola ${first},`, body: `Te esperamos el ${date}. Ahorra tiempo a tu llegada: completa tu check-in en línea en un par de minutos.`, btn: 'Hacer check-in', small: 'Si el botón no funciona, abre este enlace:' }
    : { subject: `${hotel}: check in online before you arrive`, hi: `Hi ${first},`, body: `We look forward to seeing you on ${date}. Save time on arrival: complete your online check-in in a couple of minutes.`, btn: 'Check in online', small: 'If the button does not work, open this link:' }
  const html = `<div style="font-family:Georgia,serif;max-width:520px;margin:0 auto;color:#23241f">
<p style="font-size:22px;margin:0 0 16px">${hotel}</p>
<p>${t.hi}</p><p>${t.body}</p>
<p style="margin:24px 0"><a href="${url}" style="display:inline-block;background:#5e3d8f;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-family:Arial,sans-serif;font-weight:bold">${t.btn}</a></p>
<p style="font-size:12px;color:#6a6a60;font-family:Arial,sans-serif">${t.small}<br><a href="${url}" style="color:#5e3d8f">${url}</a></p></div>`
  const text = `${t.hi}\n\n${t.body}\n\n${t.btn}: ${url}`
  return { subject: t.subject, html, text }
}

/** Guest's language from their country (Mexico / Spanish-speaking → es), else English. */
export function guessLanguage(country: string | null | undefined): 'en' | 'es' {
  const c = (country ?? '').trim().toLowerCase()
  return /^(mx|mexico|méxico|es|spain|españa|ar|argentina|co|colombia|cl|chile|pe|peru|perú|uy|uruguay|ve|venezuela|gt|guatemala|cr|costa rica|ec|ecuador|bo|bolivia|py|paraguay|sv|el salvador|hn|honduras|ni|nicaragua|pa|panamá|panama|do|cu|cuba)$/.test(c) ? 'es' : 'en'
}
