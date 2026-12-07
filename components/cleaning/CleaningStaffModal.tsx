'use client'

import { useEffect, useState } from 'react'
import Modal from '@/components/maintenance/Modal'
import { inputCls, labelCls } from '@/components/maintenance/shared'

const DAYS: { label: string; value: number }[] = [
  { label: 'Mon', value: 1 }, { label: 'Tue', value: 2 }, { label: 'Wed', value: 3 }, { label: 'Thu', value: 4 },
  { label: 'Fri', value: 5 }, { label: 'Sat', value: 6 }, { label: 'Sun', value: 0 },
]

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
}

interface Form {
  name: string
  phone: string
  language: string
  work_start: string
  work_end: string
  weekly_days_off: number[]
  unavailable_from: string
  unavailable_until: string
  room_ids: string[]
  active: boolean
}

const EMPTY: Form = { name: '', phone: '+52', language: 'es', work_start: '08:00', work_end: '17:00', weekly_days_off: [], unavailable_from: '', unavailable_until: '', room_ids: [], active: true }

const toForm = (s: CleaningStaff): Form => ({
  name: s.name, phone: `+${s.phone}`, language: s.language ?? 'es', work_start: (s.work_start ?? '08:00').slice(0, 5), work_end: (s.work_end ?? '17:00').slice(0, 5),
  weekly_days_off: s.weekly_days_off ?? [], unavailable_from: s.unavailable_from ?? '', unavailable_until: s.unavailable_until ?? '', room_ids: s.room_ids ?? [], active: s.active,
})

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
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<Form>(EMPTY)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }))

  const load = async () => {
    try { setStaff((await api<{ staff: CleaningStaff[] }>('/api/cleaning/staff')).staff) } catch (e) { setError(e instanceof Error ? e.message : 'Could not load staff') }
  }
  useEffect(() => { load() }, [])

  // Which staff member a room already belongs to (to show "also: Ana" next to it).
  const owners = (roomId: string) => staff.filter((s) => s.id !== editingId && (s.room_ids ?? []).includes(roomId)).map((s) => s.name.split(' ')[0])

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const body = { ...form, unavailable_from: form.unavailable_from || null, unavailable_until: form.unavailable_until || null }
      if (editingId) await api(`/api/cleaning/staff/${editingId}`, 'PATCH', body)
      else await api('/api/cleaning/staff', 'POST', body)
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

  async function remove(s: CleaningStaff) {
    if (!confirm(`Remove ${s.name}? Their rooms will have no assigned cleaner.`)) return
    await api(`/api/cleaning/staff/${s.id}`, 'DELETE')
    await load()
    onChanged()
  }

  const roomName = (id: string) => rooms.find((r) => r.id === id)?.name ?? '?'
  const allOn = rooms.length > 0 && rooms.every((r) => form.room_ids.includes(r.id))

  return (
    <Modal
      title={editingId ? 'Edit cleaning staff' : 'Cleaning staff'}
      subtitle="Each person gets the guest requests from their own rooms first. If they can't, anyone free gets it, then maintenance."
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
                +{s.phone} · {s.work_start.slice(0, 5)}–{s.work_end.slice(0, 5)} · Rooms: {(s.room_ids ?? []).length ? s.room_ids.map(roomName).join(', ') : 'none'}
              </p>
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
          <div>
            <label className={labelCls}>Works from (hotel time)</label>
            <input type="time" className={inputCls} value={form.work_start} onChange={(e) => set('work_start', e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Until</label>
            <input type="time" className={inputCls} value={form.work_end} onChange={(e) => set('work_end', e.target.value)} />
          </div>
        </div>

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
        </div>

        <div>
          <label className={labelCls}>Weekly days off</label>
          <div className="flex flex-wrap gap-2">
            {DAYS.map((d) => {
              const on = form.weekly_days_off.includes(d.value)
              return (
                <button key={d.value} onClick={() => set('weekly_days_off', on ? form.weekly_days_off.filter((x) => x !== d.value) : [...form.weekly_days_off, d.value])}
                  className={`rounded-lg border px-3 py-1.5 text-sm ${on ? 'border-[#3ccf8a] bg-[#3ccf8a]/20 text-[#8fb4ff]' : 'border-[#8fb4ff]/25 text-navy/70 hover:border-[#8fb4ff]/50'}`}>
                  {d.label}
                </button>
              )
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Days off from</label>
            <input type="date" className={inputCls} value={form.unavailable_from} onChange={(e) => set('unavailable_from', e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Days off until</label>
            <input type="date" className={inputCls} value={form.unavailable_until} onChange={(e) => set('unavailable_until', e.target.value)} />
          </div>
        </div>

        <label className="flex items-center gap-2.5 text-sm text-navy/85">
          <input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} className="h-4 w-4 accent-[#3ccf8a]" />
          Active (gets guest requests)
        </label>
        {error && <p className="text-sm text-red-300">{error}</p>}
      </div>
    </Modal>
  )
}
