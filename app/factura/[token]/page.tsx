'use client'

import { use, useEffect, useState } from 'react'

/* Guest's self-service factura (CFDI 4.0), opened from the link on their receipt. Violeta look, inline colours. */

interface Data {
  hotel: string; label: string; date: string; total: number; lines: { description: string; amount: number }[]
  status: string; uuid: string | null; email: string | null; sandbox: boolean; error: string | null
  receptor: { rfc: string; nombre: string } | null
}
const C = { bg: '#f1efe9', card: '#fbfaf7', line: '#d9d4c9', ink: '#23241f', mute: '#6a6a60', violet: '#5e3d8f', err: '#a8322a', ok: '#2f6b3a' }
const serif = 'var(--font-fraunces), Georgia, serif'
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN`

const REGIMENES: [string, string][] = [
  ['601', 'General de Ley Personas Morales'], ['603', 'Personas Morales con Fines no Lucrativos'], ['605', 'Sueldos y Salarios'],
  ['606', 'Arrendamiento'], ['612', 'Personas Físicas con Actividades Empresariales y Profesionales'], ['616', 'Sin obligaciones fiscales'],
  ['621', 'Incorporación Fiscal'], ['625', 'Plataformas Tecnológicas'], ['626', 'Régimen Simplificado de Confianza (RESICO)'],
]
const USOS: [string, string][] = [['G03', 'Gastos en general'], ['S01', 'Sin efectos fiscales'], ['CP01', 'Pagos'], ['D01', 'Honorarios médicos']]

const T = {
  es: { title: 'Solicita tu factura', sub: 'Factura electrónica (CFDI 4.0)', foreign: 'Soy extranjero / no tengo RFC mexicano', rfc: 'RFC', name: 'Nombre o razón social (como en tu Constancia de Situación Fiscal)', nameF: 'Nombre completo o empresa', cp: 'Código postal fiscal', regimen: 'Régimen fiscal', uso: 'Uso del CFDI', email: 'Correo para recibir la factura', send: 'Generar factura', sending: 'Generando…', done: '¡Tu factura está lista!', sent: 'Te la enviamos a', pdf: 'Descargar PDF', xml: 'Descargar XML', total: 'Total', test: 'MODO DE PRUEBA — esta factura no es válida ante el SAT', global: 'Esta cuenta ya se incluyó en la factura global del mes. Escríbele al hotel si necesitas ayuda.', notfound: 'Este enlace no existe o ya no es válido.' },
  en: { title: 'Request your invoice', sub: 'Mexican electronic invoice (CFDI 4.0)', foreign: "I'm a foreign guest / I don't have a Mexican RFC", rfc: 'RFC (Mexican tax ID)', name: 'Name or company name (exactly as on your tax certificate)', nameF: 'Full name or company', cp: 'Tax postal code', regimen: 'Tax regime', uso: 'CFDI use', email: 'Email for the invoice', send: 'Create invoice', sending: 'Creating…', done: 'Your invoice is ready!', sent: 'We sent it to', pdf: 'Download PDF', xml: 'Download XML', total: 'Total', test: 'TEST MODE — this invoice is not valid with SAT', global: "This bill was already included in the month's public invoice. Please contact the hotel if you need help.", notfound: 'This link does not exist or is no longer valid.' },
}

export default function FacturaPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params)
  const [lang, setLang] = useState<'es' | 'en'>('es')
  const t = T[lang]
  const [d, setD] = useState<Data | null>(null)
  const [missing, setMissing] = useState(false)
  const [f, setF] = useState({ rfc: '', nombre: '', cp: '', regimen: '612', uso: 'G03', email: '', foreign: false })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    if (!navigator.language.toLowerCase().startsWith('es')) setLang('en')
    fetch(`/api/factura/${token}`).then(async (r) => { if (!r.ok) setMissing(true); else setD(await r.json()) }).catch(() => setMissing(true))
  }, [token])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setErr(null)
    const r = await fetch(`/api/factura/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...f, lang }) })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setErr(j.error ?? 'Error'); return }
    setD((x) => (x ? { ...x, status: 'stamped', uuid: j.uuid, email: f.email } : x))
  }

  const box = { background: C.card, border: `1px solid ${C.line}`, borderRadius: 16, padding: 20 }
  const inp = { width: '100%', boxSizing: 'border-box' as const, height: 44, padding: '0 12px', borderRadius: 10, border: `1px solid ${C.line}`, background: '#fff', fontSize: 15, color: C.ink }
  const lab = { display: 'block', fontSize: 13, color: C.mute, marginTop: 12, marginBottom: 4 }

  return (
    <main style={{ minHeight: '100vh', background: C.bg, color: C.ink, fontFamily: 'Inter, system-ui, sans-serif', padding: '28px 16px' }}>
      <div style={{ maxWidth: 520, margin: '0 auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <p style={{ margin: 0, fontSize: 12, letterSpacing: '.18em', textTransform: 'uppercase', color: C.violet, fontWeight: 600 }}>{t.sub}</p>
            <h1 style={{ margin: '4px 0 0', fontFamily: serif, fontWeight: 500, fontSize: 30 }}>{d?.hotel || '…'}</h1>
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            {(['es', 'en'] as const).map((l) => (
              <button key={l} onClick={() => setLang(l)} style={{ border: 0, borderRadius: 8, padding: '6px 10px', fontWeight: 600, cursor: 'pointer', background: lang === l ? C.violet : 'transparent', color: lang === l ? '#fff' : C.mute }}>{l.toUpperCase()}</button>
            ))}
          </div>
        </div>

        {missing && <p style={{ ...box, marginTop: 20 }}>{t.notfound}</p>}
        {d && (
          <>
            {d.sandbox && <p style={{ marginTop: 16, padding: '8px 12px', borderRadius: 10, background: '#fff4d6', color: '#6b4e00', fontSize: 13, fontWeight: 600 }}>{t.test}</p>}
            <section style={{ ...box, marginTop: 16 }}>
              <p style={{ margin: 0, fontWeight: 600 }}>{d.label} · {d.date}</p>
              <div style={{ marginTop: 8, fontSize: 14 }}>
                {d.lines.map((l, i) => <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '3px 0' }}><span>{l.description}</span><span>{money(l.amount)}</span></div>)}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: `1px solid ${C.line}`, marginTop: 8, paddingTop: 8, fontWeight: 700 }}><span>{t.total}</span><span>{money(d.total)}</span></div>
            </section>

            {d.status === 'stamped' ? (
              <section style={{ ...box, marginTop: 16, textAlign: 'center' }}>
                <p style={{ margin: 0, fontFamily: serif, fontSize: 22, color: C.ok }}>{t.done}</p>
                {d.email && <p style={{ margin: '6px 0 0', color: C.mute, fontSize: 14 }}>{t.sent} {d.email}</p>}
                <p style={{ margin: '6px 0 14px', color: C.mute, fontSize: 12 }}>UUID {d.uuid}</p>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                  <a href={`/api/factura/${token}/pdf`} style={{ padding: '10px 16px', borderRadius: 999, background: C.violet, color: '#fff', textDecoration: 'none', fontWeight: 600 }}>{t.pdf}</a>
                  <a href={`/api/factura/${token}/xml`} style={{ padding: '10px 16px', borderRadius: 999, border: `1px solid ${C.line}`, color: C.ink, textDecoration: 'none', fontWeight: 600 }}>{t.xml}</a>
                </div>
              </section>
            ) : d.status === 'in_global' ? (
              <p style={{ ...box, marginTop: 16 }}>{t.global}</p>
            ) : (
              <form onSubmit={submit} style={{ ...box, marginTop: 16 }}>
                <h2 style={{ margin: 0, fontFamily: serif, fontWeight: 500, fontSize: 22 }}>{t.title}</h2>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12, fontSize: 14 }}>
                  <input type="checkbox" checked={f.foreign} onChange={(e) => setF({ ...f, foreign: e.target.checked })} /> {t.foreign}
                </label>
                {!f.foreign && <>
                  <label style={lab}>{t.rfc}</label>
                  <input style={{ ...inp, textTransform: 'uppercase' }} value={f.rfc} onChange={(e) => setF({ ...f, rfc: e.target.value })} maxLength={13} autoComplete="off" />
                </>}
                <label style={lab}>{f.foreign ? t.nameF : t.name}</label>
                <input style={inp} value={f.nombre} onChange={(e) => setF({ ...f, nombre: e.target.value })} />
                {!f.foreign && <>
                  <label style={lab}>{t.cp}</label>
                  <input style={inp} inputMode="numeric" maxLength={5} value={f.cp} onChange={(e) => setF({ ...f, cp: e.target.value.replace(/\D/g, '') })} />
                  <label style={lab}>{t.regimen}</label>
                  <select style={inp} value={f.regimen} onChange={(e) => setF({ ...f, regimen: e.target.value })}>{REGIMENES.map(([k, v]) => <option key={k} value={k}>{k} · {v}</option>)}</select>
                  <label style={lab}>{t.uso}</label>
                  <select style={inp} value={f.uso} onChange={(e) => setF({ ...f, uso: e.target.value })}>{USOS.map(([k, v]) => <option key={k} value={k}>{k} · {v}</option>)}</select>
                </>}
                <label style={lab}>{t.email}</label>
                <input style={inp} type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
                {(err || d.error) && <p style={{ marginTop: 12, color: C.err, fontSize: 14 }}>{err || d.error}</p>}
                <button disabled={busy} style={{ marginTop: 16, width: '100%', height: 48, border: 0, borderRadius: 999, background: C.violet, color: '#fff', fontSize: 16, fontWeight: 600, cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>{busy ? t.sending : t.send}</button>
              </form>
            )}
          </>
        )}
      </div>
    </main>
  )
}
