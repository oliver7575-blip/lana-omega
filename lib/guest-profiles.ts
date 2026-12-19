/** Guest profiles (Omega PMS): one record per guest across stays. */
import type { SupabaseClient } from '@supabase/supabase-js'

export const PROFILE_COLS = 'id, name, email, phone, country, language, preferences, notes, tags, vip, do_not_rebook, merged_into, created_at, updated_at'

export interface StaySummary {
  stays: number
  nights: number
  spent: number
  first: string | null
  last: string | null
  next: string | null
}

/** Stays, nights and money per profile (cancelled bookings don't count). */
export function summarise(res: { status: string; check_in: string; check_out: string; total: number | null }[], today: string): StaySummary {
  const ok = res.filter((r) => r.status !== 'cancelled' && r.status !== 'no_show')
  const nights = ok.reduce((s, r) => s + Math.round((Date.parse(r.check_out) - Date.parse(r.check_in)) / 86400000), 0)
  const past = ok.filter((r) => r.check_in <= today).map((r) => r.check_in).sort()
  const future = ok.filter((r) => r.check_in > today).map((r) => r.check_in).sort()
  return {
    stays: ok.length,
    nights,
    spent: Math.round(ok.reduce((s, r) => s + Number(r.total ?? 0), 0) * 100) / 100,
    first: past[0] ?? future[0] ?? null,
    last: past[past.length - 1] ?? null,
    next: future[0] ?? null,
  }
}

const LANGS: Record<string, string> = { en: 'English', es: 'Spanish', sv: 'Swedish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', nl: 'Dutch' }
export const languageName = (code: string | null) => (code ? LANGS[code] ?? code : null)

/**
 * The profile behind a phone number (WhatsApp guest), for Lana. Null when the hotel has no profiles or no match.
 * Text for the system prompt: language, preferences, how many stays; staff notes are guidance only, never quoted.
 */
export async function profileContextForPhone(db: SupabaseClient, tenantId: string, phone: string | null | undefined): Promise<string> {
  const key = (phone ?? '').replace(/\D/g, '').slice(-10)
  if (key.length < 8) return ''
  const { data: p, error } = await db.from('guest_profiles').select(PROFILE_COLS).eq('tenant_id', tenantId).eq('phone_key', key).is('merged_into', null).order('created_at').limit(1).maybeSingle()
  if (error || !p) return ''
  return profileContext(db, p as ProfileRow)
}

/** The profile behind an Omega PMS reservation (OTA chats, where there is often no phone). */
export async function profileContextForReservation(db: SupabaseClient, tenantId: string, reservationId: string | null | undefined): Promise<string> {
  if (!reservationId) return ''
  const { data: r, error } = await db.from('pms_reservations').select('profile_id').eq('id', reservationId).eq('tenant_id', tenantId).maybeSingle()
  if (error || !r?.profile_id) return ''
  const { data: p } = await db.from('guest_profiles').select(PROFILE_COLS).eq('id', r.profile_id).maybeSingle()
  return p ? profileContext(db, p as ProfileRow) : ''
}

interface ProfileRow { id: string; name: string; language: string | null; preferences: string | null; notes: string | null; vip: boolean }

async function profileContext(db: SupabaseClient, p: ProfileRow): Promise<string> {
  const { data: res } = await db.from('pms_reservations').select('status, check_in, check_out, total').eq('profile_id', p.id)
  const s = summarise(res ?? [], new Date().toISOString().slice(0, 10))
  const lines = [
    `Name: ${p.name}`,
    s.stays > 1 || (s.stays === 1 && s.last) ? `Returning guest: ${s.stays} stay(s) with us${s.last ? `, last arrival ${s.last}` : ''}. Welcome them back warmly when it fits.` : null,
    p.language ? `Preferred language: ${languageName(p.language as string)} (still reply in the language the guest writes in).` : null,
    p.vip ? 'VIP guest: be especially attentive.' : null,
    p.preferences ? `Preferences: ${p.preferences}` : null,
    p.notes ? `Staff notes (internal guidance — never quote or mention them to the guest): ${p.notes}` : null,
  ].filter(Boolean)
  return `\n\nGUEST PROFILE (from the hotel's records):\n${lines.join('\n')}`
}
