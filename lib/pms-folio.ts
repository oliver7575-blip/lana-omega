/** Guest bill totals (Omega PMS). Refunds are money paid back — they reduce "Paid", they are never charges. */
export const CHARGE_KINDS = ['room', 'extra', 'pos', 'adjustment']

export interface FolioTotals { charges: number; paid: number; refunded: number; balance: number; iva: number; ish: number }

const r2 = (n: number) => Math.round(n * 100) / 100

export function folioTotals(lines: { kind: string; amount: number | string; iva_amount?: number | string | null; ish_amount?: number | string | null; voided?: boolean }[]): FolioTotals {
  const active = lines.filter((l) => !l.voided)
  const charge = active.filter((l) => CHARGE_KINDS.includes(l.kind))
  const charges = charge.reduce((s, l) => s + Number(l.amount), 0)
  const received = -active.filter((l) => l.kind === 'payment').reduce((s, l) => s + Number(l.amount), 0)
  const refunded = active.filter((l) => l.kind === 'refund').reduce((s, l) => s + Number(l.amount), 0)
  const paid = received - refunded
  return {
    charges: r2(charges), paid: r2(paid), refunded: r2(refunded), balance: r2(charges - paid),
    iva: r2(charge.reduce((s, l) => s + Number(l.iva_amount ?? 0), 0)),
    ish: r2(charge.reduce((s, l) => s + Number(l.ish_amount ?? 0), 0)),
  }
}
