import type { SupabaseClient } from '@supabase/supabase-js'
import { loadMessagingContext } from './guest-messages'
import { getMapping, reservationValues, sendMappedTemplate } from './message-templates'
import { htmlToText, renderEmailTemplate, sendTenantEmail } from './email'
import { sendWhatsAppMessage } from './whatsapp-send'
import { whatsappWindowOpen } from './hello-template'
import { ensureConversation, findGuestByPhone, findOrCreateGuest, logLanaMessage } from './guest-records'
import { isPlaceholderPhone, normalizePhone } from './phone'

export interface PayLinkStay {
  code: string; guestName: string; email: string | null; phone: string | null; country: string | null
  checkIn: string; checkOut: string; roomType: string
}

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN`

/** Spanish for Mexican / Spanish-speaking guests (by phone prefix or country), English otherwise. */
function spanish(s: PayLinkStay): boolean {
  const c = (s.country ?? '').toLowerCase()
  if (/m[eé]xico|^mx$|espa[nñ]a|spain|argentin|colombi|chile|per[uú]|guatemal|venezuel|ecuador|uruguay|costa rica|cuba|bolivia|paraguay|hondur|salvador|nicaragu|panam/.test(c)) return true
  const p = normalizePhone(s.phone ?? '')
  return !c && p.startsWith('52')
}

/**
 * Sends a deposit / balance payment link to the guest on every channel on file:
 *  - Email: the "Payment link email" template (Templates → Payment links).
 *  - WhatsApp: a normal message when the guest wrote in the last 24 hours; otherwise the approved
 *    "Payment link" Meta template (Templates → Payment links), because WhatsApp blocks free text then.
 */
export async function sendPaymentLink(db: SupabaseClient, tenantId: string, stay: PayLinkStay, kind: 'deposit' | 'balance', amount: number, url: string):
  Promise<{ channels: string[]; problems: string[] }> {
  const ctx = await loadMessagingContext(tenantId)
  if (!ctx) return { channels: [], problems: ['Hotel not found'] }
  const es = spanish(stay)
  const kindLabel = kind === 'deposit' ? (es ? 'depósito' : 'deposit') : (es ? 'saldo' : 'balance')
  const channels: string[] = []
  const problems: string[] = []
  const log: string[] = []
  const phone = stay.phone && !isPlaceholderPhone(stay.phone) && normalizePhone(stay.phone).length >= 8 ? stay.phone : null
  const known = phone ? await findGuestByPhone(db, tenantId, phone) : null
  let conversationId = known ? await ensureConversation(db, tenantId, known.id as string) : null

  // ---- WhatsApp ----
  if (!phone) problems.push('no WhatsApp number on the reservation')
  else if (!ctx.whatsapp) problems.push('WhatsApp is not connected')
  else {
    const open = conversationId ? (await whatsappWindowOpen(db, conversationId)).open : false
    const first = stay.guestName.trim().split(/\s+/)[0] ?? ''
    let res: { success: boolean; error?: string }
    let text: string
    if (open) {
      text = es
        ? `Hola ${first}, aquí tienes el enlace para pagar tu ${kindLabel} de ${money(amount)} (reserva ${stay.code}):\n${url}`
        : `Hi ${first}, here is the link to pay your ${kindLabel} of ${money(amount)} (booking ${stay.code}):\n${url}`
      res = await sendWhatsAppMessage(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, phone, text)
    } else {
      const mapping = getMapping(ctx.messageTemplates, 'payment_link')
      if (!mapping) {
        res = { success: false, error: 'the guest has not written in 24 hours and no "Payment link" WhatsApp template is chosen (Templates → Payment links)' }
        text = ''
      } else {
        const values = {
          ...reservationValues({ reservationID: stay.code, guestName: stay.guestName, startDate: stay.checkIn, endDate: stay.checkOut, roomTypeName: stay.roomType }, mapping.language, ctx.tenantName),
          payment_kind: mapping.language.startsWith('es') ? (kind === 'deposit' ? 'depósito' : 'saldo') : kind,
          amount: money(amount), payment_link: url,
        }
        res = await sendMappedTemplate(ctx.whatsapp.phoneNumberId, ctx.whatsapp.credentials, phone, mapping, values)
        text = `[WhatsApp template sent: ${mapping.name} — ${kind} link ${money(amount)}]\n${url}`
      }
    }
    if (res.success) { channels.push('WhatsApp'); log.push(text) }
    else problems.push(`WhatsApp: ${res.error ?? 'send failed'}`)
  }

  // ---- Email ----
  if (!stay.email) problems.push('no email on the reservation')
  else {
    const { data: tpl } = await db.from('email_templates').select('enabled, subject, body_html').eq('tenant_id', tenantId).eq('purpose', 'payment_link').maybeSingle()
    if (!tpl?.enabled || !tpl.subject?.trim() || !tpl.body_html?.trim()) problems.push('the payment link email is turned off (Templates → Payment links)')
    else {
      const values = {
        ...reservationValues({ reservationID: stay.code, guestName: stay.guestName, startDate: stay.checkIn, endDate: stay.checkOut, roomTypeName: stay.roomType }, es ? 'es_MX' : 'en_US', ctx.tenantName),
        payment_kind: kind === 'deposit' ? 'Depósito / Deposit' : 'Saldo / Balance',
        amount: money(amount), payment_link: url,
      }
      const subject = renderEmailTemplate(tpl.subject, values, false)
      const html = renderEmailTemplate(tpl.body_html, values, true)
      const res = await sendTenantEmail(tenantId, stay.email, subject, html)
      if (res.success) { channels.push('email'); log.push(`[Email sent to ${stay.email}: ${subject}]\n\n${htmlToText(html).slice(0, 3000)}`) }
      else problems.push(`Email: ${res.error ?? 'send failed'}`)
    }
  }

  // Keep a record in the guest's conversation (Inbox).
  if (log.length && phone) {
    if (!conversationId) {
      const guest = known ?? (await findOrCreateGuest(db, tenantId, phone, { name: stay.guestName, email: stay.email ?? undefined }))
      conversationId = guest ? await ensureConversation(db, tenantId, guest.id as string) : null
    }
    if (conversationId) for (const l of log) await logLanaMessage(db, tenantId, conversationId, l)
  }
  return { channels, problems }
}
