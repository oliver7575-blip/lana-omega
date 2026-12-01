import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

/** The latest messages of a conversation, oldest first — for the pop-up message history on the reservation window. */
export async function GET(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: conv } = await supabase.from('conversations').select('status, channel').eq('id', id).maybeSingle()
  // Every channel with this guest (WhatsApp, email, Instagram, website chat), newest 100.
  const { data: self } = await supabase.from('conversations').select('guest_id').eq('id', id).maybeSingle()
  const { data: siblings } = self?.guest_id ? await supabase.from('conversations').select('id, channel').eq('guest_id', self.guest_id) : { data: [{ id, channel: conv?.channel }] }
  const chanById = new Map((siblings ?? [{ id, channel: conv?.channel }]).map((c) => [c.id as string, c.channel as string]))
  const { data: rows, error } = await supabase
    .from('messages')
    .select('id, sender_type, content, created_at, conversation_id')
    .in('conversation_id', [...chanById.keys()])
    .order('created_at', { ascending: false })
    .limit(100)
  const data = (rows ?? []).map((m) => ({ id: m.id, sender_type: m.sender_type, content: m.content, created_at: m.created_at, channel: chanById.get(m.conversation_id as string) ?? null }))
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ messages: (data ?? []).reverse(), status: (conv?.status as string) ?? 'active', channel: (conv?.channel as string) ?? 'whatsapp' })
}
