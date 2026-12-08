/**
 * Cleaning staff sign in with a username (or an email, if the hotel gave them one). Supabase Auth needs an email, so a
 * plain username maps to an address on a domain the hotel owns; no mail is ever sent there (accounts are created
 * already confirmed, and forgotten passwords are reset by the office).
 */
export const CLEANER_EMAIL_DOMAIN = 'cleaners.soiree.mx'

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

/** "Ana " → "ana"; an email is kept as it is (lowercased). */
export function cleanUsername(v: string): string {
  const t = v.trim().toLowerCase()
  if (t.includes('@')) return EMAIL.test(t) ? t.slice(0, 120) : ''
  return t
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 40)
}

export function cleanerEmail(username: string): string {
  const u = cleanUsername(username)
  return u.includes('@') ? u : `${u}@${CLEANER_EMAIL_DOMAIN}`
}
