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
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_all, attrs: string, label: string) => {
      const match = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
      const href = match?.[1] ?? match?.[2] ?? match?.[3] ?? ''
      const title = label.replace(/<[^>]+>/g, '').trim()
      // Only include navigable URLs, not javascript: or empty template links.
      if (!/^(?:https?:\/\/|mailto:|tel:)/i.test(decodeEntities(href))) return label
      return !title || decodeEntities(title) === decodeEntities(href) ? href : title + ': ' + href
    })
    // A list item often begins with a paragraph (e.g. <li><p><strong>Check-in...</strong></p>).
    // Remove only the leading block separators so the bullet stays on the same line as its first text.
    .replace(/(<li\b[^>]*>)(?:\s|<(?:p|div|h[1-6])\b[^>]*>|<br\s*\/?>)+/gi, '$1')
    .replace(/<br\s*\/?>/gi, '\n')
    // Opening tags also separate paragraphs in older templates with missing closing </p>.
    .replace(/<\/?(?:p|div|h[1-6]|ul|ol|blockquote|tr)\b[^>]*>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/li\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/\r\n?/g, '\n')
    .replace(/[\t\u00a0 ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/(^|\n)•(?=\n|$)/g, '$1') // Don't emit a marker for an empty list item.
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Use the actual destination, not the PMS booking source. Normal email addresses retain HTML. */
export function isBookingGuestRelay(address: string): boolean {
  return /^[^\s@<>]+@guest\.booking\.com$/i.test(address.trim())
}

/** Booking.com relay messages have only a text MIME part; ordinary email stays multipart. */
export function emailBodyForRecipients(to: string, html: string, explicitText?: string): { html?: string; text: string } {
  const recipients = to.split(/[,;]/).map((address) => address.trim()).filter(Boolean)
  const text = explicitText ?? htmlToText(html)
  // Mixed recipient lists keep the existing multipart format to avoid breaking direct email recipients.
  return recipients.length > 0 && recipients.every(isBookingGuestRelay) ? { text } : { html, text }
}
