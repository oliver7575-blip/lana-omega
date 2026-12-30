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
import { addLocalDays, fromZoned, zonedParts } from './tz'
import { assistantName } from '@/lib/assistant-name'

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
  /** When the first reminder should go out (default: now). */
  dueAt?: Date | null
  /** Alert the maintenance contact if nobody has accepted the task after this many minutes. */
  alertAfterMinutes?: number | null
}): Promise<GuestTaskResult> {
  try {
    // Hotels sharing a maintenance team keep their tasks (and staff, reminders, replies) under the home hotel.
    const { data: own } = await a.db.from('tenants').select('name, maintenance_home_tenant_id').eq('id', a.tenantId).maybeSingle()
    const homeId = (own?.maintenance_home_tenant_id as string | null) || a.tenantId
    const hotel = homeId !== a.tenantId ? String(own?.name ?? '') : ''
    const ctx = await loadEngineContext(homeId, a.db as never)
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
    const title = `Solicitud de huésped${hotel ? ` (${hotel})` : ''}${room ? ` · Hab. ${room}` : ''}: ${a.summary.replace(/\s+/g, ' ').slice(0, 110)}`
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data, error } = await a.db
        .from('maintenance_tasks')
        .insert({
          tenant_id: homeId,
          source_tenant_id: a.tenantId,
          task_code: newTaskCode(),
          status: 'scheduled',
          title,
          description: `${a.summary}\n\nReportado por el huésped a través de ${await assistantName(a.db, a.tenantId)}.`,
          location: hotel && room ? `${hotel} · ${room}` : room,
          priority: a.urgency === 'urgent' ? 'urgent' : 'routine',
          due_at: (a.dueAt ?? new Date()).toISOString(),
          recurrence_rule: 'none',
          assigned_to: picked?.id ?? null,
          conversation_id: a.conversationId,
          guest_id: a.guestId,
          escalation_id: a.escalationId,
          guest_lang: lang,
          contact_alert_due_at: (a.alertAfterMinutes ?? (a.dueAt || picked ? 0 : 10)) ? new Date(Date.now() + (a.alertAfterMinutes ?? 10) * 60000).toISOString() : null,
        })
        .select('id, task_code')
        .single()
      if (error?.code === '23505') continue
      if (error || !data) return { created: false }
      await scheduleReminder(ctx, data.id as string, a.dueAt ?? new Date())
      await logEvent(ctx, data.id as string, 'created', 'Creada a partir de una solicitud de un huésped atendida por Lana')
      // Send the first reminder now instead of waiting for the next scheduled run (unless it is meant for later).
      if (!a.dueAt) void runTenantTick(homeId).catch(() => {})
      return { created: true, code: data.task_code as string, taskId: data.id as string, assignedName: picked?.name ?? null }
    }
    return { created: false }
  } catch {
    return { created: false }
  }
}


/** Emails the guest (same thread) through Lana's email follow-up, for requests that arrived by email. */
async function emailGuestUpdate(ctx: EngineContext, task: TaskRow, tellGuest: string): Promise<boolean> {
  if (!task.escalation_id) return false
  const { data: esc } = await ctx.db.from('escalations').select('email_reply').eq('id', task.escalation_id).maybeSingle()
  const er = esc?.email_reply as { to?: string } | null
  if (!er?.to) return false
  const { sendEmailFollowUp } = await import('./email-reply')
  return sendEmailFollowUp(ctx.db as never, ctx.tenantId, er as never, tellGuest)
}

/** The hotel the guest belongs to (their WhatsApp number, their conversation) — the home hotel unless the task came from a sister hotel. */
async function guestHotelCtx(home: EngineContext, task: { source_tenant_id?: string | null }): Promise<EngineContext> {
  const src = task.source_tenant_id
  if (!src || src === home.tenantId) return home
  return loadEngineContext(src, home.db)
}

/** The next time the wall clock in `tz` reads `hhmm` (today if still ahead, otherwise tomorrow). */
export function nextHoursStart(hhmm: string, tz: string): Date {
  const [h, m] = hhmm.split(':').map(Number)
  const now = new Date()
  const p = zonedParts(now, tz)
  const today = fromZoned(p.year, p.month, p.day, h || 0, m || 0, tz)
  return today.getTime() > now.getTime() ? today : addLocalDays(today, 1, tz)
}

/** The staff member finished the task (replied TERMINADO): tell the guest. Never throws. */
export async function onGuestTaskCompleted(homeCtx: EngineContext, task: TaskRow) {
  try {
    const ctx = await guestHotelCtx(homeCtx, task)
    if (!task.conversation_id) return
    const { data: conv } = await ctx.db.from('conversations').select('channel, guest_id').eq('id', task.conversation_id).maybeSingle()
    if (conv?.channel === 'email') {
      if (await emailGuestUpdate(ctx, task, 'Your request has been taken care of by our team. If anything is still not right, the guest can write back and we will look at it again.')) await logEvent(homeCtx, task.id, 'guest_informed_done', 'Se avisó al huésped por correo que su solicitud fue atendida')
      return
    }
    if (!ctx.whatsapp) return
    if (!conv || conv.channel !== 'whatsapp' || !conv.guest_id) return
    const { data: guest } = await ctx.db.from('guests').select('phone').eq('id', conv.guest_id).maybeSingle()
    const phone = String(guest?.phone ?? '')
    if (!/^\d{8,}$/.test(phone)) return
    const text =
      task.guest_lang === 'es'
        ? 'Nuestro equipo indica que tu solicitud ya fue atendida. Si algo sigue sin funcionar, escríbenos y lo revisamos de nuevo. 🙏'
        : 'Our team has let us know your request has been taken care of. If anything is still not right, just write to us and we will look at it again. 🙏'
    const sent = await sendWhatsAppMessage(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, phone, text)
    if (!sent.success) {
      await logEvent(homeCtx, task.id, 'guest_update_failed', `No se pudo avisar al huésped: ${sent.error ?? 'send failed'}`)
      return
    }
    await ctx.db.from('messages').insert({ tenant_id: ctx.tenantId, conversation_id: task.conversation_id, sender_type: 'lana', content: text })
    await logEvent(homeCtx, task.id, 'guest_informed_done', 'Se avisó al huésped que su solicitud fue atendida')
  } catch {
    // Courtesy message only.
  }
}

/** A staff member accepted the task: tell the guest, and clear the linked escalation. Never throws. */
export async function onGuestTaskAccepted(homeCtx: EngineContext, task: TaskRow & { conversation_id?: string | null; escalation_id?: string | null; guest_lang?: string | null; guest_notified_at?: string | null }) {
  try {
    const ctx = await guestHotelCtx(homeCtx, task)
    if (task.escalation_id) {
      await ctx.db
        .from('escalations')
        .update({ handled_at: new Date().toISOString(), handled_by: 'auto: maintenance task accepted', status: 'read' })
        .eq('id', task.escalation_id)
        .is('handled_at', null)
    }
    if (!task.conversation_id || task.guest_notified_at) return
    const { data: conv } = await ctx.db.from('conversations').select('channel, guest_id').eq('id', task.conversation_id).maybeSingle()
    if (conv?.channel === 'email') {
      if (await emailGuestUpdate(ctx, task, 'One of our staff members is now on their way or looking into the request.')) {
        await ctx.db.from('maintenance_tasks').update({ guest_notified_at: new Date().toISOString() }).eq('id', task.id)
        await logEvent(homeCtx, task.id, 'guest_informed', 'Se avisó al huésped por correo que alguien lo está atendiendo')
      }
      return
    }
    if (!ctx.whatsapp) return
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
      await logEvent(homeCtx, task.id, 'guest_update_failed', `Could not tell the guest: ${sent.error ?? 'send failed'}`)
      return
    }
    await ctx.db.from('messages').insert({ tenant_id: ctx.tenantId, conversation_id: task.conversation_id, sender_type: 'lana', content: text })
    await ctx.db.from('maintenance_tasks').update({ guest_notified_at: new Date().toISOString() }).eq('id', task.id)
    await logEvent(homeCtx, task.id, 'guest_informed', 'Se avisó al huésped que alguien va en camino o lo está revisando')
  } catch {
    // The guest update is a courtesy; the task itself must carry on.
  }
}

/** Escalón: maintenance can't do it now → the guest is told it will be taken care of first thing in the morning. Never throws. */
export async function onGuestTaskDeclined(homeCtx: EngineContext, task: TaskRow) {
  try {
    const ctx = await guestHotelCtx(homeCtx, task)
    const t = task as TaskRow & { conversation_id?: string | null; guest_lang?: string | null }
    if (!t.conversation_id) return
    const { data: conv } = await ctx.db.from('conversations').select('channel, guest_id, status').eq('id', t.conversation_id).maybeSingle()
    const es = t.guest_lang === 'es'
    const text = es
      ? 'Lo sentimos, en este momento nuestro equipo no puede atender tu solicitud. Nos encargaremos a primera hora de la mañana. ¡Gracias por tu paciencia! 🙏'
      : "We're sorry, our team can't see to your request right now. We'll take care of it first thing in the morning. Thank you for your patience! 🙏"
    if (conv?.channel === 'email') {
      if (await emailGuestUpdate(ctx, task, "The team can't see to the request right now; it will be taken care of first thing in the morning.")) await logEvent(homeCtx, task.id, 'guest_informed_morning', 'Se avisó al huésped por correo: a primera hora de la mañana')
      return
    }
    if (!ctx.whatsapp || !conv || conv.channel !== 'whatsapp' || !conv.guest_id) return
    const { data: guest } = await ctx.db.from('guests').select('phone').eq('id', conv.guest_id).maybeSingle()
    const phone = String(guest?.phone ?? '')
    if (!/^\d{8,}$/.test(phone)) return
    const sent = await sendWhatsAppMessage(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, phone, text)
    if (!sent.success) return
    await ctx.db.from('messages').insert({ tenant_id: ctx.tenantId, conversation_id: t.conversation_id, sender_type: 'lana', content: text })
    await logEvent(homeCtx, task.id, 'guest_informed_morning', 'Se avisó al huésped: a primera hora de la mañana')
  } catch {
    // Courtesy message only.
  }
}
