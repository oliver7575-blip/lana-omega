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
 * Lana marks the room(s) clean in the Cleaning panel, where the team can then choose to tell the guest. Questions ("¿está lista la 3?") are left alone.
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
  const { data: cleaners } = await db.from('cleaning_staff').select('id, name, phone').eq('tenant_id', tenantId).eq('active', true)
  const me = (cleaners ?? []).find((c) => samePhone(c.phone as string, fromPhone))
  if (!isCleaning && !me) return { handled: false }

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

  // Only a bare "room + ready" message counts ("la 3 está lista", "hab 2 y 5 limpias"). Any other word in it
  // ("ya en 10 minutos paso, estoy esperando ropa limpia") means it is a normal message, not a command.
  const FILLER = /^(la|las|el|los|esta|est[aá]|est[aá]n|ya|the|is|are|now|y|and|hab|habs|habitaci[oó]n|habitaciones|habitacion|room|rooms|casa|casas|numero|n[uú]mero|no|n)$/i
  const knownKeys = new Set(rooms.map((r) => roomKey(r.name)).filter(Boolean))
  const leftover = text
    .replace(READY_WORDS, ' ')
    .split(/[\s,;/&+.#:!¡]+/)
    .filter((w) => w && !FILLER.test(w) && !knownKeys.has(roomKey(w)))
  if (leftover.length > 0 && !(whole && knownKeys.has(whole))) return { handled: false }

  const lines: string[] = []
  for (const room of hits) {
    const res = await updateRoom({ db, tenantId, cb, tz, roomId: room.id, action: 'clean', by: me ? (me.name as string) : 'WhatsApp (limpieza)', staff: me ? { id: me.id as string, name: me.name as string } : null, recordUnit: false })
    if (!res.ok) {
      lines.push(`⚠️ ${room.name}: no pude marcarla (${res.error ?? 'error'}).`)
      continue
    }
    lines.push(`✅ ${room.name} marcada como limpia y lista.`)
  }
  await sendWhatsAppMessage(wa.phoneNumberId, wa.credentials, fromPhone, lines.join('\n'))
  return { handled: true }
}
