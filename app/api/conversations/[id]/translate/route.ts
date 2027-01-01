import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

export const maxDuration = 60

const MODEL = 'claude-haiku-4-5-20251001'

/**
 * Translates the conversation's messages (guest, Leo/Lana and staff) in this conversation into English for staff.
 * Returns { translations: { [messageId]: english } }; messages already in English are left out.
 * Nothing is saved or sent to the guest.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // RLS keeps this to the caller's own hotel.
  const { data: msgs } = await supabase
    .from('messages')
    .select('id, content')
    .eq('conversation_id', id)
    .order('created_at', { ascending: false })
    .limit(80)
  const list = (msgs ?? []).filter((m) => String(m.content ?? '').trim()).reverse()
  if (list.length === 0) return NextResponse.json({ translations: {} })

  const numbered = list.map((m, i) => `<m n="${i}">${String(m.content).slice(0, 1500)}</m>`).join('\n')
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 8000,
        system:
          'You translate messages from a hotel conversation (guest and hotel replies) into natural English for hotel staff. Reply with JSON only: {"t": {"<n>": "<English translation>"}}. ' +
          'Leave out any message that is already in English. Keep names, numbers, emojis and links as they are. Do not add comments.',
        messages: [{ role: 'user', content: numbered }],
      }),
      signal: AbortSignal.timeout(45000),
    })
    const data = (await res.json()) as { content?: { text?: string }[] }
    if (!res.ok) return NextResponse.json({ error: 'Translation failed' }, { status: 502 })
    const raw = (data.content ?? []).map((b) => b.text ?? '').join('')
    const j = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { t?: Record<string, string> }
    const out: Record<string, string> = {}
    for (const [n, text] of Object.entries(j.t ?? {})) {
      const m = list[Number(n)]
      if (m && typeof text === 'string' && text.trim()) out[m.id as string] = text.trim()
    }
    return NextResponse.json({ translations: out })
  } catch {
    return NextResponse.json({ error: 'Translation failed' }, { status: 502 })
  }
}
