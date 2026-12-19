import { NextResponse } from 'next/server'
import { pmsCaller } from '@/lib/pms-staff'
import { quoteStay } from '@/lib/pms-quote'

/**
 * Free units and the price of each rate plan per room type, for
 * ?check_in=YYYY-MM-DD&check_out=YYYY-MM-DD. Used by the "New reservation" form.
 */
export async function GET(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const url = new URL(req.url)
  const q = await quoteStay(c.db, c.tenantId, url.searchParams.get('check_in') ?? '', url.searchParams.get('check_out') ?? '')
  if ('error' in q) return NextResponse.json({ error: q.error }, { status: 400 })
  return NextResponse.json(q)
}
