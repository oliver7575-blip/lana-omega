import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { senhubFor, cfdiFile } from '@/lib/senhub'

/** The guest's (or staff's) PDF / XML of a stamped factura, by its private token. */
export async function GET(_req: Request, ctx: { params: Promise<{ token: string; file: string }> }) {
  const { token, file } = await ctx.params
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token) || (file !== 'pdf' && file !== 'xml')) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const db = createServiceClient()
  const { data } = await db.from('cfdi_requests').select('tenant_id, uuid, status').eq('token', token).maybeSingle()
  if (!data?.uuid || data.status !== 'stamped') return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const conn = await senhubFor(data.tenant_id as string)
  if (!conn) return NextResponse.json({ error: 'Invoicing not connected' }, { status: 503 })
  const res = await cfdiFile(conn, data.uuid as string, file)
  if (!res.ok) return NextResponse.json({ error: `Could not fetch the ${file.toUpperCase()}` }, { status: 502 })
  return new NextResponse(res.body, {
    headers: {
      'Content-Type': file === 'pdf' ? 'application/pdf' : 'application/xml',
      'Content-Disposition': `inline; filename="factura-${data.uuid}.${file}"`,
    },
  })
}
