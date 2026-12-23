import { loadIgnored, matchesIgnored } from '@/lib/ignored-senders'
import { createServiceClient } from '@/lib/supabase/service'
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { readIds } from '@/lib/item-reads'

const CATEGORIES = ['inquiry', 'reservation', 'billing', 'job', 'sales', 'other', 'automated', 'review']

/** Sorted incoming emails (everything except reviews; automated mail only on request). */
export async function GET(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const showAutomated = new URL(request.url).searchParams.get('automated') === '1'
  let q = supabase
    .from('inbound_emails')
    .select('id, from_email, from_name, subject, body_text, received_at, category, summary, status, action, action_detail, reply_text, reply_status, reply_detail')
    .neq('category', 'review')
    .eq('folder', 'inbox')
    .order('received_at', { ascending: false })
    .limit(300)
  if (!showAutomated) q = q.neq('category', 'automated')
  const { data: staff } = await supabase.from('staff_users').select('id').eq('auth_uid', user.id).single()
  const [{ data, error }, { data: state }, reads] = await Promise.all([
    q,
    supabase.from('email_poll_state').select('last_polled_at, last_error').maybeSingle(),
    staff ? readIds(supabase, staff.id as string, 'email') : Promise.resolve(new Set<string>()),
  ])
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const { data: atts } = (data ?? []).length
    ? await supabase.from('inbound_email_attachments').select('id, email_id, filename, content_type, size_bytes, inline').in('email_id', (data ?? []).map((e) => e.id as string))
    : { data: [] }
  const byEmail = new Map<string, { id: string; filename: string; content_type: string | null; size_bytes: number | null }[]>()
  for (const a of atts ?? []) {
    // Small inline pictures are signature logos and tracking pixels: not worth listing.
    if (a.inline && (a.size_bytes ?? 0) < 30_000) continue
    const list = byEmail.get(a.email_id as string) ?? []
    list.push({ id: a.id as string, filename: a.filename as string, content_type: a.content_type as string | null, size_bytes: a.size_bytes as number | null })
    byEmail.set(a.email_id as string, list)
  }
  // Blacklisted senders (Settings → Ignored senders) never show here.
  const { data: tenantRow } = staff ? await supabase.from('staff_users').select('tenant_id').eq('id', staff.id as string).single() : { data: null }
  const ignored = tenantRow ? await loadIgnored(createServiceClient(), tenantRow.tenant_id as string).catch(() => []) : []
  const { data: offRows } = tenantRow ? await createServiceClient().from('email_lana_off').select('address').eq('tenant_id', tenantRow.tenant_id as string) : { data: [] }
  const lanaOff = new Set((offRows ?? []).map((r) => String(r.address)))
  const emails = (data ?? [])
    .filter((e) => !matchesIgnored(ignored, { email: e.from_email as string | null }))
    .map((e) => ({ ...e, lana_off: lanaOff.has(String(e.from_email ?? '').toLowerCase()), read: reads.has(e.id as string), attachments: byEmail.get(e.id as string) ?? [] }))
  return NextResponse.json({ emails, lastChecked: state?.last_polled_at ?? null, lastError: state?.last_error ?? null })
}


/** Keeps an email's complaint escalation (Needs me) in step with the email being handled / reopened. */
async function syncEscalations(supabase: Awaited<ReturnType<typeof createClient>>, emailIds: string[], status: string | undefined, by: string) {
  if (status !== 'done' && status !== 'new') return
  const { data: mails } = await supabase.from('inbound_emails').select('message_id').in('id', emailIds)
  const mids = (mails ?? []).map((m) => m.message_id as string).filter(Boolean)
  if (!mids.length) return
  const patch = status === 'done' ? { handled_at: new Date().toISOString(), handled_by: by, status: 'read' } : { handled_at: null, handled_by: null }
  const q = supabase.from('escalations').update(patch).in('email_reply->>messageId', mids)
  await (status === 'done' ? q.is('handled_at', null) : q.not('handled_at', 'is', null))
}

/** Mark handled / new, or move to another category (staff correcting the sorting). */
export async function PATCH(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = (await request.json()) as { id?: string; ids?: string[]; status?: string; category?: string }

  // Bulk status change (select-all / select-some, then "Mark handled" or "Move back to To handle").
  if (Array.isArray(body.ids)) {
    const ids = body.ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id))
    if (!ids.length) return NextResponse.json({ error: 'No emails given' }, { status: 400 })
    if (body.status !== 'new' && body.status !== 'done') return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
    const { error } = await supabase.from('inbound_emails').update({ status: body.status }).in('id', ids)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    await syncEscalations(supabase, ids, body.status, user.email ?? 'staff').catch(() => {})
    return NextResponse.json({ ok: true, count: ids.length })
  }

  if (!body.id || !/^[0-9a-f-]{36}$/i.test(body.id)) return NextResponse.json({ error: 'Unknown email' }, { status: 400 })
  const update: Record<string, string> = {}
  if (body.status === 'new' || body.status === 'done') update.status = body.status
  if (body.category && CATEGORIES.includes(body.category)) update.category = body.category
  if (!Object.keys(update).length) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
  const { data: row, error } = await supabase.from('inbound_emails').update(update).eq('id', body.id).select('id, tenant_id, from_name, summary, received_at').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (update.status) await syncEscalations(supabase, [body.id], update.status, user.email ?? 'staff').catch(() => {})
  // Moved to "review" by staff → also list it under Reviews.
  if (update.category === 'review' && row) {
    const { data: existing } = await supabase.from('reviews').select('id').eq('email_id', row.id).maybeSingle()
    if (!existing) {
      await supabase.from('reviews').insert({ tenant_id: row.tenant_id, source: 'email', platform: 'direct', guest_name: row.from_name, summary: row.summary, email_id: row.id, received_at: row.received_at })
    }
  }
  return NextResponse.json({ ok: true })
}
