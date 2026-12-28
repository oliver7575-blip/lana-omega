/** Pure text helpers (no server imports) — used by the server and by the Email page. */
import { readAirbnbChat } from './airbnb-chat'

/** Senders whose mail is a platform's relay wrapper around the guest's message. */
export function isPlatformRelay(from: string | null | undefined): boolean {
  const a = (from ?? '').toLowerCase()
  return /@guest\.(booking|airbnb)\.com$/.test(a) || a.includes('airbnb.com') || a.includes('lodgify') || a.includes('booking.com') || a.includes('expedia') || a.includes('vrbo')
}

/** Lines that are only a link, a tracking pixel or a bracketed link. */
const NOISE_LINE = /^(?:\[?https?:\/\/\S*\]?\.?|%opentrack%|\[email_opened_tracking_pixel[^\]]*\]?|[A-Za-z0-9%&=_.\-/+]{40,})$/i

/** Where a platform's own footer / booking summary starts: everything after it is boilerplate. */
const FOOTER_CUTS = [
  /^\s*(?:Reply|Responder)\s*$/im,
  /^\s*You can also respond by replying/im,
  /^\s*Reservation Details\s*$/im,
  /^\s*©\s*Copyright\s+Booking\.com/im,
  /^\s*This email was sent by /im,
  /^\s*Get the app\.?\s*$/im,
  /^\s*Airbnb (?:Ireland|Inc|Payments)\b/im,
  /^\s*Update your email preferences/im,
  /^\s*For your protection and safety/im,
  /^\s*Right now you.re subscribed/im,
]

/**
 * Only what the guest actually wrote: Booking.com / Airbnb relay wrappers (reply instructions, booking details,
 * links, tracking, legal footer) and the quoted earlier messages / signatures of ordinary emails are cut away,
 * so the thread stays short and readable.
 */
export function guestMessageOnly(raw: string, maxChars = 6000): string {
  const text = raw.replace(/\r/g, '')
  let msg = ''
  // Booking.com relay: the message sits between "<name> said:" / "<name>:" and the Reply / Responder button.
  const relay = text.match(/(?:You have a new message from a guest|Tienes un mensaje nuevo de un cliente)[^\n]*\n\s*\n[^\n]*(?:said|dijo)?:\s*\n\s*\n([\s\S]*?)\n\s*\n\s*(?:Reply|Responder)\s*\n/i)
  if (relay) msg = relay[1]
  // Airbnb: "NAME / Booker (or Guest) / message … / Reply", in the account's language.
  if (!msg) msg = readAirbnbChat({ body: text })?.text ?? ''
  if (!msg) {
    const abnb = text.match(/\n[ \t]*(?:Booker|Guest|Huésped|Hu[ée]sped|Anfitri[óo]n|Host)[ \t]*\n\s*\n?([\s\S]*?)\n\s*(?:Reply|Responder)[ \t]*\n/i)
    if (abnb) msg = abnb[1]
  }
  if (!msg) {
    msg = text
    // Ordinary emails: stop at the quoted history or a signature, or at a platform's footer.
    const cuts = [
      /^\s*On .{5,200}wrote:\s*$/im,
      /^\s*El .{5,200}escribi[óo]:\s*$/im,
      /^\s*-{2,}\s*(?:Original Message|Mensaje original|Forwarded message)[^\n]*$/im,
      /^\s*_{5,}\s*$/m,
      /^\s*(?:From|De|Von):\s.+\n\s*(?:Sent|Enviado|Date|Fecha):/im,
      /^\s*>/m,
      /^\s*Sent from my (?:iPhone|iPad|Android|Galaxy)[^\n]*$/im,
      /^\s*Enviado desde mi [^\n]*$/im,
      /^\s*Get Outlook for [^\n]*$/im,
      ...FOOTER_CUTS,
    ]
    let end = msg.length
    for (const re of cuts) {
      const m = re.exec(msg)
      if (m && m.index < end) end = m.index
    }
    msg = msg.slice(0, end)
  }
  msg = msg
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => !NOISE_LINE.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!msg) return raw.replace(/\s+/g, ' ').trim().slice(0, 300)
  return msg.length > maxChars ? `${msg.slice(0, maxChars).trimEnd()}…` : msg
}

/**
 * Which reservation a relayed email is about, in one line (booking number, dates, listing) — read from the
 * wrapper that guestMessageOnly cuts away. Null when the email doesn't carry it.
 */
export function relaySummary(raw: string): string | null {
  const t = raw.replace(/\r/g, '')
  const parts: string[] = []
  // Booking.com
  const num = t.match(/(?:Confirmation number|Booking Number|N[úu]mero de confirmaci[óo]n|N[úu]mero de reserva):?\s*\n?\s*(\d{6,})/i)?.[1]
  const cin = t.match(/Check-?in:\s*\n\s*([^\n]+)/i)?.[1]?.trim()
  const cout = t.match(/Check-?out:\s*\n\s*([^\n]+)/i)?.[1]?.trim()
  const prop = t.match(/(?:Property Name|Nombre del establecimiento):\s*\n\s*([^\n]+)/i)?.[1]?.trim()
  if (num && (cin || cout || /Reservation Details|Datos de la reserva/i.test(t))) {
    parts.push(`Booking.com ${num}`)
    if (cin && cout) parts.push(`${cin} → ${cout}`)
    if (prop) parts.push(prop)
    return parts.join(' · ')
  }
  // Booking.com in a language whose labels we don't know: the check-in / check-out lines still say so.
  if (cin && cout) return `Booking.com${num ? ` ${num}` : ''} · ${cin} → ${cout}${prop ? ` · ${prop}` : ''}`
  // Airbnb
  const chat = readAirbnbChat({ body: t })
  const listing = t.match(/^\s*(?:RESERVA DE|CONSULTA SOBRE|OFERTA ESPECIAL PARA) «([^»\n]+)»/m)?.[1]?.trim() ?? t.match(/(?:RESERVATION FOR|RESERVACIÓN PARA|ENQUIRY FOR|PRE-APPROVAL FOR) ([^\n]+?),\s*\d{1,2}\s*(?:[–-]|[A-Z]{3})/i)?.[1]?.trim()
  const dates = t.match(/\n[ \t]*(\d{1,2} (?:de )?[A-Za-z]+ (?:de )?\d{4})[ \t]{2,}(\d{1,2} (?:de )?[A-Za-z]+ (?:de )?\d{4})/)
  const code = t.match(/\b(H[A-Z0-9]{9})\b/)?.[1]
  const short = t.match(/RESERVATION FOR [^\n]*?,\s*(\d{1,2}\s*[A-Z]{0,3}\s*[–-]\s*\d{1,2}\s*[A-Z]{3})/i)?.[1]
  if (listing || dates) {
    parts.push('Airbnb' + (chat?.kind === 'enquiry' || /^\s*(?:CONSULTA SOBRE|OFERTA ESPECIAL|ENQUIRY FOR|PRE-APPROVAL FOR)/m.test(t) ? ' enquiry (not booked yet)' : code ? ` ${code}` : ''))
    if (dates) parts.push(`${dates[1]} → ${dates[2]}`)
    else if (short) parts.push(short)
    if (listing) parts.push(listing.length > 60 ? `${listing.slice(0, 57)}…` : listing)
    return parts.join(' · ')
  }
  return null
}
