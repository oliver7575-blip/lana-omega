/**
 * Airbnb's chat emails carry no booking number: only the guest's first name, their role, the listing and the dates.
 * Pure text reading (no server imports) — see lib/airbnb-match.ts for finding the booking.
 */

export interface AirbnbChat {
  /** 'reservation' = they have booked; 'enquiry' = a question, pre-approval or special offer before booking. */
  kind: 'reservation' | 'enquiry'
  /** First name as Airbnb writes it, e.g. "Mary Margaret". */
  name: string
  /** True when the writer is the person who booked (someone travelling with them has another name). */
  booker: boolean
  /** YYYY-MM-DD, when the email says so. */
  start: string | null
  end: string | null
  listing: string | null
  /** What the guest(s) wrote; messages by the hotel itself or a co-host are left out. */
  text: string
}

export const isAirbnbSender = (a: string | null | undefined) => /@([a-z0-9-]+\.)*airbnb\.com$/i.test((a ?? '').trim())

const GUEST_ROLE = /^(booker|guest|co-?guest|travell?er|persona que (?:reserva|reserv[óo])|(?:responsable|titular) de las? (?:reservaci[óo]n(?:es)?|reservas?)|viajer[oa]|hu[ée]sped|acompa[ñn]ante)$/i
const HOST_ROLE = /^(host|co-?host|(?:co-?)?anfitri[óo]na?)$/i
const BOOKER_ROLE = /^(booker|persona que|responsable|titular)/i
const BUTTON = /^(reply|responder)$/i
const REMINDER = /^\s*(recordatorio|reminder|final reminder|¡?no dejes pasar|don.t miss)/i
const MONTHS: Record<string, number> = { jan: 1, ene: 1, feb: 2, mar: 3, apr: 4, abr: 4, may: 5, jun: 6, jul: 7, aug: 8, ago: 8, sep: 9, oct: 10, nov: 11, dec: 12, dic: 12 }

const iso = (y: number, mon: string, d: string) => {
  const m = MONTHS[mon.slice(0, 3).toLowerCase()]
  return m && +d >= 1 && +d <= 31 ? `${y}-${String(m).padStart(2, '0')}-${d.padStart(2, '0')}` : null
}
const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s'’.-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase())

/** Splits the chat part into who wrote what. */
function blocks(text: string): { name: string; role: string; text: string }[] {
  const lines = text.split('\n').map((l) => l.trim())
  const out: { name: string; role: string; lines: string[] }[] = []
  let cur: (typeof out)[number] | null = null
  for (let i = 0; i < lines.length; i++) {
    const role = lines[i]
    if (GUEST_ROLE.test(role) || HOST_ROLE.test(role)) {
      let j = i - 1
      while (j >= 0 && !lines[j]) j--
      const name = lines[j] ?? ''
      // Airbnb writes the name in capitals right above the role: a guest's own "guest" on a line is not one.
      if (i - j <= 3 && name && name.length <= 60 && name === name.toUpperCase() && /\p{L}/u.test(name)) {
        if (cur) cur.lines.splice(cur.lines.lastIndexOf(name))
        cur = { name, role, lines: [] }
        out.push(cur)
        continue
      }
    }
    if (!cur) continue
    if (/^\[https?:\/\//i.test(lines[i])) {
      // A button: its label is the line above.
      while (cur.lines.length && !cur.lines[cur.lines.length - 1]) cur.lines.pop()
      cur.lines.pop()
      break
    }
    if (BUTTON.test(lines[i])) break
    cur.lines.push(lines[i])
  }
  return out.map((b) => ({ name: b.name, role: b.role, text: b.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() }))
}

function stayDates(text: string, subject: string, receivedAt: string | undefined): [string | null, string | null] {
  const seen = receivedAt ? Date.parse(receivedAt) : Date.now()
  /** Without a year: the first such stay that isn't long over when the email arrived. */
  const guess = (m1: string, d1: string, m2: string, d2: string): [string | null, string | null] => {
    const y0 = new Date(seen).getUTCFullYear()
    for (const y of [y0 - 1, y0, y0 + 1]) {
      const s = iso(y, m1, d1)
      let e = iso(y, m2, d2)
      if (s && e && e < s) e = iso(y + 1, m2, d2)
      if (s && e && Date.parse(e) >= seen - 90 * 86_400_000) return [s, e]
    }
    return [null, null]
  }
  const sp = '[ \\t]{2,}'
  const day = '(?:\\p{L}{2,4}\\.?,?[ \\t]+)?' // "Wed, " / "vie, "
  const dmy = `${day}(\\d{1,2})[ \\t]+(?:de[ \\t]+)?(\\p{L}{3,10})\\.?(?:[ \\t]+(?:de[ \\t]+)?(20\\d\\d))?`
  const mdy = `${day}(\\p{L}{3,10})\\.?[ \\t]+(\\d{1,2})(?:,?[ \\t]+(20\\d\\d))?`
  let m = text.match(new RegExp(`(?:^|\\n)[ \\t]*${dmy}${sp}${dmy}[ \\t]*(?=\\n|$)`, 'u'))
  if (m && MONTHS[m[2].slice(0, 3).toLowerCase()]) return m[3] && m[6] ? [iso(+m[3], m[2], m[1]), iso(+m[6], m[5], m[4])] : guess(m[2], m[1], m[5], m[4])
  m = text.match(new RegExp(`(?:^|\\n)[ \\t]*${mdy}${sp}${mdy}[ \\t]*(?=\\n|$)`, 'u'))
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) return m[3] && m[6] ? [iso(+m[3], m[1], m[2]), iso(+m[6], m[4], m[5])] : guess(m[1], m[2], m[4], m[5])
  const sub = subject.replace(/\s+(?:de\s+)?20\d\d\s*$/, '')
  if ((m = sub.match(/(\d{1,2})(?:\s+(?:de\s+)?(\p{L}{3,10})\.?)?\s*[–-]\s*(\d{1,2})\s+(?:de\s+)?(\p{L}{3,10})\.?\s*$/u))) return guess(m[2] || m[4], m[1], m[4], m[3])
  if ((m = sub.match(/(\p{L}{3,10})\s+(\d{1,2})\s*[–-]\s*(?:(\p{L}{3,10})\s+)?(\d{1,2})\s*$/u))) return guess(m[1], m[2], m[3] || m[1], m[4])
  return [null, null]
}

/** The guest's message in the first email of an enquiry: after their name, reviews and town, before the pre-approve button. */
function enquiryText(text: string): string {
  const btn = text.search(/^[ \t]*(?:pre-?approve|preaprobar)\b/im)
  const head = btn < 0 ? '' : text.slice(0, btn)
  const unwrap = (s: string) => s.split('\n').map((l) => l.trim()).join('\n').trim()
  const quote = head.match(/\n\s*[«“]([\s\S]{2,5000}?)[»”]\s*$/)?.[1]
  if (quote) return unwrap(quote)
  const link = head.lastIndexOf('\n[http')
  if (link < 0) return ''
  const paras = unwrap(head.slice(head.indexOf('\n', link + 1) + 1)).split(/\n{2,}/).filter((p) => p.trim())
  let about = false
  while (paras.length && /^(identity verified|identidad verificada|\d+ (?:reviews?|evaluaci)|no reviews|sin evaluaciones)/i.test(paras[0])) { paras.shift(); about = true }
  if (about && paras.length > 1 && /^[^\n.!?¿¡]{2,60}$/.test(paras[0]) && /,/.test(paras[0])) paras.shift()
  return paras.join('\n\n')
}

/** What an Airbnb chat email says, or null when it isn't a guest writing (reminders, digests, our own messages). */
export function readAirbnbChat(m: { subject?: string | null; body?: string | null; receivedAt?: string }): AirbnbChat | null {
  const subject = (m.subject ?? '').replace(/\s+/g, ' ').trim()
  if (REMINDER.test(subject)) return null
  const text = (m.body ?? '').replace(/\r/g, '').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
  const [start, end] = stayDates(text, subject, m.receivedAt)
  const enquiry = /^(re:\s*)?(e|i)nquiry|^(re:\s*)?(consulta|pre-?approval|preaprobaci|special offer|oferta especial|solicitud)/i.test(subject)
  const listing =
    subject.match(/[«“"]([^»”"]+)[»”"]/)?.[1]?.trim() ??
    subject.match(/^(?:re:\s*)?[^\s]+(?:\s+(?:offer|especial))?\s+(?:for|para|de|sobre)\s+(.+?)(?:,\s*\d{1,2}\b[^,]*|\s+for\s+\p{L}+\s+\d[^,]*)$/iu)?.[1]?.trim() ?? null
  const all = blocks(text)
  const guests = all.filter((b) => GUEST_ROLE.test(b.role))
  if (guests.length) {
    const lead = guests.find((b) => BOOKER_ROLE.test(b.role)) ?? guests[0]
    const several = new Set(guests.map((b) => b.name)).size > 1
    return {
      kind: enquiry ? 'enquiry' : 'reservation', name: titleCase(lead.name), booker: BOOKER_ROLE.test(lead.role), start, end, listing,
      text: guests.map((b) => (several ? `${titleCase(b.name)}: ${b.text}` : b.text)).filter(Boolean).join('\n\n'),
    }
  }
  if (all.length) return null
  // The first email of an enquiry has another layout.
  const name = text.match(/^\s*RESPOND TO (.{1,40}?)[’']S (?:ENQUIRY|INQUIRY|REQUEST)\s*$/im)?.[1] ?? text.match(/^\s*RESPONDE A LA (?:SOLICITUD|CONSULTA) DE (.{1,40}?)\s*$/im)?.[1]
  if (!name) return null
  // Without the guest's words it is only a nudge to answer the enquiry that came before.
  const said = enquiryText(text)
  return said ? { kind: 'enquiry', name: titleCase(name), booker: true, start, end, listing, text: said } : null
}
