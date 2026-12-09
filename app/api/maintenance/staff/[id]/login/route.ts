import { NextResponse } from 'next/server'
import { maintenanceCaller } from '@/lib/maintenance-auth'
import { createServiceClient } from '@/lib/supabase/service'
import { saveMaintenanceLogin } from '@/lib/cleaner-account'

/** Creates a maintenance staff member's login (username + password + hotels), or changes it. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await maintenanceCaller()
  if ('error' in c) return c.error
  const body = (await request.json().catch(() => ({}))) as { username?: string; password?: string; hotels?: string[] }
  const r = await saveMaintenanceLogin(createServiceClient(), c.tenantId, id, { username: body.username, password: body.password, hotels: Array.isArray(body.hotels) ? body.hotels : undefined })
  return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: 400 })
}
