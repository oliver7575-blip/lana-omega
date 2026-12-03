import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { decryptCredentials, type EncryptedPayload } from '@/lib/crypto'

/** Staff-only, read-only: which Meta apps are subscribed to this hotel's WhatsApp account, and where each sends its webhooks. */
export async function GET(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: staff } = await supabase.from('staff_users').select('tenant_id').eq('auth_uid', user.id).single()
  if (!staff) return NextResponse.json({ error: 'No tenant record found' }, { status: 404 })
  const { data: wa } = await createServiceClient()
    .from('tenant_integrations')
    .select('credentials, config')
    .eq('tenant_id', staff.tenant_id)
    .eq('integration_type', 'whatsapp')
    .maybeSingle()
  const wabaId = (wa?.config as { waba_id?: string } | null)?.waba_id
  if (!wa?.credentials || !wabaId) return NextResponse.json({ error: 'WhatsApp or WABA id not set up on this hotel' }, { status: 400 })
  const token = decryptCredentials<{ access_token: string }>(wa.credentials as EncryptedPayload).access_token
  const get = async (path: string) => {
    const r = await fetch(`https://graph.facebook.com/v21.0/${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) })
    return { status: r.status, body: await r.json().catch(() => null) }
  }
  // ?subscribe=1 subscribes the app behind this hotel's saved WhatsApp token to the WhatsApp account, so the
  // webhook fields chosen on that app (e.g. smb_message_echoes) are sent to it. Existing subscriptions are untouched.
  let subscribed: unknown
  if (new URL(request.url).searchParams.get('subscribe') === '1') {
    const r = await fetch(`https://graph.facebook.com/v21.0/${wabaId}/subscribed_apps`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) })
    subscribed = { status: r.status, body: await r.json().catch(() => null) }
  }
  const tokenInfo = await get(`debug_token?input_token=${encodeURIComponent(token)}`)
  const ti = (tokenInfo.body as { data?: { app_id?: string; application?: string; type?: string } } | null)?.data
  return NextResponse.json({
    tokenBelongsToApp: ti ? { id: ti.app_id, name: ti.application, type: ti.type } : tokenInfo,
    ...(subscribed ? { subscribeResult: subscribed } : {}),
    phoneNumberId: (wa.config as { phone_number_id?: string }).phone_number_id,
    wabaId,
    subscribedApps: await get(`${wabaId}/subscribed_apps`),
  })
}
