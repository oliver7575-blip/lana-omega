/**
 * Cleaning staff sign in with a username, not an email. Supabase Auth needs an email, so each username maps to an
 * address on a domain the hotel owns; no mail is ever sent there (accounts are created already confirmed, and
 * forgotten passwords are reset by the office).
 */
export const CLEANER_EMAIL_DOMAIN = 'cleaners.soiree.mx'

export function cleanUsername(v: string): string {
  return v
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 40)
}

export function cleanerEmail(username: string): string {
  return `${cleanUsername(username)}@${CLEANER_EMAIL_DOMAIN}`
}
