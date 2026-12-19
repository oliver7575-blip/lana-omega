import { NextResponse } from 'next/server'
import { dbError, forbidReadOnly, pmsCaller } from '@/lib/pms-staff'
import { PROFILE_COLS, summarise } from '@/lib/guest-profiles'

/** One guest: profile, all their reservations, their chats, and likely duplicates to merge. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const today = new URL(req.url).searchParams.get('today') || new Date().toISOString().slice(0, 10)
  const { data: p } = await c.db.from('guest_profiles').select(`${PROFILE_COLS}, phone_key`).eq('id', id).eq('tenant_id', c.tenantId).maybeSingle()
  if (!p) return NextResponse.json({ error: 'Guest not found' }, { status: 404 })
  if (p.merged_into) return NextResponse.json({ merged_into: p.merged_into }, { status: 409 })

  const [{ data: res }, { data: chats }, { data: same }] = await Promise.all([
    c.db.from('pms_reservations')
      .select('id, code, status, source, check_in, check_out, adults, children, total, ota_collects, notes, pms_reservation_rooms(pms_room_types(name), pms_rooms(name)), pms_rate_plans(name)')
      .eq('profile_id', id).order('check_in', { ascending: false }),
    p.phone_key
      ? c.db.from('guests').select('id, conversations(id, channel, status, last_message_at)').eq('tenant_id', c.tenantId).like('phone', `%${p.phone_key}`)
      : Promise.resolve({ data: [] as { id: string; conversations: unknown }[] }),
    // Possible duplicates: same name (case-insensitive), not this one.
    c.db.from('guest_profiles').select('id, name, email, phone').eq('tenant_id', c.tenantId).is('merged_into', null).ilike('name', p.name).neq('id', id).limit(10),
  ])
  const conversations = (chats ?? []).flatMap((g) => ((g.conversations ?? []) as { id: string; channel: string; status: string; last_message_at: string }[]))
    .sort((a, b) => (b.last_message_at ?? '').localeCompare(a.last_message_at ?? ''))
  return NextResponse.json({
    guest: p,
    summary: summarise((res ?? []) as { status: string; check_in: string; check_out: string; total: number | null }[], today),
    reservations: res ?? [],
    conversations,
    duplicates: p.name.trim().toLowerCase() === 'guest' ? [] : same ?? [],
  })
}

const TEXT = { name: 120, email: 200, phone: 40, country: 60, language: 10, preferences: 2000, notes: 2000 } as const

/** Edit the profile, or { merge: otherId } to fold another profile into this one. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>

  if (typeof body.merge === 'string') {
    const { error } = await c.db.rpc('pms_merge_profiles', { p_tenant: c.tenantId, p_keep: id, p_drop: body.merge })
    if (error) return dbError(error)
    return NextResponse.json({ ok: true })
  }

  const v: Record<string, unknown> = { updated_at: new Date().toISOString() }
  for (const [k, max] of Object.entries(TEXT)) {
    if (body[k] === undefined) continue
    const s = String(body[k] ?? '').trim().slice(0, max)
    if (k === 'name' && !s) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
    if (k === 'email' && s && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) return NextResponse.json({ error: 'That email address looks wrong' }, { status: 400 })
    v[k] = s || null
  }
  if (Array.isArray(body.tags)) v.tags = Array.from(new Set(body.tags.map((t) => String(t).trim().slice(0, 30)).filter(Boolean))).slice(0, 15)
  if (typeof body.vip === 'boolean') v.vip = body.vip
  if (typeof body.do_not_rebook === 'boolean') v.do_not_rebook = body.do_not_rebook
  const { data, error } = await c.db.from('guest_profiles').update(v).eq('id', id).eq('tenant_id', c.tenantId).is('merged_into', null).select(PROFILE_COLS).maybeSingle()
  if (error) return dbError(error)
  if (!data) return NextResponse.json({ error: 'Guest not found' }, { status: 404 })
  return NextResponse.json({ guest: data })
}
