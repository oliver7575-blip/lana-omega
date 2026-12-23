import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

const ISO = /^\d{4}-\d{2}-\d{2}$/

/** Adds someone to the waitlist by hand (staff). Name, arrival date and an email or phone are required. */
export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const b = (await request.json().catch(() => ({}))) as { full_name?: string; email?: string; phone?: string; check_in?: string; check_out?: string; notes?: string }
  const name = (b.full_name ?? '').trim()
  const email = (b.email ?? '').trim()
  const phone = (b.phone ?? '').trim()
  if (!name) return NextResponse.json({ error: 'Enter the guest\'s name' }, { status: 400 })
  if (!ISO.test(b.check_in ?? '')) return NextResponse.json({ error: 'Pick the arrival date' }, { status: 400 })
  if (b.check_out && (!ISO.test(b.check_out) || b.check_out <= b.check_in!)) return NextResponse.json({ error: 'Departure must be after arrival' }, { status: 400 })
  if (!email && !phone) return NextResponse.json({ error: 'Add an email or a phone number' }, { status: 400 })
  const { data: tenantId } = await supabase.rpc('current_tenant_id')
  const { data, error } = await supabase.from('waitlist_entries').insert({
    tenant_id: tenantId, full_name: name, email: email || null, phone: phone || null,
    check_in: b.check_in, check_out: b.check_out || null,
    date_requested: b.check_out ? `${b.check_in} → ${b.check_out}` : b.check_in!,
    notes: (b.notes ?? '').trim() || null,
  }).select('*').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ entry: data })
}

export async function GET() {
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { data: entries, error } = await supabase
    .from('waitlist_entries')
    .select('*')
    .order('created_at', { ascending: false })

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ entries: entries ?? [] })
}

/** Deletes one waitlist entry (staff only; the database limits it to this hotel's entries). */
export async function DELETE(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const id = new URL(request.url).searchParams.get('id') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: 'Unknown entry' }, { status: 400 })
  }

  const { data, error } = await supabase.from('waitlist_entries').delete().eq('id', id).select('id')
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  if (!data?.length) {
    return NextResponse.json({ error: 'Entry not found' }, { status: 404 })
  }
  return NextResponse.json({ ok: true })
}
