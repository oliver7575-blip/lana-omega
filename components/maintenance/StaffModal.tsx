'use client'

import { useEffect, useState } from 'react'
import Modal from './Modal'
import { api, inputCls, labelCls, type Staff } from './shared'

const DAYS: { label: string; value: number }[] = [
  { label: 'Mon', value: 1 }, { label: 'Tue', value: 2 }, { label: 'Wed', value: 3 }, { label: 'Thu', value: 4 },
  { label: 'Fri', value: 5 }, { label: 'Sat', value: 6 }, { label: 'Sun', value: 0 },
]

interface Form {
  name: string
  phone: string
  language: string
  specialties: string
  quiet_hours_start: string
  quiet_hours_end: string
  weekly_days_off: number[]
  unavailable_from: string
  unavailable_until: string
  active: boolean
}

const EMPTY: Form = {
  name: '', phone: '+52', language: 'es', specialties: '', quiet_hours_start: '21:00', quiet_hours_end: '07:00',
  weekly_days_off: [], unavailable_from: '', unavailable_until: '', active: true,
}

function toForm(s: Staff): Form {
  return {
    name: s.name, phone: `+${s.phone}`, language: s.language ?? 'es', specialties: (s.specialties ?? []).join(', '),
    quiet_hours_start: (s.quiet_hours_start ?? '21:00').slice(0, 5), quiet_hours_end: (s.quiet_hours_end ?? '07:00').slice(0, 5),
    weekly_days_off: s.weekly_days_off ?? [], unavailable_from: s.unavailable_from ?? '', unavailable_until: s.unavailable_until ?? '',
    active: s.active,
  }
}

export default function StaffModal({ staff, timezone, onClose, onChanged }: {
  staff: Staff[]
  timezone: string
  onClose: () => void
  onChanged: () => void
}) {
  const [editingId, setEditingId] = useState<string | null>(null)
  // App logins (username + password + which hotels they see) for the staff app.
  const [logins, setLogins] = useState<Record<string, { username: string | null; has_login: boolean; hotels: string[] | null }>>({})
  const [group, setGroup] = useState<{ id: string; name: string }[]>([])
  const [loginFor, setLoginFor] = useState<Staff | null>(null)
  const [login, setLogin] = useState<{ username: string; password: string; hotels: string[] }>({ username: '', password: '', hotels: [] })
  const [loginMsg, setLoginMsg] = useState<string | null>(null)
  const [loginBusy, setLoginBusy] = useState(false)
  const loadLogins = async () => {
    try {
      const r = await api<{ staff: (Staff & { username: string | null; has_login: boolean; hotels: string[] | null })[]; hotels: { id: string; name: string }[] }>('/api/maintenance/staff')
      setLogins(Object.fromEntries(r.staff.map((x) => [x.id, { username: x.username, has_login: x.has_login, hotels: x.hotels }])))
      setGroup(r.hotels ?? [])
    } catch {}
  }
  useEffect(() => { loadLogins() }, [])
  async function saveLogin() {
    if (!loginFor) return
    setLoginBusy(true)
    setLoginMsg(null)
    try {
      const hotels = login.hotels.length ? login.hotels : group.map((h) => h.id)
      const r = await api<{ username: string }>(`/api/maintenance/staff/${loginFor.id}/login`, 'POST', { username: login.username, password: login.password, hotels: group.length > 1 ? hotels : undefined })
      setLoginMsg(`Saved. ${loginFor.name.split(' ')[0]} signs in at ${window.location.origin}/login with username "${r.username}"${login.password ? ' and the password you chose' : ''}.`)
      setLogin({ ...login, username: r.username, password: '' })
      await loadLogins()
    } catch (e) {
      setLoginMsg(e instanceof Error ? e.message : 'Could not save')
    }
    setLoginBusy(false)
  }
  const [form, setForm] = useState<Form>(EMPTY)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const now = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }).format(new Date())
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }))

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const body = { ...form, unavailable_from: form.unavailable_from || null, unavailable_until: form.unavailable_until || null }
      if (editingId) await api(`/api/maintenance/staff/${editingId}`, 'PATCH', body)
      else await api('/api/maintenance/staff', 'POST', body)
      setEditingId(null)
      setForm(EMPTY)
      onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save')
    }
    setSaving(false)
  }

  async function toggle(s: Staff) {
    await api(`/api/maintenance/staff/${s.id}`, 'PATCH', { active: !s.active })
    onChanged()
  }

  async function remove(s: Staff) {
    if (!confirm(`Remove ${s.name}? Their open tasks go back to the staff pool.`)) return
    await api(`/api/maintenance/staff/${s.id}`, 'DELETE')
    onChanged()
  }

  return (
    <Modal
      title={editingId ? 'Edit maintenance staff' : 'Add maintenance staff'}
      subtitle="Register the number used for assigned maintenance reminders."
      onClose={onClose}
      footer={
        <>
          <button onClick={editingId ? () => { setEditingId(null); setForm(EMPTY) } : onClose} className="text-sm text-navy/70 hover:text-navy">
            Cancel
          </button>
          <button onClick={save} disabled={saving} className="rounded-full bg-gradient-to-b from-[#27ad86] to-[#1a8f6c] px-5 py-2 text-sm font-semibold text-white shadow-[0_4px_10px_rgba(31,157,120,.35)] hover:brightness-95 disabled:opacity-60">
            {saving ? 'Saving…' : editingId ? 'Save changes' : 'Add staff member'}
          </button>
        </>
      }
    >
      <div className="mb-5 space-y-2">
        {staff.map((s) => (
          <div key={s.id}>
          <div className="flex items-center gap-3 rounded-xl border border-[#8fb4ff]/25 bg-[#0d1938]/40 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white">{s.name}</p>
              <p className="text-xs text-navy/55">+{s.phone}</p>
            </div>
            <button onClick={() => toggle(s)} aria-label="Available" className={`relative h-6 w-11 rounded-full transition ${s.active ? 'bg-[#35b876]' : 'bg-slate-600'}`}>
              <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-transform ${s.active ? 'translate-x-[22px]' : 'translate-x-0.5'} left-0`} />
            </button>
            <button onClick={() => { setEditingId(s.id); setForm(toForm(s)) }} className="text-sm text-navy/70 hover:text-navy">Edit</button>
            <button onClick={() => remove(s)} className="text-sm text-red-300 hover:text-red-200">Remove</button>
          </div>
          <div className="-mt-1 px-4 pb-1 text-xs">
            <button
              onClick={() => { setLoginFor(loginFor?.id === s.id ? null : s); setLogin({ username: logins[s.id]?.username ?? s.name.split(' ')[0].toLowerCase(), password: '', hotels: logins[s.id]?.hotels ?? [] }); setLoginMsg(null) }}
              className="text-[#8fb4ff] underline hover:text-white"
            >
              {logins[s.id]?.has_login ? `App login: ${logins[s.id]?.username} · change` : '⚠ No app login yet — create one'}
            </button>
            {loginFor?.id === s.id && (
              <div className="mt-2 space-y-2 rounded-xl border border-[#8fb4ff]/25 bg-[#0d1938]/60 p-3">
                <div>
                  <label className={labelCls}>Screen name (username)</label>
                  <input className={inputCls} value={login.username} autoCapitalize="none" onChange={(e) => setLogin({ ...login, username: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>{logins[s.id]?.has_login ? 'New password (optional)' : 'Password'}</label>
                  <input className={inputCls} type="text" value={login.password} onChange={(e) => setLogin({ ...login, password: e.target.value })} />
                </div>
                {group.length > 1 && (
                  <div>
                    <label className={labelCls}>Hotels they see</label>
                    <div className="flex gap-2">
                      {group.map((h) => {
                        const on = login.hotels.length ? login.hotels.includes(h.id) : true
                        return (
                          <button
                            key={h.id}
                            onClick={() => {
                              const cur = login.hotels.length ? login.hotels : group.map((x) => x.id)
                              const next = on ? cur.filter((x) => x !== h.id) : [...cur, h.id]
                              if (next.length) setLogin({ ...login, hotels: next })
                            }}
                            className={`rounded-lg border px-3 py-1.5 text-sm ${on ? 'border-[#3ccf8a] bg-[#3ccf8a]/20 text-white' : 'border-[#8fb4ff]/25 text-navy/60'}`}
                          >
                            {on ? '✓ ' : ''}{h.name}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
                <button onClick={saveLogin} disabled={loginBusy} className="rounded-full bg-[#27ad86] px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-60">{loginBusy ? 'Saving…' : 'Save login'}</button>
                {loginMsg && <p className="text-[#cfdcff]">{loginMsg}</p>}
              </div>
            )}
          </div>
          </div>
        ))}
      </div>

      <div className="space-y-4">
        <div>
          <label className={labelCls}>Full name *</label>
          <input className={inputCls} value={form.name} onChange={(e) => set('name', e.target.value)} />
        </div>
        <div>
          <label className={labelCls}>WhatsApp number *</label>
          <input className={inputCls} value={form.phone} onChange={(e) => set('phone', e.target.value)} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Language</label>
            <select className={inputCls} value={form.language} onChange={(e) => set('language', e.target.value)}>
              <option value="es">Spanish</option>
              <option value="en">English</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>Specialties</label>
            <input className={inputCls} placeholder="Electrical, pool" value={form.specialties} onChange={(e) => set('specialties', e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Quiet hours start (hotel time — now {now})</label>
            <input type="time" className={inputCls} value={form.quiet_hours_start} onChange={(e) => set('quiet_hours_start', e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Quiet hours end</label>
            <input type="time" className={inputCls} value={form.quiet_hours_end} onChange={(e) => set('quiet_hours_end', e.target.value)} />
          </div>
        </div>
        <p className="-mt-2 text-xs text-navy/50">Non-urgent reminders pause during these hours. Urgent tasks send regardless.</p>

        <div>
          <label className={labelCls}>Weekly days off</label>
          <div className="flex flex-wrap gap-2">
            {DAYS.map((d) => {
              const on = form.weekly_days_off.includes(d.value)
              return (
                <button
                  key={d.value}
                  onClick={() => set('weekly_days_off', on ? form.weekly_days_off.filter((x) => x !== d.value) : [...form.weekly_days_off, d.value])}
                  className={`rounded-lg border px-3 py-1.5 text-sm ${on ? 'border-[#3ccf8a] bg-[#3ccf8a]/20 text-[#8fb4ff]' : 'border-[#8fb4ff]/25 text-navy/70 hover:border-[#8fb4ff]/50'}`}
                >
                  {d.label}
                </button>
              )
            })}
          </div>
          <p className="mt-1.5 text-xs text-navy/50">
            Standing weekly days off (e.g. every Tuesday). Reminders skip these days entirely and resume the next available day, urgent included.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Days off from (hotel dates)</label>
            <input type="date" className={inputCls} value={form.unavailable_from} onChange={(e) => set('unavailable_from', e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Days off until</label>
            <input type="date" className={inputCls} value={form.unavailable_until} onChange={(e) => set('unavailable_until', e.target.value)} />
          </div>
        </div>
        <p className="-mt-2 text-xs text-navy/50">
          All reminders (including urgent) pause for this range and resume automatically the next morning. Leave blank if none scheduled.
        </p>

        <label className="flex items-center gap-2.5 text-sm text-navy/85">
          <input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} className="h-4 w-4 accent-[#3ccf8a]" />
          Available for new tasks and reminders
        </label>
        {error && <p className="text-sm text-red-300">{error}</p>}
      </div>
    </Modal>
  )
}
