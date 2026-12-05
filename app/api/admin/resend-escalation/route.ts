import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { lodgifyForCaller } from '@/lib/lodgify-caller'
import { createServiceClient } from '@/lib/supabase/service'
import { notifyStaff } from '@/lib/escalation'
import { parseEscalationContacts, findEscalationContact } from '@/lib/escalation-contacts'
import type { EncryptedPayload } from '@/lib/crypto'

/**
 * Staff-only: re-sends a saved escalation to its contact, optionally with a corrected summary.
 * GET ?id=<escalation id>&text=<new summary>&send=1
 */
export async function GET(request: Request) {
  const c = await cloudbedsForCaller()
  const tenantId = 'error' in c ? (await lodgifyForCaller())?.tenantId : c.tenantId
  if (!tenantId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const url = new URL(request.url)
  const id = url.searchParams.get('id') ?? ''
  const text = (url.searchParams.get('text') ?? '').trim()
  const db = createServiceClient()
  const { data: esc } = await db.from('escalations').select('id, category, summary, room, urgency, guest_id').eq('id', id).eq('tenant_id', tenantId).maybeSingle()
  if (!esc) return NextResponse.json({ error: 'Escalation not found' }, { status: 404 })
  const summary = text || esc.summary
  if (url.searchParams.get('send') !== '1') return NextResponse.json({ mode: 'preview (add &send=1)', category: esc.category, summary })
  const [{ data: tenant }, { data: wa }] = await Promise.all([
    db.from('tenants').select('message_templates, escalation_contacts').eq('id', tenantId).single(),
    db.from('tenant_integrations').select('credentials, config').eq('tenant_id', tenantId).eq('integration_type', 'whatsapp').maybeSingle(),
  ])
  const contact = findEscalationContact(parseEscalationContacts(tenant?.escalation_contacts), esc.category)
  const phoneNumberId = (wa?.config as { phone_number_id?: string } | null)?.phone_number_id
  if (!contact || !wa?.credentials || !phoneNumberId) return NextResponse.json({ error: 'No contact or WhatsApp connection' }, { status: 400 })
  const res = await notifyStaff(phoneNumberId, wa.credentials as EncryptedPayload, contact.phone, 'correo', { category: esc.category, summary, urgency: (esc.urgency as 'low' | 'normal' | 'urgent') ?? 'normal', ...(esc.room ? { roomNumber: esc.room } : {}) }, tenant?.message_templates, null)
  if (res.success && text) await db.from('escalations').update({ summary: text, delivered: true }).eq('id', id)
  return NextResponse.json({ sent: res.success, to: contact.key, error: res.success ? undefined : res.error })
}
