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
