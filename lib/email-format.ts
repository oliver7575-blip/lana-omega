/** Shared, dependency-free formatting for the email sender and template preview. */
function decodeEntities(value: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, entity: string) => {
    const key = entity.toLowerCase()
    if (key in named) return named[key]
    const n = key.startsWith('#x') ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10)
    return Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
      ? String.fromCodePoint(n) : whole
  })
}

/** Converts the supported email-template HTML to readable text without hard-wrapping paragraphs. */
export function htmlToText(html: string): string {
  return decodeEntities(html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/\s*\r?\n\s*/g, ' ')
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>([.,:;]?)/gi, (_all, attrs: string, label: string, punct: string) => {
      const match = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
      const href = match?.[1] ?? match?.[2] ?? match?.[3] ?? ''
      const title = label.replace(/<[^>]+>/g, '').trim()
      // Only include navigable URLs, not javascript: or empty template links.
      if (!/^(?:https?:\/\/|mailto:|tel:)/i.test(decodeEntities(href))) return label + punct
      // "Label: url" already carries the colon, so a colon or full stop right after the link is dropped.
      return !title || decodeEntities(title) === decodeEntities(href) ? href + punct : title + ': ' + href
    })
    .replace(/<br\s*\/?>/gi, '\n')
    // Inline tags styled as blocks (a label and a value stacked in a box) must not run together.
    .replace(/<(?:span|strong|b|em|i|small|label)\b[^>]*display\s*:\s*block[^>]*>/gi, (m) => '\n' + m)
    // Opening tags also separate paragraphs in older templates with missing closing </p>.
    .replace(/<\/?(?:p|div|h[1-6]|ul|ol|blockquote|tr)\b[^>]*>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/li\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/\r\n?/g, '\n')
    .replace(/[\t\u00a0 ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    // A list item that starts with a paragraph (<li><p>…</p></li>) would leave a bullet alone on its line: join it to its text,
    // and drop a bullet that has nothing after it.
    .replace(/•[ \n]+(?=[^•\s])/g, '• ')
    .replace(/(^|\n)•[ \n]*(?=\n|$|•)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Use the actual destination, not the PMS booking source. Normal email addresses retain HTML. */
export function isBookingGuestRelay(address: string): boolean {
  return /^[^\s@<>]+@guest\.booking\.com$/i.test(address.trim())
}

/** The plain version for Booking.com guests: every link once. A link repeated further down is dropped, its text stays. */
export function bookingText(html: string): string {
  const seenUrls = new Set<string>()
  const seenLines = new Set<string>()
  const urlOf = (line: string) => /(https?:\/\/[^\s)]+)/.exec(line)?.[1]?.replace(/[.,;:]+$/, '').toLowerCase()
  return htmlToText(html)
    .split('\n')
    .flatMap((line) => {
      const url = urlOf(line)
      if (!url) return [line]
      if (!seenUrls.has(url)) {
        seenUrls.add(url)
        seenLines.add(line.trim())
        return [line]
      }
      // The same button repeated further down goes completely; a link inside another sentence keeps its words.
      if (seenLines.has(line.trim())) return []
      return [line.replace(/(?::[ \t]*)?https?:\/\/[^\s)]+/, '')]
    })
    .join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Booking.com relay messages have only a text MIME part; ordinary email stays multipart. */
export function emailBodyForRecipients(to: string, html: string, explicitText?: string): { html?: string; text: string } {
  const recipients = to.split(/[,;]/).map((address) => address.trim()).filter(Boolean)
  const relay = recipients.length > 0 && recipients.every(isBookingGuestRelay)
  const text = explicitText ?? (relay ? bookingText(html) : htmlToText(html))
  // Mixed recipient lists keep the existing multipart format to avoid breaking direct email recipients.
  return relay ? { text } : { html, text }
}
