/** Shared helpers for the public booking engine (/book/[slug]). */
import { createServiceClient } from './supabase/service'

export async function bookingHotel(slug: string) {
  const db = createServiceClient()
  const { data: tenant } = await db.from('tenants').select('id, name, timezone, status, booking_config').eq('slug', slug).maybeSingle()
  if (!tenant || tenant.status === 'suspended') return null
  const { data: pms } = await db.from('tenant_integrations').select('id').eq('tenant_id', tenant.id)
    .eq('integration_type', 'pms_omega').eq('status', 'connected').maybeSingle()
  if (!pms) return null
  return { db, tenant: tenant as { id: string; name: string; timezone: string | null; booking_config: Record<string, unknown> | null } }
}

export function todayIn(tz: string | null) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

/** Guest-safe reason for an option that cannot be booked. */
export function friendlyProblem(problems: string[]): string | null {
  if (!problems.length) return null
  const min = problems.find((p) => p.startsWith('minimum stay'))
  if (min) return min.replace('minimum stay', 'Minimum stay')
  if (problems.some((p) => p.startsWith('no price') || p.startsWith('closed'))) return 'Not available for these dates'
  if (problems.includes('closed to arrival')) return 'No arrivals on this date'
  if (problems.includes('closed to departure')) return 'No departures on this date'
  return 'Not available for these dates'
}
