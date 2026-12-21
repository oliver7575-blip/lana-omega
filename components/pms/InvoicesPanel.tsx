'use client'

import { useCallback, useEffect, useState } from 'react'
import { api, btn, btnGhost, input, money } from './shared'

interface Inv { id: string; number: number; folio?: string | null; issued_at: string; language: string; status: string; bill_to: { name: string; company?: string }; totals: { total: number; balance: number } }
interface Issuer { name?: string; legal_name?: string; rfc?: string; address?: string; email?: string; phone?: string; footer?: string }

/** Invoices for one reservation: issue (frozen copy of the bill), open to print / save as PDF, void. */
export default function InvoicesPanel({ reservationId, guest, readOnly }: {
  reservationId: string
  guest: { name: string; email: string | null }
  readOnly?: boolean
}) {
  const [list, setList] = useState<Inv[]>([])
  const [open, setOpen] = useState(false)
  const [hotelOpen, setHotelOpen] = useState(false)
  const [issuer, setIssuer] = useState<Issuer>({})
  const [f, setF] = useState({ name: guest.name, company: '', rfc: '', address: '', email: guest.email ?? '', language: 'es' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    try { setList((await api<{ invoices: Inv[] }>(`/api/pms/reservations/${reservationId}/invoices`)).invoices) } catch { /* ignore */ }
  }, [reservationId])
  useEffect(() => {
    load()
    api<{ issuer: Issuer }>('/api/pms/invoice-settings').then((j) => setIssuer(j.issuer)).catch(() => {})
  }, [load])

  async function issue() {
    setBusy(true); setErr(null)
    try {
      const j = await api<{ invoice: { id: string } }>(`/api/pms/reservations/${reservationId}/invoices`, {
        method: 'POST', body: JSON.stringify({ language: f.language, bill_to: f }),
      })
      setOpen(false)
      await load()
      window.open(`/pms/invoices/${j.invoice.id}`, '_blank')
    } catch (e) { setErr(e instanceof Error ? e.message : 'Could not create the invoice') } finally { setBusy(false) }
  }

  async function saveHotel() {
    setBusy(true); setErr(null)
    try {
      setIssuer((await api<{ issuer: Issuer }>('/api/pms/invoice-settings', { method: 'PATCH', body: JSON.stringify(issuer) })).issuer)
      setHotelOpen(false)
    } catch (e) { setErr(e instanceof Error ? e.message : 'Could not save') } finally { setBusy(false) }
  }

  async function voidInv(i: Inv) {
    if (!window.confirm(`Void invoice ${i.folio ?? String(i.number).padStart(4, '0')}? It stays on file marked VOID; issue a new one if needed.`)) return
    try { await api(`/api/pms/invoices/${i.id}`, { method: 'PATCH', body: JSON.stringify({ action: 'void' }) }); load() } catch (e) { setErr(e instanceof Error ? e.message : 'Could not void') }
  }

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value })
  const setI = (k: keyof Issuer) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setIssuer({ ...issuer, [k]: e.target.value })
  const lbl = 'flex flex-col gap-1 text-[12px] text-navy/60'

  return (
    <section className="rounded-lg border border-line bg-surface/40 p-3 text-[13px] lg:col-span-2">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <p className="font-semibold text-white">Invoices</p>
        {!readOnly && <button className={btnGhost} onClick={() => setOpen(!open)}>Create invoice</button>}
        {!readOnly && <button className="text-[12px] text-navy/55 hover:text-white" onClick={() => setHotelOpen(!hotelOpen)}>Hotel details on invoices</button>}
        {!issuer.legal_name && !issuer.rfc && <span className="text-[11px] text-amber-200">Add the hotel&apos;s legal name and RFC first</span>}
      </div>
      {err && <p className="mb-2 text-[12px] text-red-300">{err}</p>}

      {hotelOpen && (
        <div className="mb-3 grid gap-2 rounded-md border border-line p-3 sm:grid-cols-2">
          <label className={lbl}>Name on invoices<input className={input} value={issuer.name ?? ''} onChange={setI('name')} /></label>
          <label className={lbl}>Legal name (razón social)<input className={input} value={issuer.legal_name ?? ''} onChange={setI('legal_name')} /></label>
          <label className={lbl}>RFC<input className={input} value={issuer.rfc ?? ''} onChange={setI('rfc')} /></label>
          <label className={lbl}>Phone<input className={input} value={issuer.phone ?? ''} onChange={setI('phone')} /></label>
          <label className={`${lbl} sm:col-span-2`}>Address<textarea rows={2} className={input} value={issuer.address ?? ''} onChange={setI('address')} /></label>
          <label className={lbl}>Email<input className={input} value={issuer.email ?? ''} onChange={setI('email')} /></label>
          <label className={lbl}>Footer text (optional)<input className={input} value={issuer.footer ?? ''} onChange={setI('footer')} placeholder="e.g. Thank you for staying with us" /></label>
          <div className="sm:col-span-2"><button className={btn} disabled={busy} onClick={saveHotel}>Save hotel details</button></div>
        </div>
      )}

      {open && (
        <div className="mb-3 grid gap-2 rounded-md border border-line p-3 sm:grid-cols-2">
          <label className={lbl}>Name<input className={input} value={f.name} onChange={set('name')} /></label>
          <label className={lbl}>Company (optional)<input className={input} value={f.company} onChange={set('company')} /></label>
          <label className={lbl}>RFC / tax ID (optional)<input className={input} value={f.rfc} onChange={set('rfc')} /></label>
          <label className={lbl}>Email<input className={input} value={f.email} onChange={set('email')} /></label>
          <label className={`${lbl} sm:col-span-2`}>Address (optional)<textarea rows={2} className={input} value={f.address} onChange={set('address')} /></label>
          <label className={lbl}>Language
            <select className={input} value={f.language} onChange={set('language')}><option value="es">Español</option><option value="en">English</option></select>
          </label>
          <div className="flex items-end gap-2">
            <button className={btn} disabled={busy || !f.name.trim()} onClick={issue}>{busy ? 'Creating…' : 'Create & open'}</button>
            <button className={btnGhost} onClick={() => setOpen(false)}>Cancel</button>
          </div>
          <p className="text-[11px] text-navy/45 sm:col-span-2">The invoice is a copy of the bill as it is now: charges with net, IVA and ISH, payments and balance. It is not a CFDI.</p>
        </div>
      )}

      {list.length === 0 ? <p className="text-[12px] text-navy/55">No invoices yet.</p> : (
        <table className="w-full text-[12px]">
          <tbody>
            {list.map((i) => (
              <tr key={i.id} className={`border-t border-line/60 first:border-t-0 ${i.status === 'void' ? 'text-navy/40 line-through' : 'text-navy/85'}`}>
                <td className="py-1 pr-2 font-mono">{i.folio ?? String(i.number).padStart(4, '0')}</td>
                <td className="pr-2">{new Date(i.issued_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                <td className="pr-2">{i.bill_to.company || i.bill_to.name}</td>
                <td className="pr-2 text-right">{money(i.totals.total)}</td>
                <td className="pr-2 uppercase text-navy/50">{i.language}</td>
                <td className="w-28 text-right">
                  <a className="text-[11px] text-clay hover:underline" href={`/pms/invoices/${i.id}`} target="_blank" rel="noreferrer">open</a>
                  {i.status === 'issued' && !readOnly && <button className="ml-3 text-[11px] text-red-300 hover:underline" onClick={() => voidInv(i)}>void</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
