/**
 * Guest cleaning requests (towels, toilet paper, a clean…) routed through the cleaning team.
 *
 * Who is alerted, in order:
 *   1. the cleaning staff member the room is assigned to (Cleaning panel → Cleaning staff → rooms),
 *   2. if they are not clocked in, don't accept within 10 minutes or answer NO PUEDO: any other
 *      clocked-in cleaning staff member (lightest load first),
 *   3. cleaning requests are NEVER sent to maintenance staff. If no cleaner is clocked in, the request waits until a cleaner clocks in (at night: first thing in the
 *      morning); the cleaning contact (Settings → escalation contacts) is told, and so is the guest.
 * Cleaning staff are available only while clocked in (their own page, /cleaner/<link>, or the panel).
 * The guest is kept up to date: when someone accepts ("on the way"), when it must wait until the
 * morning, and when it is done. Staff answer on WhatsApp with ACEPTO / NO PUEDO / LISTO.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from './supabase/service'
import { hhmmToMinutes, localDate, zonedParts } from './tz'
import { samePhone } from './phone'
import { sendWhatsAppMessage } from './whatsapp-send'
import { getMapping, sendMappedTemplate } from './message-templates'
import { loadMessagingContext } from './guest-messages'
import { parseEscalationContacts } from './escalation-contacts'
import { cloudbedsForTenant } from './cloudbeds-tenant'
import { omegaFindRoom, usesOmegaPmsDb } from './cleaning-omega'
import { allRoomsByType } from './cloudbeds-ops'
import { roomKey } from './cleaning'
import { guessGuestLang } from './guest-maintenance'
import type { EncryptedPayload } from './crypto'
import { CLEANING_HOURS, MORNING_START, isSimpleHotel } from './simple-hotel'
import { nextHoursStart } from './guest-maintenance'

const ACCEPT_MINUTES = 10

export interface CleaningStaffRow {
  id: string
  name: string
  phone: string
  active: boolean
  language: string
  work_start: string
  work_end: string
  weekly_days_off: number[]
  unavailable_from: string | null
  unavailable_until: string | null
  room_ids: string[]
  clocked_in: boolean
  clocked_in_at: string | null
  access_token: string
  tenant_id: string
}

interface MaintStaffRow {
  id: string
  name: string
  phone: string
  active: boolean
  weekly_days_off: number[] | null
  unavailable_from: string | null
  unavailable_until: string | null
  quiet_hours_start: string | null
  quiet_hours_end: string | null
}

export interface RequestRow {
  id: string
  tenant_id: string
  code: string
  room_id: string | null
  room_name: string | null
  summary: string
  urgency: string
  conversation_id: string | null
  guest_id: string | null
  escalation_id: string | null
  status: 'pending' | 'notified' | 'accepted' | 'held' | 'done' | 'cancelled'
  /** A heads-up for the team (no action): the cleaner just taps OK. */
  info_only?: boolean
  assigned_kind: 'cleaning' | 'maintenance' | null
  assigned_staff_id: string | null
  assigned_name: string | null
  tried_staff_ids: string[]
  notified_at: string | null
  due_at: string | null
  log: { at: string; text: string }[]
}

export function isCleaningKey(key: string): boolean {
  return key.includes('clean') || key.includes('limpieza') || key.includes('housekeeping')
}

function newCode(): string {
  return 'L' + Math.floor(Math.random() * 0xfff).toString(16).toUpperCase().padStart(3, '0')
}

async function tenantTz(db: SupabaseClient, tenantId: string): Promise<string> {
  const { data } = await db.from('tenants').select('timezone').eq('id', tenantId).single()
  return (data?.timezone as string) || 'America/Mexico_City'
}

function offToday(s: { weekly_days_off: number[] | null; unavailable_from: string | null; unavailable_until: string | null }, tz: string): boolean {
  const now = new Date()
  if ((s.weekly_days_off ?? []).includes(zonedParts(now, tz).weekday)) return true
  const today = localDate(now, tz)
  return Boolean(s.unavailable_from && s.unavailable_until && today >= s.unavailable_from && today <= s.unavailable_until)
}

function minutesNow(tz: string): number {
  const p = zonedParts(new Date(), tz)
  return p.hour * 60 + p.minute
}

/** A cleaner gets requests only while clocked in. */
export function cleanerAvailable(s: CleaningStaffRow): boolean {
  return s.active && s.clocked_in
}

/** Night (before 8:00 or from 17:00 hotel time): a waiting request is promised for first thing in the morning. */
function isNight(tz: string): boolean {
  const m = minutesNow(tz)
  return m < 8 * 60 || m >= 17 * 60
}

function maintAvailable(s: MaintStaffRow, tz: string): boolean {
  if (!s.active || offToday(s, tz)) return false
  const qs = hhmmToMinutes(s.quiet_hours_start?.slice(0, 5))
  const qe = hhmmToMinutes(s.quiet_hours_end?.slice(0, 5))
  if (qs === null || qe === null || qs === qe) return true
  const m = minutesNow(tz)
  const quiet = qs < qe ? m >= qs && m < qe : m >= qs || m < qe
  return !quiet
}

async function loadCleaners(db: SupabaseClient, tenantId: string): Promise<CleaningStaffRow[]> {
  const { data } = await db.from('cleaning_staff').select('*').eq('tenant_id', tenantId)
  return (data ?? []) as CleaningStaffRow[]
}

async function loadMaint(db: SupabaseClient, tenantId: string): Promise<MaintStaffRow[]> {
  // Hotels sharing a maintenance team keep their staff under the home hotel.
  const { data: t } = await db.from('tenants').select('maintenance_home_tenant_id').eq('id', tenantId).maybeSingle()
  const home = (t?.maintenance_home_tenant_id as string | null) || tenantId
  const { data } = await db
    .from('maintenance_staff')
    .select('id, name, phone, active, weekly_days_off, unavailable_from, unavailable_until, quiet_hours_start, quiet_hours_end')
    .eq('tenant_id', home)
  return (data ?? []) as MaintStaffRow[]
}

async function addLog(db: SupabaseClient, req: RequestRow, text: string, patch: Record<string, unknown> = {}) {
  const log = [...(req.log ?? []), { at: new Date().toISOString(), text }].slice(-30)
  req.log = log
  await db.from('cleaning_requests').update({ ...patch, log }).eq('id', req.id)
}

async function guestName(db: SupabaseClient, guestId: string | null): Promise<string | null> {
  if (!guestId) return null
  const { data } = await db.from('guests').select('name, phone').eq('id', guestId).maybeSingle()
  return (data?.name as string | null) ?? null
}

/** Sends the WhatsApp alert to one staff member (template when chosen — works any time — otherwise text). */
async function alertStaff(db: SupabaseClient, req: RequestRow, phone: string, kind: 'cleaning' | 'maintenance'): Promise<boolean> {
  const ctx = await loadMessagingContext(req.tenant_id)
  if (!ctx?.whatsapp) return false
  const name = await guestName(db, req.guest_id)
  const ask = req.info_only ? 'Solo es un aviso: responde OK para confirmar que lo viste' : 'Responde ACEPTO, NO PUEDO o LISTO'
  const issue =
    kind === 'maintenance'
      ? `¿Puedes ayudar a limpieza? No hay nadie de limpieza disponible. ${req.summary} · ${ask} (#${req.code})`
      : `${req.summary} · ${ask} (#${req.code})`
  const mapping = getMapping(ctx.messageTemplates, 'staff_escalation')
  if (mapping) {
    const r = await sendMappedTemplate(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, phone, mapping, {
      category: kind === 'maintenance' ? 'limpieza (apoyo)' : 'limpieza',
      room: req.room_name || '—',
      issue: issue.replace(/\s*\n\s*/g, ' | '),
      urgency: req.urgency === 'urgent' ? 'urgente' : 'normal',
      guest_name: name || '—',
      guest_phone: '—',
    })
    if (r.success) return true
  }
  const text = [
    `${req.info_only ? 'ℹ️ AVISO · LIMPIEZA' : `🧹 LIMPIEZA${kind === 'maintenance' ? ' — ¿PUEDES AYUDAR?' : ''}`} #${req.code}`,
    req.room_name ? `Habitación: ${req.room_name}` : null,
    name ? `Huésped: ${name}` : null,
    `Solicitud: ${req.summary}`,
    kind === 'maintenance' ? 'No hay nadie de limpieza disponible ahora.' : null,
    `*${ask}*`,
  ]
    .filter(Boolean)
    .join('\n')
  return (await sendWhatsAppMessage(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, phone, text)).success
}

/**
 * Tells the cleaning contact (Settings → escalation contacts) something about a request, in Spanish.
 * Uses the Staff alerts template when one is chosen (delivered any time), otherwise plain text.
 */
async function alertContact(db: SupabaseClient, req: RequestRow, text: string) {
  const { data: t } = await db.from('tenants').select('escalation_contacts').eq('id', req.tenant_id).single()
  const contact = parseEscalationContacts(t?.escalation_contacts).find((c) => isCleaningKey(c.key))
  const ctx = await loadMessagingContext(req.tenant_id)
  if (!contact || !ctx?.whatsapp) return
  const mapping = getMapping(ctx.messageTemplates, 'staff_escalation')
  if (mapping) {
    const r = await sendMappedTemplate(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, contact.phone, mapping, {
      category: 'limpieza',
      room: req.room_name || '—',
      issue: text.replace(/\s*\n\s*/g, ' | '),
      urgency: req.urgency === 'urgent' ? 'urgente' : 'normal',
      guest_name: (await guestName(db, req.guest_id)) || '—',
      guest_phone: '—',
    })
    if (r.success) return
  }
  await sendWhatsAppMessage(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, contact.phone, text)
}

type GuestUpdate = 'accepted' | 'morning' | 'wait' | 'done'
const GUEST_TEXT: Record<GuestUpdate, { es: string; en: string; email: string }> = {
  accepted: {
    es: 'Ya avisamos a nuestro equipo de limpieza y alguien va en camino con tu solicitud. 🙏',
    en: 'Our housekeeping team has your request and someone is on their way. 🙏',
    email: 'Someone from our housekeeping team has the request and is on their way.',
  },
  morning: {
    es: 'Lo sentimos, en este momento no hay nadie de nuestro equipo de limpieza disponible para atender tu solicitud. Nos encargaremos a primera hora de la mañana. ¡Gracias por tu paciencia! 🙏',
    en: "We're sorry, nobody from our housekeeping team is available to see to your request right now. We'll take care of it first thing in the morning. Thank you for your patience! 🙏",
    email: "Nobody from the housekeeping team is available to handle the request right now; it will be taken care of first thing in the morning.",
  },
  wait: {
    es: 'Lo sentimos, en este momento nuestro equipo de limpieza está ocupado. Tu solicitud está registrada y la atenderemos en cuanto alguien esté disponible. ¡Gracias por tu paciencia! 🙏',
    en: "We're sorry, our housekeeping team is busy right now. Your request is noted and we'll see to it as soon as someone is available. Thank you for your patience! 🙏",
    email: 'The housekeeping team is busy right now; the request is noted and will be handled as soon as someone is available.',
  },
  done: {
    es: 'Nuestro equipo indica que tu solicitud ya fue atendida. Si necesitas algo más, escríbenos. 😊',
    en: 'Our team let us know your request has been taken care of. If you need anything else, just write to us. 😊',
    email: 'The housekeeping request has been taken care of.',
  },
}

/** A short update to the guest on the channel they wrote on. Lana stays silent while staff have taken the conversation over. Never throws. */
async function updateGuest(db: SupabaseClient, req: RequestRow, what: GuestUpdate) {
  try {
    if (!req.conversation_id) return
    const { data: conv } = await db.from('conversations').select('channel, status, guest_id').eq('id', req.conversation_id).maybeSingle()
    if (!conv || conv.status === 'human_takeover') return
    if (conv.channel === 'email') {
      if (!req.escalation_id) return
      const { data: esc } = await db.from('escalations').select('email_reply').eq('id', req.escalation_id).maybeSingle()
      const er = esc?.email_reply as { to?: string } | null
      if (!er?.to) return
      const { sendEmailFollowUp } = await import('./email-reply')
      if (await sendEmailFollowUp(db as never, req.tenant_id, er as never, GUEST_TEXT[what].email)) await addLog(db, req, `Huésped informado por correo (${what})`)
      return
    }
    if (conv.channel !== 'whatsapp' || !conv.guest_id) return
    const ctx = await loadMessagingContext(req.tenant_id)
    if (!ctx?.whatsapp) return
    const { data: guest } = await db.from('guests').select('phone').eq('id', conv.guest_id).maybeSingle()
    const phone = String(guest?.phone ?? '')
    if (!/^\d{8,}$/.test(phone)) return
    const { data: msgs } = await db
      .from('messages')
      .select('content')
      .eq('conversation_id', req.conversation_id)
      .eq('sender_type', 'guest')
      .order('created_at', { ascending: false })
      .limit(5)
    const lang = guessGuestLang((msgs ?? []).map((m) => String(m.content ?? '')))
    const text = GUEST_TEXT[what][lang]
    const sent = await sendWhatsAppMessage(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, phone, text)
    if (!sent.success) {
      await addLog(db, req, `No se pudo avisar al huésped: ${sent.error ?? 'error'}`)
      return
    }
    await db.from('messages').insert({ tenant_id: req.tenant_id, conversation_id: req.conversation_id, sender_type: 'lana', content: text })
    await db.from('conversations').update({ last_message_at: new Date().toISOString() }).eq('id', req.conversation_id)
    await addLog(db, req, `Huésped informado (${what})`)
  } catch {
    // Courtesy message only.
  }
}

/**
 * Sends a request to EVERYONE who can take it right now: all clocked-in cleaners. Never to maintenance staff:
 * with no cleaner working it is held until one clocks in. The first to accept gets it (see acceptRequest).
 * `tellGuestIfHeld`: false when the request was just created (Lana tells the guest in her own reply).
 */
export async function routeRequest(
  db: SupabaseClient,
  req: RequestRow,
  tellGuestIfHeld: boolean
): Promise<{ outcome: 'notified' | 'held'; kind?: 'cleaning' | 'maintenance'; name?: string; count?: number; night?: boolean }> {
  const tz = await tenantTz(db, req.tenant_id)
  const skip = new Set(req.tried_staff_ids ?? [])

  const broadcast = async (people: { id: string; name: string; phone: string }[], kind: 'cleaning' | 'maintenance') => {
    const sent: string[] = []
    for (const p of people) if (await alertStaff(db, req, p.phone, kind)) sent.push(p.name)
    if (!sent.length) return null
    const patch = {
      status: 'notified',
      assigned_kind: kind,
      assigned_staff_id: null,
      assigned_name: null,
      notified_at: new Date().toISOString(),
      due_at: null,
      // Everyone it went out to (so a re-send skips them, and the tick knows who was asked).
      tried_staff_ids: [...new Set([...(req.tried_staff_ids ?? []), ...people.map((p) => p.id)])],
    }
    Object.assign(req, patch)
    await addLog(db, req, `Enviada a ${kind === 'maintenance' ? 'mantenimiento' : 'limpieza'}: ${sent.join(', ')}`, patch)
    return { outcome: 'notified' as const, kind, name: sent.join(', '), count: sent.length }
  }

  // Escalón: by the clock — cleaning crew 10:00–16:00 (no clocking in), maintenance after hours.
  if (await isSimpleHotel(db, req.tenant_id)) {
    const m = minutesNow(tz)
    const inHours = m >= hhmmToMinutes(CLEANING_HOURS.start)! && m < hhmmToMinutes(CLEANING_HOURS.end)!
    if (inHours) {
      const crew = (await loadCleaners(db, req.tenant_id)).filter((s) => s.active && !offToday(s, tz) && !skip.has(s.id))
      const rc = crew.length ? await broadcast(crew, 'cleaning') : null
      if (rc) return rc
    }
    const maint = (await loadMaint(db, req.tenant_id)).filter((s) => s.active && !offToday(s, tz) && !skip.has(s.id))
    const rm = maint.length ? await broadcast(maint, 'maintenance') : null
    if (rm) return rm
    return holdForMorning(db, req, tellGuestIfHeld, tz)
  }

  const cleaners = (await loadCleaners(db, req.tenant_id)).filter((s) => cleanerAvailable(s) && !skip.has(s.id))
  const r = cleaners.length ? await broadcast(cleaners, 'cleaning') : null
  if (r) return r

  // Nobody can do it now: it waits until a cleaner clocks in (at night that means first thing in the morning).
  const night = isNight(tz)
  const wasHeld = req.status === 'held'
  const patch = { status: 'held', assigned_kind: null, assigned_staff_id: null, assigned_name: null, due_at: null, tried_staff_ids: [] }
  Object.assign(req, patch)
  await addLog(db, req, night ? 'Nadie disponible; se enviará cuando alguien de limpieza registre su entrada (mañana temprano)' : 'Nadie disponible; se enviará cuando alguien de limpieza registre su entrada', patch)
  if (!wasHeld) {
    await alertContact(
      db,
      req,
      `#${req.code}: ${req.summary}\nNo hay nadie de limpieza disponible ahora; se enviará en cuanto alguien registre su entrada.`
    )
    if (tellGuestIfHeld) await updateGuest(db, req, night ? 'morning' : 'wait')
  }
  return { outcome: 'held', night }
}

/** Escalón: nobody can do it now → it goes to the cleaning crew at 10:00 and the guest hears "first thing in the morning". */
async function holdForMorning(db: SupabaseClient, req: RequestRow, tellGuest: boolean, tz: string): Promise<{ outcome: 'held'; night: true }> {
  const wasHeld = req.status === 'held'
  const patch = { status: 'held', assigned_kind: null, assigned_staff_id: null, assigned_name: null, due_at: nextHoursStart(MORNING_START, tz).toISOString(), tried_staff_ids: [] }
  Object.assign(req, patch)
  await addLog(db, req, 'Nadie disponible; se enviará al equipo de limpieza a primera hora (10:00)', patch)
  if (!wasHeld) {
    await alertContact(db, req, `#${req.code}: ${req.summary}\nNadie puede atenderla ahora; se enviará a limpieza a primera hora.`)
    if (tellGuest) await updateGuest(db, req, 'morning')
  }
  return { outcome: 'held', night: true }
}

/** Matches a room the guest named ("3", "Habitación 3") to a PMS room. */
async function resolveRoom(db: SupabaseClient, tenantId: string, room: string | undefined): Promise<{ id: string; name: string } | null> {
  if (!room?.trim()) return null
  if (await usesOmegaPmsDb(db, tenantId)) {
    const key = roomKey(room)
    return omegaFindRoom(db, tenantId, (name) => roomKey(name) === key)
  }
  const cb = await cloudbedsForTenant(db, tenantId)
  if (!cb) return null
  try {
    const key = roomKey(room)
    for (const t of await allRoomsByType(cb)) for (const r of t.rooms) if (roomKey(r.name) === key) return r
  } catch {
    // Room lookup is a nice-to-have; the request still goes out.
  }
  return null
}

/**
 * A guest's cleaning request from Lana's escalation tool. Returns null when the hotel has no cleaning staff set up
 * (the old single-contact alert is used then).
 */
export async function createCleaningRequest(a: {
  db: SupabaseClient
  tenantId: string
  conversationId: string
  guestId: string | null
  summary: string
  room?: string
  urgency?: string
  /** Heads-up only: staff confirm with OK, nothing else to do. */
  info?: boolean
  /** Escalation category (the cleaning contact's key), so replies from that contact still match it. */
  category?: string
  emailReply?: unknown
}): Promise<{ success: true; note: string; held?: boolean } | null> {
  const db = a.db
  const cleaners = (await loadCleaners(db, a.tenantId)).filter((s) => s.active)
  if (cleaners.length === 0 && !((await isSimpleHotel(db, a.tenantId)) && (await loadMaint(db, a.tenantId)).some((m) => m.active))) return null

  // The same guest repeating a request within 2 hours does not create a second one.
  const { data: dupe } = await db
    .from('cleaning_requests')
    .select('id, code, status')
    .eq('conversation_id', a.conversationId)
    .in('status', ['pending', 'notified', 'accepted', 'held'])
    .gte('created_at', new Date(Date.now() - 2 * 3600_000).toISOString())
    .limit(1)
    .maybeSingle()
  if (dupe) {
    return {
      success: true,
      held: dupe.status === 'held',
      note:
        dupe.status === 'held'
          ? 'This request is already saved and goes to the housekeeping team as soon as someone is available (at night: first thing in the morning). Kindly remind the guest of that; do not say anyone was notified just now.'
          : 'This request is already with the housekeeping team. Tell the guest it is in hand and they will hear from us when someone is on the way. Do not name staff.',
    }
  }

  const room = await resolveRoom(db, a.tenantId, a.room)
  const { data: esc } = await db
    .from('escalations')
    .insert({
      tenant_id: a.tenantId,
      conversation_id: a.conversationId,
      guest_id: a.guestId,
      category: a.category ?? 'cleaning',
      urgency: a.urgency ?? 'normal',
      summary: a.summary,
      room: a.room ?? null,
      delivered: true,
      held: false,
      ...(a.info ? { status: 'read', handled_at: new Date().toISOString(), handled_by: 'auto: aviso informativo enviado a limpieza' } : {}),
      ...(a.emailReply ? { email_reply: a.emailReply } : {}),
    })
    .select('id')
    .single()

  let req: RequestRow | null = null
  for (let i = 0; i < 4 && !req; i++) {
    const { data } = await db
      .from('cleaning_requests')
      .insert({
        tenant_id: a.tenantId,
        code: newCode(),
        room_id: room?.id ?? null,
        room_name: room?.name ?? a.room ?? null,
        summary: a.summary,
        urgency: a.urgency ?? 'normal',
        info_only: Boolean(a.info),
        conversation_id: a.conversationId,
        guest_id: a.guestId,
        escalation_id: esc?.id ?? null,
        log: [{ at: new Date().toISOString(), text: 'Creada por Lana a partir de un mensaje del huésped' }],
      })
      .select('*')
      .single()
    req = (data as RequestRow | null) ?? null
  }
  if (!req) return null

  const r = await routeRequest(db, req, false)
  if (a.info) {
    return { success: true, note: 'The housekeeping team has been informed (heads-up only, nothing for them to do). Thank the guest briefly and do not promise anything else. Do not name staff.' }
  }
  if (esc?.id) {
    await db
      .from('escalations')
      .update({ summary: `${a.summary} (Solicitud de limpieza #${req.code}${r.outcome === 'held' ? ', se enviará al equipo a primera hora' : ` enviada a: ${r.name}`})` })
      .eq('id', esc.id)
  }
  if (r.outcome === 'held') {
    return {
      success: true,
      held: true,
      note: r.night
        ? "Nobody from housekeeping is available right now (the team has finished for the day). The request is saved and goes to the team first thing in the morning. Kindly acknowledge the guest's request, explain the team has finished for the day, and tell them it will be taken care of first thing in the morning. Do not promise an exact time and do not say anyone was notified just now."
        : "Nobody from housekeeping is free right now. The request is saved and goes to the first team member who becomes available. Kindly acknowledge the request, apologise that the team is busy at the moment, and tell the guest it will be seen to as soon as someone is available. Do not promise a time and do not say anyone was notified just now.",
    }
  }
  return {
    success: true,
    note: 'The request has been sent to the housekeeping team. Tell the guest housekeeping has been notified and they will get another message as soon as someone has taken it. Do not name staff and do not promise a time.',
  }
}

/**
 * Every 5 minutes. A request nobody has accepted after 10 minutes is not widened to maintenance (cleaning
 * requests never go to maintenance); the cleaning contact is told once. Held requests go out once a cleaner is working.
 */
export async function runCleaningTick(tenantId: string, db: SupabaseClient = createServiceClient()) {
  const { data } = await db.from('cleaning_requests').select('*').eq('tenant_id', tenantId).in('status', ['notified', 'held', 'pending'])
  let moved = 0
  const simple = await isSimpleHotel(db, tenantId)
  const tzT = simple ? await tenantTz(db, tenantId) : ''
  const nowM = simple ? minutesNow(tzT) : 0
  const outOfHours = simple && (nowM < hhmmToMinutes(CLEANING_HOURS.start)! || nowM >= hhmmToMinutes(CLEANING_HOURS.end)!)
  for (const req of (data ?? []) as RequestRow[]) {
    const waited = req.notified_at ? Date.now() - Date.parse(req.notified_at) : 0
    if (req.info_only && req.status === 'notified') continue
    if (req.status === 'notified' && waited >= ACCEPT_MINUTES * 60000) {
      if (!(req.log ?? []).some((l) => l.text.startsWith('Nadie ha aceptado'))) {
        await addLog(db, req, `Nadie ha aceptado en ${ACCEPT_MINUTES} min; se avisó a la administración`)
        await alertContact(db, req, `#${req.code}${req.room_name ? ` · Hab. ${req.room_name}` : ''}: ${req.summary}\nNadie ha aceptado esta solicitud todavía.`)
        moved++
      }
    } else if (simple && req.status === 'notified' && req.assigned_kind === 'cleaning' && !req.info_only && outOfHours) {
      // Escalón: the crew finished at 16:00 without taking it → maintenance.
      await addLog(db, req, 'Fin del horario de limpieza sin aceptar; se envía a mantenimiento')
      await routeRequest(db, req, true)
      moved++
    } else if (req.status === 'held' && req.due_at && Date.parse(req.due_at) <= Date.now() && (simple || (await loadCleaners(db, tenantId)).some(cleanerAvailable))) {
      req.tried_staff_ids = []
      await routeRequest(db, req, false)
      moved++
    } else if (req.status === 'pending') {
      await routeRequest(db, req, true)
      moved++
    }
  }
  return { tenantId, cleaningMoved: moved }
}

/**
 * First to accept gets it. The claim only succeeds while nobody else has taken it, so two people can't both
 * get it. Returns the name of whoever already has it when it's taken. Then the guest is told someone is on it.
 */
export async function acceptRequest(
  db: SupabaseClient,
  req: RequestRow,
  staff: { id: string; name: string }
): Promise<{ ok: true } | { ok: false; takenBy: string | null; status: string }> {
  const now = new Date().toISOString()
  const { data: claimed } = await db
    .from('cleaning_requests')
    .update({ status: 'accepted', accepted_at: now, assigned_staff_id: staff.id, assigned_name: staff.name })
    .eq('id', req.id)
    .in('status', ['notified', 'held', 'pending'])
    .select('id')
  if (!claimed?.length) {
    const { data: cur } = await db.from('cleaning_requests').select('status, assigned_name, assigned_staff_id').eq('id', req.id).maybeSingle()
    if (cur?.assigned_staff_id === staff.id && cur.status === 'accepted') return { ok: true }
    return { ok: false, takenBy: (cur?.assigned_name as string | null) ?? null, status: String(cur?.status ?? '') }
  }
  Object.assign(req, { status: 'accepted', assigned_staff_id: staff.id, assigned_name: staff.name })
  if (req.info_only) {
    // A heads-up: OK is all that's needed. Closed straight away, the guest isn't messaged.
    await addLog(db, req, `Enterada: OK de ${staff.name}`, { status: 'done', done_at: now })
    return { ok: true }
  }
  await addLog(db, req, `Aceptada por ${staff.name}`)
  if (req.escalation_id) {
    await db.from('escalations').update({ handled_at: now, handled_by: `auto: limpieza aceptada por ${staff.name}`, status: 'read' }).eq('id', req.escalation_id).is('handled_at', null)
  }
  await updateGuest(db, req, 'accepted')
  return { ok: true }
}

/** The message for someone who tried to take a request that is no longer free. */
export function alreadyTakenText(r: { takenBy: string | null; status: string }, code: string): string {
  if (r.status === 'done') return `La solicitud #${code} ya fue atendida. No hace falta hacer nada. 🙏`
  if (r.status === 'cancelled') return `La solicitud #${code} fue cancelada. No hace falta hacer nada.`
  return `La solicitud #${code} ya fue aceptada por ${r.takenBy ?? 'otra persona'}. No hace falta hacer nada. 🙏`
}

/** Clock in: the cleaner becomes available, and anything waiting for someone goes out right away. */
export async function clockIn(db: SupabaseClient, staff: CleaningStaffRow) {
  if (staff.clocked_in) return
  const now = new Date().toISOString()
  await db.from('cleaning_staff').update({ clocked_in: true, clocked_in_at: now }).eq('id', staff.id)
  await db.from('cleaning_shifts').insert({ tenant_id: staff.tenant_id, staff_id: staff.id, clock_in: now })
  // Anything waiting goes out now; requests already out but not taken are also sent to her.
  const { data } = await db.from('cleaning_requests').select('*').eq('tenant_id', staff.tenant_id).in('status', ['held', 'pending', 'notified']).order('created_at')
  for (const req of (data ?? []) as RequestRow[]) {
    if (req.status === 'notified') {
      if ((req.tried_staff_ids ?? []).includes(staff.id)) continue
      if (await alertStaff(db, req, staff.phone, 'cleaning')) {
        await addLog(db, req, `Enviada también a ${staff.name} (registró su entrada)`, { tried_staff_ids: [...(req.tried_staff_ids ?? []), staff.id] })
      }
      continue
    }
    req.tried_staff_ids = []
    await routeRequest(db, req, false)
  }
}

/** Clock out: the cleaner is no longer available; their open requests go to the next in line. */
export async function clockOut(db: SupabaseClient, staff: CleaningStaffRow) {
  if (!staff.clocked_in) return
  await db.from('cleaning_staff').update({ clocked_in: false, clocked_in_at: null }).eq('id', staff.id)
  await db.from('cleaning_shifts').update({ clock_out: new Date().toISOString() }).eq('staff_id', staff.id).is('clock_out', null)
  // Requests she accepted but didn't finish go back out to whoever is still working.
  const { data } = await db.from('cleaning_requests').select('*').eq('assigned_staff_id', staff.id).eq('status', 'accepted')
  for (const req of (data ?? []) as RequestRow[]) {
    req.tried_staff_ids = [staff.id]
    await addLog(db, req, `${staff.name} registró su salida sin terminarla; se envía de nuevo al equipo`, {
      status: 'pending', assigned_staff_id: null, assigned_name: null, tried_staff_ids: req.tried_staff_ids,
    })
    req.status = 'pending'
    await routeRequest(db, req, true)
  }
}

/** Marks a request done (from the panel or a LISTO reply): tells the guest, clears the escalation. */
export async function completeRequest(db: SupabaseClient, req: RequestRow, by: string) {
  await addLog(db, req, `Terminada (${by})`, { status: 'done', done_at: new Date().toISOString() })
  if (req.escalation_id) {
    await db.from('escalations').update({ handled_at: new Date().toISOString(), handled_by: `auto: limpieza #${req.code} terminada`, status: 'read' }).eq('id', req.escalation_id).is('handled_at', null)
  }
  await updateGuest(db, req, 'done')
  // A guest task done by cleaning staff is registered with the cleanings (counted in Work today / Work report).
  if (req.assigned_kind === 'cleaning' && !req.info_only && req.assigned_staff_id) {
    const { data: exists } = await db.from('cleaning_tasks').select('id').eq('tenant_id', req.tenant_id).eq('kind', 'request').eq('source', 'added').eq('done_by', `solicitud:${req.code}`).limit(1)
    if (!exists?.length) {
      await db.from('cleaning_tasks').insert({
        tenant_id: req.tenant_id,
        staff_id: req.assigned_staff_id,
        staff_name: req.assigned_name ?? by,
        room_id: req.room_id ?? req.room_name ?? 'solicitud',
        room_name: req.room_name,
        kind: 'request',
        status: 'done',
        source: 'added',
        requested_by: 'guest',
        done_at: new Date().toISOString(),
        done_by: `solicitud:${req.code}`,
      })
    }
  }
}

// Word ends that also work after accented letters (JavaScript's \b doesn't).
const END = '(?![a-záéíóúñ])'
const DECLINE = new RegExp(`(^|[^a-záéíóúñ])(no puedo|no voy|no estoy|ocupad[oa]|no alcanzo|imposible|can'?t)${END}`, 'i')
const DONE = new RegExp(`(^|[^a-záéíóúñ])(listo|lista|listos|listas|terminad[oa]|hecho|hecha|ya qued[oó]|ya est[aá]|entregad[oa]s?|done)${END}`, 'i')
const ACCEPT = new RegExp(`(^|[^a-záéíóúñ])(acepto|aceptado|ok|okay|voy|va|s[ií]|claro|enterad[oa]|de acuerdo|en camino|ahorita|ahora voy|yes)${END}`, 'i')

/**
 * ACEPTO / NO PUEDO / LISTO from a staff member who has an open cleaning request (#L1A2 picks one when they have several).
 * A LISTO that names a different room is left for the room-ready handler ("la 3 está lista").
 */
export async function processCleaningStaffReply(
  tenantId: string,
  fromPhone: string,
  text: string,
  wa: { phoneNumberId: string; credentials: EncryptedPayload }
): Promise<{ handled: boolean }> {
  const db = createServiceClient()
  const cleaners = await loadCleaners(db, tenantId)
  const maint = await loadMaint(db, tenantId)
  const people = [...cleaners, ...maint].filter((s) => samePhone(s.phone, fromPhone))
  if (!people.length) return { handled: false }
  const me = people.map((s) => s.id)
  const meName = people[0].name

  // Requests sent to her in the last day: still open, or already taken / finished (to tell her it's taken).
  const { data: recent } = await db
    .from('cleaning_requests')
    .select('*')
    .eq('tenant_id', tenantId)
    .gte('created_at', new Date(Date.now() - 24 * 3600_000).toISOString())
    .order('notified_at', { ascending: false })
  const sentToMe = ((recent ?? []) as RequestRow[]).filter((r) => (r.tried_staff_ids ?? []).some((id) => me.includes(id)) || me.includes(r.assigned_staff_id ?? ''))
  if (!sentToMe.length) return { handled: false }

  const code = text.match(/#?\b(L[0-9A-F]{3})\b/i)?.[1]?.toUpperCase()
  const action = DECLINE.test(text) ? 'decline' : DONE.test(text) ? 'done' : ACCEPT.test(text) ? 'accept' : null


  const first = meName.split(/\s+/)[0]
  const reply = (t: string) => sendWhatsAppMessage(wa.phoneNumberId, wa.credentials, fromPhone, t)
  const open = sentToMe.filter((r) => r.status === 'notified')
  const mineAccepted = sentToMe.filter((r) => r.status === 'accepted' && me.includes(r.assigned_staff_id ?? ''))
  const byCode = code ? sentToMe.find((r) => r.code === code) : undefined

  if (!action) {
    // Free text about a request she has (or was just sent): noted, and the guest hears what they need to.
    const live = sentToMe.filter((r) => ['notified', 'accepted'].includes(r.status) && Date.now() - Date.parse(r.notified_at ?? r.log?.[0]?.at ?? '') < 6 * 3600_000)
    const isMaint = maint.some((m) => me.includes(m.id))
    if (!live.length || text.trim().length < 4) return { handled: false }
    if (isMaint) {
      // Maintenance staff with their own guest tasks open: their free text is about those (handled further on).
      const { count } = await db.from('maintenance_tasks').select('id', { count: 'exact', head: true }).in('assigned_to', me).in('status', ['waiting', 'in_progress']).not('conversation_id', 'is', null)
      if (count) return { handled: false }
    }
    const req = byCode ?? live[0]
    await addLog(db, req, `${meName}: ${text.slice(0, 300)}`)
    if (req.escalation_id) await db.from('escalations').update({ staff_reply: text.slice(0, 1000), replied_at: new Date().toISOString(), replied_by: meName }).eq('id', req.escalation_id)
    let told = false
    if (req.conversation_id) {
      const { relayStaffNoteToGuest } = await import('./escalation-replies')
      told = await relayStaffNoteToGuest(db, tenantId, req.conversation_id, meName, text)
    }
    await reply(told ? `Gracias ${first}, se lo paso al huésped.` : `Gracias ${first}, anotado.`)
    return { handled: true }
  }

  if (action === 'accept') {
    const req = byCode ?? open[0]
    if (!req) {
      // Nothing free: tell her the latest one was already taken.
      const last = sentToMe.find((r) => !me.includes(r.assigned_staff_id ?? ''))
      if (!last) return { handled: false }
      await reply(alreadyTakenText({ takenBy: last.assigned_name, status: last.status }, last.code))
      return { handled: true }
    }
    const r = await acceptRequest(db, req, { id: people.find((p) => cleaners.includes(p as CleaningStaffRow))?.id ?? people[0].id, name: meName })
    if (!r.ok) await reply(alreadyTakenText(r, req.code))
    else if (req.info_only) await reply(`Gracias ${first}, enterado. 🙏`)
    else await reply(`Gracias ${first}, es tuya${req.room_name ? ` (hab. ${req.room_name})` : ''}. Le aviso al huésped. Cuando termines responde LISTO${mineAccepted.length ? ` #${req.code}` : ''} o márcala en «Mis tareas».`)
    return { handled: true }
  }

  if (action === 'decline') {
    const req = byCode ?? open[0]
    if (!req) return { handled: false }
    await addLog(db, req, `${meName} no puede [${me.join(',')}]`)
    if (await isSimpleHotel(db, tenantId)) {
      // Escalón: once everyone it went to has said no — maintenance → first thing in the morning (guest told);
      // cleaning crew → maintenance.
      const declined = new Set((req.log ?? []).flatMap((l) => /no puede \[(.+)\]$/.exec(l.text)?.[1].split(',') ?? []))
      const asked = req.tried_staff_ids ?? []
      if (asked.length && asked.every((id) => declined.has(id))) {
        const tz = await tenantTz(db, tenantId)
        if (req.assigned_kind === 'maintenance') {
          await holdForMorning(db, req, true, tz)
          await reply(`Entendido ${first}. Queda para el equipo de limpieza a primera hora; le aviso al huésped.`)
        } else {
          await addLog(db, req, 'Limpieza no puede; se envía a mantenimiento', { status: 'pending' })
          req.status = 'pending'
          const maint = (await loadMaint(db, tenantId)).filter((s) => s.active && !offToday(s, tz))
          if (maint.length) {
            const people = maint.map((s) => ({ id: s.id, name: s.name, phone: s.phone }))
            for (const p of people) await alertStaff(db, req, p.phone, 'maintenance')
            await addLog(db, req, `Enviada a mantenimiento: ${people.map((p) => p.name).join(', ')}`, { status: 'notified', assigned_kind: 'maintenance', notified_at: new Date().toISOString(), tried_staff_ids: people.map((p) => p.id) })
          } else await holdForMorning(db, req, true, tz)
          await reply(`Entendido ${first}. Se la paso a mantenimiento.`)
        }
        return { handled: true }
      }
    }
    await reply(`Entendido ${first}. Queda para otra persona del equipo.`)
    return { handled: true }
  }

  // LISTO
  let req = byCode ?? mineAccepted[0]
  if (!req) return { handled: false }
  if (!code) {
    // "La 5 está lista" about another room → not this request (the room-ready handler takes it).
    const nums = text.match(/\d+/g) ?? []
    if (nums.length && req.room_name && !nums.some((n) => roomKey(n) === roomKey(req!.room_name))) return { handled: false }
  }
  if (req.status !== 'accepted' || !me.includes(req.assigned_staff_id ?? '')) {
    if (req.status === 'notified') {
      // She did it without accepting first: it's hers.
      const r = await acceptRequest(db, req, { id: people[0].id, name: meName })
      if (!r.ok) {
        await reply(alreadyTakenText(r, req.code))
        return { handled: true }
      }
    } else {
      await reply(alreadyTakenText({ takenBy: req.assigned_name, status: req.status }, req.code))
      return { handled: true }
    }
  }
  await completeRequest(db, req, meName)
  await reply(`¡Gracias ${first}! Le aviso al huésped.`)
  return { handled: true }
}
