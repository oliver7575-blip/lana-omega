import { createServiceClient } from './supabase/service'
import { parseEscalationContacts } from './escalation-contacts'
import { samePhone } from './phone'
import { cloudbedsForTenant } from './cloudbeds-tenant'
import { roomsToday } from './cloudbeds-ops'
import { localDate } from './tz'
import { roomKey, updateRoom } from './cleaning'
import { sendWhatsAppMessage } from './whatsapp-send'
import type { EncryptedPayload } from './crypto'

const READY_WORDS = /\b(list[ao]s?|limpi[ao]s?|ready|clean)\b/i

/**
 * The cleaning contact can mark rooms ready straight from WhatsApp: "la 3 está lista", "hab 2 y 5 limpias", "room 4 ready".
 * Lana marks the room(s) clean in the Cleaning panel and tells today's arriving guest. Questions ("¿está lista la 3?") are left alone.
 */
export async function processCleaningReadyMessage(
  tenantId: string,
  fromPhone: string,
  text: string,
  wa: { phoneNumberId: string; credentials: EncryptedPayload }
): Promise<{ handled: boolean }> {
  if (!READY_WORDS.test(text) || text.includes('?') || text.length > 200) return { handled: false }
  const db = createServiceClient()
  const { data: tenant } = await db.from('tenants').select('escalation_contacts, timezone').eq('id', tenantId).single()
  const isCleaning = parseEscalationContacts(tenant?.escalation_contacts).some(
    (c) => (c.key.includes('clean') || c.key.includes('limpieza') || c.key.includes('housekeeping')) && samePhone(c.phone, fromPhone)
  )
  const { data: cleaners } = await db.from('cleaning_staff').select('phone').eq('tenant_id', tenantId).eq('active', true)
  if (!isCleaning && !(cleaners ?? []).some((c) => samePhone(c.phone as string, fromPhone))) return { handled: false }

  const cb = await cloudbedsForTenant(db, tenantId)
  if (!cb) return { handled: false }
  const tz = (tenant?.timezone as string) || 'America/Mexico_City'
  const rooms = await roomsToday(cb, localDate(new Date(), tz))

  const tokens = new Set(
    text
      .replace(READY_WORDS, ' ')
      .split(/[\s,;/&+]+|\by\b|\band\b/i)
      .map((t) => roomKey(t))
      .filter(Boolean)
  )
  const whole = roomKey(text.replace(READY_WORDS, ' ').replace(/\b(la|el|esta|est[aá]|ya|the|is|now)\b/gi, ' '))
  const hits = rooms.filter((r) => {
    const k = roomKey(r.name)
    return k && (tokens.has(k) || whole === k)
  })
  if (hits.length === 0) return { handled: false }

  const lines: string[] = []
  for (const room of hits) {
    const res = await updateRoom({ db, tenantId, cb, tz, roomId: room.id, action: 'clean', by: 'WhatsApp (limpieza)' })
    if (!res.ok) {
      lines.push(`⚠️ ${room.name}: no pude marcarla (${res.error ?? 'error'}).`)
      continue
    }
    const n = res.guestNotice
    const first = (n?.guestName ?? '').split(/\s+/)[0]
    lines.push(
      n?.sent
        ? `✅ ${room.name} lista. Ya le avisé a ${first || 'el huésped'} que su habitación está lista.`
        : n
          ? n.skipped === 'Guest was already told today'
            ? `✅ ${room.name} lista. ${first || 'El huésped'} ya había sido avisado.`
            : `✅ ${room.name} lista. No pude avisar a ${first || 'el huésped'}; el equipo lo verá en el panel de Limpieza.`
          : `✅ ${room.name} marcada como limpia.`
    )
  }
  await sendWhatsAppMessage(wa.phoneNumberId, wa.credentials, fromPhone, lines.join('\n'))
  return { handled: true }
}
