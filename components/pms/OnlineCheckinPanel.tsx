'use client'

import { useCallback, useEffect, useState } from 'react'
import { api, btn, btnGhost } from './shared'

interface Checkin {
  url: string; sent_at: string | null; sent_via: string | null; opened_at: string | null; submitted_at: string | null
  full_name: string | null; nationality: string | null; birth_date: string | null; id_type: string | null; id_number: string | null
  arrival_time: string | null; adults: number | null; children: number | null; phone: string | null; email: string | null; address: string | null
  id_photo_path: string | null; signature: string | null; rules_accepted_at: string | null; language: string | null
}

const ID_TYPES: Record<string, string> = { passport: 'Passport', id_card: 'ID card', drivers_license: "Driver's licence" }
const when = (s: string) => new Date(s).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' })

/** Reservation page: the guest's online check-in — the link to send, its status, and what the guest filled in. */
export default function OnlineCheckinPanel({ reservationId, guestName, guestPhone, guestEmail, closed, onChange }: {
  reservationId: string; guestName: string; guestPhone: string | null; guestEmail: string | null; closed: boolean; onChange?: () => void
}) {
  const [ck, setCk] = useState<Checkin | null>(null)
  const [photoUrl, setPhotoUrl] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [rules, setRules] = useState<{ en: string; es: string } | null>(null)

  const load = useCallback(async () => {
    try {
      const j = await api<{ checkin: Checkin | null; photoUrl: string | null }>(`/api/pms/reservations/${reservationId}/checkin`)
      setCk(j.checkin); setPhotoUrl(j.photoUrl)
    } catch (e) { setError((e as Error).message) } finally { setLoaded(true) }
  }, [reservationId])
  useEffect(() => { load() }, [load])

  async function link(action: 'link' | 'email' | 'mark_sent'): Promise<string | null> {
    setBusy(true); setError(null); setNote(null)
    try {
      const j = await api<{ url: string }>(`/api/pms/reservations/${reservationId}/checkin`, { method: 'POST', body: JSON.stringify({ action }) })
      await load(); onChange?.()
      return j.url
    } catch (e) { setError((e as Error).message); return null } finally { setBusy(false) }
  }

  async function copy() {
    const url = ck?.url ?? (await link('link'))
    if (!url) return
    try { await navigator.clipboard.writeText(url); setNote('Link copied') } catch { setNote(url) }
  }

  async function whatsapp() {
    const url = ck?.url ?? (await link('link'))
    if (!url) return
    const first = guestName.trim().split(/\s+/)[0] ?? ''
    const text = `Hola ${first}! Ahorra tiempo a tu llegada / Save time on arrival — check-in: ${url}`
    const phone = (guestPhone ?? '').replace(/[^\d]/g, '')
    // Opens WhatsApp on this device with the message ready; staff press send.
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, '_blank', 'noopener')
    await link('mark_sent')
  }

  async function saveRules() {
    if (!rules) return
    setBusy(true); setError(null)
    try { await api('/api/pms/checkin-settings', { method: 'PATCH', body: JSON.stringify(rules) }); setRules(null); setNote('House rules saved') }
    catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  async function editRules() {
    try { const j = await api<{ rules: { en: string; es: string; custom: boolean } }>('/api/pms/checkin-settings'); setRules({ en: j.rules.en, es: j.rules.es }) }
    catch (e) { setError((e as Error).message) }
  }

  if (!loaded) return null
  const done = !!ck?.submitted_at
  const status = done ? `Checked in online · ${when(ck!.submitted_at!)}`
    : ck?.opened_at ? `Guest opened the link · ${when(ck.opened_at)}`
    : ck?.sent_at ? `Link sent${ck.sent_via === 'email' ? ' by email' : ''} · ${when(ck.sent_at)}`
    : ck ? 'Link created, not sent yet' : 'Not sent yet'

  return (
    <section className="esc-checkin-cell rounded-lg border border-line bg-surface/40 p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <p className="font-semibold text-white">Online check-in</p>
        <span className={`rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${done ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/5 text-navy/70'}`}>{done ? '✓ ' : ''}{status}</span>
        <button className="ml-auto text-[12px] text-navy/60 hover:underline" onClick={editRules}>House rules</button>
      </div>

      {done && ck && (
        <dl className="mb-3 grid grid-cols-[130px_1fr] gap-x-3 gap-y-1 text-[13px]">
          <dt className="text-navy/55">Name</dt><dd className="text-white">{ck.full_name}</dd>
          {ck.nationality && (<><dt className="text-navy/55">Nationality</dt><dd className="text-white">{ck.nationality}</dd></>)}
          {ck.birth_date && (<><dt className="text-navy/55">Date of birth</dt><dd className="text-white">{new Date(`${ck.birth_date}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</dd></>)}
          {(ck.id_number || ck.id_type) && (<><dt className="text-navy/55">Document</dt><dd className="text-white">{ID_TYPES[ck.id_type ?? ''] ?? ck.id_type}{ck.id_number ? ` · ${ck.id_number}` : ''}</dd></>)}
          {ck.arrival_time && (<><dt className="text-navy/55">Arrival</dt><dd className="text-white">{ck.arrival_time}</dd></>)}
          <dt className="text-navy/55">Guests</dt><dd className="text-white">{ck.adults ?? '—'} adults{ck.children ? ` · ${ck.children} children` : ''}</dd>
          {ck.phone && (<><dt className="text-navy/55">Phone</dt><dd className="text-white">{ck.phone}</dd></>)}
          {ck.email && (<><dt className="text-navy/55">Email</dt><dd className="text-white">{ck.email}</dd></>)}
          {ck.address && (<><dt className="text-navy/55">Address</dt><dd className="text-white">{ck.address}</dd></>)}
          <dt className="text-navy/55">ID photo</dt>
          <dd>{photoUrl ? <a href={photoUrl} target="_blank" rel="noopener noreferrer" className="text-clay hover:underline">View photo (link works 5 minutes)</a> : <span className="text-navy/55">Not added</span>}</dd>
          <dt className="text-navy/55">Signed</dt><dd className="text-white"><span className="font-display italic">{ck.signature}</span>{ck.rules_accepted_at ? ` · accepted house rules ${when(ck.rules_accepted_at)}` : ''}</dd>
        </dl>
      )}

      {!closed && (
        <div className="flex flex-wrap items-center gap-2">
          <button className={btnGhost} disabled={busy} onClick={copy}>{ck ? 'Copy link' : 'Create & copy link'}</button>
          {guestPhone && <button className={btnGhost} disabled={busy} onClick={whatsapp}>Send by WhatsApp</button>}
          {guestEmail && <button className={btnGhost} disabled={busy} onClick={() => link('email').then((u) => u && setNote(`Emailed to ${guestEmail}`))}>Send by email</button>}
          {ck && <a className={btnGhost} href={ck.url} target="_blank" rel="noopener noreferrer">Open guest page</a>}
        </div>
      )}
      {!closed && !done && <p className="mt-2 text-[12px] text-navy/55">The guest also gets this link by email automatically 2 days before arrival (when the hotel email is connected).</p>}
      {note && <p className="mt-2 break-all text-[12.5px] text-emerald-300">{note}</p>}
      {error && <p className="mt-2 text-[12.5px] text-red-300">{error}</p>}

      {rules && (
        <div className="mt-3 space-y-2 border-t border-line pt-3">
          <p className="text-[12.5px] text-navy/60">House rules the guest accepts when checking in online. Leave empty to use the standard text.</p>
          <label className="block text-[12px] text-navy/60">English
            <textarea className="mt-1 block h-28 w-full rounded-md border border-line bg-surface p-2 text-[13px] text-white" value={rules.en} onChange={(e) => setRules({ ...rules, en: e.target.value })} />
          </label>
          <label className="block text-[12px] text-navy/60">Español
            <textarea className="mt-1 block h-28 w-full rounded-md border border-line bg-surface p-2 text-[13px] text-white" value={rules.es} onChange={(e) => setRules({ ...rules, es: e.target.value })} />
          </label>
          <div className="flex gap-2"><button className={btn} disabled={busy} onClick={saveRules}>Save house rules</button><button className={btnGhost} onClick={() => setRules(null)}>Close</button></div>
        </div>
      )}
    </section>
  )
}
