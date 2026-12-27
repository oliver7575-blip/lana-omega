/** The hotels with online check-in, by tenant slug, and what differs between them on the guest's page. Safe for the browser. */
export const CHECKIN_HOTELS = {
  soiree: { name: 'Soirée', base: 'https://admin.soiree.mx', whatsapp: '529581300869', photo: '/checkin/patio.jpg', logo: '/checkin/logo-white.png' },
  lalo: { name: 'Lalo', base: 'https://admin.lalozipo.mx', whatsapp: '31629030860', photo: '/checkin/lalo-print.jpg', logo: '/checkin/lalo-logo.png' },
} as const

export type CheckinHotel = keyof typeof CHECKIN_HOTELS

export const checkinHotel = (slug: unknown): CheckinHotel | null => (typeof slug === 'string' && Object.hasOwn(CHECKIN_HOTELS, slug) ? (slug as CheckinHotel) : null)
