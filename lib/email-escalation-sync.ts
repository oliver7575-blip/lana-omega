import type { SupabaseClient } from '@supabase/supabase-js'

/** Keeps an email's complaint escalation (Needs me) in step with the email being handled / reopened. */
export async function syncEmailEscalations(db: SupabaseClient, emailIds: string[], status: string | undefined, by: string) {
  if (status !== 'done' && status !== 'new') return
  const { data: mails } = await db.from('inbound_emails').select('message_id').in('id', emailIds)
  const mids = (mails ?? []).map((m) => m.message_id as string).filter(Boolean)
  if (!mids.length) return
  const patch = status === 'done' ? { handled_at: new Date().toISOString(), handled_by: by, status: 'read' } : { handled_at: null, handled_by: null }
  const q = db.from('escalations').update(patch).in('email_reply->>messageId', mids)
  await (status === 'done' ? q.is('handled_at', null) : q.not('handled_at', 'is', null))
}
