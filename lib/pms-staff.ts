/**
 * Server-side access for Omega's own PMS pages and API routes.
 * Checks the signed-in staff member, returns their hotel and a service client.
 * Every query in lib/pms-ops.ts filters by tenantId explicitly.
 */
import { NextResponse } from 'next/server'
import { createClient } from './supabase/server'
import { createServiceClient } from './supabase/service'

export interface PmsCaller {
  db: ReturnType<typeof createServiceClient>
  tenantId: string
  readOnly: boolean
  who: string
}

export async function pmsCaller(): Promise<PmsCaller | NextResponse> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // current_tenant_id() respects the hotel switcher.
  const { data: tenantId } = await supabase.rpc('current_tenant_id')
  if (!tenantId) return NextResponse.json({ error: 'No hotel' }, { status: 404 })
  const { data: staff } = await supabase
    .from('staff_users')
    .select('role, full_name, email')
    .eq('auth_uid', user.id)
    .eq('tenant_id', tenantId as string)
    .maybeSingle()
  if (!staff) return NextResponse.json({ error: 'No hotel' }, { status: 404 })

  const db = createServiceClient()
  const { data: pms } = await db
    .from('tenant_integrations')
    .select('id')
    .eq('tenant_id', tenantId as string)
    .eq('integration_type', 'pms_omega')
    .eq('status', 'connected')
    .maybeSingle()
  if (!pms) return NextResponse.json({ error: 'This hotel does not use the Omega PMS' }, { status: 400 })

  return {
    db,
    tenantId: tenantId as string,
    readOnly: staff.role === 'observer',
    who: (staff.full_name as string | null) || (staff.email as string | null) || user.email || 'staff',
  }
}

export function forbidReadOnly(c: PmsCaller) {
  return c.readOnly ? NextResponse.json({ error: 'Read-only account' }, { status: 403 }) : null
}

/** Postgres raises our own messages ("No A room free on …"); pass them through cleanly. */
export function dbError(err: { message?: string } | null | undefined, status = 400) {
  return NextResponse.json({ error: err?.message ?? 'Something went wrong' }, { status })
}

/**
 * Minimum-stay rule from the rates calendar: the arrival night's "min nights" must be met.
 * Returns an error message, or null when the stay is long enough.
 */
export async function minStayError(c: PmsCaller, roomTypeId: string, checkIn: string, checkOut: string): Promise<string | null> {
  const nights = Math.round((new Date(checkOut + 'T00:00:00Z').getTime() - new Date(checkIn + 'T00:00:00Z').getTime()) / 86400000)
  const { data } = await c.db.from('pms_rates').select('min_stay, pms_room_types(name)')
    .eq('tenant_id', c.tenantId).eq('room_type_id', roomTypeId).eq('night', checkIn).maybeSingle()
  const min = Number(data?.min_stay ?? 1)
  if (nights >= min) return null
  const name = (data?.pms_room_types as unknown as { name: string } | null)?.name ?? ''
  return `Minimum stay for ${name ? `Type ${name} ` : ''}arriving ${checkIn} is ${min} nights`
}

export const OTA_SOURCES = ['booking_com', 'airbnb', 'expedia'] as const
const OTA_NAME: Record<string, string> = { booking_com: 'Booking.com', airbnb: 'Airbnb', expedia: 'Expedia' }

/**
 * Booking.com / Airbnb / Expedia reservations must carry the platform's own reservation number,
 * and the same number can't be on two live reservations. Returns an error message or null.
 */
export async function otaNumberError(c: PmsCaller, source: string, number: unknown, excludeId?: string): Promise<string | null> {
  const n = String(number ?? '').trim()
  if (!(OTA_SOURCES as readonly string[]).includes(source)) return null
  if (!n) return `Enter the ${OTA_NAME[source]} reservation number`
  if (n.length > 60) return 'That reservation number is too long'
  let q = c.db.from('pms_reservations').select('code').eq('tenant_id', c.tenantId).eq('source', source).eq('channel_booking_id', n).neq('status', 'cancelled').limit(1)
  if (excludeId) q = q.neq('id', excludeId)
  const { data } = await q
  return data?.length ? `${OTA_NAME[source]} reservation ${n} is already in the PMS as ${data[0].code}` : null
}
