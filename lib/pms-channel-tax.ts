/**
 * How each booking channel handles Mexican taxes (tenants.booking_config.channel_tax.<source>):
 *  - amounts: 'auto' = read the taxes sent with each booking (included or not); 'gross' = the platform's amount already
 *    includes IVA (+ ISH when we pay it); 'net' = before tax.
 *  - ish_by:  'hotel' = we pay ISH to the state (it is on our bill); 'channel' = the platform collects and pays it.
 * Defaults: Airbnb adds IVA + ISH itself and pays ISH in Oaxaca → net / channel. Booking.com, Expedia → auto / hotel.
 */
export type ChannelTax = { amounts: 'auto' | 'net' | 'gross'; ish_by: 'channel' | 'hotel' }
export const TAX_CHANNELS = ['booking_com', 'airbnb', 'expedia', 'other'] as const

export function channelTax(cfg: Record<string, unknown> | null | undefined, source: string): ChannelTax {
  const set = ((cfg?.channel_tax ?? {}) as Record<string, Partial<ChannelTax>>)[source] ?? {}
  const def: ChannelTax = source === 'airbnb' ? { amounts: 'net', ish_by: 'channel' }
    : source === 'booking_com' || source === 'expedia' ? { amounts: 'auto', ish_by: 'hotel' } : { amounts: 'gross', ish_by: 'hotel' }
  return {
    amounts: set.amounts === 'net' || set.amounts === 'gross' || set.amounts === 'auto' ? set.amounts : def.amounts,
    ish_by: set.ish_by === 'channel' || set.ish_by === 'hotel' ? set.ish_by : def.ish_by,
  }
}

export interface OtaTax { is_inclusive?: boolean; total_price?: string | number; name?: string; type?: string }

/**
 * The net (before tax) room price from the platform's amount, for that channel.
 * 'auto': taxes sent with the booking marked as included are taken out; excluded ones were never in the amount.
 * Fees (type 'fee') stay part of the room price. With no taxes on the booking, 'auto' reads the amount as tax-included.
 */
export function netFromChannel(amount: number, t: ChannelTax, ivaPct: number, ishPct: number, otaTaxes?: OtaTax[] | null): number {
  if (t.amounts === 'auto' && Array.isArray(otaTaxes) && otaTaxes.length) {
    const included = otaTaxes.filter((x) => x.is_inclusive && x.type !== 'fee').reduce((s, x) => s + Number(x.total_price ?? 0), 0)
    return Math.round((amount - included) * 100) / 100
  }
  if (t.amounts === 'net') return Math.round(amount * 100) / 100
  const factor = 1 + (ivaPct + (t.ish_by === 'hotel' ? ishPct : 0)) / 100
  return Math.round((amount / factor) * 100) / 100
}
