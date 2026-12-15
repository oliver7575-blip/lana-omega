/**
 * Cleaners' own tasks (+ Tareas) and helping each other out.
 *
 * - A cleaner can add a task (room check / half / full) in ANY room of the hotel.
 * - In her own rooms (or a room nobody has) the task is added straight away.
 * - In another cleaner's room it becomes a request: the room's owner gets a WhatsApp + a request on her page and must
 *   accept. On accept the task moves to the helper, the room shows in the helper's list for the rest of the day (and
 *   no longer in the owner's), and the owner's matching open task for that room is removed.
 * - The same task (room + type, same day) can exist only once in the whole hotel — open, waiting or done — so a unit of
 *   work is never paid twice (cleaners are paid per unit: room check / half / full).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { localDate, zonedParts } from './tz'
import { loadMessagingContext } from './guest-messages'
import { notifyStaff } from './escalation'
import type { CleaningStaffRow } from './cleaning-requests'
import { staffHomeTenant } from './hotel-group'

export type TaskKind = 'room_check' | 'half' | 'full' | 'request'
export const TASK_LABEL: Record<TaskKind, string> = { room_check: 'Room check', half: 'Media limpieza', full: 'Limpieza completa', request: 'Pedido de huésped' }

export function dayStartIso(tz: string): string {
  const p = zonedParts(new Date(), tz)
  return new Date(Date.now() - (p.hour * 60 + p.minute + 1) * 60_000).toISOString()
}

interface Override { room_id: string; helper_staff_id: string | null; helper_date: string | null }

async function loadContext(db: SupabaseClient, tenantId: string, tz: string) {
  const today = localDate(new Date(), tz)
  const home = await staffHomeTenant(db, tenantId)
  const [{ data: cleaners }, { data: overrides }] = await Promise.all([
    // The team belongs to the home hotel (Soirée's cleaners also clean Lalo's houses).
    db.from('cleaning_staff').select('id, name, phone, active, room_ids').eq('tenant_id', home),
    db.from('room_cleaning').select('room_id, helper_staff_id, helper_date').eq('tenant_id', tenantId).eq('helper_date', today),
  ])
  return { today, cleaners: (cleaners ?? []) as Pick<CleaningStaffRow, 'id' | 'name' | 'phone' | 'active' | 'room_ids'>[], overrides: (overrides ?? []) as Override[] }
}

/** Who looks after a room today: the helper it was handed to, else the active cleaners it is assigned to. */
export function ownersOf(roomId: string, ctx: Awaited<ReturnType<typeof loadContext>>): string[] {
  const o = ctx.overrides.find((x) => x.room_id === roomId && x.helper_staff_id)
  if (o) return [o.helper_staff_id!]
  return ctx.cleaners.filter((c) => c.active && (c.room_ids ?? []).includes(roomId)).map((c) => c.id)
}

/** The rooms a cleaner works today: her assigned rooms + rooms handed to her today − her rooms handed to someone else. */
export async function roomsForCleaner(db: SupabaseClient, staff: CleaningStaffRow, tz: string): Promise<Set<string>> {
  const ctx = await loadContext(db, staff.tenant_id, tz)
  const set = new Set(staff.room_ids ?? [])
  for (const o of ctx.overrides) {
    if (o.helper_staff_id === staff.id) set.add(o.room_id)
    else if (o.helper_staff_id) set.delete(o.room_id)
  }
  return set
}

/** The same task (room + type) already registered today anywhere — open, waiting or done? */
async function existingToday(db: SupabaseClient, tenantId: string, roomId: string, kind: TaskKind, tz: string) {
  const start = dayStartIso(tz)
  const { data } = await db
    .from('cleaning_tasks')
    .select('id, staff_id, staff_name, status')
    .eq('tenant_id', tenantId)
    .eq('room_id', roomId)
    .eq('kind', kind)
    .in('status', ['open', 'pending', 'done'])
    .or(`created_at.gte.${start},done_at.gte.${start}`)
    .limit(1)
    .maybeSingle()
  return data as { id: string; staff_id: string | null; staff_name: string | null; status: string } | null
}

export async function addTask(
  db: SupabaseClient,
  staff: CleaningStaffRow,
  room: { id: string; name: string },
  kind: TaskKind,
  tz: string,
  source: 'added' | 'picked' = 'added',
  requestedBy: 'guest' | 'office' | null = null,
  note: string | null = null
): Promise<{ ok: true; pending: boolean; ownerNames?: string[] } | { ok: false; error: string }> {
  // A guest errand (towels, pillows…) is never permission-gated or de-duplicated: it is just logged and stays open until Listo.
  if (kind === 'request') {
    const { error } = await db.from('cleaning_tasks').insert({
      tenant_id: staff.tenant_id, staff_id: staff.id, staff_name: staff.name, room_id: room.id, room_name: room.name,
      kind, status: 'open', owner_staff_ids: [], source: 'added', requested_by: 'guest', note: note?.trim().slice(0, 120) || null,
    })
    if (error) return { ok: false, error: 'No se pudo guardar. Intenta de nuevo.' }
    await db.from('room_cleaning_events').insert({ tenant_id: staff.tenant_id, room_id: room.id, room_name: room.name, event_type: 'task_added', detail: `Pedido de huésped añadido por ${staff.name}${note ? `: ${note.trim().slice(0, 120)}` : ''}` })
    return { ok: true, pending: false }
  }
  const dupe = await existingToday(db, staff.tenant_id, room.id, kind, tz)
  if (dupe) {
    const who = dupe.staff_id === staff.id ? 'por ti' : `por ${dupe.staff_name ?? 'otra persona'}`
    return { ok: false, error: `${TASK_LABEL[kind]} en #${room.name} ya está registrada hoy (${who}).` }
  }
  const ctx = await loadContext(db, staff.tenant_id, tz)
  const owners = ownersOf(room.id, ctx).filter((id) => id !== staff.id)
  const mine = ownersOf(room.id, ctx).includes(staff.id) || owners.length === 0
  const { error } = await db.from('cleaning_tasks').insert({
    tenant_id: staff.tenant_id,
    staff_id: staff.id,
    staff_name: staff.name,
    room_id: room.id,
    room_name: room.name,
    kind,
    status: mine ? 'open' : 'pending',
    owner_staff_ids: mine ? [] : owners,
    source,
    requested_by: requestedBy,
  })
  if (error) return { ok: false, error: 'No se pudo guardar. Intenta de nuevo.' }
  await db.from('room_cleaning_events').insert({
    tenant_id: staff.tenant_id, room_id: room.id, room_name: room.name, event_type: mine ? 'task_added' : 'task_requested',
    detail: mine ? `${TASK_LABEL[kind]} añadida por ${staff.name}` : `${staff.name} pidió encargarse de ${TASK_LABEL[kind]}`,
  })
  if (mine) return { ok: true, pending: false }

  // Ask the room's owner(s): WhatsApp (Staff alerts template, delivered any time) + the request on their page.
  const ownerRows = ctx.cleaners.filter((c) => owners.includes(c.id))
  const msg = await loadMessagingContext(staff.tenant_id)
  if (msg?.whatsapp) {
    for (const o of ownerRows) {
      await notifyStaff(
        msg.whatsapp.phoneNumberId,
        msg.whatsapp.credentials,
        o.phone,
        'Limpieza',
        { category: 'limpieza', roomNumber: room.name, summary: `${staff.name} quiere encargarse de ${TASK_LABEL[kind]} en la habitación #${room.name}. Abre tu página de limpieza para aceptar o rechazar.`, urgency: 'normal' },
        msg.messageTemplates,
        staff.name
      ).catch(() => null)
    }
  }
  return { ok: true, pending: true, ownerNames: ownerRows.map((o) => o.name) }
}

/** The room's owner accepts or declines a helper's request. */
export async function decideTransfer(db: SupabaseClient, owner: CleaningStaffRow, taskId: string, accept: boolean, tz: string) {
  const { data: task } = await db.from('cleaning_tasks').select('*').eq('id', taskId).eq('tenant_id', owner.tenant_id).eq('status', 'pending').maybeSingle()
  if (!task || !((task.owner_staff_ids as string[]) ?? []).includes(owner.id)) return { ok: false as const, error: 'Esta solicitud ya no está pendiente.' }
  const today = localDate(new Date(), tz)
  if (!accept) {
    await db.from('cleaning_tasks').update({ status: 'rejected', decided_by: owner.name }).eq('id', taskId)
    await db.from('room_cleaning_events').insert({ tenant_id: owner.tenant_id, room_id: task.room_id, room_name: task.room_name, event_type: 'task_rejected', detail: `${owner.name} no aceptó que ${task.staff_name} hiciera ${TASK_LABEL[task.kind as TaskKind]}` })
    return { ok: true as const }
  }
  await db.from('cleaning_tasks').update({ status: 'open', decided_by: owner.name }).eq('id', taskId)
  // The room goes to the helper for the rest of the day…
  await db.from('room_cleaning').upsert(
    { tenant_id: owner.tenant_id, room_id: task.room_id, room_name: task.room_name, helper_staff_id: task.staff_id, helper_date: today },
    { onConflict: 'tenant_id,room_id' }
  )
  // …and the owner's own open task of the same kind in that room disappears from her list.
  await db.from('cleaning_tasks').delete().eq('tenant_id', owner.tenant_id).eq('room_id', task.room_id).eq('kind', task.kind).eq('status', 'open').in('staff_id', (task.owner_staff_ids as string[]) ?? [])
  await db.from('room_cleaning_events').insert({ tenant_id: owner.tenant_id, room_id: task.room_id, room_name: task.room_name, event_type: 'task_transferred', detail: `${owner.name} pasó ${TASK_LABEL[task.kind as TaskKind]} a ${task.staff_name}` })
  return { ok: true as const }
}

/**
 * Marks a task done = one paid unit. A half or full clean also leaves the room clean (without recording a second unit).
 */
export async function completeTask(db: SupabaseClient, staff: CleaningStaffRow, taskId: string) {
  const { data: task } = await db
    .from('cleaning_tasks')
    .update({ status: 'done', done_at: new Date().toISOString(), done_by: staff.name })
    .eq('id', taskId)
    .eq('staff_id', staff.id)
    .eq('status', 'open')
    .select('room_id, room_name, kind')
    .maybeSingle()
  if (!task) return
  if (task.kind === 'half' || task.kind === 'full') {
    await db.from('room_cleaning').upsert(
      { tenant_id: staff.tenant_id, room_id: task.room_id, room_name: task.room_name, status: 'clean', status_at: new Date().toISOString(), status_by: staff.name, declined_date: null },
      { onConflict: 'tenant_id,room_id' }
    )
  }
  await db.from('room_cleaning_events').insert({ tenant_id: staff.tenant_id, room_id: task.room_id, room_name: task.room_name, event_type: 'task_done', detail: `${TASK_LABEL[task.kind as TaskKind]} hecha — ${staff.name}` })
}

/**
 * Hotel hoy: a cleaner picks a room from the pot (rooms nobody has today). A room another cleaner has — assigned to
 * her, or already picked today — needs that cleaner's OK (same request as + Tareas, for the room's clean).
 */
export async function pickRoom(
  db: SupabaseClient,
  staff: CleaningStaffRow,
  room: { id: string; name: string; need: 'checkout' | 'full' | 'half' | 'none'; clean: boolean },
  tz: string
): Promise<{ ok: true; status: 'picked' | 'already' | 'requested'; ownerNames?: string[] } | { ok: false; error: string }> {
  const ctx = await loadContext(db, staff.tenant_id, tz)
  const owners = ownersOf(room.id, ctx)
  if (owners.includes(staff.id)) return { ok: true, status: 'already' }
  if (owners.length === 0) {
    const { error } = await db.from('room_cleaning').upsert(
      { tenant_id: staff.tenant_id, room_id: room.id, room_name: room.name, helper_staff_id: staff.id, helper_date: ctx.today },
      { onConflict: 'tenant_id,room_id' }
    )
    if (error) return { ok: false, error: 'No se pudo guardar. Intenta de nuevo.' }
    await db.from('room_cleaning_events').insert({ tenant_id: staff.tenant_id, room_id: room.id, room_name: room.name, event_type: 'room_picked', detail: `${staff.name} tomó la habitación` })
    return { ok: true, status: 'picked' }
  }
  // Someone else has it: ask for the room's clean (full on check-out / full days, otherwise half).
  const kind: TaskKind = room.need === 'half' ? 'half' : 'full'
  const r = await addTask(db, staff, { id: room.id, name: room.name }, kind, tz, 'picked')
  if (!r.ok) return r
  return { ok: true, status: 'requested', ownerNames: r.ownerNames }
}

/** Gives a picked room back to the pot (or, for a room handed over by its owner, back to the owner). */
export async function returnRoom(db: SupabaseClient, staff: CleaningStaffRow, roomId: string, tz: string) {
  const today = localDate(new Date(), tz)
  const { data: row } = await db.from('room_cleaning').select('room_name, helper_staff_id, helper_date').eq('tenant_id', staff.tenant_id).eq('room_id', roomId).maybeSingle()
  if (!row || row.helper_staff_id !== staff.id || row.helper_date !== today) return { ok: false as const, error: 'Esta habitación no la tomaste hoy.' }
  await db.from('room_cleaning').update({ helper_staff_id: null, helper_date: null }).eq('tenant_id', staff.tenant_id).eq('room_id', roomId)
  // The request that brought the room to her goes too (it is not her work any more).
  await db.from('cleaning_tasks').delete().eq('tenant_id', staff.tenant_id).eq('room_id', roomId).eq('staff_id', staff.id).eq('source', 'picked').in('status', ['open', 'pending'])
  await db.from('room_cleaning_events').insert({ tenant_id: staff.tenant_id, room_id: roomId, room_name: row.room_name, event_type: 'room_returned', detail: `${staff.name} devolvió la habitación` })
  return { ok: true as const }
}

/** Deletes one of her tasks that isn't done yet. A room request (picked) also gives the room back. */
export async function deleteTask(db: SupabaseClient, staff: CleaningStaffRow, taskId: string, tz: string) {
  const { data: task } = await db.from('cleaning_tasks').select('room_id, room_name, kind, source, status').eq('id', taskId).eq('staff_id', staff.id).maybeSingle()
  if (!task || task.status === 'done') return { ok: false as const, error: 'Una tarea hecha no se puede borrar.' }
  await db.from('cleaning_tasks').delete().eq('id', taskId)
  if (task.source === 'picked') await returnRoom(db, staff, task.room_id as string, tz).catch(() => null)
  await db.from('room_cleaning_events').insert({ tenant_id: staff.tenant_id, room_id: task.room_id, room_name: task.room_name, event_type: 'task_deleted', detail: `${staff.name} borró ${TASK_LABEL[task.kind as TaskKind]}` })
  return { ok: true as const }
}
