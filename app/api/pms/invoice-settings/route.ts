import { NextResponse } from 'next/server'
import { dbError, forbidReadOnly, pmsCaller } from '@/lib/pms-staff'
import { issuerFor } from '@/lib/pms-invoice'

/** The hotel's details printed on invoices (stored in tenants.booking_config.invoice_issuer). */
export async function GET() {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const { issuer } = await issuerFor(c)
  return NextResponse.json({ issuer })
}

const FIELDS = { name: 120, legal_name: 160, rfc: 20, address: 400, email: 200, phone: 40, footer: 600 } as const

export async function PATCH(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const issuer: Record<string, string> = {}
  for (const [k, max] of Object.entries(FIELDS)) {
    const v = typeof body[k] === 'string' ? (body[k] as string).trim().slice(0, max) : ''
    if (v) issuer[k] = k === 'rfc' ? v.toUpperCase() : v
  }
  const { data: t } = await c.db.from('tenants').select('booking_config').eq('id', c.tenantId).single()
  const cfg = { ...((t?.booking_config ?? {}) as Record<string, unknown>), invoice_issuer: issuer }
  const { error } = await c.db.from('tenants').update({ booking_config: cfg }).eq('id', c.tenantId)
  if (error) return dbError(error)
  return NextResponse.json({ issuer })
}
