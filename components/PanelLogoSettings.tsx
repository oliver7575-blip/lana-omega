'use client'

import { useEffect, useRef, useState } from 'react'

type Mode = 'name' | 'logo' | 'both'

function shrink(file: File): Promise<string> {
  return new Promise((ok, bad) => {
    const img = new Image()
    img.onload = () => {
      const s = Math.min(1, 660 / img.width, 330 / img.height)
      const cv = document.createElement('canvas')
      cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s)
      cv.getContext('2d')!.drawImage(img, 0, 0, cv.width, cv.height)
      ok(cv.toDataURL('image/png'))
      URL.revokeObjectURL(img.src)
    }
    img.onerror = () => bad(new Error('Could not read that image'))
    img.src = URL.createObjectURL(file)
  })
}

/** Settings card: what shows top-left in the panel — the hotel name, a logo, or both. */
export default function PanelLogoSettings() {
  const [logo, setLogo] = useState<string | null>(null)
  const [mode, setMode] = useState<Mode>('name')
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    fetch('/api/pms/panel-logo').then((r) => (r.ok ? r.json() : null)).then((j) => { if (j) { setLogo(j.logo); setMode(j.mode) } setReady(true) })
  }, [])

  async function save(body: { logo?: string | null; mode?: Mode }) {
    setBusy(true); setErr(null)
    try {
      const r = await fetch('/api/pms/panel-logo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error ?? 'Could not save')
      setLogo(j.logo); setMode(j.mode)
      window.dispatchEvent(new Event('panel-brand-changed'))
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  async function upload(f: File | undefined) {
    if (!f) return
    try { const l = await shrink(f); await save({ logo: l, mode: mode === 'name' ? 'both' : mode }) } catch (e) { setErr((e as Error).message) }
    if (fileRef.current) fileRef.current.value = ''
  }

  if (!ready) return null
  const opts: [Mode, string][] = [['name', 'Name'], ['logo', 'Logo'], ['both', 'Both']]
  return (
    <section style={{ border: '1px solid rgba(231,233,240,0.15)', borderRadius: 10, padding: 16, marginBottom: 24 }}>
      <h2 style={{ marginTop: 0, fontSize: 18 }}>Panel logo</h2>
      <p style={{ margin: '4px 0 12px', fontSize: 13, opacity: 0.7 }}>What shows at the top of the side menu: the hotel&apos;s name, your logo, or both.</p>
      <input ref={fileRef} type="file" accept="image/png,image/jpeg" style={{ display: 'none' }} onChange={(e) => upload(e.target.files?.[0])} />
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        {logo ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={logo} alt="Panel logo" style={{ height: 40, maxWidth: 160, objectFit: 'contain', background: '#fff', borderRadius: 6, padding: 4, border: '1px solid rgba(0,0,0,0.1)' }} />
            <button type="button" disabled={busy} onClick={() => fileRef.current?.click()}>Change logo</button>
            <button type="button" disabled={busy} onClick={() => confirm('Remove the logo from the panel?') && save({ logo: null })}>Remove</button>
          </>
        ) : (
          <button type="button" disabled={busy} onClick={() => fileRef.current?.click()}>Upload logo (PNG or JPG)</button>
        )}
        <span role="radiogroup" aria-label="Show" style={{ display: 'inline-flex', border: '1px solid rgba(94,61,143,0.4)', borderRadius: 999, padding: 2, marginLeft: 'auto' }}>
          {opts.map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={mode === k} disabled={busy || (k !== 'name' && !logo)}
              title={k !== 'name' && !logo ? 'Upload a logo first' : undefined}
              onClick={() => mode !== k && save({ mode: k })}
              style={{ border: 'none', borderRadius: 999, padding: '5px 14px', fontSize: 13, cursor: 'pointer', background: mode === k ? 'var(--e-5e3d8f)' : 'transparent', color: mode === k ? '#fff' : 'inherit', opacity: k !== 'name' && !logo ? 0.4 : 1 }}>
              {l}
            </button>
          ))}
        </span>
      </div>
      {err && <p style={{ color: 'var(--e-f87171)', fontSize: 13, marginTop: 8 }}>{err}</p>}
    </section>
  )
}
