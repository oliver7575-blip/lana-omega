'use client'

import { useCallback, useEffect, useState } from 'react'
import ChannelTaxPanel from '@/components/pms/ChannelTaxPanel'
import { PmsTabs, api, btn, btnGhost, fmtDate } from '@/components/pms/shared'

interface Status {
  connected: boolean
  environment: string | null
  propertyId: string | null
  roomTypes: { name: string; channex_room_type_id: string | null }[]
  ratePlans: { name: string; channex_rate_plan_ids: Record<string, string> }[]
  log: { kind: string; ok: boolean; detail: string | null; created_at: string }[]
  revisions: {
    revision_id: string; status: string; ota_name: string | null; ota_reservation_code: string | null
    result: string; error: string | null; acked: boolean; reservation_ids: string[]; received_at: string
    name: string | null; surname: string | null; arrival_date: string | null; departure_date: string | null
  }[]
}

const RESULT_STYLE: Record<string, string> = {
  applied: 'bg-emerald-500/15 text-emerald-200',
  failed: 'bg-red-500/15 text-red-300',
  pending: 'bg-white/10 text-navy/70',
  ignored: 'bg-white/10 text-navy/70',
}

export default function ChannelsPage() {
  const [s, setS] = useState<Status | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    api<Status>('/api/pms/channex').then(setS).catch((e) => setError(e.message))
  }, [])
  useEffect(load, [load])
  // The sync log refreshes itself while the page is open (changes go out a few seconds after they're made).
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') load() }, 5000)
    return () => clearInterval(t)
  }, [load])

  async function run(action: 'setup' | 'push' | 'pull') {
    setBusy(action); setError(null); setMsg(null)
    try {
      const r = await api<{ detail: string }>('/api/pms/channex', { method: 'POST', body: JSON.stringify({ action }) })
      setMsg(r.detail)
    } catch (e) { setError((e as Error).message) } finally { setBusy(null); load() }
  }

  const ready = !!s?.propertyId
  const ratePlanCount = (s?.ratePlans ?? []).reduce((n, p) => n + Object.keys(p.channex_rate_plan_ids ?? {}).length, 0)

  return (
    <div className="w-full max-w-5xl">
      <h1 className="esc-h1 mb-2 text-[20px] font-semibold leading-tight tracking-tight text-white">Channels</h1>
      <PmsTabs active="channels" />
      {error && <p className="mb-3 rounded-md bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{error}</p>}
      {msg && <pre className="mb-3 whitespace-pre-wrap rounded-md bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-200">{msg}</pre>}
      {!s && !error && <p className="text-[13px] text-navy/55">Loading…</p>}

      {s && !s.connected && (
        <p className="rounded-lg border border-line bg-surface/40 p-3 text-[13px] text-navy/70">
          Channex is not connected. Add the API key under <a className="text-clay underline" href="/integrations">Integrations → Channex</a>.
        </p>
      )}

      {s?.connected && (
        <>
          <section className="mb-4 rounded-lg border border-line bg-surface/40 p-3 text-[13px]">
            <div className="flex flex-wrap items-center gap-3">
              <p className="font-semibold text-white">Channex</p>
              <span className={`rounded px-1.5 py-0.5 text-[11px] ${s.environment === 'production' ? 'bg-emerald-500/15 text-emerald-200' : 'bg-amber-500/15 text-amber-200'}`}>{s.environment}</span>
              <span className="text-[12px] text-navy/60">{ready ? `Property ${s.propertyId}` : 'Not set up yet'}</span>
              <span className="text-[12px] text-navy/60">{s.roomTypes.filter((t) => t.channex_room_type_id).length}/{s.roomTypes.length} room types · {ratePlanCount} rate plans</span>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button className={btn} disabled={!!busy} onClick={() => run('setup')}>
                {busy === 'setup' ? 'Setting up…' : ready ? 'Update rooms & rate plans in Channex' : 'Set up this hotel in Channex'}
              </button>
              <button className={btnGhost} disabled={!!busy || !ready} onClick={() => run('push')}>{busy === 'push' ? 'Sending…' : 'Send all prices & availability'}</button>
              <button className={btnGhost} disabled={!!busy || !ready} onClick={() => run('pull')}>{busy === 'pull' ? 'Checking…' : 'Pull bookings now'}</button>
            </div>
            <p className="mt-2 text-[11px] text-navy/45">
              Prices, availability and minimum nights are sent automatically after every change in the PMS (next {500} days). Rates are sent before tax.
              New, changed and cancelled channel bookings arrive by webhook; “Pull bookings now” fetches anything waiting.
            </p>
          </section>

          <section className="mb-4 rounded-lg border border-line bg-surface/40 p-3">
            <p className="mb-2 text-[13px] font-semibold text-white">Channel bookings</p>
            {s.revisions.length === 0 ? <p className="text-[12px] text-navy/55">None received yet.</p> : (
              <table className="w-full text-[12px]">
                <thead className="text-left text-navy/55"><tr>{['Received', 'Channel', 'Guest', 'Dates', 'Change', 'Result'].map((h) => <th key={h} className="py-1 font-normal">{h}</th>)}</tr></thead>
                <tbody>
                  {s.revisions.map((r) => (
                    <tr key={r.revision_id} className="border-t border-line/60 align-top text-navy/80">
                      <td className="py-1 pr-2 text-navy/50">{new Date(r.received_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                      <td className="pr-2">{r.ota_name ?? '—'}{r.ota_reservation_code ? <span className="text-navy/45"> · {r.ota_reservation_code}</span> : null}</td>
                      <td className="pr-2 text-white">{[r.name, r.surname].filter(Boolean).join(' ') || '—'}</td>
                      <td className="pr-2">{r.arrival_date && r.departure_date ? `${fmtDate(r.arrival_date)} – ${fmtDate(r.departure_date)}` : '—'}</td>
                      <td className="pr-2">{r.status}</td>
                      <td>
                        <span className={`rounded px-1.5 py-0.5 text-[11px] ${RESULT_STYLE[r.result] ?? ''}`}>{r.result}</span>
                        {r.reservation_ids?.[0] && <a className="ml-2 text-clay underline" href={`/pms/reservations/${r.reservation_ids[0]}`}>open</a>}
                        {r.error && <div className="mt-0.5 text-[11px] text-red-300">{r.error}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="mt-2 text-[11px] text-navy/45">A failed booking (for example no room free — an overbooking) stays unconfirmed in Channex and is retried on the next pull. Fix it here in the PMS, then pull again.</p>
          </section>

          <ChannelTaxPanel />

          <section className="rounded-lg border border-line bg-surface/40 p-3">
            <p className="mb-2 text-[13px] font-semibold text-white">Sync log</p>
            {s.log.length === 0 ? <p className="text-[12px] text-navy/55">Nothing yet.</p> : s.log.map((l, i) => (
              <p key={i} className="border-t border-line/60 py-1 text-[12px] text-navy/75 first:border-t-0">
                <span className="text-navy/45">{new Date(l.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>{' '}
                <span className={l.ok ? 'text-emerald-300' : 'text-red-300'}>{l.ok ? '✓' : '✕'}</span> {l.kind} · {l.detail}
              </p>
            ))}
          </section>
        </>
      )}
    </div>
  )
}
