'use client'

import { use, useEffect, useMemo, useState } from 'react'
import { PmsTabs, SOURCES, StatusPill, api, btn, btnGhost, fmtDate, hotelToday, input, money, nightsBetween } from '@/components/pms/shared'

interface Profile {
  id: string; name: string; email: string | null; phone: string | null; country: string | null; language: string | null
  preferences: string | null; notes: string | null; tags: string[]; vip: boolean; do_not_rebook: boolean; created_at: string
}
interface Res {
  id: string; code: string; status: string; source: string; check_in: string; check_out: string; adults: number; children: number
  total: number; notes: string | null
  pms_reservation_rooms: { pms_room_types: { name: string } | null; pms_rooms: { name: string } | null }[]
  pms_rate_plans: { name: string } | null
}
interface Data {
  guest: Profile
  summary: { stays: number; nights: number; spent: number; first: string | null; last: string | null; next: string | null }
  reservations: Res[]
  conversations: { id: string; channel: string; status: string; last_message_at: string }[]
  duplicates: { id: string; name: string; email: string | null; phone: string | null }[]
}

const LANGS: [string, string][] = [['', '—'], ['en', 'English'], ['es', 'Spanish'], ['sv', 'Swedish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['nl', 'Dutch']]
const label = 'mb-0.5 block text-[11px] uppercase tracking-wide text-navy/50'

export default function GuestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const today = useMemo(() => hotelToday(), [])
  const [d, setD] = useState<Data | null>(null)
  const [f, setF] = useState<Profile | null>(null)
  const [tagText, setTagText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)

  async function load() {
    try {
      const j = await api<Data>(`/api/pms/guests/${id}?today=${today}`)
      setD(j); setF(j.guest); setTagText(j.guest.tags.join(', ')); setError(null)
    } catch (e) {
      // A merged profile: go to the one it was merged into.
      const msg = e instanceof Error ? e.message : ''
      const r = await fetch(`/api/pms/guests/${id}`).then((x) => x.json()).catch(() => ({}))
      if ((r as { merged_into?: string }).merged_into) window.location.href = `/pms/guests/${(r as { merged_into: string }).merged_into}`
      else setError(msg || 'Could not load')
    }
  }
  useEffect(() => { load() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    if (!f) return
    setBusy(true); setError(null)
    try {
      await api(`/api/pms/guests/${id}`, { method: 'PATCH', body: JSON.stringify({
        name: f.name, email: f.email ?? '', phone: f.phone ?? '', country: f.country ?? '', language: f.language ?? '',
        preferences: f.preferences ?? '', notes: f.notes ?? '', vip: f.vip, do_not_rebook: f.do_not_rebook,
        tags: tagText.split(',').map((t) => t.trim()).filter(Boolean),
      }) })
      setSaved(true); setTimeout(() => setSaved(false), 2000)
      await load()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save') } finally { setBusy(false) }
  }

  async function merge(other: { id: string; name: string }) {
    if (!window.confirm(`Merge the other "${other.name}" into this guest? Their reservations, chats, notes and preferences move here. This can't be undone.`)) return
    setBusy(true)
    try { await api(`/api/pms/guests/${id}`, { method: 'PATCH', body: JSON.stringify({ merge: other.id }) }); await load() }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not merge') } finally { setBusy(false) }
  }

  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => f && setF({ ...f, [k]: v })

  return (
    <div className="w-full">
      <div className="mb-2 flex items-end justify-between">
        <h1 className="esc-h1 text-[20px] font-semibold leading-tight tracking-tight text-white">Guest</h1>
        <a href={`/pms/reservations/new?guest=${id}`} className={btn}>+ New reservation for this guest</a>
      </div>
      <PmsTabs active="guests" />
      <a href="/pms/guests" className="text-[12px] text-navy/60 hover:text-white">← All guests</a>
      {error && <p className="my-2 rounded-md bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{error}</p>}
      {!d || !f ? (!error && <p className="mt-3 text-[13px] text-navy/55">Loading…</p>) : (
        <div className="mt-2 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
          <div className="space-y-3 rounded-lg border border-line p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[18px] font-semibold text-white">{d.guest.name}</h2>
              {d.guest.vip && <span className="rounded bg-amber-400/20 px-1.5 text-[11px] font-semibold text-amber-200">VIP</span>}
              {d.guest.do_not_rebook && <span className="rounded bg-red-400/20 px-1.5 text-[11px] font-semibold text-red-200">Do not rebook</span>}
            </div>
            <div className="grid grid-cols-4 gap-2 text-center">
              {[['Stays', d.summary.stays], ['Nights', d.summary.nights], ['Spent', money(d.summary.spent)], ['Guest since', d.summary.first ? fmtDate(d.summary.first, { month: 'short', year: 'numeric' }) : '—']].map(([l, v]) => (
                <div key={String(l)} className="rounded-md bg-white/5 px-2 py-1.5"><p className="text-[10px] uppercase text-navy/50">{l}</p><p className="text-[13px] text-white">{v}</p></div>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="col-span-2"><span className={label}>Name</span><input className={`${input} w-full`} value={f.name} onChange={(e) => set('name', e.target.value)} /></div>
              <div><span className={label}>Phone / WhatsApp</span><input className={`${input} w-full`} value={f.phone ?? ''} onChange={(e) => set('phone', e.target.value)} /></div>
              <div><span className={label}>Email</span><input className={`${input} w-full`} value={f.email ?? ''} onChange={(e) => set('email', e.target.value)} /></div>
              <div><span className={label}>Country</span><input className={`${input} w-full`} value={f.country ?? ''} onChange={(e) => set('country', e.target.value)} /></div>
              <div><span className={label}>Language</span>
                <select className={`${input} w-full`} value={f.language ?? ''} onChange={(e) => set('language', e.target.value || null)}>
                  {LANGS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </div>
              <div className="col-span-2"><span className={label}>Preferences (Lana and staff see these)</span>
                <textarea rows={3} className={`${input} w-full`} placeholder="e.g. Quiet room, upper floor, extra pillows, oat milk, late check-out when possible"
                  value={f.preferences ?? ''} onChange={(e) => set('preferences', e.target.value)} />
              </div>
              <div className="col-span-2"><span className={label}>Staff notes (internal — Lana uses them as guidance but never tells the guest)</span>
                <textarea rows={3} className={`${input} w-full`} value={f.notes ?? ''} onChange={(e) => set('notes', e.target.value)} />
              </div>
              <div className="col-span-2"><span className={label}>Tags, separated by commas</span>
                <input className={`${input} w-full`} placeholder="e.g. honeymoon, digital nomad, repeat" value={tagText} onChange={(e) => setTagText(e.target.value)} />
              </div>
              <label className="flex items-center gap-2 text-[13px] text-navy/85"><input type="checkbox" checked={f.vip} onChange={(e) => set('vip', e.target.checked)} /> VIP</label>
              <label className="flex items-center gap-2 text-[13px] text-navy/85"><input type="checkbox" checked={f.do_not_rebook} onChange={(e) => set('do_not_rebook', e.target.checked)} /> Do not rebook</label>
            </div>
            <div className="flex items-center gap-3">
              <button disabled={busy} onClick={save} className={btn}>{busy ? 'Saving…' : 'Save'}</button>
              {saved && <span className="text-[12px] text-emerald-300">Saved</span>}
            </div>
            {d.duplicates.length > 0 && (
              <div className="rounded-md border border-amber-300/30 bg-amber-300/10 p-3">
                <p className="text-[12px] text-amber-100">Other guests with the same name — the same person?</p>
                {d.duplicates.map((g) => (
                  <div key={g.id} className="mt-1.5 flex items-center justify-between gap-2 text-[12px]">
                    <a href={`/pms/guests/${g.id}`} className="text-white hover:underline">{g.name} <span className="text-navy/55">{[g.phone, g.email].filter(Boolean).join(' · ')}</span></a>
                    <button disabled={busy} onClick={() => merge(g)} className={btnGhost}>Merge into this one</button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-4">
            <div className="rounded-lg border border-line">
              <p className="border-b border-line px-3 py-2 text-[13px] font-semibold text-white">Stays ({d.reservations.length})</p>
              {d.reservations.length === 0 ? <p className="px-3 py-2 text-[12px] text-navy/55">No reservations.</p> : (
                <table className="w-full text-[12px]">
                  <tbody>
                    {d.reservations.map((r) => {
                      const room = r.pms_reservation_rooms?.[0]
                      return (
                        <tr key={r.id} className="cursor-pointer border-t border-line/60 first:border-t-0 hover:bg-white/5" onClick={() => (window.location.href = `/pms/reservations/${r.id}`)}>
                          <td className="px-3 py-1.5 text-navy/85">{fmtDate(r.check_in, { day: 'numeric', month: 'short', year: 'numeric' })} – {fmtDate(r.check_out)} <span className="text-navy/45">({nightsBetween(r.check_in, r.check_out)}n)</span></td>
                          <td className="px-2"><StatusPill status={r.status} /></td>
                          <td className="px-2 text-navy/70">{room?.pms_rooms?.name ?? (room?.pms_room_types?.name ? `Type ${room.pms_room_types.name}` : '—')}</td>
                          <td className="px-2 text-navy/60">{SOURCES[r.source] ?? r.source}</td>
                          <td className="px-3 text-right text-white">{money(r.total)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </div>
            <div className="rounded-lg border border-line">
              <p className="border-b border-line px-3 py-2 text-[13px] font-semibold text-white">Conversations with Lana</p>
              {d.conversations.length === 0 ? <p className="px-3 py-2 text-[12px] text-navy/55">None yet{d.guest.phone ? '' : ' (add a phone number to link WhatsApp chats)'}.</p> : (
                d.conversations.map((c) => (
                  <a key={c.id} href={`/conversations/${c.id}`} className="flex justify-between border-t border-line/60 px-3 py-1.5 text-[12px] first:border-t-0 hover:bg-white/5">
                    <span className="capitalize text-navy/85">{c.channel.replace(/_/g, ' ')} · {c.status}</span>
                    <span className="text-navy/55">{c.last_message_at ? new Date(c.last_message_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''}</span>
                  </a>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
