'use client'

import { useEffect, useState } from 'react'

function b64ToBytes(b64: string): Uint8Array {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4)
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

type State = 'loading' | 'unsupported' | 'needs-install' | 'off' | 'on' | 'denied'

/** Registers the service worker and lets this device turn push notifications on or off. */
export default function EnableNotifications({ compact = false }: { compact?: boolean }) {
  const [state, setState] = useState<State>('loading')
  const [msg, setMsg] = useState('')

  useEffect(() => {
    ;(async () => {
      try {
        if ('serviceWorker' in navigator) await navigator.serviceWorker.register('/sw.js')
        const ios = /iphone|ipad|ipod/i.test(navigator.userAgent)
        const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true
        if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
          setState(ios && !standalone ? 'needs-install' : 'unsupported')
          return
        }
        if (Notification.permission === 'denied') return setState('denied')
        const reg = await navigator.serviceWorker.ready
        const sub = await reg.pushManager.getSubscription()
        setState(sub && Notification.permission === 'granted' ? 'on' : 'off')
      } catch {
        setState('unsupported')
      }
    })()
  }, [])

  async function enable() {
    setMsg('')
    try {
      const perm = await Notification.requestPermission()
      if (perm !== 'granted') return setState(perm === 'denied' ? 'denied' : 'off')
      const reg = await navigator.serviceWorker.ready
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!) as BufferSource }))
      const res = await fetch('/api/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub.toJSON()) })
      if (!res.ok) throw new Error('Could not save')
      setState('on')
      await fetch('/api/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ test: true }) })
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Something went wrong')
    }
  }

  async function disable() {
    const reg = await navigator.serviceWorker.ready
    const sub = await reg.pushManager.getSubscription()
    if (sub) {
      await fetch('/api/push/subscribe', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) })
      await sub.unsubscribe()
    }
    setState('off')
  }

  if (state === 'loading') return null
  if (compact && (state === 'on' || state === 'unsupported')) return null

  const btn = 'rounded-md border border-line px-3 py-1.5 text-xs font-medium hover:bg-white/10'
  return (
    <div className={compact ? 'px-3 pb-2 text-center' : 'rounded-lg border border-line p-4'}>
      {!compact && <h3 className="text-sm font-semibold">Phone notifications</h3>}
      {state === 'off' && (
        <>
          {!compact && <p className="mb-2 mt-1 text-xs opacity-70">Get an alert on this device when a guest is waiting, a task is assigned or the team is escalated to.</p>}
          <button onClick={enable} className={btn}>🔔 Enable notifications</button>
        </>
      )}
      {state === 'on' && (
        <>
          <p className="mb-2 mt-1 text-xs opacity-70">Notifications are on for this device.</p>
          <button onClick={disable} className={btn}>Turn off</button>
        </>
      )}
      {state === 'denied' && <p className="mt-1 text-[11px] opacity-70">Notifications are blocked. Allow them for this site in your phone/browser settings.</p>}
      {state === 'needs-install' && (
        <p className="mt-1 text-[11px] opacity-70">On iPhone: tap the Share icon in Safari → “Add to Home Screen”, open the app from the home screen, then enable notifications there.</p>
      )}
      {state === 'unsupported' && !compact && <p className="mt-1 text-xs opacity-70">This browser does not support push notifications.</p>}
      {msg && <p className="mt-1 text-[11px] text-red-400">{msg}</p>}
    </div>
  )
}
