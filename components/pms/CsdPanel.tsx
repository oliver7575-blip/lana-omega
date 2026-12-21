'use client'

import { useCallback, useEffect, useState } from 'react'
import { btn, input } from '@/components/pms/shared'

/** Owner-only: upload the hotel's CSD (sello digital) to SenHub. Files and password go straight to SenHub. */
export default function CsdPanel() {
  const [list, setList] = useState<unknown>(null)
  const [rfc, setRfc] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [hidden, setHidden] = useState(false)
  const [replacing, setReplacing] = useState(false)

  const load = useCallback(() => {
    fetch('/api/cfdi/csd').then(async (r) => {
      const j = await r.json().catch(() => ({}))
      if (r.status === 403) { setHidden(true); return }
      if (!r.ok) { setErr(j.error ?? 'Could not read the CSD'); return }
      setList(j.csd); setRfc(j.rfc ?? ''); setErr(null)
    }).catch(() => setErr('Could not reach the server'))
  }, [])
  useEffect(load, [load])
  if (hidden) return null

  const items = Array.isArray(list) ? list : Array.isArray((list as { data?: unknown[] })?.data) ? (list as { data: unknown[] }).data : []
  const mine = items.filter((x) => !rfc || JSON.stringify(x).toUpperCase().includes(rfc))

  async function upload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const formEl = e.currentTarget
    setBusy(true); setErr(null); setOk(null)
    try {
      const r = await fetch('/api/cfdi/csd', { method: 'POST', body: new FormData(formEl) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error ?? 'Upload failed')
      setOk('CSD uploaded to SenHub.')
      setReplacing(false)
      formEl.reset()
      load()
    } catch (x) { setErr((x as Error).message) } finally { setBusy(false) }
  }

  return (
    <section className="mb-4 rounded-lg border border-line bg-surface/40 p-3 text-[12px] text-navy/70">
      <p className="mb-1 font-semibold text-white">Sello digital (CSD)</p>
      <p className="mb-2">
        {mine.length > 0
          ? <span className="text-emerald-300">SenHub has a CSD for {rfc || 'this RFC'} ✓ — every factura is signed with it automatically; nothing to enter again until it expires (4 years).</span>
          : <span className="text-amber-200">No CSD at SenHub yet for {rfc || 'this RFC'} — facturas can&apos;t be stamped until it&apos;s uploaded.</span>}
      </p>
      {mine.length > 0 && !replacing && (
        <button type="button" onClick={() => setReplacing(true)} className="text-[11px] underline text-navy/55">Replace CSD (new certificate)</button>
      )}
      {(mine.length === 0 || replacing) && <form onSubmit={upload} className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">Certificate (.cer)<input name="cer" type="file" accept=".cer" required className="text-white" /></label>
        <label className="flex flex-col gap-1">Private key (.key)<input name="key" type="file" accept=".key" required className="text-white" /></label>
        <label className="flex flex-col gap-1">CSD password<input name="password" type="password" autoComplete="off" required className={`${input} w-48`} /></label>
        <button className={btn} disabled={busy}>{busy ? 'Uploading…' : mine.length ? 'Replace CSD' : 'Upload CSD'}</button>
      </form>}
      {ok && <p className="mt-2 text-emerald-300">{ok}</p>}
      {err && <p className="mt-2 text-red-300">{err}</p>}
      <p className="mt-2 text-[11px] text-navy/45">The CSD from CertiSAT (Tipo SELLO), not the e.firma. The files and password are sent straight to SenHub; Omega doesn&apos;t keep them.</p>
    </section>
  )
}
