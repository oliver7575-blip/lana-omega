'use client'

import { useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'

const C = { card: 'rgba(255,255,255,0.045)', line: 'rgba(var(--pos-line-rgb),0.16)', olive: 'var(--pos-accent)', cream: 'var(--pos-text)', mute: 'var(--pos-mute)', ink: 'var(--pos-on-accent)' }
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`

export interface PhonePay { payTabId: string; url: string; amount: number; expiresAt: string; label: string }

/**
 * QR code for a Stripe payment page (card, Apple Pay / Google Pay, Stripe Link). Polls until paid; "Cancel"
 * closes the payment page and puts the items back on the table. Closing the window keeps the payment open —
 * the table still closes by itself when the guest pays (Stripe webhook).
 */
export default function PhonePayDialog({ pay, onPaid, onReturned, onClose }: {
  pay: PhonePay
  onPaid: () => void
  onReturned: () => void
  onClose: () => void
}) {
  const [qr, setQr] = useState<string | null>(null)
  const [status, setStatus] = useState<'waiting' | 'paid' | 'returned'>('waiting')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const done = useRef(false)
  // Latest callbacks without restarting the polling on every render of the POS.
  const cb = useRef({ onPaid, onReturned })
  cb.current = { onPaid, onReturned }

  useEffect(() => {
    QRCode.toDataURL(pay.url, { width: 560, margin: 2, errorCorrectionLevel: 'M' }).then(setQr).catch(() => setQr(null))
  }, [pay.url])

  useEffect(() => {
    const t = setInterval(async () => {
      if (done.current) return
      const j = await fetch(`/api/pos/phone/${pay.payTabId}`).then((r) => r.json()).catch(() => ({}))
      if (j.status === 'paid') { done.current = true; setStatus('paid'); cb.current.onPaid() }
      if (j.status === 'returned') { done.current = true; setStatus('returned'); cb.current.onReturned() }
    }, 3000)
    return () => clearInterval(t)
  }, [pay.payTabId])

  async function cancel() {
    if (!confirm('Cancel this phone payment? The items go back on the table.')) return
    setBusy(true)
    const j = await fetch(`/api/pos/phone/${pay.payTabId}`, { method: 'DELETE' }).then((r) => r.json()).catch(() => ({}))
    setBusy(false)
    done.current = true
    if (j.status === 'paid') { setStatus('paid'); cb.current.onPaid() } else { setStatus('returned'); cb.current.onReturned() }
  }

  const minutes = Math.max(0, Math.round((Date.parse(pay.expiresAt) - Date.now()) / 60000))

  return (
    <div className="fixed inset-0 z-[98] flex items-center justify-center bg-black/80 p-3" onClick={status !== 'waiting' ? onClose : undefined}>
      <div className="w-full max-w-sm rounded-3xl p-5 text-center" style={{ background: 'var(--pos-panel)', border: `1px solid ${C.line}`, color: C.cream }} onClick={(e) => e.stopPropagation()}>
        <p className="text-sm" style={{ color: C.mute }}>{pay.label}</p>
        <p className="mb-3 text-3xl font-semibold">{money(pay.amount)}</p>
        {status === 'waiting' && (
          <>
            {/* Fixed square, image centred inside it (the QR image already has its own white margin). */}
            <div className="mx-auto mb-3 flex h-[260px] w-[260px] items-center justify-center overflow-hidden rounded-2xl bg-white">
              {qr
                ? <img src={qr} alt="Scan to pay" width={244} height={244} className="block h-[244px] w-[244px] max-w-none object-contain" style={{ imageRendering: 'pixelated' }} />
                : <span className="text-sm text-stone-500">Loading…</span>}
            </div>
            <p className="text-base font-semibold">Scan with your phone camera to pay — or send the link</p>
            <p className="mb-1 text-sm" style={{ color: C.mute }}>Card · Apple Pay · Google Pay · Link</p>
            <p className="mb-4 text-xs" style={{ color: C.mute }}>Escanea con la cámara de tu teléfono para pagar · valid {minutes} min</p>
            <div className="mb-3 grid grid-cols-2 gap-2">
              <button className="rounded-xl py-2.5 text-sm font-semibold" style={{ background: C.card, border: `1px solid ${C.line}` }}
                onClick={async () => {
                  // Share sheet on iPad / phones (WhatsApp, Messages, Mail…); copy as fallback.
                  const text = `${pay.label} · ${money(pay.amount)} — pay here / paga aquí: ${pay.url}`
                  if (typeof navigator !== 'undefined' && navigator.share) {
                    try { await navigator.share({ title: 'Payment / Pago', text }); return } catch { /* cancelled */ }
                  }
                  await navigator.clipboard?.writeText(pay.url).catch(() => {})
                  setCopied(true); setTimeout(() => setCopied(false), 2000)
                }}>Share link</button>
              <button className="rounded-xl py-2.5 text-sm font-semibold" style={{ background: C.card, border: `1px solid ${C.line}` }}
                onClick={async () => { await navigator.clipboard?.writeText(pay.url).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 2000) }}>
                {copied ? 'Copied ✓' : 'Copy link'}
              </button>
            </div>
            <p className="mb-3 flex items-center justify-center gap-2 text-sm" style={{ color: C.mute }}>
              <span className="inline-block h-2 w-2 animate-pulse rounded-full" style={{ background: C.olive }} /> Waiting for payment…
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button className="rounded-xl py-3 font-semibold" style={{ background: C.card, border: `1px solid ${C.line}` }} onClick={onClose}>Hide</button>
              <button className="rounded-xl py-3 font-semibold text-red-200" style={{ background: C.card, border: `1px solid ${C.line}` }} disabled={busy} onClick={cancel}>Cancel payment</button>
            </div>
            <p className="mt-2 text-[11px]" style={{ color: C.mute }}>Hide keeps the payment open: the table closes by itself when the guest pays.</p>
          </>
        )}
        {status === 'paid' && (
          <>
            <p className="my-6 text-6xl">✓</p>
            <p className="mb-4 text-lg font-semibold">Paid</p>
            <button className="w-full rounded-xl py-3 font-bold" style={{ background: C.olive, color: C.ink }} onClick={onClose}>Done</button>
          </>
        )}
        {status === 'returned' && (
          <>
            <p className="my-6 text-lg">Not paid — the items are back on the table.</p>
            <button className="w-full rounded-xl py-3 font-bold" style={{ background: C.card, border: `1px solid ${C.line}` }} onClick={onClose}>OK</button>
          </>
        )}
      </div>
    </div>
  )
}
