import { pushByPhoneNumberId } from './push'
import { sendWhatsAppMessage } from './whatsapp-send'
import type { EncryptedPayload } from './crypto'
import { getMapping, sendMappedTemplate } from './message-templates'
import type { SupabaseClient } from '@supabase/supabase-js'
import { parseEscalationContacts, type EscalationContact } from './escalation-contacts'
import { samePhone } from './phone'
import { createServiceClient } from './supabase/service'
import { hhmmToMinutes, zonedParts } from './tz'
import { createGuestMaintenanceTask, nextHoursStart } from './guest-maintenance'
import { createCleaningRequest, isCleaningKey } from './cleaning-requests'

export interface EscalationInput {
  category: string
  roomNumber?: string
  summary: string
  urgency?: string
  infoOnly?: boolean
}

export interface EscalationResult {
  success: boolean
  error?: string
}

/**
 * Alerts a staff member. Uses the hotel's approved "staff escalation"
 * WhatsApp template when one is chosen (works any time), otherwise plain
 * text (only delivered if that staff member messaged the number in the
 * last 24 hours).
 */
export async function notifyStaff(
  phoneNumberId: string,
  whatsappCredentials: EncryptedPayload,
  staffNumber: string,
  guestIdentifier: string,
  input: EscalationInput,
  messageTemplates?: unknown,
  guestName?: string | null
): Promise<EscalationResult> {
  const res = await notifyOne(phoneNumberId, whatsappCredentials, staffNumber, guestIdentifier, input, messageTemplates, guestName)
  // Contacts can have more numbers ("also notify"): they get the same alert. Best effort; the main number's result is what counts.
  try {
    const db = createServiceClient()
    const { data: integ } = await db.from('tenant_integrations').select('tenant_id').eq('integration_type', 'whatsapp').eq('config->>phone_number_id', phoneNumberId).maybeSingle()
    if (integ?.tenant_id) {
      const { data: t } = await db.from('tenants').select('escalation_contacts').eq('id', integ.tenant_id as string).single()
      const extras = new Set<string>()
      for (const c of parseEscalationContacts(t?.escalation_contacts)) if (samePhone(c.phone, staffNumber)) for (const x of c.also ?? []) if (!samePhone(x, staffNumber)) extras.add(x)
      for (const x of extras) await notifyOne(phoneNumberId, whatsappCredentials, x, guestIdentifier, input, messageTemplates, guestName, true)
    }
  } catch (e) { console.error('[escalation] extra recipients failed', e) }
  return res
}

async function notifyOne(
  phoneNumberId: string,
  whatsappCredentials: EncryptedPayload,
  staffNumber: string,
  guestIdentifier: string,
  input: EscalationInput,
  messageTemplates?: unknown,
  guestName?: string | null,
  extra = false
): Promise<EscalationResult> {
  // Every staff alert also reaches the team's phones as a push notification (best effort, never blocks the WhatsApp alert).
  if (!extra) void pushByPhoneNumberId(phoneNumberId, {
    title: `${input.category.toUpperCase()}${input.urgency === 'urgent' ? ' — URGENTE' : ''}${input.roomNumber ? ` · Hab. ${input.roomNumber}` : ''}`,
    body: input.summary.slice(0, 180),
    url: '/escalations',
  })
  const mapping = getMapping(messageTemplates, 'staff_escalation')
  if (mapping) {
    const res = await sendMappedTemplate(phoneNumberId, whatsappCredentials, staffNumber, mapping, {
      category: input.category,
      room: input.roomNumber || '—',
      issue: input.summary.replace(/\s*\n\s*/g, ' | '),
      urgency: input.urgency || 'normal',
      guest_name: guestName || '—',
      guest_phone: guestIdentifier,
    })
    if (res.success) return res
    console.error('[escalation] template send failed, falling back to text', res.error)
  }

  const messageText = [
    `🔔 ${input.category.toUpperCase()}${input.urgency === 'urgent' ? ' — URGENTE' : ''}`,
    input.roomNumber ? `Habitación: ${input.roomNumber}` : null,
    `Huésped: ${guestName ? `${guestName} (${guestIdentifier})` : guestIdentifier}`,
    `Asunto: ${input.summary}`,
    '*Favor de atender al huésped*',
  ]
    .filter(Boolean)
    .join('\n')

  return sendWhatsAppMessage(phoneNumberId, whatsappCredentials, staffNumber, messageText)
}

/** True when `now` falls inside the contact's working hours in the hotel's timezone (no hours = always). */
export function isWithinHours(hours: EscalationContact['hours'], tz: string, now = new Date()): boolean {
  if (!hours) return true
  const start = hhmmToMinutes(hours.start)
  const end = hhmmToMinutes(hours.end)
  if (start == null || end == null) return true
  const p = zonedParts(now, tz)
  const m = p.hour * 60 + p.minute
  return m >= start && m < end
}

export interface DispatchArgs {
  db: SupabaseClient
  tenantId: string
  contact: EscalationContact
  phoneNumberId: string
  credentials: EncryptedPayload
  guestIdentifier: string
  input: EscalationInput
  messageTemplates?: unknown
  guestName?: string | null
  conversationId: string | null
  guestId: string | null
  /** Set when the guest wrote by email: where Lana sends the team's answer back to them. */
  emailReply?: { to: string; messageId: string; references: string | null; subject: string; snippet: string } | null
}

/**
 * Sends the staff alert now, or, when the contact has working hours and it is outside them,
 * saves it as "held" so the morning digest sends it. Always records the escalation row.
 */
export async function dispatchEscalation(a: DispatchArgs): Promise<EscalationResult & { held?: boolean; note?: string; taskCreated?: boolean; afterHours?: boolean }> {
  let held = false
  if (a.contact.hours) {
    const { data } = await a.db.from('tenants').select('timezone').eq('id', a.tenantId).single()
    const tz = (data?.timezone as string) || 'America/Mexico_City'
    held = !isWithinHours(a.contact.hours, tz)
  }
  // A guest's cleaning request goes through the cleaning team (room's own cleaner first, then anyone free, then
  // maintenance, then first thing in the morning) when the hotel has cleaning staff set up in the Cleaning panel.
  if (isCleaningKey(a.contact.key) && a.conversationId) {
    const req = await createCleaningRequest({
      db: a.db,
      tenantId: a.tenantId,
      conversationId: a.conversationId,
      guestId: a.guestId,
      summary: a.input.summary,
      room: a.input.roomNumber,
      urgency: a.input.urgency,
      info: Boolean(a.input.infoOnly),
      category: a.contact.key,
      emailReply: a.emailReply ?? null,
    })
    if (req) return req
  }
  // A guest's maintenance problem becomes a task for whoever on the team is free.
  //  - In working hours: the task goes straight to a free staff member; for urgent ones the contact is alerted
  //    only if nobody has accepted it after 10 minutes (the maintenance engine does that).
  //  - Outside working hours: the contact is told now, staff are alerted first thing in the morning.
  if (a.contact.key === 'maintenance' && a.conversationId) {
    let tz = 'America/Mexico_City'
    if (held) {
      const { data } = await a.db.from('tenants').select('timezone').eq('id', a.tenantId).single()
      tz = (data?.timezone as string) || tz
    }
    const urgent = a.input.urgency === 'urgent'
    const task = await createGuestMaintenanceTask({
      db: a.db,
      tenantId: a.tenantId,
      conversationId: a.conversationId,
      guestId: a.guestId,
      escalationId: null,
      summary: a.input.summary,
      room: a.input.roomNumber,
      urgency: a.input.urgency,
      dueAt: held ? nextHoursStart(a.contact.hours!.start, tz) : null,
      alertAfterMinutes: !held && urgent ? 10 : null,
    })
    if (task.created && task.taskId) {
      if (held) {
        await notifyStaff(a.phoneNumberId, a.credentials, a.contact.phone, a.guestIdentifier, {
          ...a.input,
          summary: `${a.input.summary} (Fuera de horario: la tarea ${task.code} se enviará al equipo a primera hora de la mañana.)`,
        }, a.messageTemplates, a.guestName)
      }
      const { data: esc } = await a.db
        .from('escalations')
        .insert({
          tenant_id: a.tenantId,
          conversation_id: a.conversationId,
          guest_id: a.guestId,
          category: a.input.category,
          urgency: a.input.urgency ?? 'normal',
          summary: `${a.input.summary} (Tarea de mantenimiento ${task.code}${held ? ', se enviará al equipo a primera hora' : task.assignedName ? ` enviada a ${task.assignedName}` : ' creada'})`,
          room: a.input.roomNumber ?? null,
          delivered: true,
          held: false,
          ...(a.emailReply ? { email_reply: a.emailReply } : {}),
        })
        .select('id')
        .single()
      if (esc?.id) await a.db.from('maintenance_tasks').update({ escalation_id: esc.id }).eq('id', task.taskId)
      return {
        success: true,
        taskCreated: true,
        afterHours: held,
        note: held
          ? "It is outside the team's working hours. The maintenance contact has been informed and a task is scheduled so staff are alerted first thing in the morning. Kindly tell the guest the team has been notified, that it is outside working hours, and that someone will take care of it first thing in the morning. They will get another message as soon as someone is on their way or looking into it. Do not promise an exact time."
          : 'A maintenance task has been created and sent to the team member who is free. Tell the guest the team has been notified and will take care of it; they will get another message as soon as someone is on their way or looking into it, so do not promise a time and do not say anyone has arrived.',
      }
    }
  }
  const result: EscalationResult = held
    ? { success: true }
    : await notifyStaff(a.phoneNumberId, a.credentials, a.contact.phone, a.guestIdentifier, a.input, a.messageTemplates, a.guestName)
  await a.db.from('escalations').insert({
    tenant_id: a.tenantId,
    conversation_id: a.conversationId,
    guest_id: a.guestId,
    category: a.input.category,
    urgency: a.input.urgency ?? 'normal',
    summary: a.input.summary,
    room: a.input.roomNumber ?? null,
    delivered: held ? false : result.success,
    held,
    ...(a.emailReply ? { email_reply: a.emailReply } : {}),
  })
  if (!held) return result
  return {
    success: true,
    held: true,
    note: `It is outside the team's working hours (${a.contact.hours!.start} to ${a.contact.hours!.end}), so the team has NOT been alerted yet. The request is saved and goes to the team as soon as they start, first thing in the morning. Kindly acknowledge the guest's request, apologise that the team has finished for the day, and ask them to wait for the service first thing in the morning. Do not promise an exact time, and do not say the team was notified just now.`,
  }
}
