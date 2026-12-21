'use client'

import { use, useEffect, useMemo, useState } from 'react'

/*
 * Guest's online check-in (opened by their private link, no login), in the Escalón "Violeta" look.
 * All colours are inline so the panel's own themes never touch this page.
 */

interface Data {
  hotel: string
  rules: { en: string; es: string }
  reservation: {
    code: string; status: string; check_in: string; check_out: string; adults: number; children: number
    guest_name: string; guest_email: string | null; guest_phone: string | null; guest_country: string | null; estimated_arrival: string | null
    room_type: string; ota_collects: boolean
  }
  balance: number
  paid: number
  done: boolean
  submitted: null | { full_name: string; arrival_time: string | null; has_photo: boolean; submitted_at: string }
}

const C = {
  bg: '#f1efe9', card: '#fbfaf7', line: '#d9d4c9', ink: '#23241f', mute: '#6a6a60', violet: '#5e3d8f', violet2: '#7d5bb3',
  yellow: '#f2c94c', maroon: '#7b2333', ok: '#2f6b3a', err: '#a8322a',
}
const serif = 'var(--font-fraunces), Georgia, serif'

const T = {
  en: {
    title: 'Online check-in', intro: 'Save time on arrival — it takes about two minutes.', stay: 'Your stay', nights: (n: number) => `${n} night${n === 1 ? '' : 's'}`,
    guests: (a: number, c: number) => `${a} adult${a === 1 ? '' : 's'}${c ? ` · ${c} child${c === 1 ? '' : 'ren'}` : ''}`, booking: 'Booking',
    details: 'Your details', fullName: 'Full name (as on your ID)', nationality: 'Nationality', birth: 'Date of birth', email: 'Email', phone: 'Phone / WhatsApp',
    address: 'Home address (optional)', arrival: 'Estimated arrival time', adults: 'Adults', children: 'Children',
    idTitle: 'ID or passport', optional: 'optional', idType: 'Document', passport: 'Passport', idCard: 'ID card', license: "Driver's licence", idNumber: 'Document number',
    photo: 'Photo of your ID or passport', photoHelp: 'Take a photo or choose one. It is only seen by the hotel staff.', photoChosen: 'Photo added', change: 'Change',
    rules: 'House rules', accept: 'I have read and accept the house rules.', signature: 'Signature — type your full name', send: 'Complete check-in', sending: 'Sending…',
    doneTitle: 'You are checked in online', doneText: 'Thank you! We have your details. When you arrive, just collect your key at reception.',
    edit: 'Edit my details', balance: 'Balance to pay', payNow: 'Pay now by card', payLater: 'You can also pay at the hotel.', paidAll: 'Your stay is fully paid.',
    otaPaid: (s: string) => `Your stay is paid through ${s}.`, invalid: 'This check-in link is not valid. Please contact the hotel.', closed: 'This booking can no longer be checked in online.',
    loading: 'Loading…', required: 'Required',
  },
  es: {
    title: 'Check-in en línea', intro: 'Ahorra tiempo a tu llegada: toma unos dos minutos.', stay: 'Tu estancia', nights: (n: number) => `${n} noche${n === 1 ? '' : 's'}`,
    guests: (a: number, c: number) => `${a} adulto${a === 1 ? '' : 's'}${c ? ` · ${c} niño${c === 1 ? '' : 's'}` : ''}`, booking: 'Reserva',
    details: 'Tus datos', fullName: 'Nombre completo (como en tu identificación)', nationality: 'Nacionalidad', birth: 'Fecha de nacimiento', email: 'Correo', phone: 'Teléfono / WhatsApp',
    address: 'Domicilio (opcional)', arrival: 'Hora estimada de llegada', adults: 'Adultos', children: 'Niños',
    idTitle: 'Identificación o pasaporte', optional: 'opcional', idType: 'Documento', passport: 'Pasaporte', idCard: 'INE / ID', license: 'Licencia de conducir', idNumber: 'Número de documento',
    photo: 'Foto de tu identificación o pasaporte', photoHelp: 'Toma una foto o elige una. Solo la ve el personal del hotel.', photoChosen: 'Foto añadida', change: 'Cambiar',
    rules: 'Reglamento', accept: 'He leído y acepto el reglamento del hotel.', signature: 'Firma: escribe tu nombre completo', send: 'Completar check-in', sending: 'Enviando…',
    doneTitle: 'Tu check-in en línea está listo', doneText: '¡Gracias! Ya tenemos tus datos. Al llegar, solo recoge tu llave en recepción.',
    edit: 'Editar mis datos', balance: 'Saldo por pagar', payNow: 'Pagar ahora con tarjeta', payLater: 'También puedes pagar en el hotel.', paidAll: 'Tu estancia está pagada.',
    otaPaid: (s: string) => `Tu estancia está pagada a través de ${s}.`, invalid: 'Este enlace de check-in no es válido. Por favor contacta al hotel.', closed: 'Esta reserva ya no se puede registrar en línea.',
    loading: 'Cargando…', required: 'Obligatorio',
  },
}

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export default function CheckinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params)
  const [lang, setLang] = useState<'en' | 'es'>('en')
  const [d, setD] = useState<Data | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<{ msg: string; field?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [photo, setPhoto] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [f, setF] = useState({ full_name: '', nationality: '', birth_date: '', email: '', phone: '', address: '', arrival_time: '', adults: '1', children: '0', id_type: 'passport', id_number: '', signature: '', accept: false })
  const t = T[lang]

  useEffect(() => {
    // Spanish for Spanish browsers, unless the guest switches.
    if (typeof navigator !== 'undefined' && /^es/i.test(navigator.language)) setLang('es')
    fetch(`/api/checkin/${token}`).then(async (r) => {
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'x')
      const x = j as Data
      setD(x)
      setF((p) => ({ ...p, full_name: x.reservation.guest_name ?? '', email: x.reservation.guest_email ?? '', phone: x.reservation.guest_phone ?? '',
        nationality: x.reservation.guest_country ?? '', arrival_time: x.reservation.estimated_arrival ?? '', adults: String(x.reservation.adults || 1), children: String(x.reservation.children || 0) }))
    }).catch(() => setLoadError('invalid'))
  }, [token])

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  const nights = useMemo(() => d ? Math.round((Date.parse(d.reservation.check_out) - Date.parse(d.reservation.check_in)) / 86400000) : 0, [d])
  const day = (s: string) => new Date(`${s}T12:00:00`).toLocaleDateString(lang === 'es' ? 'es-MX' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short' })

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (!f.accept) return setError({ msg: lang === 'es' ? 'Acepta el reglamento para continuar.' : 'Please accept the house rules.', field: 'accept' })
    setBusy(true)
    try {
      const fd = new FormData()
      for (const [k, v] of Object.entries(f)) fd.append(k, k === 'accept' ? (v ? 'yes' : 'no') : String(v))
      fd.append('language', lang)
      if (photo) fd.append('id_photo', photo)
      const r = await fetch(`/api/checkin/${token}`, { method: 'POST', body: fd })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) return setError({ msg: j.error || 'Error', field: j.field })
      const again = await fetch(`/api/checkin/${token}`).then((x) => x.json())
      setD(again); setEditing(false); setPhoto(null)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } finally { setBusy(false) }
  }

  async function pay() {
    setBusy(true); setError(null)
    try {
      const r = await fetch(`/api/checkin/${token}/pay`, { method: 'POST' })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j.url) return setError({ msg: j.error || 'Error' })
      window.location.href = j.url
    } finally { setBusy(false) }
  }

  const shell = (children: React.ReactNode) => (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.ink, fontFamily: 'var(--font-inter), system-ui, sans-serif' }}>
      <div style={{ maxWidth: 560, margin: '0 auto', padding: '28px 18px 60px' }}>
        <header style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 22 }}>
          <span aria-hidden style={{ width: 30, height: 30, borderRadius: 6, background: C.maroon, border: `2px solid ${C.violet}`, boxSizing: 'border-box' }} />
          <span style={{ fontFamily: serif, fontSize: 22 }}>{d?.hotel ?? ''}</span>
          <span role="group" aria-label="Language" style={{ marginLeft: 'auto', display: 'flex', gap: 2, padding: 3, borderRadius: 999, background: 'rgba(94,61,143,.08)' }}>
            {(['en', 'es'] as const).map((l) => (
              <button key={l} type="button" onClick={() => setLang(l)} aria-pressed={lang === l}
                style={{ border: 0, cursor: 'pointer', borderRadius: 999, padding: '5px 12px', fontSize: 12, fontWeight: 700, color: C.violet, background: lang === l ? '#fff' : 'transparent', boxShadow: lang === l ? '0 1px 3px rgba(94,61,143,.18)' : 'none' }}>{l.toUpperCase()}</button>
            ))}
          </span>
        </header>
        {children}
      </div>
    </div>
  )

  if (loadError) return shell(<p style={{ padding: 20, background: C.card, borderRadius: 16 }}>{t.invalid}</p>)
  if (!d) return shell(<p style={{ color: C.mute }}>{t.loading}</p>)
  const r = d.reservation
  const closed = ['cancelled', 'no_show', 'checked_out'].includes(r.status)
  const card: React.CSSProperties = { background: C.card, border: `1px solid ${C.line}`, borderRadius: 18, padding: 18, marginBottom: 14 }
  const label: React.CSSProperties = { display: 'block', fontSize: 12.5, color: C.mute, marginBottom: 4 }
  const input = (bad?: boolean): React.CSSProperties => ({ width: '100%', boxSizing: 'border-box', padding: '11px 12px', fontSize: 16, borderRadius: 12, border: `1px solid ${bad ? C.err : C.line}`, background: '#fff', color: C.ink, outline: 'none' })
  const h2: React.CSSProperties = { fontFamily: serif, fontSize: 20, fontWeight: 500, margin: '0 0 12px' }
  const primary: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, width: '100%', height: 50, border: 0, borderRadius: 999, cursor: 'pointer', color: '#fff', fontSize: 16, fontWeight: 600, background: `linear-gradient(135deg, ${C.violet}, ${C.violet2})`, boxShadow: '0 8px 20px rgba(94,61,143,.3)' }
  const field = (k: keyof typeof f, lab: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label style={{ display: 'block' }}>
      <span style={label}>{lab}</span>
      <input {...extra} value={String(f[k])} onChange={(e) => setF({ ...f, [k]: e.target.value })} style={{ ...input(error?.field === k), ...(extra.style ?? {}) }} />
    </label>
  )

  const stay = (
    <section style={card} aria-label={t.stay}>
      <p style={{ margin: 0, fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', color: C.violet, fontWeight: 700 }}>{t.stay}</p>
      <p style={{ margin: '6px 0 2px', fontFamily: serif, fontSize: 22 }}>{day(r.check_in)} → {day(r.check_out)}</p>
      <p style={{ margin: 0, color: C.mute, fontSize: 14 }}>{t.nights(nights)} · {t.guests(r.adults, r.children)}{r.room_type ? ` · ${r.room_type}` : ''} · {t.booking} {r.code}</p>
    </section>
  )

  const payment = (
    <section style={card}>
      {r.ota_collects ? <p style={{ margin: 0 }}>{t.otaPaid(lang === 'es' ? 'el canal de reserva' : 'your booking site')}</p>
        : d.balance > 0.004 ? (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
              <span>{t.balance}</span><span style={{ fontFamily: serif, fontSize: 26 }}>{money(d.balance)} <span style={{ fontSize: 12, color: C.mute }}>MXN</span></span>
            </div>
            <button type="button" onClick={pay} disabled={busy} style={{ ...primary, marginTop: 12, opacity: busy ? 0.6 : 1 }}>{t.payNow}</button>
            <p style={{ margin: '8px 0 0', textAlign: 'center', fontSize: 13, color: C.mute }}>{t.payLater}</p>
          </>
        ) : <p style={{ margin: 0, color: C.ok, fontWeight: 600 }}>{t.paidAll}</p>}
    </section>
  )

  if (closed) return shell(<>{stay}<p style={card}>{t.closed}</p></>)

  if (d.done && !editing) return shell(
    <>
      <section style={{ ...card, textAlign: 'center', padding: 26 }}>
        <span aria-hidden style={{ display: 'inline-flex', width: 54, height: 54, borderRadius: 999, background: C.yellow, color: C.violet, alignItems: 'center', justifyContent: 'center' }}>
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        </span>
        <h1 style={{ fontFamily: serif, fontWeight: 400, fontSize: 30, margin: '12px 0 6px' }}>{t.doneTitle}</h1>
        <p style={{ margin: 0, color: C.mute }}>{t.doneText}</p>
        <button type="button" onClick={() => setEditing(true)} style={{ marginTop: 14, border: 0, background: 'transparent', color: C.violet, fontWeight: 600, cursor: 'pointer', textDecoration: 'underline' }}>{t.edit}</button>
      </section>
      {stay}
      {payment}
      {error && <p role="alert" style={{ color: C.err }}>{error.msg}</p>}
    </>,
  )

  return shell(
    <form onSubmit={submit} noValidate>
      <h1 style={{ fontFamily: serif, fontWeight: 400, fontSize: 38, lineHeight: 1.1, margin: '0 0 6px' }}>{t.title}</h1>
      <p style={{ margin: '0 0 18px', color: C.mute }}>{t.intro}</p>
      {stay}

      <section style={card}>
        <h2 style={h2}>{t.details}</h2>
        <div style={{ display: 'grid', gap: 12 }}>
          {field('full_name', `${t.fullName} *`, { autoComplete: 'name', required: true })}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
            {field('nationality', t.nationality, { autoComplete: 'country-name' })}
            {field('birth_date', t.birth, { type: 'date', autoComplete: 'bday' })}
            {field('email', t.email, { type: 'email', autoComplete: 'email' })}
            {field('phone', t.phone, { type: 'tel', autoComplete: 'tel' })}
            {field('arrival_time', t.arrival, { type: 'time' })}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              {field('adults', t.adults, { type: 'number', min: 1, max: 20, inputMode: 'numeric' })}
              {field('children', t.children, { type: 'number', min: 0, max: 20, inputMode: 'numeric' })}
            </div>
          </div>
          {field('address', t.address, { autoComplete: 'street-address' })}
        </div>
      </section>

      <section style={card}>
        <h2 style={h2}>{t.idTitle} <span style={{ fontFamily: 'inherit', fontSize: 13, color: C.mute }}>({t.optional})</span></h2>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
          <label style={{ display: 'block' }}>
            <span style={label}>{t.idType}</span>
            <select value={f.id_type} onChange={(e) => setF({ ...f, id_type: e.target.value })} style={input()}>
              <option value="passport">{t.passport}</option><option value="id_card">{t.idCard}</option><option value="drivers_license">{t.license}</option>
            </select>
          </label>
          {field('id_number', t.idNumber, { autoComplete: 'off' })}
        </div>
        <div style={{ marginTop: 12 }}>
          <span style={label}>{t.photo}</span>
          <label style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 12, padding: 12, borderRadius: 14, border: `1.5px dashed ${error?.field === 'id_photo' ? C.err : C.line}`, background: '#fff', cursor: 'pointer' }}>
            {preview
              ? <img src={preview} alt="" style={{ width: 64, height: 44, objectFit: 'cover', borderRadius: 6 }} />
              : <span aria-hidden style={{ width: 44, height: 44, borderRadius: 999, background: 'rgba(94,61,143,.1)', color: C.violet, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
                </span>}
            <span style={{ fontSize: 14 }}>
              <span style={{ display: 'block', fontWeight: 600, color: C.violet }}>{photo ? `${t.photoChosen} · ${t.change}` : d.submitted?.has_photo ? `${t.photoChosen} · ${t.change}` : t.photo}</span>
              <span style={{ display: 'block', color: C.mute, fontSize: 12.5 }}>{t.photoHelp}</span>
            </span>
            <input type="file" accept="image/*,application/pdf" capture="environment" style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}
              onChange={(e) => { const file = e.target.files?.[0] ?? null; setPhoto(file); if (preview) URL.revokeObjectURL(preview); setPreview(file && file.type.startsWith('image/') ? URL.createObjectURL(file) : null) }} />
          </label>
        </div>
      </section>

      <section style={card}>
        <h2 style={h2}>{t.rules}</h2>
        <div style={{ whiteSpace: 'pre-line', fontSize: 14, lineHeight: 1.55, maxHeight: 220, overflowY: 'auto', padding: 12, borderRadius: 12, background: '#fff', border: `1px solid ${C.line}` }}>
          {d.rules[lang]}
        </div>
        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginTop: 12, fontSize: 15, color: error?.field === 'accept' ? C.err : C.ink }}>
          <input type="checkbox" checked={f.accept} onChange={(e) => setF({ ...f, accept: e.target.checked })} style={{ width: 22, height: 22, marginTop: 1, accentColor: C.violet }} />
          {t.accept}
        </label>
        <div style={{ marginTop: 12 }}>
          {field('signature', `${t.signature} *`, { autoComplete: 'name', style: { fontFamily: serif, fontStyle: 'italic', fontSize: 20 } as React.CSSProperties })}
        </div>
      </section>

      {error && <p role="alert" style={{ color: C.err, margin: '0 0 12px' }}>{error.msg}</p>}
      <button type="submit" disabled={busy} style={{ ...primary, opacity: busy ? 0.6 : 1 }}>
        <span aria-hidden style={{ width: 30, height: 30, borderRadius: 999, background: C.yellow, color: C.violet, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        </span>
        {busy ? t.sending : t.send}
      </button>
      {d.done && <button type="button" onClick={() => setEditing(false)} style={{ display: 'block', margin: '12px auto 0', border: 0, background: 'transparent', color: C.mute, cursor: 'pointer' }}>←</button>}
    </form>,
  )
}
