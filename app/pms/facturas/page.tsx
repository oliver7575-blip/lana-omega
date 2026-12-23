'use client'

import LiveRefresh from '@/components/LiveRefresh'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, btn, btnGhost, fmtDate, hotelToday, input, money } from '@/components/pms/shared'
import CsdPanel from '@/components/pms/CsdPanel'

interface Req {
  id: string; token: string; source_kind: 'pos_tab' | 'reservation' | 'global'; source_id: string | null; label: string | null; bill_date: string
  total: number | string; status: string; receptor: { rfc: string; nombre: string } | null; email: string | null; uuid: string | null
  error: string | null; sandbox: boolean; stamped_at: string | null; url: string | null
}
const STATUS: Record<string, { t: string; c: string }> = {
  open: { t: 'Link sent · not requested', c: 'bg-white/10' }, stamped: { t: 'Factura made', c: 'bg-emerald-500/20 text-emerald-100' },
  in_global: { t: 'In factura global', c: 'bg-sky-500/20 text-sky-100' }, cancelled: { t: 'Cancelled', c: 'bg-red-500/20 text-red-100' }, failed: { t: 'Failed', c: 'bg-red-500/20 text-red-100' },
}

/** Facturas (CFDI) — guest facturas of the month and the monthly factura global. */
export default function FacturasPage() {
  const today = useMemo(() => hotelToday(), [])
  const [month, setMonth] = useState(today.slice(0, 7))
  const [d, setD] = useState<{ connected: boolean; sandbox: boolean; emisor: { rfc: string; nombre: string } | null; requests: Req[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    api<typeof d>(`/api/cfdi?month=${month}`).then((x) => { setD(x); setError(null) }).catch((e) => setError(e.message))
  }, [month])
  useEffect(load, [load])

  async function act(body: Record<string, string>, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return
    setBusy(true); setError(null); setNote(null)
    try {
      const r = await api<{ uuid?: string; count?: number; total?: number }>('/api/cfdi', { method: 'POST', body: JSON.stringify(body) })
      if (body.action === 'global') setNote(`Factura global made: ${r.count} bills, ${money(r.total ?? 0)} · UUID ${r.uuid}`)
      load()
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  const rows = d?.requests ?? []
  const global = rows.find((r) => r.source_kind === 'global' && r.status === 'stamped')
  const stamped = rows.filter((r) => r.source_kind !== 'global' && r.status === 'stamped')
  const prev = (n: number) => { const [y, m] = month.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 + n, 1)); return t.toISOString().slice(0, 7) }

  return (
    <div className="w-full max-w-5xl text-[13px]">
      <LiveRefresh tables={['cfdi_requests', 'pms_invoices']} onChange={load} pollMs={30000} />
      <h1 className="esc-h1 text-[22px] font-semibold text-white">Facturas</h1>
      <p className="mt-1 text-navy/60">Guests request their own factura with the link on their receipt (bar) or from the reservation. Everything nobody asked a factura for goes into one factura global per month.</p>
      {d && !d.connected && <p className="mt-3 rounded bg-amber-500/15 px-3 py-2 text-amber-100">Connect <b>Facturación CFDI (SenHub)</b> under Integrations first.</p>}
      {d?.connected && d.sandbox && <p className="mt-3 rounded bg-amber-500/15 px-3 py-2 text-amber-100">Test mode (sk_test key): facturas are not sent to SAT and cost nothing.</p>}
      {error && <p className="mt-3 rounded bg-red-500/15 px-3 py-2 text-red-200">{error}</p>}
      {note && <p className="mt-3 rounded bg-emerald-500/15 px-3 py-2 text-emerald-100">{note}</p>}
      {d?.connected && <div className="mt-4"><CsdPanel /></div>}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button className={btnGhost} onClick={() => setMonth(prev(-1))}>←</button>
        <input type="month" className={input} value={month} onChange={(e) => setMonth(e.target.value)} />
        <button className={btnGhost} onClick={() => setMonth(prev(1))}>→</button>
        <span className="ml-2 text-navy/60">{stamped.length} guest factura{stamped.length === 1 ? '' : 's'}</span>
        <span className="ml-auto" />
        {global ? (
          <span className="rounded bg-emerald-500/20 px-2 py-1 text-emerald-100">Factura global made · {money(global.total)} · <a className="underline" href={`/api/factura/${global.token}/pdf`} target="_blank">PDF</a></span>
        ) : (
          <button className={btn} disabled={busy || !d?.connected || month >= today.slice(0, 7)} title={month >= today.slice(0, 7) ? 'Make it once the month has ended' : ''}
            onClick={() => act({ action: 'global', month }, `Make the factura global for ${month}? Every paid bar bill and finished stay of the month without its own factura goes into it. Guests can no longer request a factura for those bills afterwards.`)}>
            Make factura global for {month}
          </button>
        )}
      </div>

      <table className="mt-4 w-full">
        <thead className="text-navy/55"><tr><th className="py-1 text-left font-medium">Date</th><th className="text-left font-medium">Bill</th><th className="text-left font-medium">Status</th><th className="text-left font-medium">Guest (RFC)</th><th className="text-right font-medium">Total</th><th /></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-line/60 align-top">
              <td className="py-1.5">{fmtDate(r.bill_date)}</td>
              <td className="font-semibold text-white">{r.label}</td>
              <td><span className={`rounded px-1.5 py-0.5 text-[11px] ${STATUS[r.status]?.c ?? ''}`}>{STATUS[r.status]?.t ?? r.status}</span>{r.error && r.status !== 'stamped' && <div className="mt-0.5 max-w-[260px] text-[11px] text-red-300">{r.error}</div>}</td>
              <td>{r.receptor ? <>{r.receptor.nombre}<div className="text-[11px] text-navy/50">{r.receptor.rfc}{r.email ? ` · ${r.email}` : ''}</div></> : '—'}</td>
              <td className="text-right tabular-nums">{money(r.total)}</td>
              <td className="whitespace-nowrap pl-3 text-right">
                {r.status === 'stamped' && <><a className="underline" href={`/api/factura/${r.token}/pdf`} target="_blank">PDF</a> · <a className="underline" href={`/api/factura/${r.token}/xml`} target="_blank">XML</a> · <button className="text-red-300 underline" disabled={busy} onClick={() => act({ action: 'cancel', id: r.id }, `Cancel this factura at SAT (${r.uuid})?`)}>Cancel</button></>}
                {r.status === 'open' && r.url && <button className="underline" onClick={() => { navigator.clipboard?.writeText(r.url!); setNote('Guest link copied') }}>Copy guest link</button>}
              </td>
            </tr>
          ))}
          {d && !rows.length && <tr><td colSpan={6} className="py-3 text-navy/55">Nothing this month yet.</td></tr>}
        </tbody>
      </table>
    </div>
  )
}
