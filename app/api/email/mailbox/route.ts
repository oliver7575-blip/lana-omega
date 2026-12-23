import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { posCaller } from '@/lib/pos-auth'
import { readIds } from '@/lib/item-reads'
import { loadIgnored, matchesIgnored } from '@/lib/ignored-senders'
import { syncEmailEscalations } from '@/lib/email-escalation-sync'

/**
 * The hotel's mailbox: Inbox (handled emails stay, marked), Outbox (sent from here), Spam and Trash.
 * Trash empties itself after 30 days.
 */
type Folder = 'inbox' | 'sent' | 'spam' | 'trash'
const FOLDERS: Folder[] = ['inbox', 'sent', 'spam', 'trash']
const CATEGORIES = ['inquiry', 'reservation', 'billing', 'job', 'sales', 'other', 'automated', 'review']
const IN_COLS = 'id, mailbox, from_email, from_name, subject, body_preview, received_at, category, summary, status, action, action_detail, reply_text, reply_status, reply_detail, folder, trashed_at'
const OUT_COLS = 'id, mailbox, to_email, cc, subject, body_preview, reply_to_email_id, sent_by, status, error, sent_at, folder, trashed_at'
const BUCKET = 'email-attachments'
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)

type Db = Exclude<Awaited<ReturnType<typeof posCaller>>, { error: NextResponse }>['db']

async function purgeOldTrash(db: Db, tenantId: string) {
  const cutoff = new Date(Date.now() - 30 * 86400000).toISOString()
  const { data: old } = await db.from('inbound_emails').select('id').eq('tenant_id', tenantId).eq('folder', 'trash').lt('trashed_at', cutoff).limit(500)
  if (old?.length) await deleteInbound(db, tenantId, old.map((r) => r.id as string))
  await db.from('outbound_emails').delete().eq('tenant_id', tenantId).eq('folder', 'trash').lt('trashed_at', cutoff)
}

async function deleteInbound(db: Db, tenantId: string, ids: string[]) {
  const { data: atts } = await db.from('inbound_email_attachments').select('storage_path').in('email_id', ids)
  const paths = (atts ?? []).map((a) => a.storage_path as string).filter(Boolean)
  if (paths.length) await db.storage.from(BUCKET).remove(paths).catch(() => {})
  await db.from('inbound_emails').delete().eq('tenant_id', tenantId).in('id', ids)
}

export async function GET(req: Request) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const url = new URL(req.url)
  // One email's full text (the list only carries a short preview): ?item=in:<id> or ?item=out:<id>
  const item = url.searchParams.get('item')
  if (item) {
    const [kind, id] = item.split(':')
    if (!uuid(id) || !['in', 'out'].includes(kind)) return NextResponse.json({ error: 'Bad item' }, { status: 400 })
    const { data } = await c.db.from(kind === 'in' ? 'inbound_emails' : 'outbound_emails').select('body_text').eq('tenant_id', c.tenantId).eq('id', id).maybeSingle()
    return NextResponse.json({ body: (data?.body_text as string | null) ?? '' })
  }
  const folder = (FOLDERS.includes(url.searchParams.get('folder') as Folder) ? url.searchParams.get('folder') : 'inbox') as Folder
  const showAutomated = url.searchParams.get('automated') === '1'
  const { db, tenantId } = c
  await purgeOldTrash(db, tenantId).catch(() => {})

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const { data: staff } = user ? await supabase.from('staff_users').select('id').eq('auth_uid', user.id).eq('tenant_id', tenantId).maybeSingle() : { data: null }
  const reads = staff ? await readIds(supabase, staff.id as string, 'email') : new Set<string>()

  // Folder counts for the side rail.
  const count = (q: PromiseLike<{ count: number | null }>) => Promise.resolve(q).then((r) => r.count ?? 0)
  const [needs, spam, trashIn, trashOut] = await Promise.all([
    count(db.from('inbound_emails').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('folder', 'inbox').eq('status', 'new').not('category', 'in', '(automated,review)')),
    count(db.from('inbound_emails').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('folder', 'spam')),
    count(db.from('inbound_emails').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('folder', 'trash')),
    count(db.from('outbound_emails').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('folder', 'trash')),
  ])
  const counts = { inbox: needs, spam, trash: trashIn + trashOut }

  let inbound: Record<string, unknown>[] = []
  let outbound: Record<string, unknown>[] = []
  if (folder !== 'sent') {
    let q = db.from('inbound_emails').select(IN_COLS).eq('tenant_id', tenantId).eq('folder', folder).order('received_at', { ascending: false }).limit(400)
    if (folder === 'inbox') {
      q = q.neq('category', 'review')
      if (!showAutomated) q = q.neq('category', 'automated')
    }
    const { data, error } = await q
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    inbound = data ?? []
  }
  if (folder === 'sent' || folder === 'trash') {
    const { data, error } = await db.from('outbound_emails').select(OUT_COLS).eq('tenant_id', tenantId).eq('folder', folder).order('sent_at', { ascending: false }).limit(400)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    outbound = data ?? []
  }

  // Attachments (small inline pictures are logos / tracking pixels: left out).
  const ids = inbound.map((e) => e.id as string)
  const { data: atts } = ids.length
    ? await db.from('inbound_email_attachments').select('id, email_id, filename, content_type, size_bytes, inline').in('email_id', ids)
    : { data: [] as { id: string; email_id: string; filename: string; content_type: string | null; size_bytes: number | null; inline: boolean }[] }
  const byEmail = new Map<string, unknown[]>()
  for (const a of atts ?? []) {
    if (a.inline && (a.size_bytes ?? 0) < 30_000) continue
    byEmail.set(a.email_id as string, [...(byEmail.get(a.email_id as string) ?? []), { id: a.id, filename: a.filename, content_type: a.content_type, size_bytes: a.size_bytes }])
  }
  const ignored = await loadIgnored(db, tenantId).catch(() => [])
  // "Lana off" per sender (email_lana_off) — only where this database has it.
  const { data: offRows, error: offErr } = await db.from('email_lana_off').select('address').eq('tenant_id', tenantId)
  const lanaOff = offErr ? null : new Set((offRows ?? []).map((r) => String(r.address)))
  const items = [
    ...inbound
      .filter((e) => folder !== 'inbox' || !matchesIgnored(ignored, { email: e.from_email as string | null }))
      .map((e) => ({ kind: 'in' as const, ...e, at: e.received_at, read: reads.has(e.id as string), attachments: byEmail.get(e.id as string) ?? [],
        ...(lanaOff ? { lana_off: lanaOff.has(String(e.from_email ?? '').toLowerCase()) } : {}) })),
    ...outbound.map((e) => ({ kind: 'out' as const, ...e, at: e.sent_at, read: true })),
  ].sort((a, b) => String(b.at).localeCompare(String(a.at)))

  const { data: state } = await db.from('email_poll_state').select('last_polled_at, last_error').eq('tenant_id', tenantId).maybeSingle()
  const { data: extra } = await db.from('email_accounts').select('address, label, last_error, last_polled_at').eq('tenant_id', tenantId).eq('active', true).order('created_at')
  const extraErr = (extra ?? []).filter((x) => x.last_error).map((x) => `${x.address}: ${x.last_error}`).join(' | ')
  return NextResponse.json({ items, counts, lastChecked: state?.last_polled_at ?? null, lastError: [state?.last_error, extraErr].filter(Boolean).join(' | ') || null, extraMailboxes: (extra ?? []).map((x) => x.address), extras: (extra ?? []).map((x) => ({ address: x.address, label: x.label, lastChecked: x.last_polled_at, error: x.last_error })) })
}

/**
 * PATCH { items: [{ kind: 'in'|'out', id }], action, category? }
 * action: handled | unhandled | spam | notspam | trash | restore | delete | category | empty_trash
 * (read / unread is per person: POST /api/item-reads.)
 */
export async function PATCH(req: Request) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const { db, tenantId } = c
  const b = (await req.json().catch(() => ({}))) as { items?: { kind?: string; id?: string }[]; action?: string; category?: string }
  const list = (b.items ?? []).slice(0, 1000)
  const inIds = list.filter((i) => i.kind === 'in' && uuid(i.id)).map((i) => i.id as string)
  const outIds = list.filter((i) => i.kind === 'out' && uuid(i.id)).map((i) => i.id as string)
  const now = new Date().toISOString()
  const ins = () => db.from('inbound_emails')
  const outs = () => db.from('outbound_emails')

  if (b.action === 'empty_trash') {
    const { data } = await ins().select('id').eq('tenant_id', tenantId).eq('folder', 'trash').limit(5000)
    if (data?.length) await deleteInbound(db, tenantId, data.map((r) => r.id as string))
    await outs().delete().eq('tenant_id', tenantId).eq('folder', 'trash')
    return NextResponse.json({ ok: true })
  }
  if (!inIds.length && !outIds.length) return NextResponse.json({ error: 'No emails selected' }, { status: 400 })

  switch (b.action) {
    case 'handled':
    case 'unhandled': {
      const status = b.action === 'handled' ? 'done' : 'new'
      if (inIds.length) {
        await ins().update({ status }).eq('tenant_id', tenantId).in('id', inIds)
        await syncEmailEscalations(db, inIds, status, c.email || 'staff').catch(() => {})
      }
      break
    }
    case 'spam':
      if (inIds.length) await ins().update({ folder: 'spam', status: 'done', trashed_at: null }).eq('tenant_id', tenantId).in('id', inIds)
      break
    case 'notspam':
      if (inIds.length) await ins().update({ folder: 'inbox' }).eq('tenant_id', tenantId).in('id', inIds).eq('folder', 'spam')
      break
    case 'trash':
      if (inIds.length) await ins().update({ folder: 'trash', trashed_at: now }).eq('tenant_id', tenantId).in('id', inIds)
      if (outIds.length) await outs().update({ folder: 'trash', trashed_at: now }).eq('tenant_id', tenantId).in('id', outIds)
      break
    case 'restore':
      if (inIds.length) await ins().update({ folder: 'inbox', trashed_at: null }).eq('tenant_id', tenantId).in('id', inIds).eq('folder', 'trash')
      if (outIds.length) await outs().update({ folder: 'sent', trashed_at: null }).eq('tenant_id', tenantId).in('id', outIds).eq('folder', 'trash')
      break
    case 'delete': {
      // Forever — only from Trash or Spam.
      if (inIds.length) {
        const { data } = await ins().select('id').eq('tenant_id', tenantId).in('id', inIds).in('folder', ['trash', 'spam'])
        if (data?.length) await deleteInbound(db, tenantId, data.map((r) => r.id as string))
      }
      if (outIds.length) await outs().delete().eq('tenant_id', tenantId).in('id', outIds).eq('folder', 'trash')
      break
    }
    case 'category': {
      if (!b.category || !CATEGORIES.includes(b.category)) return NextResponse.json({ error: 'Unknown category' }, { status: 400 })
      if (inIds.length) await ins().update({ category: b.category }).eq('tenant_id', tenantId).in('id', inIds)
      if (b.category === 'review' && inIds.length) {
        const { data: rows } = await ins().select('id, from_name, summary, received_at').in('id', inIds)
        const { data: have } = await db.from('reviews').select('email_id').in('email_id', inIds)
        const done = new Set((have ?? []).map((r) => r.email_id as string))
        const add = (rows ?? []).filter((r) => !done.has(r.id as string)).map((r) => ({ tenant_id: tenantId, source: 'email', platform: 'direct', guest_name: r.from_name, summary: r.summary, email_id: r.id, received_at: r.received_at }))
        if (add.length) await db.from('reviews').insert(add)
      }
      break
    }
    default:
      return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  }
  return NextResponse.json({ ok: true })
}
