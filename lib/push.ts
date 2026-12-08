import webpush from 'web-push'
import { createServiceClient } from './supabase/service'

let configured = false
function configure(): boolean {
  if (configured) return true
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
  const priv = process.env.VAPID_PRIVATE_KEY
  if (!pub || !priv) return false
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@soiree.mx', pub, priv)
  configured = true
  return true
}

export interface PushPayload {
  title: string
  body: string
  /** Page opened when the notification is tapped. */
  url?: string
  /** Same tag replaces an earlier notification instead of stacking. */
  tag?: string
}

/** Sends a push notification to every registered device of a hotel's staff. Never throws. */
export async function pushToTenant(tenantId: string, payload: PushPayload): Promise<{ sent: number; removed: number }> {
  try {
    if (!configure()) return { sent: 0, removed: 0 }
    const db = createServiceClient()
    const { data: subs } = await db.from('push_subscriptions').select('id, endpoint, p256dh, auth').eq('tenant_id', tenantId)
    if (!subs?.length) return { sent: 0, removed: 0 }
    const { data: t } = await db.from('tenants').select('name').eq('id', tenantId).maybeSingle()
    const icon = /lalo/i.test(String(t?.name ?? '')) ? '/icons/lalo-192.png' : '/icons/soiree-192.png'
    const body = JSON.stringify({ ...payload, icon })
    let sent = 0
    const dead: string[] = []
    await Promise.all(
      subs.map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, { TTL: 60 * 60 * 12, urgency: 'high' })
          sent++
        } catch (e) {
          const code = (e as { statusCode?: number }).statusCode
          if (code === 404 || code === 410) dead.push(s.id as string)
          else console.warn('[push] send failed', code, e instanceof Error ? e.message : e)
        }
      })
    )
    if (dead.length) await db.from('push_subscriptions').delete().in('id', dead)
    if (sent) await db.from('push_subscriptions').update({ last_ok_at: new Date().toISOString() }).eq('tenant_id', tenantId)
    return { sent, removed: dead.length }
  } catch (e) {
    console.warn('[push] failed', e instanceof Error ? e.message : e)
    return { sent: 0, removed: 0 }
  }
}

/** Same, but for code that only knows the hotel's WhatsApp phone number id. */
export async function pushByPhoneNumberId(phoneNumberId: string, payload: PushPayload): Promise<void> {
  try {
    const db = createServiceClient()
    const { data } = await db.from('tenant_integrations').select('tenant_id').eq('integration_type', 'whatsapp').eq('config->>phone_number_id', phoneNumberId).maybeSingle()
    if (data?.tenant_id) await pushToTenant(data.tenant_id as string, payload)
  } catch {
    /* best effort */
  }
}
