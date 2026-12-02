import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizePhone } from './phone'

export type IgnoreKind = 'phone' | 'email' | 'instagram'
export interface IgnoredSender {
  id: string
  kind: IgnoreKind
  value: string
  label: string | null
  note: string | null
  created_by: string | null
  created_at: string
}

/** Stored form of a sender: digits for phones, lowercase for emails, the numeric id for Instagram. */
export function normalizeSender(kind: IgnoreKind, raw: string): string {
  const v = raw.trim()
  if (kind === 'email') return v.toLowerCase()
  if (kind === 'instagram') return v.replace(/^ig:/i, '').replace(/^@/, '')
  return normalizePhone(v)
}

/** What a typed value is: an email, an Instagram id (ig:…), otherwise a phone number. */
export function detectKind(raw: string): IgnoreKind {
  const v = raw.trim()
  if (v.includes('@') && !v.startsWith('@')) return 'email'
  if (/^ig:/i.test(v)) return 'instagram'
  return 'phone'
}

const tail = (d: string) => d.slice(-10)
export const samePhoneDigits = (a: string, b: string) => a.length >= 8 && b.length >= 8 && (a === b || tail(a) === tail(b))

/** The hotel's blacklist (small), for matching in code. */
export async function loadIgnored(db: SupabaseClient, tenantId: string): Promise<IgnoredSender[]> {
  const { data } = await db.from('ignored_senders').select('id, kind, value, label, note, created_by, created_at').eq('tenant_id', tenantId).order('created_at', { ascending: false })
  return (data ?? []) as IgnoredSender[]
}

export function matchesIgnored(list: IgnoredSender[], s: { phone?: string | null; email?: string | null; instagramId?: string | null }): boolean {
  const phone = s.phone && !/^(web|ig|res):/.test(s.phone) ? normalizePhone(s.phone) : ''
  const email = (s.email ?? '').trim().toLowerCase()
  const ig = (s.instagramId ?? '').replace(/^ig:/i, '')
  return list.some((i) =>
    i.kind === 'phone' ? Boolean(phone) && samePhoneDigits(i.value, phone) : i.kind === 'email' ? Boolean(email) && i.value === email : Boolean(ig) && i.value === ig
  )
}

/** True when a message from this sender must be dropped. Never throws: on any error the message goes through. */
export async function isIgnoredSender(db: SupabaseClient, tenantId: string, s: { phone?: string | null; email?: string | null; instagramId?: string | null }): Promise<boolean> {
  try {
    return matchesIgnored(await loadIgnored(db, tenantId), s)
  } catch {
    return false
  }
}

/** The identifiers by which a guest can be ignored. */
export function sendersForGuest(g: { phone: string | null; email: string | null }): { kind: IgnoreKind; value: string }[] {
  const out: { kind: IgnoreKind; value: string }[] = []
  const phone = g.phone ?? ''
  if (phone.startsWith('ig:')) out.push({ kind: 'instagram', value: normalizeSender('instagram', phone) })
  else if (phone && !/^(web|res):/.test(phone) && normalizePhone(phone).length >= 8) out.push({ kind: 'phone', value: normalizePhone(phone) })
  if (g.email && g.email.includes('@')) out.push({ kind: 'email', value: g.email.trim().toLowerCase() })
  return out
}
