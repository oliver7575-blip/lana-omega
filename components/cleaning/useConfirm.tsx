'use client'

import { useCallback, useRef, useState } from 'react'

/**
 * A confirmation window for the cleaner app, titled "Favor de confirmar -" (the phone's built-in
 * pop-up always shows the website address as its title). Usage:
 *   const [confirmDialog, ask] = useConfirm()
 *   if (await ask('¿…?')) …   and render {confirmDialog} once in the page.
 */
type Labels = { yes: string; no: string }

export function useConfirm(): [React.ReactNode, (message: string, labels?: Labels) => Promise<boolean>] {
  const [message, setMessage] = useState<string | null>(null)
  // Custom answers (e.g. "Sí, terminé" / "No") make it a real question: tapping outside doesn't answer it.
  const [labels, setLabels] = useState<Labels | null>(null)
  const resolver = useRef<((ok: boolean) => void) | null>(null)

  const ask = useCallback((m: string, l?: Labels) => {
    setMessage(m)
    setLabels(l ?? null)
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve
    })
  }, [])

  const close = (ok: boolean) => {
    setMessage(null)
    resolver.current?.(ok)
    resolver.current = null
  }

  const dialog = message ? (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-5" onClick={() => { if (!labels) close(false) }}>
      <div className="w-full max-w-sm rounded-2xl border border-[#8fb4ff]/25 bg-[#13234d] p-5 text-[#eaf0fb]" onClick={(e) => e.stopPropagation()}>
        <p className="text-[20px] font-bold text-white">Favor de confirmar -</p>
        <p className="mt-3 text-[16px] leading-6 text-[#cfdcff]">{message}</p>
        <div className="mt-5 grid grid-cols-2 gap-2">
          <button onClick={() => close(false)} className="rounded-xl bg-white/10 py-3 text-[16px] font-semibold text-white">
            {labels?.no ?? 'Cancelar'}
          </button>
          <button onClick={() => close(true)} className="rounded-xl bg-emerald-500 py-3 text-[16px] font-bold text-white">
            {labels?.yes ?? 'Confirmar'}
          </button>
        </div>
      </div>
    </div>
  ) : null

  return [dialog, ask]
}
