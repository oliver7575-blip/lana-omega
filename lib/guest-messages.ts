import { hotelToday } from './tz'
import { isPlaceholderPhone, normalizePhone } from './phone'
import { linkedPhoneForReservation } from './reservation-link'
import { createServiceClient } from './supabase/service'
import type { EncryptedPayload } from './crypto'
import { CHECKIN_LINK_PURPOSES, getMapping, renderMappedTemplateText, reservationValues, sendMappedTemplate } from './message-templates'
import { ensureConversation, findOrCreateGuest, logLanaMessage } from './guest-records'
import { checkinContact } from './checkin-contact'
import { checkinLink } from './online-checkin'
import { conversationForBooking, mergeBookingGuest } from './email-thread'
import { bookingText, htmlToText, isBookingGuestRelay, renderEmailTemplate, sendTenantEmail } from './email'

export type GuestPurpose = 'new_reservation' | 'arrival_reminder' | 'arrival_time_reminder' | 'post_stay'

// sent_reminders.message_type values — kept stable so past sends still dedupe.
const WHATSAPP_TYPE: Record<GuestPurpose, string> = {
  new_reservation: 'new_reservation',
  arrival_reminder: 'arrival_reminder',
  arrival_time_reminder: 'arrival_time_reminder',
  post_stay: 'post_stay_feedback',
}

export interface GuestReservation {
  reservationID: string
  guestName?: string
  guestPhone?: string
  guestEmail?: string
  startDate?: string
  endDate?: string
  roomTypeName?: string
}

export interface MessagingContext {
  tenantId: string
  tenantName: string
  messageTemplates: unknown
  whatsapp: { phoneNumberId: string; credentials: EncryptedPayload; wabaId?: string } | null
}

export async function loadMessagingContext(tenantId: string): Promise<MessagingContext | null> {
  const supabase = createServiceClient()
  const { data: tenant } = await supabase
    .from('tenants')
    .select('id, name, message_templates')
    .eq('id', tenantId)
    .single()
  if (!tenant) return null

  const { data: wa } = await supabase
    .from('tenant_integrations')
    .select('status, credentials, config')
    .eq('tenant_id', tenantId)
    .eq('integration_type', 'whatsapp')
    .maybeSingle()
  const phoneNumberId = (wa?.config as { phone_number_id?: string } | null)?.phone_number_id
  const wabaId = (wa?.config as { waba_id?: string } | null)?.waba_id

  return {
    tenantId,
    tenantName: tenant.name as string,
    messageTemplates: tenant.message_templates,
    whatsapp:
      wa?.status === 'connected' && wa.credentials && phoneNumberId
        ? { phoneNumberId, credentials: wa.credentials as EncryptedPayload, wabaId }
        : null,
  }
}

/** Reserves a send before it happens so two simultaneous triggers can't both send. False = someone else already has it. */
async function claimSend(tenantId: string, reservationID: string, type: string): Promise<boolean> {
  const { error } = await createServiceClient()
    .from('sent_reminders')
    .insert({ tenant_id: tenantId, reservation_id: reservationID, message_type: type })
  return !error
}

async function releaseSend(tenantId: string, reservationID: string, type: string) {
  await createServiceClient()
    .from('sent_reminders')
    .delete()
    .eq('tenant_id', tenantId)
    .eq('reservation_id', reservationID)
    .eq('message_type', type)
}

export interface ChannelResult {
  sent: boolean
  skipped?: string
  error?: string
}

/**
 * Sends one automated guest message (WhatsApp template + email) for a
 * reservation. Each channel is independent and sent at most once.
 */
export async function sendGuestMessage(
  ctx: MessagingContext,
  purpose: GuestPurpose,
  r: GuestReservation
): Promise<{ whatsapp: ChannelResult; email: ChannelResult }> {
  // What the guest gave in online check-in, for bookings whose reservation system can't hold it.
  const given = await checkinContact(createServiceClient(), ctx.tenantId, r.reservationID)
  if (given) r = { ...r, guestPhone: given.phone ?? r.guestPhone, guestEmail: given.email ?? r.guestEmail }
  // No usable phone on the booking (Booking.com stopped sending them in Sept
  // 2026): use the WhatsApp number the guest linked by quoting this reservation.
  if (!r.guestPhone || isPlaceholderPhone(r.guestPhone)) {
    const linked = await linkedPhoneForReservation(createServiceClient(), ctx.tenantId, r.reservationID)
    r = { ...r, guestPhone: linked ?? undefined }
  }

  const mapping = getMapping(ctx.messageTemplates, purpose)
  const language = mapping?.language ?? 'es_MX'
  const values = reservationValues(r, language, ctx.tenantName)
  if (CHECKIN_LINK_PURPOSES.includes(purpose)) {
    const link = await checkinLink(ctx.tenantId, r.reservationID).catch(() => null)
    if (link) values.checkin_link = link
  }

  // ---- WhatsApp -------------------------------------------------------------
  let whatsapp: ChannelResult
  const waType = WHATSAPP_TYPE[purpose]
  if (!ctx.whatsapp) whatsapp = { sent: false, skipped: 'WhatsApp not connected' }
  else if (!mapping) whatsapp = { sent: false, skipped: 'No WhatsApp template chosen for this message' }
  else if (!r.guestPhone || normalizePhone(r.guestPhone).length < 8) whatsapp = { sent: false, skipped: 'No phone number on the reservation' }
  else if (!(await claimSend(ctx.tenantId, r.reservationID, waType)))
    whatsapp = { sent: false, skipped: 'Already sent' }
  else {
    const res = await sendMappedTemplate(
      ctx.whatsapp.phoneNumberId,
      ctx.whatsapp.credentials,
      r.guestPhone,
      mapping,
      values
    )
    if (!res.success) await releaseSend(ctx.tenantId, r.reservationID, waType)
    if (res.success) {
      const text = ctx.whatsapp.wabaId
        ? await renderMappedTemplateText(ctx.whatsapp.wabaId, ctx.whatsapp.credentials, mapping, values)
        : null
      await recordInConversation(ctx, r, text ?? `[WhatsApp template sent: ${mapping.name}]`)
    }
    whatsapp = { sent: res.success, error: res.error }
  }

  // ---- Email ----------------------------------------------------------------
  let email: ChannelResult
  const emailType = `${waType}_email`
  const { data: tpl } = await createServiceClient()
    .from('email_templates')
    .select('enabled, subject, body_html')
    .eq('tenant_id', ctx.tenantId)
    .eq('purpose', purpose)
    .maybeSingle()

  if (!tpl?.enabled) email = { sent: false, skipped: 'Email turned off for this message' }
  else if (!tpl.subject?.trim() || !tpl.body_html?.trim()) email = { sent: false, skipped: 'Email template is empty' }
  else if (!r.guestEmail) email = { sent: false, skipped: 'No email on the reservation' }
  else if (!(await claimSend(ctx.tenantId, r.reservationID, emailType)))
    email = { sent: false, skipped: 'Already sent' }
  else {
    const res = await sendTenantEmail(
      ctx.tenantId,
      r.guestEmail,
      renderEmailTemplate(tpl.subject, values, false),
      renderEmailTemplate(tpl.body_html, values, true)
    )
    if (!res.success) await releaseSend(ctx.tenantId, r.reservationID, emailType)
    if (res.success) {
      await recordInConversation(ctx, r, `[Email sent to ${r.guestEmail}: ${renderEmailTemplate(tpl.subject, values, false)}]\n\n${(isBookingGuestRelay(r.guestEmail) ? bookingText : htmlToText)(renderEmailTemplate(tpl.body_html, values, true)).slice(0, 6000)}`)
    }
    email = { sent: res.success, error: res.error }
  }

  return { whatsapp, email }
}

/** Whole days from today (hotel-agnostic, UTC) until a YYYY-MM-DD date. */
export function daysUntil(date: string | undefined): number | null {
  if (!date) return null
  const target = Date.parse(`${date.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(target)) return null
  const today = Date.parse(`${hotelToday()}T00:00:00Z`)
  return Math.round((target - today) / 86400000)
}

const INACTIVE_STATUSES = new Set(['canceled', 'cancelled', 'no_show'])
export function isActiveReservation(status: string | undefined): boolean {
  return !INACTIVE_STATUSES.has((status ?? '').toLowerCase())
}

/** Shows an automated message in the guest's conversation in the panel. */
async function recordInConversation(ctx: MessagingContext, r: GuestReservation, text: string) {
  const db = createServiceClient()
  // The message has already gone out: a problem here must not make it look unsent (and be sent again).
  try {
    const c = await conversationForBooking(db, ctx.tenantId, r)
    if (!c) return
    // Remember the booking against the guest too, so Lana recognises them when
    // they answer this message (arrival reminders and post-stay messages used
    // to log the message only, leaving the guest "unknown").
    if (c.channel === 'whatsapp') await linkReservation(db, ctx.tenantId, c.guestId, r)
    await logLanaMessage(db, ctx.tenantId, c.conversationId, text)
  } catch (err) {
    console.error('[guest-messages] sent, but could not be saved in the conversation', r.reservationID, err)
  }
}

/**
 * Saves a booking as the guest's reservation unless they already have one
 * that starts later (a guest keeps one saved reservation; a post-stay
 * message for an old stay must not replace an upcoming booking).
 */
async function linkReservation(
  db: ReturnType<typeof createServiceClient>,
  tenantId: string,
  guestId: string,
  r: GuestReservation & { status?: string }
) {
  const { data: saved } = await db
    .from('guest_reservations')
    .select('confirmation_number, start_date')
    .eq('tenant_id', tenantId)
    .eq('guest_id', guestId)
    .maybeSingle()
  const savedStart = (saved?.start_date as string | null) ?? null
  const thisStart = r.startDate?.slice(0, 10) ?? null
  const keepSaved =
    saved &&
    saved.confirmation_number !== r.reservationID &&
    savedStart !== null &&
    thisStart !== null &&
    savedStart > thisStart
  if (keepSaved) return
  await db.from('guest_reservations').upsert(
    {
      tenant_id: tenantId,
      guest_id: guestId,
      confirmation_number: r.reservationID,
      status: r.status ?? null,
      start_date: thisStart,
      end_date: r.endDate?.slice(0, 10) ?? null,
      room_label: r.roomTypeName ?? null,
      synced_at: new Date().toISOString(),
    },
    { onConflict: 'tenant_id,guest_id' }
  )
}

/**
 * Files a reservation against the guest (matched by phone), so it shows in
 * the panel's Reservations view and Lana knows about it when they write in.
 */
export async function recordReservation(tenantId: string, r: GuestReservation & { status?: string }) {
  if (!r.guestPhone) return
  const db = createServiceClient()
  const guest = await findOrCreateGuest(db, tenantId, r.guestPhone, { name: r.guestName, email: r.guestEmail })
  if (!guest) return
  await db.from('guest_reservations').upsert(
    {
      tenant_id: tenantId,
      guest_id: guest.id,
      confirmation_number: r.reservationID,
      status: r.status ?? null,
      start_date: r.startDate ?? null,
      end_date: r.endDate ?? null,
      room_label: r.roomTypeName ?? null,
      synced_at: new Date().toISOString(),
    },
    { onConflict: 'tenant_id,guest_id' }
  )
  await mergeBookingGuest(db, tenantId, guest.id as string, r.reservationID)
  const conversationId = await ensureConversation(db, tenantId, guest.id as string)
  return conversationId
}
