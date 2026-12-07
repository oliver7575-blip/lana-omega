import { CONCIERGE_MODEL } from './anthropic'

export type SenderKind = 'solicitation' | 'guest' | 'unsure'

const SYSTEM = `You screen WhatsApp messages sent to a small hotel's guest line. Decide who is writing.
- "solicitation": a marketing campaign, advertisement, promotion, mass message, sales pitch (SEO, social media, web design, photographers, influencers, tour or product sellers, apps, loans, crypto, investment, lead generation, "grow your business"), a job or supplier offer, a survey, or anything clearly not from a guest or prospective guest of the hotel.
- "guest": a guest, prospective guest or someone asking about a stay, rooms, prices, availability, the area, directions, an existing booking, or anything a hotel guest could reasonably ask.
- "unsure": it could be either (a vague greeting like "hi", an unclear request, an unknown topic) and one short question to the sender would settle it.
When in real doubt between guest and solicitation, answer "unsure". Answer ONLY with JSON: {"kind":"solicitation"|"guest"|"unsure"}`

/** Classifies who is writing from their recent messages. Fails open to "guest" so a real guest is never silenced by an error. */
export async function classifySender(messages: string[]): Promise<SenderKind> {
  const text = messages.map((m) => m.trim()).filter(Boolean).join('\n---\n').slice(0, 2500)
  if (!text) return 'guest'
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: CONCIERGE_MODEL, max_tokens: 60, system: SYSTEM, messages: [{ role: 'user', content: `<messages>\n${text}\n</messages>` }] }),
      signal: AbortSignal.timeout(12000),
    })
    if (!res.ok) return 'guest'
    const data = (await res.json()) as { content?: { text?: string }[] }
    const raw = (data.content ?? []).map((b) => b.text ?? '').join('')
    const m = /"kind"\s*:\s*"(solicitation|guest|unsure)"/.exec(raw)
    return (m?.[1] as SenderKind) ?? 'guest'
  } catch {
    return 'guest'
  }
}

/** Added to Lana's instructions so she handles doubt and later messages the same way. */
export const NON_GUEST_INSTRUCTION = `\n\nWHO IS WRITING: You only help guests and prospective guests of this hotel. If it is unclear whether the sender is a guest or someone with another purpose (a vague first message, an odd request), ask one short, friendly question to find out (for example whether they have a booking or are planning a stay, and how you can help) before anything else. If it turns out to be advertising, a marketing campaign, a sales pitch, a job or supplier offer or anything else not related to a stay, do not engage with it: do not discuss it, do not forward it and do not escalate it. Reply with at most one short polite line, or nothing.`

/** Lana speaks as the hotel: she never says which person on the team wrote or did something. */
export const NO_STAFF_ATTRIBUTION = `\n\nSPEAKING AS THE HOTEL: Messages marked as written by a staff member are from the team. In your replies never mention who wrote them or who did something: do not say "as Oliver told you", "the owner", "the manager", "a staff member", "I was told" or name any team member. Speak as the hotel ("we", "our team", or just state the fact, e.g. "your balance is fully paid"), as if it was all one voice. The only exception is a team member the guest themselves asked about by name.`

/** Old messages in the history are context only: Lana answers what is new and never re-opens settled matters. */
export const NEW_MESSAGES_ONLY = `\n\nWHAT TO ANSWER: Reply only to the guest's newest message(s), the ones after the last reply from you or the team. Earlier messages, especially from previous days, are background only: the team has already dealt with them, even when the last one in an old exchange has no answer under it. Do not bring up, answer or escalate an old matter (such as an earlier invoice request or complaint) unless the guest raises it again in their new message. Never tell a guest that you have passed something to the team again, or marked it urgent, unless you called the escalation tool for it in this reply and it succeeded.`
