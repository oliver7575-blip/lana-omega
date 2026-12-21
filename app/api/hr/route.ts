import { NextResponse } from 'next/server'
import { dbError, forbidReadOnly, pmsCaller } from '@/lib/pms-staff'

const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
const isTime = (v: unknown): v is string => typeof v === 'string' && /^\d{2}:\d{2}/.test(v)
const DEPTS = ['reception', 'bar', 'kitchen', 'cleaning', 'maintenance', 'other']
const STATUSES = ['planned', 'worked', 'absent', 'sick', 'vacation']
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10)

/** GET ?from&to — employees, shifts and pay adjustments in the range. */
export async function GET(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const u = new URL(req.url)
  const from = u.searchParams.get('from') ?? ''
  const to = u.searchParams.get('to') ?? ''
  if (!isDay(from) || !isDay(to)) return NextResponse.json({ error: 'from and to are required' }, { status: 400 })
  const [emps, shifts, adj] = await Promise.all([
    c.db.from('hr_employees').select('id, name, department, phone, pay_type, rate, active, sort').eq('tenant_id', c.tenantId).order('active', { ascending: false }).order('department').order('name'),
    c.db.from('hr_shifts').select('id, employee_id, day, start_time, end_time, break_min, status, note').eq('tenant_id', c.tenantId).gte('day', from).lte('day', to).order('day').order('start_time'),
    c.db.from('hr_pay_adjustments').select('id, employee_id, day, kind, amount, note').eq('tenant_id', c.tenantId).gte('day', from).lte('day', to).order('day'),
  ])
  const err = emps.error || shifts.error || adj.error
  if (err) return dbError(err, 500)
  return NextResponse.json({ employees: emps.data, shifts: shifts.data, adjustments: adj.data })
}

export async function POST(req: Request) {
  const c = await pmsCaller()
  if (c instanceof NextResponse) return c
  const ro = forbidReadOnly(c)
  if (ro) return ro
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const t = c.tenantId

  switch (b.action) {
    case 'save_employee': {
      const name = String(b.name ?? '').trim().slice(0, 80)
      if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
      const row = {
        name, department: DEPTS.includes(String(b.department)) ? String(b.department) : 'other',
        phone: String(b.phone ?? '').trim().slice(0, 30) || null,
        pay_type: ['hourly', 'daily', 'weekly', 'monthly'].includes(String(b.pay_type)) ? String(b.pay_type) : 'daily',
        rate: Math.max(0, Math.round(Number(b.rate) * 100) / 100 || 0),
        active: b.active !== false,
      }
      const q = b.id ? c.db.from('hr_employees').update(row).eq('id', String(b.id)).eq('tenant_id', t) : c.db.from('hr_employees').insert({ ...row, tenant_id: t })
      const { error } = await q
      if (error) return dbError(error)
      break
    }
    case 'delete_employee': {
      // With past shifts or pay lines, ask first (they are deleted too); "inactive" keeps the history instead.
      const id = String(b.id ?? '')
      const [{ count: shifts }, { count: lines }] = await Promise.all([
        c.db.from('hr_shifts').select('id', { count: 'exact', head: true }).eq('tenant_id', t).eq('employee_id', id),
        c.db.from('hr_pay_adjustments').select('id', { count: 'exact', head: true }).eq('tenant_id', t).eq('employee_id', id),
      ])
      if ((shifts || lines) && b.force !== true) return NextResponse.json({ needsConfirm: true, shifts: shifts ?? 0, lines: lines ?? 0 })
      const { error } = await c.db.from('hr_employees').delete().eq('id', id).eq('tenant_id', t)
      if (error) return dbError(error)
      break
    }
    case 'save_shift': {
      // One shift, or the same hours on several days (days[]).
      const days = (Array.isArray(b.days) ? b.days : [b.day]).filter(isDay).slice(0, 31)
      if (!b.employee_id || !days.length || !isTime(b.start_time) || !isTime(b.end_time)) return NextResponse.json({ error: 'Employee, day, start and end are required' }, { status: 400 })
      const row = {
        employee_id: String(b.employee_id), start_time: b.start_time, end_time: b.end_time,
        break_min: Math.max(0, Math.min(480, Number(b.break_min) || 0)),
        status: STATUSES.includes(String(b.status)) ? String(b.status) : 'planned',
        note: String(b.note ?? '').trim().slice(0, 200) || null,
      }
      if (b.id) {
        const { error } = await c.db.from('hr_shifts').update({ ...row, day: days[0] }).eq('id', String(b.id)).eq('tenant_id', t)
        if (error) return dbError(error)
      } else {
        const { error } = await c.db.from('hr_shifts').upsert(days.map((day) => ({ ...row, day, tenant_id: t })), { onConflict: 'employee_id,day,start_time' })
        if (error) return dbError(error)
      }
      break
    }
    case 'delete_shift': {
      const { error } = await c.db.from('hr_shifts').delete().eq('id', String(b.id)).eq('tenant_id', t)
      if (error) return dbError(error)
      break
    }
    case 'copy_week': {
      // Copies every shift of the week starting `from` (7 days) to the week starting `to`, as planned.
      if (!isDay(b.from) || !isDay(b.to)) return NextResponse.json({ error: 'Bad week' }, { status: 400 })
      const shift = Math.round((Date.parse(b.to + 'T00:00:00Z') - Date.parse(b.from + 'T00:00:00Z')) / 86400000)
      const { data, error } = await c.db.from('hr_shifts').select('employee_id, day, start_time, end_time, break_min, note')
        .eq('tenant_id', t).gte('day', b.from).lte('day', addDays(b.from, 6))
      if (error) return dbError(error)
      if (!data?.length) return NextResponse.json({ error: 'That week has no shifts to copy' }, { status: 400 })
      const { error: e2 } = await c.db.from('hr_shifts').upsert(
        data.map((s) => ({ ...s, day: addDays(s.day as string, shift), status: 'planned', tenant_id: t })),
        { onConflict: 'employee_id,day,start_time', ignoreDuplicates: true })
      if (e2) return dbError(e2)
      return NextResponse.json({ ok: true, copied: data.length })
    }
    case 'add_adjustment': {
      const amount = Math.round(Number(b.amount) * 100) / 100
      if (!b.employee_id || !isDay(b.day) || !['bonus', 'tips', 'advance', 'deduction'].includes(String(b.kind)) || !(amount > 0)) {
        return NextResponse.json({ error: 'Employee, date, type and amount are required' }, { status: 400 })
      }
      const { error } = await c.db.from('hr_pay_adjustments').insert({
        tenant_id: t, employee_id: String(b.employee_id), day: b.day, kind: String(b.kind), amount,
        note: String(b.note ?? '').trim().slice(0, 200) || null, created_by: c.who,
      })
      if (error) return dbError(error)
      break
    }
    case 'delete_adjustment': {
      const { error } = await c.db.from('hr_pay_adjustments').delete().eq('id', String(b.id)).eq('tenant_id', t)
      if (error) return dbError(error)
      break
    }
    default:
      return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  }
  return NextResponse.json({ ok: true })
}
