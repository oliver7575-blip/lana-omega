import { CONCIERGE_MODEL } from './anthropic'

const SYSTEM = `You check a hotel concierge's draft reply against a direction the hotel team wrote for it.
Say ok:true only if the draft does what the direction asks (for example, if the direction says to look up a booking and answer, the draft must answer using the booking and must not say the booking was not found or ask for details the direction already gave), it does not contradict the direction, and it speaks to the guest's open question.
Reply with JSON only: {"ok":true|false,"why":"one short sentence in English saying what does not match"}`

/** Fails open: if the check itself breaks, the reply goes out. */
export async function followsDirection(direction: string, draft: string, guestMessages: string[]): Promise<{ ok: boolean; why: string }> {
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: CONCIERGE_MODEL,
        max_tokens: 150,
        system: SYSTEM,
        messages: [{ role: 'user', content: `<direction>${direction}</direction>\n<guest_messages>\n${guestMessages.join('\n---\n').slice(-2000)}\n</guest_messages>\n<draft_reply>${draft.slice(0, 2500) || '(no reply)'}</draft_reply>` }],
      }),
      signal: AbortSignal.timeout(12000),
    })
    if (!res.ok) return { ok: true, why: '' }
    const data = (await res.json()) as { content?: { text?: string }[] }
    const raw = (data.content ?? []).map((b) => b.text ?? '').join('')
    const m = /\{[\s\S]*\}/.exec(raw)
    if (!m) return { ok: true, why: '' }
    const j = JSON.parse(m[0]) as { ok?: boolean; why?: string }
    return { ok: j.ok !== false, why: String(j.why ?? '').slice(0, 300) }
  } catch {
    return { ok: true, why: '' }
  }
}
