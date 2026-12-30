import { CONCIERGE_MODEL } from './anthropic'
import type { SupabaseClient } from '@supabase/supabase-js'
import { addPermanentFact, loadActiveNotes, type LiveNote } from './live-notes'
import { askStaff } from './escalation-replies'
import { cleanItems, requestMaterialsFromStaff, type MaterialItem } from './maintenance-materials'
import {
  ACTIVE_STATUSES,
  acknowledgeTask,
  completeTask,
  logEvent,
  requestHelp,
  sendStaffText,
  type EngineContext,
  type StaffRow,
  type TaskRow,
} from './maintenance-engine'
import { assistantName, withAssistantName } from '@/lib/assistant-name'

interface Interpretation {
  intent: 'done' | 'accept' | 'still' | 'help' | 'note' | 'report' | 'fixed' | 'materials' | 'unrelated'
  /** Parts or supplies they ask to be bought (any intent may carry them). */
  materials: MaterialItem[]
  /** report: what is affected, e.g. "Room 1". */
  subject: string | null
  /** report: the fact in one short English sentence, written for guests' assistant. */
  fact: string | null
  daysValid: number
  /** One short question for the sender when something that decides the outcome is unclear. */
  ask: string | null
  /** report: a lasting fact about the property (not a temporary problem). */
  permanent: boolean
  /** fixed: numbers of the reported notes this clears. */
  resolves: number[]
  taskCode: string | null
  /** Who actually did the work, when it was not the sender (e.g. "Eliseo"). */
  doneBy: string | null
  /** The facts from the message, in one short Spanish sentence, for the task log. */
  note: string
  /** Short, warm acknowledgement to send back, in the staff member's language. */
  reply: string
}

const SYSTEM = `You read a WhatsApp message from a hotel maintenance team member who is answering about their open tasks. Staff may answer freely, in any words and any language. Decide what they mean.

Return ONLY a JSON object:
{"intent":"done|accept|still|help|note|report|fixed|materials|unrelated","task_code":string|null,"materials":[{"item":string,"quantity":number,"unit":string|null,"note":string|null}],"done_by":string|null,"note":string,"reply":string,"subject":string|null,"fact":string|null,"days_valid":number,"permanent":boolean,"ask":string|null,"resolves":number[]}

- done: the task is finished. If someone OTHER than the sender did it (for example "Eliseo ya lo terminó", "lo hizo Abimael"), set done_by to that first name. If the sender did it, done_by is null.
- accept: they will do it. still: they are still working on it. help: they cannot do it and need someone else.
- note: they give information about the task but it is not finished (a delay, a missing part, a finding). Not for chit-chat.
- report: they tell Lana something about the state of the hotel that guests or colleagues should know, with no task involved (for example "El cuarto 1 no cuenta con agua caliente", "the pool is closed", "no water in the garden"). Set subject (e.g. "Room 1") and fact (one short, neutral English sentence, no names). days_valid: how many days it is likely to stay true (1 to 14, default 3). permanent: true ONLY when they clearly say it is lasting (built or run that way, always, by design: "el cuarto 1 no tiene agua caliente, así está construido"), never a breakdown that will be repaired. If a reported condition could be either lasting or a fault ("el cuarto 1 no tiene agua caliente"), keep permanent false and set ask: one short question in the sender's language, e.g. whether it is always like that or a fault that will be repaired. For a permanent fact, write fact as a neutral sentence for the knowledge base. Any intent may also carry a lasting fact (for example a done message that says "el calentador del cuarto 3 es solar, no hay agua caliente de noche"): then set permanent true and fill subject and fact too.
- fixed: they say a previously reported problem is solved (for example "ya hay agua caliente en el cuarto 1"). resolves: the numbers from the list of current reports that this clears.
- materials: they ask for parts, tools or supplies to be bought or brought (for example "necesito 2 llaves de paso de 1/2", "se acabó el cloro, hay que comprar 20 litros", "para el cuarto 3 falta un foco LED E27"). Fill materials with one entry per item: item (short, in the sender's language, with size/model if given), quantity (default 1), unit (piezas, litros, metros, kg, cajas… or null), note (what it is for, or null). If the message is mainly about a task but also asks for materials (e.g. "no puedo terminar, falta una válvula"), keep that intent and still fill materials. Otherwise materials is [].
- unrelated: nothing to do with their tasks or the state of the hotel (guest-style chat, questions about booking...).
- task_code: the 6-character code if they mention one, else pick the task from the list that the message is clearly about, else null.
- note: one short sentence in Spanish with the facts, written for the task log, e.g. "Eliseo terminó la tarea (lo reportó Abimael)". Never invent facts.
- reply: one or two short friendly sentences in the sender's language, confirming exactly what you recorded. For materials, say the request went to the manager for approval and that they will hear back; never say it is approved or bought. If someone else finished it, say that you noted it was Eliseo. Do not promise anything else.`

async function interpret(staff: StaffRow, text: string, tasks: TaskRow[], notes: LiveNote[], ai = 'Lana'): Promise<Interpretation | null> {
  const list = tasks.map((t) => `#${t.task_code} ${t.title}${t.location ? ` (${t.location})` : ''} [${t.status}]`).join('\n') || '(none)'
  try {
    const noteList = notes.map((n, i) => `${i + 1}. ${n.subject ? `${n.subject}: ` : ''}${n.note}`).join('\n') || '(none)'
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: CONCIERGE_MODEL,
        max_tokens: 700,
        system: withAssistantName(SYSTEM, ai),
        messages: [{ role: 'user', content: `Sender: ${staff.name}\nTheir open tasks:\n${list}\n\nCurrent reports about the hotel:\n${noteList}\n\n<message>\n${text.slice(0, 1500)}\n</message>` }],
      }),
      signal: AbortSignal.timeout(20000),
    })
    const data = (await res.json()) as { content?: { text?: string }[] }
    if (!res.ok) return null
    const raw = (data.content ?? []).map((b) => b.text ?? '').join('')
    const j = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1))
    const intents = ['done', 'accept', 'still', 'help', 'note', 'report', 'fixed', 'materials', 'unrelated']
    if (!intents.includes(j.intent)) return null
    return {
      intent: j.intent,
      materials: cleanItems(j.materials),
      taskCode: typeof j.task_code === 'string' ? j.task_code.replace('#', '').toUpperCase() : null,
      doneBy: typeof j.done_by === 'string' && j.done_by.trim() ? j.done_by.trim().slice(0, 60) : null,
      note: String(j.note ?? '').slice(0, 400),
      subject: typeof j.subject === 'string' && j.subject.trim() ? j.subject.trim().slice(0, 80) : null,
      fact: typeof j.fact === 'string' && j.fact.trim() ? j.fact.trim().slice(0, 300) : null,
      daysValid: Math.min(14, Math.max(1, Number(j.days_valid) || 3)),
      permanent: j.permanent === true,
      ask: typeof j.ask === 'string' && j.ask.trim() ? j.ask.trim().slice(0, 300) : null,
      resolves: Array.isArray(j.resolves) ? j.resolves.map(Number).filter((n: number) => Number.isInteger(n)) : [],
      reply: String(j.reply ?? '').slice(0, 400),
    }
  } catch (err) {
    console.error('[maintenance-freetext] interpretation failed', err)
    return null
  }
}

/**
 * A free-form message from a maintenance team member (not a button or keyword).
 * Returns true when it was about their tasks and has been recorded and answered.
 */
export async function handleFreeTextReply(ctx: EngineContext, staff: StaffRow, text: string): Promise<boolean> {
  const { data } = await ctx.db
    .from('maintenance_tasks')
    .select('*')
    .eq('tenant_id', ctx.tenantId)
    .in('status', ['waiting', 'in_progress'])
    .eq('assigned_to', staff.id)
    .order('last_reminded_at', { ascending: false })
  const mine = (data ?? []) as TaskRow[]

  // They may name a task code that is not theirs (e.g. reporting for a colleague).
  const codes = Array.from(text.toUpperCase().matchAll(/#?\b([0-9A-F]{6})\b/g), (m) => m[1])
  let tasks = mine
  if (codes.length) {
    const { data: named } = await ctx.db
      .from('maintenance_tasks').select('*').eq('tenant_id', ctx.tenantId).in('task_code', codes).in('status', ACTIVE_STATUSES as unknown as string[])
    tasks = [...mine, ...((named ?? []) as TaskRow[]).filter((t) => !mine.some((m) => m.id === t.id))]
  }
  const notes = await loadActiveNotes(ctx.tenantId, ctx.db)
  const result = await interpret(staff, text, tasks, notes, await assistantName(ctx.db, ctx.tenantId))
  if (!result || result.intent === 'unrelated') return false

  // Material requests: recorded for the managers to approve, linked to the task when it is clear which one.
  if (result.intent === 'materials' || (result.materials.length && !['report', 'fixed'].includes(result.intent))) {
    const task = tasks.find((t) => t.task_code === result.taskCode) ?? (tasks.length === 1 ? tasks[0] : null)
    if (result.intent === 'materials') {
      await ctx.db.from('maintenance_messages').insert({
        tenant_id: ctx.tenantId, staff_id: staff.id, task_id: task?.id ?? null, direction: 'inbound', content: text, delivery_status: 'received',
      })
    }
    const n = await requestMaterialsFromStaff(ctx, staff, result.materials, task?.id ?? null, text)
    if (result.intent === 'materials') {
      const first = staff.name.split(' ')[0]
      await sendStaffText(ctx, staff, task?.id ?? null,
        n ? result.reply || `Gracias ${first}, pasé tu pedido de material al encargado para aprobarlo. Te aviso cuando haya respuesta.`
          : `Gracias ${first}, no pude registrar el pedido. ¿Me dices qué material necesitas y cuánto?`)
      return true
    }
  }

  // Reports about the hotel itself: Lana learns them (no task needed).
  if (result.intent === 'report' || result.intent === 'fixed') {
    const first = staff.name.split(' ')[0]
    await ctx.db.from('maintenance_messages').insert({
      tenant_id: ctx.tenantId, staff_id: staff.id, task_id: null, direction: 'inbound', content: text, delivery_status: 'received',
    })
    if (result.intent === 'report' && result.fact && result.ask && ctx.whatsapp) {
      // Keep it as a temporary note for now and ask before making it permanent.
      await ctx.db.from('lana_live_notes').insert({
        tenant_id: ctx.tenantId, subject: result.subject, note: result.fact, reported_by: staff.name, source_text: text.slice(0, 500),
        expires_at: new Date(Date.now() + result.daysValid * 86400_000).toISOString(),
      })
      await askStaff(ctx.db, { phoneNumberId: ctx.whatsapp.phoneNumberId, credentials: ctx.whatsapp.credentials }, {
        tenantId: ctx.tenantId, phone: staff.phone, kind: 'report', escalationId: null, originalText: text, question: result.ask,
        draft: { subject: result.subject, fact: result.fact, permanent: false, daysValid: result.daysValid, asks: 1 },
      })
      return true
    }
    if (result.intent === 'report' && result.fact && result.permanent) {
      await addPermanentFact(ctx.db, ctx.tenantId, result.subject, result.fact, staff.name)
    } else if (result.intent === 'report' && result.fact) {
      // A newer report on the same subject replaces the older one.
      if (result.subject) {
        await ctx.db
          .from('lana_live_notes')
          .update({ resolved_at: new Date().toISOString(), resolved_by: 'replaced by a newer report' })
          .eq('tenant_id', ctx.tenantId)
          .is('resolved_at', null)
          .ilike('subject', result.subject)
      }
      await ctx.db.from('lana_live_notes').insert({
        tenant_id: ctx.tenantId,
        subject: result.subject,
        note: result.fact,
        reported_by: staff.name,
        source_text: text.slice(0, 500),
        expires_at: new Date(Date.now() + result.daysValid * 86400_000).toISOString(),
      })
    } else if (result.intent === 'fixed') {
      const ids = result.resolves.map((n) => notes[n - 1]?.id).filter(Boolean) as string[]
      if (ids.length) {
        await ctx.db
          .from('lana_live_notes')
          .update({ resolved_at: new Date().toISOString(), resolved_by: staff.name })
          .in('id', ids)
      }
    } else {
      return false
    }
    await sendStaffText(ctx, staff, null, result.reply || `Anotado, gracias ${first}`)
    return true
  }

  if (!tasks.length) return false

  const task = tasks.find((t) => t.task_code === result.taskCode) ?? (tasks.length === 1 ? tasks[0] : null)
  await ctx.db.from('maintenance_messages').insert({
    tenant_id: ctx.tenantId, staff_id: staff.id, task_id: task?.id ?? null, direction: 'inbound', content: text, delivery_status: 'received',
  })
  if (!task) {
    await sendStaffText(ctx, staff, null,
      `Gracias ${staff.name.split(' ')[0]}. ¿De qué tarea hablas? Responde con el código, por ejemplo: ${tasks[0].task_code} TERMINADO`)
    return true
  }

  const first = staff.name.split(' ')[0]
  const byOther = result.doneBy && result.doneBy.toLowerCase() !== first.toLowerCase() ? result.doneBy : null
  const detail = result.note || text.slice(0, 300)
  const meta = { free_text: text.slice(0, 500), reported_by: staff.name, done_by: byOther ?? staff.name }

  if (result.intent === 'done') {
    await completeTask(ctx, task, {
      source: 'whatsapp',
      text: byOther ? `Terminada por ${byOther} (reportado por ${staff.name}). “${text.slice(0, 200)}”` : `Terminada por ${staff.name}. “${text.slice(0, 200)}”`,
    })
    await logEvent(ctx, task.id, 'staff_note', detail, meta)
  } else if (result.intent === 'accept') {
    await acknowledgeTask(ctx, task, detail)
  } else if (result.intent === 'help') {
    await requestHelp(ctx, task, staff, detail)
  } else {
    await logEvent(ctx, task.id, 'staff_note', detail, meta)
  }
  // A guest's request: what the guest needs to hear is passed on (accept / done already tell them).
  const guestConv = (task as TaskRow & { conversation_id?: string | null }).conversation_id
  if (guestConv && !['done', 'accept'].includes(result.intent)) {
    const { relayStaffNoteToGuest } = await import('./escalation-replies')
    const src = (task as TaskRow & { source_tenant_id?: string | null }).source_tenant_id || ctx.tenantId
    if (await relayStaffNoteToGuest(ctx.db as never, src, guestConv, staff.name, text)) await logEvent(ctx, task.id, 'guest_informed', 'Se pasó al huésped lo que escribió el equipo')
  }
  if (result.permanent && result.fact) await addPermanentFact(ctx.db, ctx.tenantId, result.subject, result.fact, staff.name)
  await sendStaffText(ctx, staff, task.id, result.reply || `Anotado #${task.task_code}, gracias ${first}`)
  return true
}
