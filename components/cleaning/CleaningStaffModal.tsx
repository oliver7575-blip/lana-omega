'use client'

import { useEffect, useState } from 'react'
import Modal from '@/components/maintenance/Modal'
import { inputCls, labelCls } from '@/components/maintenance/shared'

export interface CleaningStaff {
  id: string
  name: string
  phone: string
  active: boolean
  language: string
  work_start: string
  work_end: string
  weekly_days_off: number[]
  unavailable_from: string | null
  unavailable_until: string | null
  room_ids: string[]
  clocked_in: boolean
  clocked_in_at: string | null
  username: string | null
  auth_uid: string | null
  /** Hotels she works at; null = all. */
  hotels: string[] | null
}

interface Form {
  name: string
  phone: string
  room_ids: string[]
  active: boolean
  /** Only when adding: every cleaner gets a login. */
  username: string
  password: string
  /** Hotels she works at (Soirée / Lalo / both). Empty = all. */
  hotels: string[]
}

const EMPTY: Form = { name: '', phone: '+52', room_ids: [], active: true, username: '', password: '', hotels: [] }

const toForm = (s: CleaningStaff): Form => ({ name: s.name, phone: `+${s.phone}`, room_ids: s.room_ids ?? [], active: s.active, username: s.username ?? '', password: '', hotels: s.hotels ?? [] })

async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' })
  const text = await res.text()
  let json: unknown = {}
  try { json = text ? JSON.parse(text) : {} } catch { json = { error: text.slice(0, 200) } }
  if (!res.ok) throw new Error((json as { error?: string }).error ?? `Request failed (${res.status})`)
  return json as T
}

/** Add / edit cleaning staff and choose the rooms each person looks after. */
export default function CleaningStaffModal({ rooms, onClose, onChanged }: {
  rooms: { id: string; name: string; typeName: string }[]
  onClose: () => void
  onChanged: () => void
}) {
  const [staff, setStaff] = useState<CleaningStaff[]>([])
  const [group, setGroup] = useState<{ id: string; name: string }[]>([])
  const [sister, setSister] = useState<{ hotelId: string; hotel: string; id: string; name: string; typeName: string }[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<Form>(EMPTY)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }))

  const load = async () => {
    try {
      const r = await api<{ staff: CleaningStaff[]; hotels?: { id: string; name: string }[]; sisterRooms?: { hotelId: string; hotel: string; id: string; name: string; typeName: string }[] }>('/api/cleaning/staff')
      setStaff(r.staff)
      setSister(r.sisterRooms ?? [])
      setGroup(r.hotels ?? [])
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load staff') }
  }
  useEffect(() => { load() }, [])

  // Which staff member a room already belongs to (to show "also: Ana" next to it).
  const owners = (roomId: string) => staff.filter((s) => s.id !== editingId && (s.room_ids ?? []).includes(roomId)).map((s) => s.name.split(' ')[0])

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const { username, password, hotels: chosen, ...rest } = form
      const hotels = chosen.length ? chosen : group.map((h) => h.id)
      if (group.length > 1 && !hotels.length) throw new Error('Choose at least one hotel')
      const withHotels = group.length > 1 ? { ...rest, hotels } : rest
      if (editingId) await api(`/api/cleaning/staff/${editingId}`, 'PATCH', withHotels)
      else {
        const r = await api<{ staff: { username: string } }>('/api/cleaning/staff', 'POST', { ...withHotels, username: username || form.name.split(' ')[0], password })
        setLoginMsg(`${form.name} added. They sign in at ${window.location.origin}/login with username "${r.staff.username}" and the password you chose.`)
      }
      setEditingId(null)
      setForm(EMPTY)
      await load()
      onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save')
    }
    setSaving(false)
  }

  async function toggle(s: CleaningStaff) {
    await api(`/api/cleaning/staff/${s.id}`, 'PATCH', { active: !s.active })
    await load()
    onChanged()
  }

  async function clock(s: CleaningStaff) {
    try {
      await api(`/api/cleaning/staff/${s.id}`, 'PATCH', { clock: s.clocked_in ? 'out' : 'in' })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change the clock')
    }
    await load()
    onChanged()
  }

  // Login (username + password) for the cleaner's own page.
  const [loginFor, setLoginFor] = useState<CleaningStaff | null>(null)
  const [login, setLogin] = useState({ username: '', password: '' })
  const [loginMsg, setLoginMsg] = useState<string | null>(null)
  async function saveLogin() {
    if (!loginFor) return
    setLoginMsg(null)
    try {
      const r = await api<{ username: string }>(`/api/cleaning/staff/${loginFor.id}/login`, 'POST', login)
      setLoginMsg(`Saved. ${loginFor.name.split(' ')[0]} signs in at ${window.location.origin}/login with username "${r.username}"${login.password ? ' and the password you chose' : ''}.`)
      setLogin({ username: r.username, password: '' })
      await load()
    } catch (e) {
      setLoginMsg(e instanceof Error ? e.message : 'Could not save the login')
    }
  }

  async function remove(s: CleaningStaff) {
    if (!confirm(`Remove ${s.name}? Their rooms will have no assigned cleaner.`)) return
    await api(`/api/cleaning/staff/${s.id}`, 'DELETE')
    await load()
    onChanged()
  }

  const roomName = (id: string) => rooms.find((r) => r.id === id)?.name ?? sister.find((r) => r.id === id)?.name ?? '?'
  const allOn = rooms.length > 0 && rooms.every((r) => form.room_ids.includes(r.id))

  return (
    <Modal
      title={editingId ? 'Edit cleaning staff' : 'Cleaning staff'}
      subtitle="Only clocked-in staff get guest requests: the room's own cleaner first, then anyone clocked in, then maintenance. Each person signs in at /login with the username and password you create here."
      onClose={onClose}
      footer={
        <>
          <button onClick={editingId ? () => { setEditingId(null); setForm(EMPTY) } : onClose} className="text-sm text-navy/70 hover:text-navy">Cancel</button>
          <button onClick={save} disabled={saving} className="rounded-full bg-gradient-to-b from-[#27ad86] to-[#1a8f6c] px-5 py-2 text-sm font-semibold text-white shadow-[0_4px_10px_rgba(31,157,120,.35)] hover:brightness-95 disabled:opacity-60">
            {saving ? 'Saving…' : editingId ? 'Save changes' : 'Add staff member'}
          </button>
        </>
      }
    >
      <div className="mb-5 space-y-2">
        {staff.length === 0 && <p className="text-sm text-[#9fb3dc]">No cleaning staff yet. Until you add someone, guest cleaning requests go to the cleaning contact in Settings, as before.</p>}
        {staff.map((s) => (
          <div key={s.id} className="flex items-center gap-3 rounded-xl border border-[#8fb4ff]/25 bg-[#0d1938]/40 px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white">{s.name}</p>
              <p className="truncate text-xs text-navy/55">
                +{s.phone}{group.length > 1 ? ` · ${s.hotels?.length ? group.filter((h) => s.hotels!.includes(h.id)).map((h) => h.name).join(' + ') : group.map((h) => h.name).join(' + ')}` : ''} · Rooms: {(s.room_ids ?? []).length ? s.room_ids.map(roomName).join(', ') : 'none'}
              </p>
              <p className={`text-xs ${s.clocked_in ? 'text-emerald-300' : 'text-[#9fb3dc]'}`}>
                {s.clocked_in ? `🟢 Clocked in${s.clocked_in_at ? ` since ${new Date(s.clocked_in_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}` : '⚪ Clocked out'}
                <button onClick={() => clock(s)} className="ml-2 underline hover:text-white">{s.clocked_in ? 'Clock out' : 'Clock in'}</button>
                <button onClick={() => { setLoginFor(s); setLogin({ username: s.username ?? s.name.split(' ')[0].toLowerCase(), password: '' }); setLoginMsg(null) }} className="ml-2 text-[#8fb4ff] underline hover:text-white">
                  {s.auth_uid ? `Login: ${s.username} · change password` : '⚠ No login yet — create one'}
                </button>
              </p>
              {loginFor?.id === s.id && (
                <div className="mt-2 space-y-2 rounded-lg border border-[#8fb4ff]/25 bg-[#0d1938]/60 p-3">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className={labelCls}>Username</label>
                      <input className={inputCls} value={login.username} autoCapitalize="none" onChange={(e) => setLogin({ ...login, username: e.target.value })} />
                    </div>
                    <div>
                      <label className={labelCls}>{s.auth_uid ? 'New password (optional)' : 'Password'}</label>
                      <input className={inputCls} type="text" value={login.password} onChange={(e) => setLogin({ ...login, password: e.target.value })} />
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <button onClick={saveLogin} className="rounded-full bg-gradient-to-b from-[#27ad86] to-[#1a8f6c] px-4 py-1.5 text-xs font-semibold text-white">{s.auth_uid ? 'Save' : 'Create login'}</button>
                    <button onClick={() => setLoginFor(null)} className="text-xs text-navy/70">Close</button>
                  </div>
                  {loginMsg && <p className="text-xs text-[#cfdcff] [overflow-wrap:anywhere]">{loginMsg}</p>}
                </div>
              )}
            </div>
            <button onClick={() => toggle(s)} aria-label="Available" title={s.active ? 'Active' : 'Inactive'} className={`relative h-6 w-11 shrink-0 rounded-full transition ${s.active ? 'bg-[#35b876]' : 'bg-slate-600'}`}>
              <span className={`absolute left-0 top-0.5 h-5 w-5 rounded-full bg-white transition-transform ${s.active ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
            </button>
            <button onClick={() => { setEditingId(s.id); setForm(toForm(s)) }} className="text-sm text-navy/70 hover:text-navy">Edit</button>
            <button onClick={() => remove(s)} className="text-sm text-red-300 hover:text-red-200">Remove</button>
          </div>
        ))}
      </div>

      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Full name *</label>
            <input className={inputCls} value={form.name} onChange={(e) => set('name', e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>WhatsApp number *</label>
            <input className={inputCls} value={form.phone} onChange={(e) => set('phone', e.target.value)} />
          </div>
        </div>

        {!editingId && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Username for login *</label>
              <input className={inputCls} autoCapitalize="none" placeholder={form.name.split(' ')[0]?.toLowerCase() || 'ana'} value={form.username} onChange={(e) => set('username', e.target.value)} />
            </div>
            <div>
              <label className={labelCls}>Password * (at least 6)</label>
              <input className={inputCls} type="text" value={form.password} onChange={(e) => set('password', e.target.value)} />
            </div>
          </div>
        )}
        {!editingId && loginMsg && !loginFor && <p className="text-xs text-emerald-200 [overflow-wrap:anywhere]">{loginMsg}</p>}

        {group.length > 1 && (
          <div>
            <label className={labelCls}>Works at</label>
            <div className="flex flex-wrap gap-2">
              {group.map((h) => {
                const on = form.hotels.length ? form.hotels.includes(h.id) : true
                return (
                  <button
                    key={h.id}
                    onClick={() => {
                      const cur = form.hotels.length ? form.hotels : group.map((g) => g.id)
                      const next = on ? cur.filter((x) => x !== h.id) : [...cur, h.id]
                      if (next.length) set('hotels', next)
                    }}
                    className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm ${on ? 'border-[#3ccf8a] bg-[#3ccf8a]/20 text-white' : 'border-[#8fb4ff]/25 text-navy/70'}`}
                  >
                    <span className={`relative h-4 w-7 rounded-full ${on ? 'bg-[#35b876]' : 'bg-slate-600'}`}>
                      <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-transform ${on ? 'translate-x-[14px]' : 'translate-x-0.5'}`} />
                    </span>
                    {h.name}
                  </button>
                )
              })}
            </div>
            <p className="mt-1 text-xs text-[#9fb3dc]">Her app shows the calendar and the Hotel hoy rooms of the hotels switched on. With both on, she switches between them in the app.</p>
          </div>
        )}

        <div>
          <div className="mb-1 flex items-center justify-between">
            <label className={`${labelCls} !mb-0`}>Rooms this person looks after</label>
            <button onClick={() => set('room_ids', allOn ? [] : rooms.map((r) => r.id))} className="text-xs text-[#8fb4ff] hover:text-white">{allOn ? 'Clear all' : 'Select all'}</button>
          </div>
          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
            {rooms.map((r) => {
              const on = form.room_ids.includes(r.id)
              const others = owners(r.id)
              return (
                <button
                  key={r.id}
                  onClick={() => set('room_ids', on ? form.room_ids.filter((x) => x !== r.id) : [...form.room_ids, r.id])}
                  title={r.typeName}
                  className={`rounded-lg border px-2 py-1.5 text-left text-[12.5px] ${on ? 'border-[#3ccf8a] bg-[#3ccf8a]/20 text-white' : 'border-[#8fb4ff]/25 text-navy/75 hover:border-[#8fb4ff]/50'}`}
                >
                  <span className="block font-semibold">{r.name}</span>
                  <span className="block truncate text-[10.5px] text-[#9fb3dc]">{others.length ? `also: ${others.join(', ')}` : r.typeName}</span>
                </button>
              )
            })}
          </div>
          {[...new Set(sister.map((r) => r.hotel))].map((hn) => (
            <div key={hn} className="mt-3">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-[#9fb3dc]">{hn}</p>
              <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
                {sister.filter((r) => r.hotel === hn).map((r) => {
                  const on = form.room_ids.includes(r.id)
                  const others = owners(r.id)
                  return (
                    <button
                      key={r.id}
                      onClick={() => set('room_ids', on ? form.room_ids.filter((x) => x !== r.id) : [...form.room_ids, r.id])}
                      className={`rounded-lg border px-2 py-1.5 text-left text-[12.5px] ${on ? 'border-[#3ccf8a] bg-[#3ccf8a]/20 text-white' : 'border-[#8fb4ff]/25 text-navy/75 hover:border-[#8fb4ff]/50'}`}
                    >
                      <span className="block font-semibold">{r.name}</span>
                      <span className="block truncate text-[10.5px] text-[#9fb3dc]">{others.length ? `also: ${others.join(', ')}` : r.typeName}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>

        <label className="flex items-center gap-2.5 text-sm text-navy/85">
          <input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} className="h-4 w-4 accent-[#3ccf8a]" />
          Active (switch off for someone who has left — they can no longer clock in)
        </label>
        {error && <p className="text-sm text-red-300">{error}</p>}
      </div>
    </Modal>
  )
}
