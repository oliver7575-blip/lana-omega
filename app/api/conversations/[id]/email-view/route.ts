import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

/**
 * The email behind a "[Email sent to …]" line in a conversation, as the guest received it (HTML).
 * ?m=<message id>. Found by recipient + subject, nearest to when the message was logged.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const messageId = new URL(request.url).searchParams.get('m') ?? ''
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // RLS keeps this to the caller's own hotel.
  const { data: msg } = await supabase.from('messages').select('content, created_at, tenant_id').eq('id', messageId).eq('conversation_id', id).maybeSingle()
  if (!msg) return NextResponse.json({ error: 'Message not found' }, { status: 404 })
  const head = /^\[Email sent to ([^:\]\s]+)(?::\s*([^\]]*))?\]/.exec(String(msg.content ?? ''))
  if (!head) return NextResponse.json({ error: 'Not an email' }, { status: 400 })
  const to = head[1].toLowerCase()
  const subject = (head[2] ?? '').trim()

  let q = supabase.from('outbound_emails').select('subject, body_html, body_text, sent_at').eq('tenant_id', msg.tenant_id as string).ilike('to_email', to).eq('status', 'sent')
  if (subject) q = q.ilike('subject', `%${subject.replace(/^re:\s*/i, '').replace(/[%_]/g, '')}%`)
  const { data: rows } = await q.order('sent_at', { ascending: false }).limit(20)
  const at = new Date(msg.created_at as string).getTime()
  const best = (rows ?? []).sort((a, b) => Math.abs(new Date(a.sent_at as string).getTime() - at) - Math.abs(new Date(b.sent_at as string).getTime() - at))[0]
  if (!best) return NextResponse.json({ found: false })
  return NextResponse.json({ found: true, subject: best.subject, html: best.body_html ?? null, text: best.body_text ?? null })
}
