/** Payroll maths shared by the Shifts page (screen, CSV, print). Amounts in MXN. */
export interface HrEmployee { id: string; name: string; department: string; phone: string | null; pay_type: 'hourly' | 'daily' | 'weekly'; rate: number | string; active: boolean }
export interface HrShift { id: string; employee_id: string; day: string; start_time: string; end_time: string; break_min: number; status: string; note: string | null }
export interface HrAdjustment { id: string; employee_id: string; day: string; kind: 'bonus' | 'tips' | 'advance' | 'deduction'; amount: number | string; note: string | null }

/** Shift length in hours; an end before the start runs past midnight. */
export function shiftHours(s: Pick<HrShift, 'start_time' | 'end_time' | 'break_min'>): number {
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
  let mins = m(s.end_time) - m(s.start_time)
  if (mins <= 0) mins += 24 * 60
  return Math.max(0, (mins - (s.break_min || 0)) / 60)
}

/** Paid: planned (assumed worked), worked and vacation. Not paid: absent and sick. */
export const PAID = new Set(['planned', 'worked', 'vacation'])

export interface PayRow {
  employee: HrEmployee; days: number; hours: number; base: number
  bonus: number; tips: number; advance: number; deduction: number; total: number; unpaidDays: number
}

export function payroll(emps: HrEmployee[], shifts: HrShift[], adj: HrAdjustment[], from: string, to: string): PayRow[] {
  const periodDays = Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000) + 1
  return emps.map((e) => {
    const mine = shifts.filter((s) => s.employee_id === e.id && s.day >= from && s.day <= to)
    const paid = mine.filter((s) => PAID.has(s.status))
    const days = new Set(paid.map((s) => s.day)).size
    const hours = Math.round(paid.reduce((a, s) => a + shiftHours(s), 0) * 100) / 100
    const unpaidDays = new Set(mine.filter((s) => !PAID.has(s.status)).map((s) => s.day)).size
    const rate = Number(e.rate) || 0
    const base = e.pay_type === 'hourly' ? hours * rate : e.pay_type === 'daily' ? days * rate : (rate * periodDays) / 7
    const sum = (k: HrAdjustment['kind']) => adj.filter((a) => a.employee_id === e.id && a.kind === k && a.day >= from && a.day <= to).reduce((x, a) => x + Number(a.amount), 0)
    const r2 = (n: number) => Math.round(n * 100) / 100
    const bonus = sum('bonus'), tips = sum('tips'), advance = sum('advance'), deduction = sum('deduction')
    return { employee: e, days, hours, base: r2(base), bonus, tips, advance, deduction, unpaidDays, total: r2(base + bonus + tips - advance - deduction) }
  })
}
