/**
 * The hotel's own booking address, e.g. book.escalon.mx, set in Vercel as
 *   BOOKING_DOMAINS = "book.escalon.mx=escalon, reservar.escalon.mx=escalon"
 * On that address the booking page is at "/" (and the confirmation at "/done").
 */
export function bookingDomains(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (process.env.BOOKING_DOMAINS ?? '').split(',')) {
    const [host, slug] = part.split('=').map((x) => x?.trim().toLowerCase())
    if (host && slug && /^[a-z0-9-]+$/.test(slug)) out[host.replace(/^https?:\/\//, '').replace(/\/.*$/, '')] = slug
  }
  return out
}

/** The slug served on this host, or null when it is not a booking domain. */
export function bookingSlugForHost(host: string | null | undefined): string | null {
  const h = (host ?? '').toLowerCase().split(':')[0]
  return bookingDomains()[h] ?? null
}

/** Public base for a hotel's booking page: its own domain when it has one, else the app address. */
export function bookingBase(slug: string, requestHost: string | null | undefined, appHost: string): { base: string; ownDomain: boolean } {
  const h = (requestHost ?? '').toLowerCase().split(':')[0]
  if (h && bookingSlugForHost(h) === slug) return { base: `https://${h}`, ownDomain: true }
  return { base: `https://${appHost}/book/${slug}`, ownDomain: false }
}
