import { guestMessageOnly } from './email-clean'

/**
 * How a saved message reads in the panel: only what was said. Emails are saved with a header line
 * ("[Email from … via Booking.com: subject]" / "[Email sent to …: subject]") and a "Reservation: …" line; those
 * are dropped here, and a guest's email is cut down to what the guest wrote.
 */
export function messageText(content: string | null | undefined): string {
  const raw = String(content ?? '')
  const head = /^\[Email (from|sent to) [^\n]*\]\n/.exec(raw)
  if (!head) return raw
  let body = raw.slice(head[0].length).replace(/^Reservation:[^\n]*\n/, '').replace(/^\s+/, '')
  if (head[1] === 'from') body = guestMessageOnly(body) || body
  return body.trim()
}

/** The platform an email came through ("Booking.com", "Airbnb"), from the header line of a saved guest email. */
export function emailVia(content: string | null | undefined): string | null {
  return /^\[Email from \S+? via ([^:\]]+)/.exec(String(content ?? ''))?.[1]?.trim() ?? null
}
