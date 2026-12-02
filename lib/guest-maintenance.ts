/**
 * Guest maintenance requests → maintenance tasks.
 *
 * When Lana escalates a "maintenance" problem for a conversation, a task is created in the Maintenance
 * engine (so it goes to the available staff member with the lightest workload, respecting days off, quiet
 * hours and pacing). When that staff member accepts the task, the guest is told someone is on it.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  loadEngineContext,
  loadStaff,
  logEvent,
  newTaskCode,
  pickStaff,
  scheduleReminder,
  runTenantTick,
  type EngineContext,
  type TaskRow,
} from './maintenance-engine'
import { sendWhatsAppMessage } from './whatsapp-send'

const ES_WORDS = /\b(hola|gracias|por favor|habitaci[oó]n|cuarto|no (funciona|hay|sirve|puedo)|necesito|tengo|est[aá]|agua|luz|aire|ayuda|buenas|buenos|puede|pueden|favor|ba[nñ]o)\b/i

/** Spanish when the guest's recent messages read as Spanish, otherwise English. */
export function guessGuestLang(texts: string[]): 'es' | 'en' {
  const joined = texts.join(' ')
  return ES_WORDS.test(joined) || /[¿¡ñ]/.test(joined) ? 'es' : 'en'
}

export interface GuestTaskResult {
  created: boolean
  code?: string
  taskId?: string
  assignedName?: string | null
}

export async function createGuestMaintenanceTask(a: {
  db: SupabaseClient
  tenantId: string
  conversationId: string
  guestId: string | null
  escalationId: string | null
  summary: string
  room?: string | null
  urgency?: string
}): Promise<GuestTaskResult> {
  try {
    const ctx = await loadEngineContext(a.tenantId, a.db as never)
    const staff = (await loadStaff(ctx)).filter((s) => s.active)
    if (staff.length === 0) return { created: false }

    // The same guest repeating a request must not create a second task.
    const since = new Date(Date.now() - 3 * 3600_000).toISOString()
    const { data: dupe } = await a.db
      .from('maintenance_tasks')
      .select('id, task_code, assigned_to')
      .eq('conversation_id', a.conversationId)
      .in('status', ['scheduled', 'waiting', 'in_progress'])
      .gte('created_at', since)
      .limit(1)
      .maybeSingle()
    if (dupe) return { created: true, code: dupe.task_code as string, taskId: dupe.id as string, assignedName: staff.find((s) => s.id === dupe.assigned_to)?.name ?? null }

    const { data: msgs } = await a.db
      .from('messages')
      .select('content, sender_type')
      .eq('conversation_id', a.conversationId)
      .eq('sender_type', 'guest')
      .order('created_at', { ascending: false })
      .limit(4)
    const lang = guessGuestLang((msgs ?? []).map((m) => String(m.content ?? '')))

    const picked = await pickStaff(ctx)
    const room = a.room?.trim() || null
    const title = `Guest request${room ? ` · ${room}` : ''}: ${a.summary.replace(/\s+/g, ' ').slice(0, 110)}`
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data, error } = await a.db
        .from('maintenance_tasks')
        .insert({
          tenant_id: a.tenantId,
          task_code: newTaskCode(),
          status: 'scheduled',
          title,
          description: `${a.summary}\n\nReported by the guest through Lana.`,
          location: room,
          priority: a.urgency === 'urgent' ? 'urgent' : 'routine',
          due_at: new Date().toISOString(),
          recurrence_rule: 'none',
          assigned_to: picked?.id ?? null,
          conversation_id: a.conversationId,
          guest_id: a.guestId,
          escalation_id: a.escalationId,
          guest_lang: lang,
        })
        .select('id, task_code')
        .single()
      if (error?.code === '23505') continue
      if (error || !data) return { created: false }
      await scheduleReminder(ctx, data.id as string, new Date())
      await logEvent(ctx, data.id as string, 'created', 'Created from a guest request handled by Lana')
      // Send the first reminder now instead of waiting for the next scheduled run.
      void runTenantTick(a.tenantId).catch(() => {})
      return { created: true, code: data.task_code as string, taskId: data.id as string, assignedName: picked?.name ?? null }
    }
    return { created: false }
  } catch {
    return { created: false }
  }
}

/** A staff member accepted the task: tell the guest, and clear the linked escalation. Never throws. */
export async function onGuestTaskAccepted(ctx: EngineContext, task: TaskRow & { conversation_id?: string | null; escalation_id?: string | null; guest_lang?: string | null; guest_notified_at?: string | null }) {
  try {
    if (task.escalation_id) {
      await ctx.db
        .from('escalations')
        .update({ handled_at: new Date().toISOString(), handled_by: 'auto: maintenance task accepted', status: 'read' })
        .eq('id', task.escalation_id)
        .is('handled_at', null)
    }
    if (!task.conversation_id || task.guest_notified_at || !ctx.whatsapp) return
    const { data: conv } = await ctx.db.from('conversations').select('channel, guest_id').eq('id', task.conversation_id).maybeSingle()
    if (!conv || conv.channel !== 'whatsapp' || !conv.guest_id) return
    const { data: guest } = await ctx.db.from('guests').select('phone').eq('id', conv.guest_id).maybeSingle()
    const phone = String(guest?.phone ?? '')
    if (!/^\d{8,}$/.test(phone)) return
    const text =
      task.guest_lang === 'es'
        ? 'Una persona de nuestro equipo ya va en camino o está revisándolo. ¡Gracias por tu paciencia! 🙏'
        : 'One of our staff members is now on their way or looking into it. Thank you for your patience! 🙏'
    const sent = await sendWhatsAppMessage(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, phone, text)
    if (!sent.success) {
      await logEvent(ctx, task.id, 'guest_update_failed', `Could not tell the guest: ${sent.error ?? 'send failed'}`)
      return
    }
    await ctx.db.from('messages').insert({ tenant_id: ctx.tenantId, conversation_id: task.conversation_id, sender_type: 'lana', content: text })
    await ctx.db.from('maintenance_tasks').update({ guest_notified_at: new Date().toISOString() }).eq('id', task.id)
    await logEvent(ctx, task.id, 'guest_informed', 'The guest was told someone is on their way / looking into it')
  } catch {
    // The guest update is a courtesy; the task itself must carry on.
  }
}
