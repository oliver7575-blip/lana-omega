/** Pure text helpers (no server imports) — used by the server and by the Email page. */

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
export function guestMessageOnly(raw: string, maxChars = 1500): string {
  const text = raw.replace(/\r/g, '')
  let msg = ''
  // Booking.com relay: the message sits between "<name> said:" / "<name>:" and the Reply / Responder button.
  const relay = text.match(/(?:You have a new message from a guest|Tienes un mensaje nuevo de un cliente)[^\n]*\n\s*\n[^\n]*(?:said|dijo)?:\s*\n\s*\n([\s\S]*?)\n\s*\n\s*(?:Reply|Responder)\s*\n/i)
  if (relay) msg = relay[1]
  // Airbnb: "NAME / Booker (or Guest) / message … / Reply".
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
