/**
 * Cleaning → maintenance help requests ("fuga de agua", "focos nuevos"…).
 *
 * A cleaner taps the 🔧 button on a room. A maintenance task is created with nobody assigned and EVERY available
 * maintenance person (active, not on a day off, not in quiet hours unless it is urgent) gets a WhatsApp message asking for
 * help with it. The first to accept (WhatsApp button or the app) owns the task, which then lives on their list like any
 * other maintenance task; the others are told it was already taken. If nobody accepts, the maintenance contact is alerted.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { formatDue, inQuietHours, loadEngineContext, loadStaff, logEvent, newTaskCode, offToday, templateReady } from './maintenance-engine'
import { sendMaintenanceTemplate } from './maintenance-template'
import { sendWhatsAppButtons } from './whatsapp-send'

export const COMMON_ISSUES = ['Fuga de agua', 'Focos nuevos', 'Limpiar ventilador', 'Mantenimiento al AC', 'Garrafón de agua'] as const
const URGENT = /fuga|inund|tapad|atasc|sin agua|corto|chispa/i

export interface HelpResult {
  ok: boolean
  code?: string
  notified?: number
  duplicate?: boolean
  error?: string
}

export async function createCleanerHelpRequest(a: {
  db: SupabaseClient
  /** The hotel the room belongs to. */
  hotelTenantId: string
  roomName: string
  issue: string
  /** The cleaner asking. */
  requestedBy: string
}): Promise<HelpResult> {
  try {
    const issue = a.issue.replace(/\s+/g, ' ').trim().slice(0, 160)
    const room = a.roomName.trim().slice(0, 40)
    if (!issue || !room) return { ok: false, error: 'Falta la habitación o el problema.' }
    // Maintenance is one shared team: tasks, staff and replies live under the home hotel.
    const { data: own } = await a.db.from('tenants').select('name, maintenance_home_tenant_id').eq('id', a.hotelTenantId).maybeSingle()
    const homeId = (own?.maintenance_home_tenant_id as string | null) || a.hotelTenantId
    const hotel = homeId !== a.hotelTenantId ? String(own?.name ?? '') : ''
    const ctx = await loadEngineContext(homeId, a.db as never)
    const staff = (await loadStaff(ctx)).filter((s) => s.active)
    if (!staff.length) return { ok: false, error: 'No hay personal de mantenimiento registrado.' }

    // The same ask twice in a row (a double tap, or two cleaners) is one task.
    const since = new Date(Date.now() - 3 * 3600_000).toISOString()
    const title = `Ayuda de limpieza${hotel ? ` (${hotel})` : ''} · Hab. ${room}: ${issue}`
    const { data: dupe } = await a.db
      .from('maintenance_tasks')
      .select('task_code')
      .eq('tenant_id', homeId)
      .eq('title', title)
      .in('status', ['scheduled', 'waiting', 'in_progress'])
      .gte('created_at', since)
      .limit(1)
      .maybeSingle()
    if (dupe) return { ok: true, code: dupe.task_code as string, duplicate: true }

    const urgent = URGENT.test(issue)
    const available = staff.filter((s) => !offToday(s, ctx.tz) && (urgent || !inQuietHours(s, ctx.tz)))
    let task: { id: string; task_code: string } | null = null
    for (let attempt = 0; attempt < 5 && !task; attempt++) {
      const { data, error } = await a.db
        .from('maintenance_tasks')
        .insert({
          tenant_id: homeId,
          source_tenant_id: a.hotelTenantId,
          task_code: newTaskCode(),
          status: 'scheduled',
          title,
          description: `${a.requestedBy} (limpieza) pide ayuda en la habitación ${room}: ${issue}.`,
          location: hotel ? `${hotel} · ${room}` : room,
          priority: urgent ? 'urgent' : 'routine',
          due_at: new Date().toISOString(),
          recurrence_rule: 'none',
          assigned_to: null,
          created_by: `ayuda-limpieza:${a.requestedBy}`.slice(0, 80),
          // Nobody accepted within 10 minutes (or nobody is available): tell the maintenance contact.
          contact_alert_due_at: new Date(Date.now() + (available.length ? 10 : 0) * 60000).toISOString(),
        })
        .select('id, task_code')
        .single()
      if (error?.code === '23505') continue
      if (error || !data) return { ok: false, error: 'No se pudo crear la solicitud.' }
      task = data as { id: string; task_code: string }
    }
    if (!task) return { ok: false, error: 'No se pudo crear la solicitud.' }
    await logEvent(ctx, task.id, 'created', `${a.requestedBy} (limpieza) pidió ayuda de mantenimiento: ${issue}`)

    let notified = 0
    if (ctx.whatsapp) {
      const useTemplate = await templateReady(ctx)
      for (const s of available) {
        const first = s.name.split(' ')[0]
        const send = useTemplate
          ? await sendMaintenanceTemplate(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, s.phone,
              { firstName: first, task: `#${task.task_code} ${title}`, location: hotel ? `${hotel} · ${room}` : `Hab. ${room}`, due: 'Ahora · pide ayuda limpieza' }, task.id, ctx.choice)
          : await sendWhatsAppButtons(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, s.phone,
              [`🔧 Hola ${first}, limpieza pide ayuda:`, '', `*#${task.task_code}* · Hab. ${room}`, `🛠 ${issue}`, `🕒 ${formatDue(new Date().toISOString(), ctx.tz)}`, '', 'La primera persona que toque *Acepto* se queda con la tarea.'].join('\n'),
              [{ id: `mt:${task.id}:accept`, title: 'Acepto' }])
        await a.db.from('maintenance_messages').insert({ tenant_id: homeId, task_id: task.id, staff_id: s.id, direction: 'outbound', content: title, delivery_status: send.success ? 'accepted' : 'failed' })
        if (send.success) notified++
      }
      await logEvent(ctx, task.id, 'help_broadcast', `Aviso enviado a ${notified} de ${available.length} personas disponibles`)
    }
    return { ok: true, code: task.task_code, notified }
  } catch (e) {
    console.error('[maintenance-help] failed', e)
    return { ok: false, error: 'No se pudo enviar la solicitud.' }
  }
}
