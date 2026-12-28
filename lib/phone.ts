/**
 * Normalises a phone number to the digits-only form WhatsApp uses
 * (e.g. "+31 6 2903 0860" -> "31629030860").
 *
 * Mexican mobiles can arrive with the legacy "1" after the country code
 * (521 + 10 digits); those are folded to 52 + 10 digits so both forms match.
 */
/** Keys guests without a phone are stored under: "res:<booking>", "ig:<id>", "web:<visitor>". Never a phone number, whatever digits they hold. */
export const isGuestKey = (raw: string | null | undefined) => /^(res|ig|web):/.test((raw ?? '').trim())

export function normalizePhone(raw: string | null | undefined): string {
  if (isGuestKey(raw)) return ''
  let digits = (raw ?? '').replace(/\D/g, '')
  if (digits.startsWith('00')) digits = digits.slice(2)
  if (digits.length === 13 && digits.startsWith('521')) digits = `52${digits.slice(3)}`
  return digits
}

export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizePhone(a)
  return na.length > 0 && na === normalizePhone(b)
}

/**
 * True for the stand-in numbers channels put on a booking when they don't
 * share the real one (Booking.com stopped sending guest phones in Sept 2026):
 * blanks, "N/A", one repeated digit (0000000000) or a counting run (123456789).
 */
export function isPlaceholderPhone(raw: string | null | undefined): boolean {
  const digits = normalizePhone(raw)
  if (digits.length < 8) return true
  if (/^(\d)\1+$/.test(digits)) return true
  if ('1234567890123'.includes(digits) || '9876543210'.includes(digits)) return true
  return false
}

/**
 * WhatsApp business-scoped user ID (BSUID), e.g. "MX.13491208655302741918".
 * Meta sends this instead of a phone number when a guest uses a WhatsApp
 * username and hasn't shared their number with the hotel.
 */
export function isWhatsAppUserId(raw: string | null | undefined): boolean {
  return /^[A-Za-z]{2}\.[A-Za-z0-9.]+$/.test((raw ?? '').trim())
}

/** Addressing for a WhatsApp send: `recipient` for a BSUID, `to` for a phone number. */
export function waAddress(to: string): { to: string } | { recipient: string } {
  if (isGuestKey(to)) throw new Error('This guest has no WhatsApp number yet')
  return isWhatsAppUserId(to) ? { recipient: to.trim() } : { to }
}
