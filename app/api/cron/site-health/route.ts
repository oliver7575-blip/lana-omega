import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import type { EncryptedPayload } from '@/lib/crypto'
import { notifyStaff } from '@/lib/escalation'
import { parseEscalationContacts } from '@/lib/escalation-contacts'

export const maxDuration = 60

/** The public websites (not the admin panel). Each run opens the home page twice and records how fast it answered. */
const SITES = ['https://soiree.mx', 'https://lalozipo.mx']
/** Alerts go out through Soirée's WhatsApp number to both the "oliver" and the "lucia" contacts. */
const ALERT_TENANT = 'f6598de8-83f0-4a06-add7-e1d4e80cab7a'

/** Text a broken WordPress (bad plugin, database down, maintenance stuck…) shows instead of the page. */
const BROKEN = [
  'critical error on this website',
  'error establishing a database connection',
  'fatal error',
  'parse error',
  'briefly unavailable for scheduled maintenance',
  'internal server error',
  'service unavailable',
  'bad gateway',
  'account suspended',
]
const SLOW_TTFB_MS = 2500
const SLOW_TOTAL_MS = 6000

type Sample = { status: number; ttfb: number; total: number; bytes: number; body: string; error?: string }

async function sample(url: string): Promise<Sample> {
  const t0 = Date.now()
  try {
    // A cache-busting query shows the real (uncached) speed of the site, not just its CDN.
    const res = await fetch(`${url}/?hc=${t0}`, { redirect: 'follow', headers: { 'user-agent': 'LanaHealthCheck/1.0', 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(25_000) })
    const ttfb = Date.now() - t0
    const body = await res.text()
    return { status: res.status, ttfb, total: Date.now() - t0, bytes: body.length, body }
  } catch (e) {
    return { status: 0, ttfb: 0, total: Date.now() - t0, bytes: 0, body: '', error: e instanceof Error ? e.message : 'request failed' }
  }
}

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const db = createServiceClient()
  const out: Record<string, unknown>[] = []
  const alerts: string[] = []

  for (const site of SITES) {
    const host = site.replace('https://', '')
    const a = await sample(site)
    const b = await sample(site) // second look: one slow answer alone isn't a problem
    const worst = a.total >= b.total ? a : b
    const problems: string[] = []
    if (a.status === 0 && b.status === 0) problems.push(`no responde (${a.error ?? 'error'})`)
    else {
      for (const s of [a, b]) if (s.status !== 0 && s.status >= 400) problems.push(`HTTP ${s.status}`)
      const body = (worst.body || a.body || b.body).toLowerCase()
      const hit = BROKEN.find((m) => body.includes(m))
      if (hit) problems.push(`la página muestra un error ("${hit}")`)
      else if (worst.bytes && !/<\/html>/i.test(worst.body)) problems.push('la página llega incompleta')
      if (Math.min(a.ttfb || 1e9, b.ttfb || 1e9) > SLOW_TTFB_MS) problems.push(`lenta: tarda ${(Math.min(a.ttfb, b.ttfb) / 1000).toFixed(1)} s en empezar a responder`)
      if (Math.min(a.total, b.total) > SLOW_TOTAL_MS) problems.push(`lenta: ${(Math.min(a.total, b.total) / 1000).toFixed(1)} s en cargar`)
      // Against its own normal: much slower than the median of the last 14 runs.
      const { data: hist } = await db.from('site_health').select('total_ms').eq('site', host).eq('ok', true).order('checked_at', { ascending: false }).limit(14)
      const ms = (hist ?? []).map((h) => h.total_ms as number).filter(Boolean).sort((x, y) => x - y)
      if (ms.length >= 5) {
        const median = ms[Math.floor(ms.length / 2)]
        const now = Math.min(a.total, b.total)
        if (now > median * 2.5 && now > 2500) problems.push(`mucho más lenta de lo normal (${(now / 1000).toFixed(1)} s, normal ${(median / 1000).toFixed(1)} s)`)
      }
    }
    const best = a.total <= b.total ? a : b
    await db.from('site_health').insert({ site: host, status: best.status || null, ttfb_ms: best.ttfb || null, total_ms: best.total || null, bytes: best.bytes || null, ok: problems.length === 0, problems: problems.join('; ') || null })
    if (problems.length) alerts.push(`${host}: ${problems.join('; ')}`)
    out.push({ host, status: best.status, ttfb: best.ttfb, total: best.total, problems })
  }

  if (alerts.length) {
    const [{ data: t }, { data: wa }] = await Promise.all([
      db.from('tenants').select('escalation_contacts, message_templates').eq('id', ALERT_TENANT).single(),
      db.from('tenant_integrations').select('status, credentials, config').eq('tenant_id', ALERT_TENANT).eq('integration_type', 'whatsapp').maybeSingle(),
    ])
    const phoneNumberId = (wa?.config as { phone_number_id?: string } | null)?.phone_number_id
    const contacts = parseEscalationContacts(t?.escalation_contacts)
    const phones = new Set<string>()
    for (const key of ['oliver', 'lucia']) {
      const c = contacts.find((x) => x.key === key)
      if (c) [c.phone, ...(c.also ?? [])].forEach((p) => phones.add(p))
    }
    if (wa?.status === 'connected' && wa.credentials && phoneNumberId) {
      for (const phone of phones) {
        await notifyStaff(phoneNumberId, wa.credentials as EncryptedPayload, phone, 'Sistema', { category: 'oliver', summary: `Revisión diaria de los sitios web — ${alerts.join(' · ')}`, urgency: 'high' }, t?.message_templates, 'Lana').catch(() => {})
      }
    }
  }
  return NextResponse.json({ ok: alerts.length === 0, results: out })
}
