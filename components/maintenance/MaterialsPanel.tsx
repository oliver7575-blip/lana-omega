'use client'

import { useCallback, useEffect, useState } from 'react'
import { visibleInterval } from '@/lib/visible-interval'
import { api, fmtLocalDateTime, type Staff, type Task } from './shared'

export interface Material {
  id: string
  task_id: string | null
  item: string
  quantity: number
  unit: string | null
  est_cost: number | null
  actual_cost: number | null
  supplier: string | null
  note: string | null
  status: 'requested' | 'approved' | 'rejected' | 'ordered' | 'received' | 'cancelled'
  requested_by_name: string | null
  source: 'panel' | 'whatsapp'
  decided_by: string | null
  decision_note: string | null
  created_at: string
  maintenance_tasks?: { task_code: string; title: string; location: string | null } | null
}

export const MAT_STYLE: Record<Material['status'], string> = {
  requested: 'border-[#f0b548]/40 bg-[#f0b548]/15 text-[#f5d58a]',
  approved: 'border-[#3ccf8a]/40 bg-[#3ccf8a]/15 text-[#7be8b4]',
  ordered: 'border-[#5b95f5]/40 bg-[#5b95f5]/15 text-[#a9c6ff]',
  received: 'border-white/20 bg-white/10 text-white/80',
  rejected: 'border-red-400/40 bg-red-400/10 text-red-200',
  cancelled: 'border-white/10 bg-white/[0.04] text-white/40',
}
const LABEL: Record<Material['status'], string> = {
  requested: 'Waiting for approval', approved: 'Approved', ordered: 'Ordered', received: 'Received', rejected: 'Not approved', cancelled: 'Cancelled',
}
const FILTERS = [
  { key: 'open', label: 'To do' },
  { key: 'requested', label: 'Waiting' },
  { key: 'approved', label: 'Approved' },
  { key: 'ordered', label: 'Ordered' },
  { key: 'done', label: 'Received / closed' },
] as const

const peso = (n: number | null) => (n == null ? '' : `$${n.toLocaleString('es-MX', { maximumFractionDigits: 2 })}`)
export const qtyLabel = (m: { quantity: number; unit: string | null }) => `${Number(m.quantity)}${m.unit ? ` ${m.unit}` : ' ×'}`

/** Buttons that move a request on: approve / refuse, mark ordered, mark received. */
export function MaterialActions({ m, onDone }: { m: Material; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  async function go(status: Material['status']) {
    let note: string | null = null
    let actual: string | null = null
    if (status === 'rejected') {
      note = window.prompt('Why not? (sent to the person who asked, optional)') ?? null
      if (note === null) return
    }
    if (status === 'received') {
      actual = window.prompt('What did it cost in total? (optional, MXN)', m.est_cost != null ? String(m.est_cost) : '')
      if (actual === null) return
    }
    if (status === 'cancelled' && !window.confirm(`Cancel the request for ${m.item}?`)) return
    setBusy(true)
    try {
      await api(`/api/maintenance/materials/${m.id}`, 'PATCH', {
        status, note, ...(actual !== null && actual.trim() !== '' ? { actual_cost: actual.replace(/[^0-9.]/g, '') } : {}),
      })
      onDone()
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Could not update')
    } finally {
      setBusy(false)
    }
  }
  const btn = 'rounded-full border px-2.5 py-1 text-[11.5px] font-semibold disabled:opacity-50'
  return (
    <div className="flex flex-wrap gap-1.5">
      {m.status === 'requested' && (
        <>
          <button disabled={busy} onClick={() => go('approved')} className={`${btn} border-[#3ccf8a]/50 bg-[#3ccf8a]/20 text-[#7be8b4] hover:bg-[#3ccf8a]/30`}>Approve</button>
          <button disabled={busy} onClick={() => go('rejected')} className={`${btn} border-red-400/40 text-red-200 hover:bg-red-400/10`}>Refuse</button>
        </>
      )}
      {m.status === 'approved' && (
        <>
          <button disabled={busy} onClick={() => go('ordered')} className={`${btn} border-[#5b95f5]/50 text-[#a9c6ff] hover:bg-[#5b95f5]/15`}>Ordered</button>
          <button disabled={busy} onClick={() => go('received')} className={`${btn} border-white/25 text-white/85 hover:bg-white/10`}>Received</button>
        </>
      )}
      {m.status === 'ordered' && (
        <button disabled={busy} onClick={() => go('received')} className={`${btn} border-white/25 text-white/85 hover:bg-white/10`}>Received</button>
      )}
      {(m.status === 'approved' || m.status === 'ordered') && (
        <button disabled={busy} onClick={() => go('cancelled')} className={`${btn} border-white/15 text-white/50 hover:text-white/80`}>Cancel</button>
      )}
      {(m.status === 'rejected' || m.status === 'cancelled') && (
        <button disabled={busy} onClick={() => go('requested')} className={`${btn} border-white/15 text-white/60 hover:text-white/90`}>Reopen</button>
      )}
    </div>
  )
}

/** Small form: one or more items, for a task or general. */
export function MaterialForm({ taskId, staff, tasks, onSaved, onCancel }: {
  taskId?: string | null
  staff: Staff[]
  tasks?: Task[]
  onSaved: () => void
  onCancel?: () => void
}) {
  const [rows, setRows] = useState([{ item: '', quantity: '1', unit: '' }])
  const [task, setTask] = useState(taskId ?? '')
  const [by, setBy] = useState('')
  const [cost, setCost] = useState('')
  const [supplier, setSupplier] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const input = 'rounded-lg border border-[#8fb4ff]/25 bg-[#0d1938]/60 px-2.5 py-1.5 text-sm text-[#eaf0fb] outline-none placeholder:text-white/30 [color-scheme:dark]'

  async function save() {
    setBusy(true)
    setErr(null)
    try {
      await api('/api/maintenance/materials', 'POST', {
        task_id: task || null,
        requested_by_staff: by || null,
        est_cost: rows.length === 1 ? cost : null,
        supplier,
        items: rows.filter((r) => r.item.trim()).map((r) => ({ item: r.item, quantity: Number(r.quantity) || 1, unit: r.unit, note })),
      })
      onSaved()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not save')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-xl border border-[#8fb4ff]/25 bg-[#0d1938]/40 p-3">
      {rows.map((r, i) => (
        <div key={i} className="mb-2 flex gap-2">
          <input className={`${input} w-16`} inputMode="decimal" value={r.quantity} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} aria-label="Quantity" />
          <input className={`${input} w-24`} value={r.unit} placeholder="unit" onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, unit: e.target.value } : x)))} aria-label="Unit" />
          <input className={`${input} min-w-0 flex-1`} value={r.item} placeholder="Item, e.g. Llave de paso 1/2&quot;" onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, item: e.target.value } : x)))} aria-label="Item" />
          {rows.length > 1 && <button onClick={() => setRows(rows.filter((_, j) => j !== i))} className="px-1 text-white/40 hover:text-white" aria-label="Remove item">×</button>}
        </div>
      ))}
      <button onClick={() => setRows([...rows, { item: '', quantity: '1', unit: '' }])} className="mb-3 text-xs font-semibold text-[#8fb4ff] hover:underline">+ another item</button>
      <div className="grid gap-2 sm:grid-cols-2">
        {!taskId && tasks && (
          <select className={input} value={task} onChange={(e) => setTask(e.target.value)} aria-label="Task">
            <option value="">No task (general)</option>
            {tasks.map((t) => <option key={t.id} value={t.id}>#{t.task_code} {t.title}</option>)}
          </select>
        )}
        <select className={input} value={by} onChange={(e) => setBy(e.target.value)} aria-label="Asked by">
          <option value="">Asked by me</option>
          {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        {rows.length === 1 && <input className={input} inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="Estimated cost (MXN, optional)" />}
        <input className={input} value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="Supplier / store (optional)" />
        <input className={`${input} sm:col-span-2`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What it's for (optional)" />
      </div>
      {err && <p className="mt-2 text-xs text-red-300">{err}</p>}
      <div className="mt-3 flex justify-end gap-2">
        {onCancel && <button onClick={onCancel} className="rounded-full px-3 py-1.5 text-sm text-white/60 hover:text-white">Cancel</button>}
        <button disabled={busy || !rows.some((r) => r.item.trim())} onClick={save} className="rounded-full bg-[#3ccf8a] px-4 py-1.5 text-sm font-semibold text-[#0b1a3a] disabled:opacity-50">
          {busy ? 'Saving…' : 'Request'}
        </button>
      </div>
    </div>
  )
}

/** "Material requests" section of the maintenance panel. */
export default function MaterialsPanel({ staff, tasks }: { staff: Staff[]; tasks: Task[] }) {
  const [list, setList] = useState<Material[]>([])
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['key']>('open')
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState(true)

  const load = useCallback(async () => {
    try {
      const j = await api<{ materials: Material[] }>('/api/maintenance/materials')
      setList(j.materials)
    } catch {
      /* the table may not exist yet on this database */
    }
  }, [])
  useEffect(() => {
    load()
    const t = visibleInterval(load, 60_000)
    if (window.location.hash === '#materials') document.getElementById('materials')?.scrollIntoView()
    return () => t()
  }, [load])

  const waiting = list.filter((m) => m.status === 'requested').length
  const shown = list.filter((m) =>
    filter === 'open' ? ['requested', 'approved', 'ordered'].includes(m.status)
      : filter === 'done' ? ['received', 'rejected', 'cancelled'].includes(m.status)
        : m.status === filter)
  const openCost = list.filter((m) => ['approved', 'ordered'].includes(m.status)).reduce((s, m) => s + (Number(m.est_cost) || 0), 0)
  const month = new Date().toISOString().slice(0, 7)
  const spentMonth = list.filter((m) => m.status === 'received' && m.created_at.slice(0, 7) === month).reduce((s, m) => s + (Number(m.actual_cost ?? m.est_cost) || 0), 0)

  return (
    <section id="materials" className="mb-6 rounded-2xl border border-[#8fb4ff]/25 bg-[#16285c]/60">
      <div className="flex flex-col gap-3 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
        <button onClick={() => setOpen(!open)} className="text-left">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-white">
            Material requests
            {waiting > 0 && <span className="rounded-full bg-[#f0b548] px-2 py-0.5 text-xs font-bold text-[#14264f]">{waiting} waiting</span>}
            <span className="text-sm text-white/40">{open ? '▾' : '▸'}</span>
          </h2>
          <p className="text-sm text-[#9fb3dc]">
            Staff can ask on WhatsApp (&ldquo;necesito 2 llaves de paso&rdquo;) or add them here.
            {openCost > 0 && ` Approved, not yet bought: ${peso(openCost)}.`}
            {spentMonth > 0 && ` Received this month: ${peso(spentMonth)}.`}
          </p>
        </button>
        {open && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap rounded-full border border-[#8fb4ff]/25 bg-white/[0.06] p-[3px]">
              {FILTERS.map((f) => (
                <button key={f.key} onClick={() => setFilter(f.key)} className={`rounded-full px-3 py-1 text-[12px] font-semibold ${filter === f.key ? 'bg-white/90 text-[#14264f]' : 'text-[#cfdcff] hover:text-white'}`}>
                  {f.label}
                </button>
              ))}
            </div>
            <button onClick={() => setAdding(!adding)} className="h-8 rounded-full border border-[#8fb4ff]/25 bg-white/[0.06] px-3.5 text-[12.5px] font-semibold text-[#eaf0fb] hover:bg-white/[0.12]">
              + Request material
            </button>
          </div>
        )}
      </div>
      {open && (
        <div className="px-5 pb-5">
          {adding && (
            <div className="mb-4">
              <MaterialForm staff={staff} tasks={tasks.filter((t) => ['scheduled', 'waiting', 'in_progress', 'on_hold'].includes(t.status))} onSaved={() => { setAdding(false); load() }} onCancel={() => setAdding(false)} />
            </div>
          )}
          {shown.length === 0 ? (
            <p className="text-sm text-white/45">Nothing here.</p>
          ) : (
            <div className="divide-y divide-[#8fb4ff]/15 rounded-xl border border-[#8fb4ff]/20">
              {shown.map((m) => (
                <div key={m.id} className="flex flex-col gap-2 px-4 py-3 md:flex-row md:items-center md:justify-between">
                  <div className="min-w-0">
                    <p className="text-sm text-white">
                      <span className="font-semibold">{qtyLabel(m)}</span> {m.item}
                      {(m.actual_cost ?? m.est_cost) != null && <span className="ml-2 text-white/55">{peso(m.actual_cost ?? m.est_cost)}{m.actual_cost == null ? ' est.' : ''}</span>}
                    </p>
                    <p className="text-xs text-[#9fb3dc]">
                      {[
                        m.requested_by_name && `${m.requested_by_name}${m.source === 'whatsapp' ? ' (WhatsApp)' : ''}`,
                        m.maintenance_tasks && `#${m.maintenance_tasks.task_code} ${m.maintenance_tasks.title}${m.maintenance_tasks.location ? ` · ${m.maintenance_tasks.location}` : ''}`,
                        m.supplier,
                        fmtLocalDateTime(m.created_at),
                      ].filter(Boolean).join(' · ')}
                    </p>
                    {m.note && <p className="text-xs text-white/60">{m.note}</p>}
                    {m.decision_note && <p className="text-xs text-white/60">{m.decided_by}: {m.decision_note}</p>}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${MAT_STYLE[m.status]}`}>{LABEL[m.status]}</span>
                    <MaterialActions m={m} onDone={load} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

export { LABEL as MATERIAL_LABEL }
