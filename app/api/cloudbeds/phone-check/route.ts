import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { missingPhoneCheck } from '@/lib/cloudbeds-ops'
import { localDate } from '@/lib/tz'

export const maxDuration = 60

/** Staff-only, read-only: how many upcoming bookings lack a guest phone, and whether Cloudbeds has one on the guest profile. */
export async function GET() {
  const c = await cloudbedsForCaller()
  if ('error' in c) return c.error
  try {
    return NextResponse.json(await missingPhoneCheck(c.cb, localDate(new Date(), 'America/Mexico_City')))
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Cloudbeds error' }, { status: 502 })
  }
}
