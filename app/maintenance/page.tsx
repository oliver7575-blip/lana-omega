'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import PropertyClock from '@/components/PropertyClock'
import StaffModal from '@/components/maintenance/StaffModal'
import TaskModal from '@/components/maintenance/TaskModal'
import TaskDrawer from '@/components/maintenance/TaskDrawer'
import PreviewModal from '@/components/maintenance/PreviewModal'
import { HOLO_BG, priGreen } from '@/components/cloudbeds/ui'
import LiveRefresh from '@/components/LiveRefresh'
import CleaningPanel from '@/components/cleaning/CleaningPanel'
import MaterialsPanel from '@/components/maintenance/MaterialsPanel'
import PanelSwitch from '@/components/cleaning/PanelSwitch'
import { api, carriesOver, fmtDateTime, fmtLocalDateTime, localParts, recurrenceLabel, STATUS_LABEL, titleCase, type Staff, type Task } from '@/components/maintenance/shared'

interface Stats { open: number; inProgress: number; needAttention: number; completed: number }
interface ActivityEvent { id: string; task_id: string; task_title: string; event_type: string; detail: string; created_at: string }

const CATEGORIES = [
  { key: 'all', label: 'All' },
  { key: 'daily', label: 'Daily' },
  { key: 'weekly', label: 'Weekly' },
  { key: 'monthly', label: 'Monthly' },
  { key: 'seasonal', label: 'Seasonal' },
  { key: 'interval', label: 'Every X hrs' },
  { key: 'none', label: 'One-off' },
  { key: 'guest', label: '🛎 Guest one-off' },
  { key: 'urgent', label: '🚨 Urgent' },
]
const STATUS_TABS = [
  { key: 'all', label: 'All active' },
  { key: 'scheduled', label: 'Scheduled' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'waiting', label: 'Waiting' },
]

function eventIcon(type: string) {
  if (type.includes('assign')) return '→'
  if (type.includes('completed') || type === 'status_changed') return '✓'
  if (type.includes('escalation') || type.includes('failed') || type.includes('help')) return '!'
  if (type.includes('deferred') || type.includes('reassessed')) return '⏱'
  return '+'
}

export default function MaintenancePage() {
  const [tasks, setTasks] = useState<Task[]>([])
  const [staff, setStaff] = useState<Staff[]>([])
  const [stats, setStats] = useState<Stats>({ open: 0, inProgress: 0, needAttention: 0, completed: 0 })
  const [activity, setActivity] = useState<ActivityEvent[]>([])
  const [tz, setTz] = useState('America/Mexico_City')
  const [loaded, setLoaded] = useState(false)

  const [staffFilter, setStaffFilter] = useState('')
  const [dateFilter, setDateFilter] = useState<string>(() => localParts(new Date().toISOString(), 'America/Mexico_City').date)
  const [mode, setMode] = useState<'active' | 'completed' | 'followups'>('active')
  const [category, setCategory] = useState('all')
  const [statusTab, setStatusTab] = useState('all')
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const [showStaff, setShowStaff] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
  const [editTask, setEditTask] = useState<Task | null | 'new'>(null)
  const [drawerId, setDrawerId] = useState<string | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const [view, setView] = useState<'maintenance' | 'cleaning'>('maintenance')

  // ?view=cleaning opens the Cleaning panel (and survives a reload).
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('view') === 'cleaning') setView('cleaning')
  }, [])
  const switchView = (v: 'maintenance' | 'cleaning') => {
    setView(v)
    const url = new URL(window.location.href)
    if (v === 'cleaning') url.searchParams.set('view', 'cleaning')
    else url.searchParams.delete('view')
    window.history.replaceState(null, '', url.toString())
  }

  const load = useCallback(async () => {
    try {
      const [t, s, a] = await Promise.all([
        api<{ tasks: Task[]; stats: Stats; timezone: string }>('/api/maintenance/tasks'),
        api<{ staff: Staff[] }>('/api/maintenance/staff'),
        api<{ events: ActivityEvent[] }>('/api/maintenance/activity'),
      ])
      setTasks(t.tasks)
      setStats(t.stats)
      setStaff(s.staff)
      setActivity(a.events)
      if (t.timezone && t.timezone !== tz) {
        setTz(t.timezone)
        if (!loaded) setDateFilter(localParts(new Date().toISOString(), t.timezone).date)
      }
    } catch (e) {
      setFlash(e instanceof Error ? e.message : 'Could not load maintenance')
    }
    setLoaded(true)
  }, [tz, loaded])

  useEffect(() => {
    load()
  }, [load])

  const staffName = (id: string | null) => (id ? staff.find((s) => s.id === id)?.name ?? '—' : 'Unassigned')

  // "→ then #CODE title" when finishing this task starts a follow-up.
  const followUpLabel = (t: Task) => {
    if (!t.next_task_id) return null
    const f = tasks.find((x) => x.id === t.next_task_id)
    return f ? `→ then #${f.task_code} ${f.title}` : '→ then a follow-up'
  }

  const visible = useMemo(() => {
    return tasks
      .filter((t) => (mode === 'followups' ? t.status === 'on_hold' : mode === 'active' ? ['scheduled', 'waiting', 'in_progress'].includes(t.status) : ['done', 'cancelled'].includes(t.status)))
      .filter((t) => !staffFilter || t.assigned_to === staffFilter)
      .filter((t) => {
        if (!dateFilter) return true
        const ref = mode === 'completed' ? t.completed_at ?? t.updated_at : t.due_at
        return ref ? localParts(ref, tz).date === dateFilter : false
      })
      .filter((t) => (category === 'all' ? true : category === 'urgent' ? t.priority === 'urgent' : category === 'guest' ? Boolean(t.conversation_id) : category === 'none' ? t.recurrence_rule === 'none' && !t.conversation_id : t.recurrence_rule === category))
      .filter((t) => (mode === 'completed' || statusTab === 'all' ? true : t.status === statusTab))
      .sort((a, b) =>
        mode === 'completed'
          ? (b.completed_at ?? b.updated_at).localeCompare(a.completed_at ?? a.updated_at)
          : (a.due_at ?? '').localeCompare(b.due_at ?? '')
      )
  }, [tasks, mode, staffFilter, dateFilter, category, statusTab, tz])

  async function run(fn: () => Promise<unknown>, ok?: string) {
    try {
      await fn()
      if (ok) setFlash(ok)
    } catch (e) {
      setFlash(e instanceof Error ? e.message : 'Something went wrong')
    }
    load()
  }

  const action = (t: Task, a: string, ok: string) => run(() => api(`/api/maintenance/tasks/${t.id}/action`, 'POST', { action: a }), ok)
  const setPaused = (t: Task, paused: boolean) => run(() => api(`/api/maintenance/tasks/${t.id}`, 'PATCH', { paused }), paused ? `#${t.task_code} paused` : `#${t.task_code} switched back on`)
  const setStatus = (t: Task, status: string) => run(() => api(`/api/maintenance/tasks/${t.id}`, 'PATCH', { status }))
  const remove = (t: Task) => {
    if (confirm(`Delete "${t.title}" (#${t.task_code})? A recurring task stops repeating.`)) {
      run(() => api(`/api/maintenance/tasks/${t.id}`, 'DELETE'), 'Task deleted')
    }
  }
  const bulk = (a: 'mark_done' | 'delete') => {
    if (a === 'delete' && !confirm(`Delete ${selected.size} task(s)?`)) return
    run(() => api('/api/maintenance/bulk', 'POST', { ids: [...selected], action: a }), a === 'delete' ? 'Deleted' : 'Marked done').then(() =>
      setSelected(new Set())
    )
  }

  const statCard = (label: string, value: number, sub: string, subCls = 'text-[#9fb3dc]', color = '#ffffff') => (
    <div className="rounded-2xl border border-[#8fb4ff]/25 bg-[#16285c]/50 px-5 py-4">
      <p className="text-[10.5px] font-semibold uppercase tracking-[.12em] text-[#9fb3dc]">{label}</p>
      <p className="mt-2 text-[30px] font-semibold leading-none" style={{ color }}>{value}</p>
      <p className={`mt-1 text-sm ${subCls}`}>{sub}</p>
    </div>
  )

  const allVisibleSelected = visible.length > 0 && visible.every((t) => selected.has(t.id))
  const cols = 'grid grid-cols-[24px_minmax(0,2.4fr)_minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,0.9fr)_minmax(0,1.5fr)] items-center gap-4'

  if (view === 'cleaning') {
    return (
      <main className="min-w-0 overflow-x-hidden p-2 md:p-3">
        <div className="min-h-[calc(100vh-1.5rem)] min-w-0 rounded-2xl p-3 text-[#eaf0fb] antialiased" style={{ background: HOLO_BG }}>
          <CleaningPanel onSwitch={switchView} />
        </div>
      </main>
    )
  }

  return (
    <main className="min-w-0 overflow-x-hidden p-2 md:p-3">
      <div className="min-h-[calc(100vh-1.5rem)] min-w-0 rounded-2xl p-3 text-[#eaf0fb] antialiased" style={{ background: HOLO_BG }}>
      <LiveRefresh tables={['maintenance_tasks', 'maintenance_task_events']} onChange={load} pollMs={30000} />
      <div className="mb-4 flex min-h-[56px] flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <PanelSwitch view="maintenance" onChange={switchView} />
            <span className="rounded-full border border-emerald-400/20 bg-emerald-400/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[.18em] text-emerald-300">
              WhatsApp automation
            </span>
            <PropertyClock />
          </div>
          <p className="mt-1.5 text-[11.5px] leading-4 text-[#9fb3dc]">Assign maintenance tasks, send reminders, and track WhatsApp replies.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => setShowPreview(true)} className="h-8 rounded-full border border-[#f0b548]/40 bg-[#f0b548]/15 px-3.5 text-[12.5px] font-semibold text-[#f5d58a] hover:bg-[#f0b548]/25">
            Preview reminders
          </button>
          <button onClick={() => setShowStaff(true)} className="h-8 rounded-full border border-[#8fb4ff]/25 bg-white/[0.06] px-3.5 text-[12.5px] font-semibold text-[#eaf0fb] hover:bg-white/[0.12]">
            + Add staff
          </button>
          <button onClick={() => setEditTask('new')} className={`${priGreen} !h-8 !px-4 !text-[12.5px]`}>
            + Add task
          </button>
        </div>
      </div>

      {flash && (
        <div className="mb-4 flex items-center justify-between rounded-xl border border-[#8fb4ff]/25 bg-[#16285c]/60 px-4 py-2.5 text-sm text-navy/85">
          <span>{flash}</span>
          <button onClick={() => setFlash(null)} className="text-[#9fb3dc] hover:text-navy">×</button>
        </div>
      )}

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        {statCard('Open tasks', stats.open, 'Active queue', undefined, '#5b95f5')}
        {statCard('In progress', stats.inProgress, 'Staff are working', undefined, '#3ccf8a')}
        {statCard('Need attention', stats.needAttention, 'Escalation required', 'text-[#f0b548]', '#f0b548')}
        {statCard('Completed', stats.completed, 'All time', undefined, '#8793a6')}
      </div>

      <MaterialsPanel staff={staff} tasks={tasks} />

      <section className="mb-6 rounded-2xl border border-[#8fb4ff]/25 bg-[#16285c]/60">
        <div className="flex flex-col gap-4 px-5 pt-5 xl:flex-row xl:items-start xl:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-white">Task list</h2>
            <p className="text-sm text-[#9fb3dc]">{visible.length} shown</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select value={staffFilter} onChange={(e) => setStaffFilter(e.target.value)} className="rounded-full border border-[#8fb4ff]/25 bg-[#0d1938]/60 px-3 py-1.5 text-sm text-[#eaf0fb] outline-none [color-scheme:dark]">
              <option value="">All staff</option>
              {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} className="rounded-full border border-[#8fb4ff]/25 bg-[#0d1938]/60 px-3 py-1.5 text-sm text-[#eaf0fb] outline-none [color-scheme:dark]" />
            <button onClick={() => setDateFilter('')} title="Show all dates" className="rounded-md border border-[#8fb4ff]/25 bg-[#0d1938]/60 px-2.5 py-1.5 text-sm text-[#9fb3dc] hover:text-navy">×</button>
            <div className="flex rounded-full border border-[#8fb4ff]/25 bg-white/[0.06] p-[3px]">
              {(['active', 'completed', 'followups'] as const).map((m) => (
                <button key={m} onClick={() => { setMode(m); setSelected(new Set()) }} className={`rounded-full px-3.5 py-1 text-[12.5px] font-semibold capitalize ${mode === m ? 'bg-white/90 text-[#14264f]' : 'text-[#cfdcff] hover:text-white'}`}>
                  {m === 'followups' ? `Follow-ups (${tasks.filter((t) => t.status === 'on_hold').length})` : m}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 px-5 pt-4">
          {CATEGORIES.map((c) => (
            <button key={c.key} onClick={() => setCategory(c.key)} className={`rounded-full border px-3 py-1 text-sm ${category === c.key ? 'border-[#3ccf8a]/60 bg-[#3ccf8a]/20 font-semibold text-[#7be8b4]' : 'border-[#8fb4ff]/25 bg-white/[0.06] text-[#cfdcff] hover:border-[#8fb4ff]/50'}`}>
              {c.label}
            </button>
          ))}
        </div>
        {mode === 'active' && (
          <div className="flex flex-wrap gap-1 px-5 pt-3">
            {STATUS_TABS.map((s) => (
              <button key={s.key} onClick={() => setStatusTab(s.key)} className={`rounded-md px-3 py-1.5 text-sm ${statusTab === s.key ? 'bg-white/10 font-semibold text-white' : 'text-[#9fb3dc] hover:text-white'}`}>
                {s.label}
              </button>
            ))}
          </div>
        )}

        {selected.size > 0 && (
          <div className="mx-5 mt-3 flex items-center gap-4 rounded-lg bg-[#0d1938]/60 px-4 py-2 text-sm">
            <span className="text-navy/70">{selected.size} selected</span>
            {mode === 'active' && <button onClick={() => bulk('mark_done')} className="text-emerald-300 hover:underline">Mark done</button>}
            <button onClick={() => bulk('delete')} className="text-red-300 hover:underline">Delete</button>
          </div>
        )}

        {/* Phones: one card per task */}
        <div className="mt-4 divide-y divide-[#8fb4ff]/15 border-t border-[#8fb4ff]/25 md:hidden">
          {loaded && visible.length === 0 && (
            <p className="px-4 py-8 text-center text-sm text-[#9fb3dc]">No tasks here{dateFilter ? ' for this date' : ''}.</p>
          )}
          {visible.map((t) => (
            <div key={t.id} className={`px-4 py-3 ${t.paused ? 'opacity-60' : ''} ${t.status === 'in_progress' ? 'border-l-2 border-l-emerald-400 bg-emerald-500/[0.08]' : t.escalation_status === 'required' ? 'bg-[#f0b548]/[0.08]' : ''}`}>
              <div className="flex items-start gap-3">
                <input
                  type="checkbox"
                  checked={selected.has(t.id)}
                  onChange={() => {
                    const n = new Set(selected)
                    if (n.has(t.id)) n.delete(t.id)
                    else n.add(t.id)
                    setSelected(n)
                  }}
                  className="mt-1 h-4 w-4 shrink-0 accent-[#3ccf8a]"
                />
                <button onClick={() => setDrawerId(t.id)} className="min-w-0 flex-1 text-left">
                  <p className="text-[14px] leading-snug text-white">
                    <span className="mr-1.5 rounded bg-[#5b95f5]/20 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#8fb4ff]">#{t.task_code}</span>
                    {t.title}
                    {t.priority === 'urgent' && <span className="ml-1.5 text-xs text-red-300">🚨</span>}
                  </p>
                  <p className="mt-0.5 break-words text-xs text-[#9fb3dc]">
                    {[t.location ? `⌖ ${t.location}` : null, t.status === 'on_hold' ? 'Follow-up' : t.conversation_id ? '🛎 Guest one-off' : recurrenceLabel(t), t.status === 'on_hold' ? null : `${t.reminder_count} reminder${t.reminder_count === 1 ? '' : 's'}`, followUpLabel(t), t.paused ? '⏸ Paused' : null, t.status !== 'on_hold' && carriesOver(t) ? 'Carries over' : null].filter(Boolean).join(' · ')}
                    {t.escalation_status === 'required' && <span className="text-[#8fb4ff]"> · Needs attention</span>}
                  </p>
                  <p className="mt-1 text-xs text-navy/70">
                    {t.assigned_to ? staffName(t.assigned_to) : 'Auto'} · {fmtDateTime(mode === 'completed' ? t.completed_at ?? t.updated_at : t.due_at, tz)}
                  </p>
                </button>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 pl-7 text-sm">
                {t.status === 'on_hold' ? (
                  <span className="w-fit rounded-md border border-sky-400/30 bg-sky-500/10 px-2 py-1 text-xs text-sky-200">On hold · follow-up</span>
                ) : (
                <select
                  value={t.status}
                  onChange={(e) => setStatus(t, e.target.value)}
                  className={`rounded-md border px-2 py-1 text-xs outline-none ${
                    t.status === 'in_progress'
                      ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                      : t.status === 'waiting'
                        ? 'border-amber-400/30 bg-amber-500/10 text-amber-200'
                        : 'border-[#8fb4ff]/25 bg-[#0d1938]/60 text-navy'
                  }`}
                >
                  {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                )}
                <button onClick={() => setEditTask(t)} className="text-navy/75">Edit</button>
                {mode === 'active' && t.status !== 'on_hold' && <PauseSwitch task={t} onToggle={setPaused} />}
                {mode === 'active' && (
                  <>
                    <button onClick={() => action(t, 'send_now', 'Reminder sent')} className="text-navy/85">⚡ Send</button>
                    <button onClick={() => action(t, 'mark_done', `#${t.task_code} marked done`)} className="text-emerald-300">Done</button>
                  </>
                )}
                <button onClick={() => remove(t)} className="text-red-300">Delete</button>
              </div>
            </div>
          ))}
        </div>

        {/* Tablets and computers: the table */}
        <div className="mt-4 hidden overflow-x-auto border-t border-[#8fb4ff]/25 md:block">
          <div className="min-w-[860px]">
            <div className={`${cols} border-b border-[#8fb4ff]/25 px-5 py-3 text-[11px] font-semibold uppercase tracking-[.13em] text-[#9fb3dc]`}>
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={() => setSelected(allVisibleSelected ? new Set() : new Set(visible.map((t) => t.id)))}
                className="h-4 w-4 accent-[#3ccf8a]"
              />
              <span>Task</span>
              <span>Assigned to</span>
              <span>Due</span>
              <span>Status</span>
              <span>Action</span>
            </div>
            {loaded && visible.length === 0 && (
              <p className="px-5 py-10 text-center text-sm text-[#9fb3dc]">
                No tasks here{dateFilter ? ' for this date — clear the date (×) to see all' : ''}.
              </p>
            )}
            {visible.map((t) => (
              <div key={t.id} className={`${cols} border-b border-[#8fb4ff]/25 px-5 py-3 last:border-b-0 ${t.paused ? 'opacity-60' : ''} ${t.status === 'in_progress' ? 'border-l-2 border-l-emerald-400 bg-emerald-500/[0.08] hover:bg-emerald-500/[0.12]' : t.escalation_status === 'required' ? 'bg-[#f0b548]/[0.08] hover:bg-[#f0b548]/[0.12]' : 'hover:bg-white/[0.02]'}`}>
                <input
                  type="checkbox"
                  checked={selected.has(t.id)}
                  onChange={() => {
                    const n = new Set(selected)
                    if (n.has(t.id)) n.delete(t.id)
                    else n.add(t.id)
                    setSelected(n)
                  }}
                  className="h-4 w-4 accent-[#3ccf8a]"
                />
                <button onClick={() => setDrawerId(t.id)} className="min-w-0 text-left">
                  <p className="truncate">
                    <span className="mr-2 rounded bg-[#5b95f5]/20 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#8fb4ff]">#{t.task_code}</span>
                    <span className="text-[14px] text-white">{t.title}</span>
                    {t.priority === 'urgent' && <span className="ml-2 text-xs text-red-300">🚨 Urgent</span>}
                  </p>
                  <p className="truncate text-xs text-[#9fb3dc]">
                    {[t.location ? `⌖ ${t.location}` : null, t.priority, t.status === 'on_hold' ? 'Follow-up' : t.conversation_id ? '🛎 Guest one-off' : recurrenceLabel(t), t.status === 'on_hold' ? null : `${t.reminder_count} reminder${t.reminder_count === 1 ? '' : 's'}`, followUpLabel(t), t.paused ? '⏸ Paused' : null, t.status !== 'on_hold' && carriesOver(t) ? 'Carries over' : null].filter(Boolean).join(' · ')}
                    {t.escalation_status === 'required' && <span className="ml-2 text-[#8fb4ff]">· Needs attention</span>}
                  </p>
                </button>
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/10 text-[10px] font-semibold text-navy/80">
                    {t.assigned_to ? staffName(t.assigned_to)[0]?.toUpperCase() : '—'}
                  </span>
                  <span className="truncate text-sm text-navy/85">{t.assigned_to ? staffName(t.assigned_to) : 'Auto'}</span>
                </div>
                <span className="text-sm text-navy/70">{fmtDateTime(mode === 'completed' ? t.completed_at ?? t.updated_at : t.due_at, tz)}</span>
                {t.status === 'on_hold' ? (
                  <span className="w-fit rounded-md border border-sky-400/30 bg-sky-500/10 px-2 py-1 text-xs text-sky-200">On hold · follow-up</span>
                ) : (
                <select
                  value={t.status}
                  onChange={(e) => setStatus(t, e.target.value)}
                  className={`w-fit rounded-md border px-2 py-1 text-sm outline-none ${
                    t.status === 'in_progress'
                      ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                      : t.status === 'waiting'
                        ? 'border-amber-400/30 bg-amber-500/10 text-amber-200'
                        : 'border-[#8fb4ff]/25 bg-[#0d1938]/60 text-navy'
                  }`}
                >
                  {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                )}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                  <button onClick={() => setEditTask(t)} className="text-navy/75 hover:text-navy">Edit</button>
                  {mode === 'active' && t.status !== 'on_hold' && <PauseSwitch task={t} onToggle={setPaused} />}
                  {mode === 'active' && (
                    <>
                      <button onClick={() => action(t, 'send_now', 'Reminder sent')} className="text-navy/85 hover:text-white">⚡ Send now</button>
                      <button onClick={() => action(t, 'mark_done', `#${t.task_code} marked done`)} className="text-emerald-300 hover:text-emerald-200">Mark done</button>
                    </>
                  )}
                  <button onClick={() => remove(t)} className="text-red-300 hover:text-red-200">Delete</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="rounded-2xl border border-[#8fb4ff]/25 bg-[#16285c]/60 px-5 py-5">
        <div className="mb-4 flex items-start justify-between">
          <div>
            <h2 className="text-lg font-semibold text-white">Activity</h2>
            <p className="text-sm text-[#9fb3dc]">Live audit trail for maintenance work</p>
          </div>
          <span className="mt-2 h-2.5 w-2.5 rounded-full bg-emerald-400 shadow-[0_0_10px_#34d399]" />
        </div>
        {activity.length === 0 && <p className="text-sm text-[#9fb3dc]">No activity yet.</p>}
        <div className="grid min-w-0 gap-3 lg:grid-cols-2">
          {activity.map((e) => (
            <button key={e.id} onClick={() => setDrawerId(e.task_id)} className="flex w-full min-w-0 gap-3 rounded-xl border border-[#8fb4ff]/25 bg-[#0d1938]/40 px-4 py-3 text-left hover:bg-[#0d1938]/60">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[#5b95f5]/20 text-sm text-[#8fb4ff]">{eventIcon(e.event_type)}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-white">{e.task_title}</span>
                <span className="block text-xs text-[#9fb3dc] [overflow-wrap:anywhere]">{titleCase(e.detail).replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, '').replace(/\s{2,}/g, ' ').replace(/ ([;,.])/g, '$1')}</span>
                <span className="block text-xs text-[#8ea3cf]">{fmtLocalDateTime(e.created_at)}</span>
              </span>
            </button>
          ))}
        </div>
      </section>

      {showStaff && <StaffModal staff={staff} timezone={tz} onClose={() => setShowStaff(false)} onChanged={load} />}
      {showPreview && <PreviewModal onClose={() => setShowPreview(false)} />}
      {editTask && (
        <TaskModal
          task={editTask === 'new' ? null : editTask}
          staff={staff}
          timezone={tz}
          followUps={tasks.filter((t) => t.status === 'on_hold')}
          onClose={() => setEditTask(null)}
          onSaved={() => { setEditTask(null); load() }}
        />
      )}
      {drawerId && <TaskDrawer taskId={drawerId} staff={staff} timezone={tz} onClose={() => setDrawerId(null)} onChanged={load} />}
      </div>
    </main>
  )
}


/** On/off switch that pauses a task: no reminders and no repeating until it is switched back on. */
function PauseSwitch({ task, onToggle }: { task: Task; onToggle: (t: Task, paused: boolean) => void }) {
  const paused = Boolean(task.paused)
  return (
    <button
      type="button"
      role="switch"
      aria-checked={paused}
      onClick={() => onToggle(task, !paused)}
      title={paused ? 'Paused — click to switch it back on' : 'Click to pause this task (no reminders, no repeating)'}
      className="flex items-center gap-1.5 text-navy/75 hover:text-white"
    >
      <span className={`relative inline-block h-4 w-7 rounded-full transition-colors ${paused ? 'bg-amber-400/80' : 'bg-white/20'}`}>
        <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${paused ? 'left-3.5' : 'left-0.5'}`} />
      </span>
      {paused ? 'Paused' : 'Pause'}
    </button>
  )
}
