import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getChecklists, saveChecklists, type Checklists } from '@/lib/cleaning-checklists'

async function caller() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data: tenantId } = await supabase.rpc('current_tenant_id')
  return tenantId ? { tenantId: tenantId as string, db: createServiceClient() } : null
}

export async function GET() {
  const c = await caller()
  if (!c) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return NextResponse.json({ checklists: await getChecklists(c.db, c.tenantId) })
}

/** { checklists: { checkout: [...], full: [...], half: [...] } } */
export async function PUT(req: Request) {
  const c = await caller()
  if (!c) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const b = (await req.json().catch(() => ({}))) as { checklists?: Partial<Checklists> }
  const clean = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim().slice(0, 120)).filter(Boolean).slice(0, 40) : [])
  const next: Checklists = { checkout: clean(b.checklists?.checkout), full: clean(b.checklists?.full), half: clean(b.checklists?.half) }
  const err = await saveChecklists(c.db, c.tenantId, next)
  if (err) return NextResponse.json({ error: err }, { status: 500 })
  return NextResponse.json({ checklists: next })
}
