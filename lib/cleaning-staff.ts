import { normalizePhone } from './phone'

export interface CleaningStaffInput {
  name?: string
  phone?: string
  language?: string
  work_start?: string
  work_end?: string
  weekly_days_off?: number[]
  unavailable_from?: string | null
  unavailable_until?: string | null
  room_ids?: string[]
  active?: boolean
}

/** Validates and cleans cleaning-staff fields (shared by create and edit). */
export function cleanCleaningStaff(body: CleaningStaffInput, partial: boolean): { values?: Record<string, unknown>; error?: string } {
  const v: Record<string, unknown> = {}
  if (!partial || body.name !== undefined) {
    if (!body.name?.trim()) return { error: 'Full name is required' }
    v.name = body.name.trim()
  }
  if (!partial || body.phone !== undefined) {
    const phone = normalizePhone(body.phone)
    if (phone.length < 8) return { error: 'Enter the full WhatsApp number including country code, e.g. +52 958 123 4567' }
    v.phone = phone
  }
  if (body.language !== undefined) v.language = body.language === 'en' ? 'en' : 'es'
  const time = /^\d{2}:\d{2}$/
  if (body.work_start !== undefined) {
    if (!time.test(body.work_start)) return { error: 'Start time must be HH:MM' }
    v.work_start = body.work_start
  }
  if (body.work_end !== undefined) {
    if (!time.test(body.work_end)) return { error: 'End time must be HH:MM' }
    v.work_end = body.work_end
  }
  if (v.work_start && v.work_end && String(v.work_end) <= String(v.work_start)) return { error: 'Working hours must end after they start' }
  if (body.weekly_days_off !== undefined) v.weekly_days_off = [...new Set(body.weekly_days_off.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))]
  if (body.unavailable_from !== undefined) v.unavailable_from = body.unavailable_from || null
  if (body.unavailable_until !== undefined) v.unavailable_until = body.unavailable_until || null
  if (v.unavailable_from && v.unavailable_until && String(v.unavailable_until) < String(v.unavailable_from)) {
    return { error: '"Days off until" must be on or after "Days off from"' }
  }
  if (body.room_ids !== undefined) v.room_ids = [...new Set((body.room_ids ?? []).map(String).filter(Boolean))].slice(0, 200)
  if (body.active !== undefined) v.active = Boolean(body.active)
  return { values: v }
}
