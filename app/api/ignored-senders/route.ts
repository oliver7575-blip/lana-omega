import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { detectKind, loadIgnored, normalizeSender, sendersForGuest, type IgnoreKind } from '@/lib/ignored-senders'

async function staffContext() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return null
  const { data: staff } = await supabase.from('staff_users').select('id, tenant_id, email').eq('auth_uid', user.id).single()
  if (!staff) return null
  return { supabase, tenantId: staff.tenant_id as string, who: (staff.email as string) ?? 'staff' }
}

/** The hotel's blacklist. */
export async function GET() {
  const c = await staffContext()
  if (!c) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return NextResponse.json({ items: await loadIgnored(createServiceClient(), c.tenantId) })
}

/** Add to the blacklist: either the sender of a conversation ({conversationId}) or a typed value ({value, label}). */
export async function POST(request: Request) {
  const c = await staffContext()
  if (!c) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = createServiceClient()
  const body = (await request.json().catch(() => ({}))) as { conversationId?: string; value?: string; label?: string; note?: string }

  if (body.conversationId) {
    // RLS limits this read to the signed-in staff member's hotel.
    const { data: conv } = await c.supabase.from('conversations').select('id, guest_id').eq('id', body.conversationId).single()
    if (!conv?.guest_id) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
    const { data: guest } = await c.supabase.from('guests').select('id, name, phone, email').eq('id', conv.guest_id).single()
    if (!guest) return NextResponse.json({ error: 'Guest not found' }, { status: 404 })
    const senders = sendersForGuest({ phone: guest.phone as string | null, email: guest.email as string | null })
    if (senders.length === 0) return NextResponse.json({ error: 'This sender has no phone number, email address or Instagram account to ignore.' }, { status: 400 })
    const label = (guest.name as string | null)?.trim() || null
    await db.from('ignored_senders').upsert(
      senders.map((s) => ({ tenant_id: c.tenantId, kind: s.kind, value: s.value, label, created_by: c.who })),
      { onConflict: 'tenant_id,kind,value', ignoreDuplicates: true }
    )
    // Everything this person already sent leaves the panel (closed conversations are never listed).
    const { data: closed } = await db.from('conversations').update({ status: 'closed' }).eq('tenant_id', c.tenantId).eq('guest_id', guest.id).neq('status', 'closed').select('id')
    return NextResponse.json({ ok: true, ignored: senders, closed: closed?.length ?? 0 })
  }

  const raw = (body.value ?? '').trim()
  if (!raw) return NextResponse.json({ error: 'Enter a phone number, email address or ig:… id' }, { status: 400 })
  const kind = detectKind(raw)
  const value = normalizeSender(kind, raw)
  if (!value || (kind === 'phone' && value.length < 8)) return NextResponse.json({ error: 'That does not look like a phone number or email address' }, { status: 400 })
  const { error } = await db.from('ignored_senders').upsert({ tenant_id: c.tenantId, kind, value, label: body.label?.trim() || null, note: body.note?.trim() || null, created_by: c.who }, { onConflict: 'tenant_id,kind,value' })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}

/** Edit an entry: its name, note, or the number/address itself. */
export async function PATCH(request: Request) {
  const c = await staffContext()
  if (!c) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = (await request.json().catch(() => ({}))) as { id?: string; label?: string | null; note?: string | null; value?: string }
  if (!body.id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
  const patch: Record<string, unknown> = {}
  if (body.label !== undefined) patch.label = body.label?.trim() || null
  if (body.note !== undefined) patch.note = body.note?.trim() || null
  if (body.value !== undefined) {
    const raw = body.value.trim()
    const kind: IgnoreKind = detectKind(raw)
    const value = normalizeSender(kind, raw)
    if (!value || (kind === 'phone' && value.length < 8)) return NextResponse.json({ error: 'That does not look like a phone number or email address' }, { status: 400 })
    patch.kind = kind
    patch.value = value
  }
  const { error } = await createServiceClient().from('ignored_senders').update(patch).eq('id', body.id).eq('tenant_id', c.tenantId)
  if (error) return NextResponse.json({ error: error.code === '23505' ? 'That sender is already on the list' : error.message }, { status: error.code === '23505' ? 409 : 500 })
  return NextResponse.json({ ok: true })
}

/** Remove from the blacklist. */
export async function DELETE(request: Request) {
  const c = await staffContext()
  if (!c) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { id } = (await request.json().catch(() => ({}))) as { id?: string }
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
  const { error } = await createServiceClient().from('ignored_senders').delete().eq('id', id).eq('tenant_id', c.tenantId)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
