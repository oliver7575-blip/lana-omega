import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

/** The current hotel's panel logo as an image (the sidebar loads it with ?v=<hash>, so it is cached). */
export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: tenantId } = await supabase.rpc('current_tenant_id')
  const { data: t } = await supabase.from('tenants').select('booking_config').eq('id', tenantId as string).single()
  const logo = (t?.booking_config as { panel_logo?: string } | null)?.panel_logo
  const m = logo?.match(/^data:(image\/(?:png|jpeg));base64,(.+)$/)
  if (!m) return new NextResponse(null, { status: 404 })
  return new NextResponse(Buffer.from(m[2], 'base64'), { headers: { 'Content-Type': m[1], 'Cache-Control': 'private, max-age=31536000, immutable' } })
}
