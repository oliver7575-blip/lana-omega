'use client'

import { useEffect, useState } from 'react'

type Kind = 'checkout' | 'full' | 'half'
const LABEL: Record<Kind, string> = { checkout: 'Check-out clean', full: 'Full clean (stay-over)', half: 'Half clean (stay-over)' }

/** Edit the cleaning checklists (one item per line). Cleaners tick them in their app before "Limpia y lista". */
export default function ChecklistModal({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState<Record<Kind, string> | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    fetch('/api/cleaning/checklists').then((r) => r.json()).then((j) => {
      const c = j.checklists ?? { checkout: [], full: [], half: [] }
      setText({ checkout: c.checkout.join('\n'), full: c.full.join('\n'), half: c.half.join('\n') })
    }).catch(() => setError('Could not load the checklists'))
  }, [])

  async function save() {
    if (!text) return
    setBusy(true); setError(null)
    const lines = (k: Kind) => text[k].split('\n').map((x) => x.trim()).filter(Boolean)
    const r = await fetch('/api/cleaning/checklists', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ checklists: { checkout: lines('checkout'), full: lines('full'), half: lines('half') } }) })
    setBusy(false)
    if (r.ok) onClose()
    else setError((await r.json().catch(() => ({}))).error ?? 'Could not save')
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-white/10 bg-[#0d1424] p-4 text-[13px] text-[#eaf0fb]" onClick={(e) => e.stopPropagation()}>
        <p className="text-[15px] font-semibold">Cleaning checklists</p>
        <p className="mb-3 text-[12px] text-[#9fb3dc]">One item per line, in Spanish for the team. Cleaners tick every item before «Limpia y lista». Leave a list empty to skip it.</p>
        {!text ? <p className="text-[#9fb3dc]">{error ?? 'Loading…'}</p> : (
          <div className="grid gap-3 md:grid-cols-3">
            {(Object.keys(LABEL) as Kind[]).map((k) => (
              <label key={k} className="flex flex-col gap-1 text-[12px] text-[#9fb3dc]">{LABEL[k]}
                <textarea rows={12} value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })}
                  placeholder={k === 'checkout' ? 'Cambiar sábanas\nCambiar toallas\nLimpiar baño\nTrapear\nRevisar minibar' : ''}
                  className="rounded-md border border-white/15 bg-black/30 px-2 py-1.5 text-[13px] text-white focus:outline-none" />
              </label>
            ))}
          </div>
        )}
        {error && text && <p className="mt-2 text-red-300">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-full border border-white/20 px-4 py-1.5">Cancel</button>
          <button onClick={save} disabled={busy || !text} className="rounded-full bg-[#8fb4ff] px-4 py-1.5 font-semibold text-[#0d1424] disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  )
}
