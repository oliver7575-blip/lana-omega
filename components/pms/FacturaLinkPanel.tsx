'use client'

import { useState } from 'react'
import { api, btnGhost } from './shared'

/** Reservation page: the guest's self-service factura link (CFDI through SenHub). */
export default function FacturaLinkPanel({ reservationId, guestEmail, country }: { reservationId: string; guestEmail: string | null; country: string | null }) {
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lang = !country || /m[eé]xico|^mx$/i.test(country) ? 'es' : 'en'
  async function run(action: 'link' | 'email_link') {
    setBusy(true); setNote(null)
    try {
      const r = await api<{ url: string; status: string }>('/api/cfdi', { method: 'POST', body: JSON.stringify({ action, kind: 'reservation', id: reservationId, to: guestEmail, lang }) })
      if (action === 'link') { await navigator.clipboard?.writeText(r.url).catch(() => {}); setNote(r.status === 'stamped' ? 'The guest already has a factura — link copied' : 'Guest factura link copied') }
      else setNote(`Link emailed to ${guestEmail}`)
    } catch (e) { setNote((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2 text-[12.5px]">
      <span className="font-semibold text-white">Factura (CFDI)</span>
      <span className="text-navy/55">the guest fills in their tax details themselves</span>
      <span className="ml-auto flex gap-2">
        <button className={btnGhost} disabled={busy} onClick={() => run('link')}>Copy guest link</button>
        {guestEmail && <button className={btnGhost} disabled={busy} onClick={() => run('email_link')}>Email link to guest</button>}
      </span>
      {note && <p className="w-full text-[12px] text-navy/70">{note}</p>}
    </div>
  )
}
