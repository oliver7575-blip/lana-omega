/**
 * How each booking channel handles Mexican taxes (tenants.booking_config.channel_tax.<source>):
 *  - amounts: 'gross' = the platform's amount already includes IVA (+ ISH when we pay it); 'net' = before tax.
 *  - ish_by:  'hotel' = we pay ISH to the state (it is on our bill); 'channel' = the platform collects and pays it.
 * Defaults: Airbnb adds IVA + ISH itself and pays ISH in Oaxaca → net / channel. Others → gross / hotel.
 */
export type ChannelTax = { amounts: 'net' | 'gross'; ish_by: 'channel' | 'hotel' }
export const TAX_CHANNELS = ['booking_com', 'airbnb', 'expedia', 'other'] as const

export function channelTax(cfg: Record<string, unknown> | null | undefined, source: string): ChannelTax {
  const set = ((cfg?.channel_tax ?? {}) as Record<string, Partial<ChannelTax>>)[source] ?? {}
  const def: ChannelTax = source === 'airbnb' ? { amounts: 'net', ish_by: 'channel' } : { amounts: 'gross', ish_by: 'hotel' }
  return {
    amounts: set.amounts === 'net' || set.amounts === 'gross' ? set.amounts : def.amounts,
    ish_by: set.ish_by === 'channel' || set.ish_by === 'hotel' ? set.ish_by : def.ish_by,
  }
}

/** The net (before tax) room price from the platform's amount, for that channel. */
export function netFromChannel(amount: number, t: ChannelTax, ivaPct: number, ishPct: number): number {
  if (t.amounts === 'net') return Math.round(amount * 100) / 100
  const factor = 1 + (ivaPct + (t.ish_by === 'hotel' ? ishPct : 0)) / 100
  return Math.round((amount / factor) * 100) / 100
}
