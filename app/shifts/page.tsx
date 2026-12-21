'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { addDays, api, btn, btnGhost, fmtDate, hotelToday, input, money, weekday } from '@/components/pms/shared'
import { PAID, payroll, shiftHours, type HrAdjustment, type HrEmployee, type HrShift } from '@/lib/hr-pay'

const DEPT: Record<string, string> = { reception: 'Reception', bar: 'Bar', kitchen: 'Kitchen', cleaning: 'Cleaning', maintenance: 'Maintenance', other: 'Other' }
const PAYTYPE: Record<string, string> = { hourly: 'per hour', daily: 'per day', weekly: 'per week', monthly: 'per month' }
const STATUS: Record<string, { label: string; cls: string }> = {
  planned: { label: 'Planned', cls: 'bg-sky-500/20 text-sky-100 border-sky-400/40' },
  worked: { label: 'Worked', cls: 'bg-emerald-500/25 text-emerald-100 border-emerald-400/50' },
  absent: { label: 'Absent', cls: 'bg-red-500/25 text-red-100 border-red-400/50 line-through' },
  sick: { label: 'Sick', cls: 'bg-amber-500/25 text-amber-100 border-amber-400/50' },
  vacation: { label: 'Vacation', cls: 'bg-violet-500/25 text-violet-100 border-violet-400/50' },
}
const ADJ: Record<string, string> = { bonus: 'Bonus', tips: 'Tips', advance: 'Advance (paid already)', deduction: 'Deduction' }
const hhmm = (t: string) => t.slice(0, 5)

/** Monday of the week that holds `d`. */
function monday(d: string) {
  const wd = new Date(d + 'T12:00:00Z').getUTCDay()
  return addDays(d, wd === 0 ? -6 : 1 - wd)
}

type Draft = { id?: string; employee_id: string; day: string; start_time: string; end_time: string; break_min: string; status: string; note: string; repeat: string[] }

export default function ShiftsPage() {
  const today = useMemo(() => hotelToday(), [])
  const [tab, setTab] = useState<'schedule' | 'payroll' | 'staff'>('schedule')
  const [error, setError] = useState<string | null>(null)

  return (
    <div className="w-full">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="esc-h1 text-[22px] font-semibold text-white">Shifts &amp; payroll</h1>
        <div className="esc-seg ml-auto flex gap-1 rounded-lg border border-line p-0.5">
          {(['schedule', 'payroll', 'staff'] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} data-on={tab === t}
              className={`rounded-md px-3 py-1 text-[13px] capitalize ${tab === t ? 'bg-clay text-white' : 'text-navy/70 hover:bg-white/5'}`}>{t === 'staff' ? 'Employees' : t}</button>
          ))}
        </div>
      </div>
      {error && <p className="mb-2 rounded bg-red-500/15 px-2 py-1.5 text-[13px] text-red-200">{error}</p>}
      {tab === 'schedule' && <Schedule today={today} onError={setError} />}
      {tab === 'payroll' && <Payroll today={today} onError={setError} />}
      {tab === 'staff' && <Employees onError={setError} />}
    </div>
  )
}

function useHr(from: string, to: string, onError: (e: string | null) => void) {
  const [data, setData] = useState<{ employees: HrEmployee[]; shifts: HrShift[]; adjustments: HrAdjustment[] } | null>(null)
  const load = useCallback(() => {
    api<{ employees: HrEmployee[]; shifts: HrShift[]; adjustments: HrAdjustment[] }>(`/api/hr?from=${from}&to=${to}`)
      .then((d) => { setData(d); onError(null) }).catch((e) => onError(e.message))
  }, [from, to, onError])
  useEffect(load, [load])
  return { data, load }
}

async function post(body: unknown) {
  return api<{ ok?: boolean; copied?: number; needsConfirm?: boolean; shifts?: number; lines?: number }>('/api/hr', { method: 'POST', body: JSON.stringify(body) })
}

// ---------------------------------------------------------------- Schedule
function Schedule({ today, onError }: { today: string; onError: (e: string | null) => void }) {
  const [week, setWeek] = useState(monday(today))
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i))
  const { data, load } = useHr(week, days[6], onError)
  const [draft, setDraft] = useState<Draft | null>(null)
  const emps = (data?.employees ?? []).filter((e) => e.active)

  async function save() {
    if (!draft) return
    try {
      await post({ action: 'save_shift', ...draft, days: draft.id ? [draft.day] : [...new Set([draft.day, ...draft.repeat])] })
      setDraft(null); load()
    } catch (e) { onError((e as Error).message) }
  }
  async function remove(id: string) {
    try { await post({ action: 'delete_shift', id }); setDraft(null); load() } catch (e) { onError((e as Error).message) }
  }
  async function copyLastWeek() {
    if (!window.confirm(`Copy every shift of the week of ${fmtDate(addDays(week, -7))} into this week? Shifts already here stay as they are.`)) return
    try { const r = await post({ action: 'copy_week', from: addDays(week, -7), to: week }); window.alert(`${r.copied} shifts copied.`); load() } catch (e) { onError((e as Error).message) }
  }
  async function quickStatus(s: HrShift, status: string) {
    try { await post({ action: 'save_shift', ...s, days: [s.day], status }); load() } catch (e) { onError((e as Error).message) }
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-[13px]">
        <button className={btnGhost} onClick={() => setWeek(addDays(week, -7))}>←</button>
        <button className={btnGhost} onClick={() => setWeek(monday(today))}>This week</button>
        <button className={btnGhost} onClick={() => setWeek(addDays(week, 7))}>→</button>
        <span className="font-semibold text-white">{fmtDate(week)} – {fmtDate(days[6], { day: 'numeric', month: 'short', year: 'numeric' })}</span>
        <button className={`${btnGhost} ml-auto`} onClick={copyLastWeek}>Copy last week</button>
      </div>
      {data && !emps.length && <p className="text-[13px] text-navy/60">Add your employees under <b>Employees</b> first.</p>}
      {emps.length > 0 && (
        <div className="esc-cal overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[860px] border-collapse text-[12px]">
            <thead>
              <tr className="bg-surface/60 text-navy/60">
                <th className="w-[170px] px-2 py-1.5 text-left font-medium">Employee</th>
                {days.map((d) => (
                  <th key={d} className={`border-l border-line/60 px-1 py-1 font-medium ${d === today ? 'esc-today bg-clay/20 text-white' : ''}`}>{weekday(d)} <b>{fmtDate(d)}</b></th>
                ))}
                <th className="border-l border-line/60 px-2 text-right font-medium">Hours</th>
              </tr>
            </thead>
            <tbody>
              {emps.map((e) => {
                const mine = (data?.shifts ?? []).filter((s) => s.employee_id === e.id)
                const hours = mine.filter((s) => PAID.has(s.status)).reduce((a, s) => a + shiftHours(s), 0)
                return (
                  <tr key={e.id} className="border-t border-line/60 align-top">
                    <td className="px-2 py-1.5"><div className="font-semibold text-white">{e.name}</div><div className="text-[11px] text-navy/50">{DEPT[e.department]}</div></td>
                    {days.map((d) => {
                      const list = mine.filter((s) => s.day === d)
                      return (
                        <td key={d} className={`group border-l border-line/60 p-1 ${d === today ? 'bg-clay/5' : ''}`}>
                          <div className="flex flex-col gap-1">
                            {list.map((s) => (
                              <button key={s.id} onClick={() => setDraft({ ...s, start_time: hhmm(s.start_time), end_time: hhmm(s.end_time), break_min: String(s.break_min), note: s.note ?? '', repeat: [] })}
                                title={`${STATUS[s.status]?.label}${s.note ? ` · ${s.note}` : ''} · ${shiftHours(s)} h`}
                                className={`rounded border px-1 py-0.5 text-left text-[11px] leading-tight ${STATUS[s.status]?.cls ?? ''}`}>
                                {hhmm(s.start_time)}–{hhmm(s.end_time)}
                                {s.status !== 'planned' && <span className="block text-[10px] opacity-80">{STATUS[s.status]?.label}</span>}
                              </button>
                            ))}
                            {list.filter((s) => s.status === 'planned' && s.day <= today).map((s) => (
                              <span key={`q${s.id}`} className="flex gap-1 text-[10px]">
                                <button className="rounded bg-emerald-500/20 px-1 text-emerald-100" onClick={() => quickStatus(s, 'worked')} title="Mark worked">✓</button>
                                <button className="rounded bg-red-500/20 px-1 text-red-100" onClick={() => quickStatus(s, 'absent')} title="Mark absent">✗</button>
                              </span>
                            ))}
                            <button onClick={() => setDraft({ employee_id: e.id, day: d, start_time: '08:00', end_time: '16:00', break_min: '30', status: 'planned', note: '', repeat: [] })}
                              className="rounded border border-dashed border-line/70 py-0.5 text-[11px] text-navy/40 opacity-60 hover:opacity-100 group-hover:opacity-100">+</button>
                          </div>
                        </td>
                      )
                    })}
                    <td className="border-l border-line/60 px-2 py-1.5 text-right font-semibold tabular-nums text-white">{Math.round(hours * 10) / 10}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-[11px] text-navy/50">Click + to add a shift, click a shift to change it. Past planned shifts get ✓ worked / ✗ absent buttons. Planned, worked and vacation shifts are paid; absent and sick are not.</p>

      {draft && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setDraft(null)}>
          <div className="w-full max-w-sm rounded-xl border border-line bg-surface p-4 text-[13px]" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-[16px] font-semibold text-white">{emps.find((e) => e.id === draft.employee_id)?.name} · {weekday(draft.day)} {fmtDate(draft.day)}</h2>
            <div className="mt-3 grid grid-cols-3 gap-2">
              <label className="flex flex-col gap-1">Start<input type="time" className={input} value={draft.start_time} onChange={(e) => setDraft({ ...draft, start_time: e.target.value })} /></label>
              <label className="flex flex-col gap-1">End<input type="time" className={input} value={draft.end_time} onChange={(e) => setDraft({ ...draft, end_time: e.target.value })} /></label>
              <label className="flex flex-col gap-1">Break (min)<input inputMode="numeric" className={input} value={draft.break_min} onChange={(e) => setDraft({ ...draft, break_min: e.target.value })} /></label>
            </div>
            <p className="mt-1 text-[11px] text-navy/55">{shiftHours({ start_time: draft.start_time, end_time: draft.end_time, break_min: Number(draft.break_min) || 0 })} hours{draft.end_time <= draft.start_time ? ' · ends the next morning' : ''}</p>
            <label className="mt-2 flex flex-col gap-1">Status
              <select className={input} value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })}>
                {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
            </label>
            <label className="mt-2 flex flex-col gap-1">Note<input className={input} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} placeholder="optional" /></label>
            {!draft.id && (
              <div className="mt-3">
                <p className="mb-1 text-navy/70">Same shift on other days this week</p>
                <div className="flex flex-wrap gap-1">
                  {days.filter((d) => d !== draft.day).map((d) => {
                    const on = draft.repeat.includes(d)
                    return (
                      <button key={d} type="button" onClick={() => setDraft({ ...draft, repeat: on ? draft.repeat.filter((x) => x !== d) : [...draft.repeat, d] })}
                        className={`rounded-md border px-2 py-0.5 text-[12px] ${on ? 'border-clay bg-clay text-white' : 'border-line text-navy/70'}`}>{weekday(d)}</button>
                    )
                  })}
                </div>
              </div>
            )}
            <div className="mt-4 flex items-center gap-2">
              {draft.id && <button className="text-[12px] text-red-300 underline" onClick={() => remove(draft.id!)}>Delete shift</button>}
              <button className={`${btnGhost} ml-auto`} onClick={() => setDraft(null)}>Cancel</button>
              <button className={btn} onClick={save}>Save</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- Payroll
function Payroll({ today, onError }: { today: string; onError: (e: string | null) => void }) {
  const presets = useMemo(() => {
    const [y, m, d] = today.split('-').map(Number)
    const iso = (yy: number, mm: number, dd: number) => new Date(Date.UTC(yy, mm - 1, dd)).toISOString().slice(0, 10)
    const last = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 0)).getUTCDate()
    const pm = m === 1 ? [y - 1, 12] : [y, m - 1]
    const wk = monday(today)
    return [
      { label: 'This week', from: wk, to: addDays(wk, 6) },
      { label: 'Last week', from: addDays(wk, -7), to: addDays(wk, -1) },
      d <= 15 ? { label: 'This quincena (1–15)', from: iso(y, m, 1), to: iso(y, m, 15) } : { label: `This quincena (16–${last(y, m)})`, from: iso(y, m, 16), to: iso(y, m, last(y, m)) },
      d <= 15 ? { label: 'Last quincena', from: iso(pm[0], pm[1], 16), to: iso(pm[0], pm[1], last(pm[0], pm[1])) } : { label: 'Last quincena', from: iso(y, m, 1), to: iso(y, m, 15) },
      { label: 'This month', from: iso(y, m, 1), to: iso(y, m, last(y, m)) },
      { label: 'Last month', from: iso(pm[0], pm[1], 1), to: iso(pm[0], pm[1], last(pm[0], pm[1])) },
    ]
  }, [today])
  const [from, setFrom] = useState(presets[2].from)
  const [to, setTo] = useState(presets[2].to)
  const { data, load } = useHr(from, to, onError)
  const [adj, setAdj] = useState({ employee_id: '', day: today, kind: 'bonus', amount: '', note: '' })
  const rows = data ? payroll(data.employees.filter((e) => e.active || data.shifts.some((s) => s.employee_id === e.id)), data.shifts, data.adjustments, from, to) : []
  const total = rows.reduce((a, r) => a + r.total, 0)

  async function addAdj(e: React.FormEvent) {
    e.preventDefault()
    try { await post({ action: 'add_adjustment', ...adj }); setAdj({ ...adj, amount: '', note: '' }); load() } catch (er) { onError((er as Error).message) }
  }
  async function delAdj(id: string) {
    if (!window.confirm('Remove this line?')) return
    try { await post({ action: 'delete_adjustment', id }); load() } catch (er) { onError((er as Error).message) }
  }
  function csv() {
    const head = ['Employee', 'Department', 'Pay', 'Days', 'Hours', 'Base', 'Bonus', 'Tips', 'Advances', 'Deductions', 'Total']
    const lines = rows.map((r) => [r.employee.name, DEPT[r.employee.department], `${r.employee.rate} ${PAYTYPE[r.employee.pay_type]}`, r.days, r.hours, r.base, r.bonus, r.tips, r.advance, r.deduction, r.total])
    const text = [head, ...lines].map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
    a.download = `payroll ${from} to ${to}.csv`
    a.click()
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-[13px] print:hidden">
        {presets.map((p) => (
          <button key={p.label} onClick={() => { setFrom(p.from); setTo(p.to) }} className={`rounded-md border px-2 py-1 ${from === p.from && to === p.to ? 'border-clay bg-clay text-white' : 'border-line text-navy/70'}`}>{p.label}</button>
        ))}
        <input type="date" className={input} value={from} onChange={(e) => setFrom(e.target.value)} />–<input type="date" className={input} value={to} onChange={(e) => setTo(e.target.value)} />
        <button className={`${btnGhost} ml-auto`} onClick={csv}>CSV</button>
        <button className={btnGhost} onClick={() => window.print()}>Print</button>
      </div>
      <h2 className="mb-2 text-[15px] font-semibold text-white">Payroll {fmtDate(from, { day: 'numeric', month: 'short', year: 'numeric' })} – {fmtDate(to, { day: 'numeric', month: 'short', year: 'numeric' })}</h2>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full min-w-[820px] text-[12.5px]">
          <thead className="bg-surface/60 text-navy/60">
            <tr>{['Employee', 'Pay', 'Days', 'Hours', 'Base', '+ Bonus', '+ Tips', '− Advances', '− Deductions', 'To pay'].map((h, i) => <th key={h} className={`px-2 py-1.5 font-medium ${i < 2 ? 'text-left' : 'text-right'}`}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.employee.id} className="border-t border-line/60">
                <td className="px-2 py-1.5"><b className="text-white">{r.employee.name}</b><div className="text-[11px] text-navy/50">{DEPT[r.employee.department]}{r.unpaidDays ? ` · ${r.unpaidDays} unpaid day${r.unpaidDays === 1 ? '' : 's'}` : ''}</div></td>
                <td className="px-2 text-navy/70">{money(r.employee.rate)} {PAYTYPE[r.employee.pay_type]}</td>
                <td className="px-2 text-right tabular-nums">{r.days}</td>
                <td className="px-2 text-right tabular-nums">{r.hours}</td>
                <td className="px-2 text-right tabular-nums">{money(r.base)}</td>
                <td className="px-2 text-right tabular-nums">{r.bonus ? money(r.bonus) : ''}</td>
                <td className="px-2 text-right tabular-nums">{r.tips ? money(r.tips) : ''}</td>
                <td className="px-2 text-right tabular-nums">{r.advance ? money(r.advance) : ''}</td>
                <td className="px-2 text-right tabular-nums">{r.deduction ? money(r.deduction) : ''}</td>
                <td className="px-2 text-right font-bold tabular-nums text-white">{money(r.total)}</td>
              </tr>
            ))}
            <tr className="border-t-2 border-line"><td colSpan={9} className="px-2 py-1.5 text-right font-semibold">Total</td><td className="px-2 text-right font-bold tabular-nums text-white">{money(total)}</td></tr>
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-[11px] text-navy/50">Hourly = paid hours × rate · Daily = days with a paid shift × rate · Weekly = rate × days in the period ÷ 7 · Monthly = the salary for a whole month, half for a quincena, otherwise days ÷ 30. Gross amounts; IMSS / ISR withholding is not calculated.</p>

      <h3 className="mb-2 mt-6 text-[14px] font-semibold text-white print:hidden">Bonuses, tips, advances and deductions</h3>
      <form onSubmit={addAdj} className="flex flex-wrap items-end gap-2 text-[13px] print:hidden">
        <select className={input} value={adj.employee_id} onChange={(e) => setAdj({ ...adj, employee_id: e.target.value })}>
          <option value="">Employee…</option>
          {(data?.employees ?? []).filter((e) => e.active).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
        <select className={input} value={adj.kind} onChange={(e) => setAdj({ ...adj, kind: e.target.value })}>
          {Object.entries(ADJ).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <input type="date" className={input} value={adj.day} onChange={(e) => setAdj({ ...adj, day: e.target.value })} />
        <input inputMode="decimal" className={`${input} w-24`} placeholder="Amount" value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: e.target.value })} />
        <input className={`${input} min-w-[160px] flex-1`} placeholder="Note" value={adj.note} onChange={(e) => setAdj({ ...adj, note: e.target.value })} />
        <button className={btn}>Add</button>
      </form>
      <ul className="mt-2 space-y-1 text-[12.5px]">
        {(data?.adjustments ?? []).map((a) => (
          <li key={a.id} className="flex items-center gap-2 border-b border-line/40 py-1">
            <span className="w-16 text-navy/60">{fmtDate(a.day)}</span>
            <b className="w-32 text-white">{data?.employees.find((e) => e.id === a.employee_id)?.name}</b>
            <span className="w-40">{ADJ[a.kind]}</span>
            <span className="w-24 text-right tabular-nums">{a.kind === 'advance' || a.kind === 'deduction' ? '−' : '+'}{money(a.amount)}</span>
            <span className="flex-1 text-navy/60">{a.note}</span>
            <button className="text-[11px] text-red-300 underline print:hidden" onClick={() => delAdj(a.id)}>Remove</button>
          </li>
        ))}
      </ul>
    </div>
  )
}

// ---------------------------------------------------------------- Employees
function Employees({ onError }: { onError: (e: string | null) => void }) {
  const { data, load } = useHr('2000-01-01', '2000-01-01', onError)
  const blank = { id: '', name: '', department: 'reception', phone: '', pay_type: 'daily', rate: '', active: true }
  const [f, setF] = useState(blank)
  async function save(e: React.FormEvent) {
    e.preventDefault()
    try { await post({ action: 'save_employee', ...f, id: f.id || undefined }); setF(blank); load() } catch (er) { onError((er as Error).message) }
  }
  async function remove(emp: HrEmployee) {
    if (!window.confirm(`Delete ${emp.name}?`)) return
    try {
      const r = await post({ action: 'delete_employee', id: emp.id })
      if (r.needsConfirm) {
        const ok = window.confirm(`${emp.name} has ${r.shifts} shift${r.shifts === 1 ? '' : 's'} and ${r.lines} pay line${r.lines === 1 ? '' : 's'} (bonus, tips, advances…). Deleting removes them too, so past payroll changes.\n\nTo keep the history, press Cancel and set the employee to inactive instead (Edit → untick Active).\n\nDelete everything?`)
        if (!ok) return
        await post({ action: 'delete_employee', id: emp.id, force: true })
      }
      if (f.id === emp.id) setF(blank)
      load()
    } catch (er) { onError((er as Error).message) }
  }
  return (
    <div>
      <form onSubmit={save} className="mb-4 flex flex-wrap items-end gap-2 rounded-lg border border-line p-3 text-[13px]">
        <label className="flex flex-col gap-1">Name<input className={input} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="flex flex-col gap-1">Department
          <select className={input} value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })}>{Object.entries(DEPT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1">Phone<input className={input} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="+52 …" /></label>
        <label className="flex flex-col gap-1">Paid
          <select className={input} value={f.pay_type} onChange={(e) => setF({ ...f, pay_type: e.target.value })}>{Object.entries(PAYTYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1">Rate (MXN)<input inputMode="decimal" className={`${input} w-28`} value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} /></label>
        {f.id && <label className="flex items-center gap-1.5 pb-1"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Active</label>}
        <button className={btn}>{f.id ? 'Save' : 'Add employee'}</button>
        {f.id && <button type="button" className={btnGhost} onClick={() => setF(blank)}>Cancel</button>}
      </form>
      <table className="w-full text-[13px]">
        <thead className="text-navy/55"><tr><th className="py-1 text-left font-medium">Name</th><th className="text-left font-medium">Department</th><th className="text-left font-medium">Phone</th><th className="text-right font-medium">Pay</th><th /></tr></thead>
        <tbody>
          {(data?.employees ?? []).map((e) => (
            <tr key={e.id} className={`border-t border-line/60 ${e.active ? '' : 'opacity-50'}`}>
              <td className="py-1.5 font-semibold text-white">{e.name}{!e.active && ' (inactive)'}</td>
              <td>{DEPT[e.department]}</td>
              <td>{e.phone}</td>
              <td className="text-right tabular-nums">{money(e.rate)} {PAYTYPE[e.pay_type]}</td>
              <td className="whitespace-nowrap text-right"><button className="mr-3 text-[12px] text-red-300 underline" onClick={() => remove(e)}>Delete</button><button className="text-[12px] underline" onClick={() => setF({ id: e.id, name: e.name, department: e.department, phone: e.phone ?? '', pay_type: e.pay_type, rate: String(e.rate), active: e.active })}>Edit</button></td>
            </tr>
          ))}
          {data && !data.employees.length && <tr><td colSpan={5} className="py-3 text-navy/55">No employees yet.</td></tr>}
        </tbody>
      </table>
      <p className="mt-2 text-[11px] text-navy/50">Employees here are for shifts and pay only — they don&apos;t get a login. Logins for cleaning and maintenance staff are under Maintenance/Cleaning; panel users under Staff.</p>
    </div>
  )
}
