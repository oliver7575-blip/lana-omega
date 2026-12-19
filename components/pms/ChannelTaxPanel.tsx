'use client'

import { useEffect, useState } from 'react'
import { api, btn, input } from './shared'

type T = { amounts: 'auto' | 'net' | 'gross'; ish_by: 'channel' | 'hotel' }
const NAMES: Record<string, string> = { booking_com: 'Booking.com', airbnb: 'Airbnb', expedia: 'Expedia', other: 'Other channels' }

/** How each channel's booking amounts are read (taxes included or not) and who pays ISH. */
export default function ChannelTaxPanel() {
  const [ch, setCh] = useState<Record<string, T> | null>(null)
  const [pct, setPct] = useState({ iva: 16, ish: 3 })
  const [saved, setSaved] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    api<{ channels: Record<string, T>; iva: number; ish: number }>('/api/pms/channel-tax')
      .then((j) => { setCh(j.channels); setPct({ iva: j.iva, ish: j.ish }) }).catch((e) => setErr(e.message))
  }, [])

  async function save() {
    setErr(null)
    try {
      setCh((await api<{ channels: Record<string, T> }>('/api/pms/channel-tax', { method: 'PATCH', body: JSON.stringify(ch) })).channels)
      setSaved(true); setTimeout(() => setSaved(false), 2000)
    } catch (e) { setErr(e instanceof Error ? e.message : 'Could not save') }
  }

  if (!ch) return null
  const example = (t: T) => {
    if (t.amounts === 'auto') return 'Uses the taxes the platform sends with each booking (included ones taken out, excluded ones were never in it); none sent → read as tax-included'
    const amount = 1000
    const net = t.amounts === 'net' ? amount : amount / (1 + (pct.iva + (t.ish_by === 'hotel' ? pct.ish : 0)) / 100)
    const iva = net * pct.iva / 100, ish = t.ish_by === 'hotel' ? net * pct.ish / 100 : 0
    const f = (n: number) => `$${n.toFixed(2)}`
    return `Platform sends $1,000 → net ${f(net)} + IVA ${f(iva)}${t.ish_by === 'hotel' ? ` + ISH ${f(ish)}` : ' (ISH paid by the platform)'} = ${f(net + iva + ish)} on the bill`
  }

  return (
    <section className="rounded-lg border border-line bg-surface/40 p-3">
      <p className="text-[13px] font-semibold text-white">Taxes per channel</p>
      <p className="mb-2 text-[12px] text-navy/55">
        Prices go to the channels before tax (as on the Rates calendar). Here you set how the amount of a booking coming back is read.
        Applies to bookings that arrive from now on.
      </p>
      <table className="w-full text-[12px] text-navy/85">
        <thead><tr className="text-left text-navy/50"><th className="py-1 pr-2 font-normal">Channel</th><th className="pr-2 font-normal">Booking amount</th><th className="pr-2 font-normal">ISH {pct.ish}% paid to the state by</th><th className="font-normal">Example</th></tr></thead>
        <tbody>
          {Object.keys(NAMES).map((k) => (
            <tr key={k} className="border-t border-line/60">
              <td className="py-1.5 pr-2 text-white">{NAMES[k]}</td>
              <td className="pr-2">
                <select className={input} value={ch[k].amounts} onChange={(e) => setCh({ ...ch, [k]: { ...ch[k], amounts: e.target.value as T['amounts'] } })}>
                  <option value="auto">Automatic (read the taxes sent with each booking)</option>
                  <option value="gross">Includes taxes</option>
                  <option value="net">Before tax (platform adds taxes)</option>
                </select>
              </td>
              <td className="pr-2">
                <select className={input} value={ch[k].ish_by} onChange={(e) => setCh({ ...ch, [k]: { ...ch[k], ish_by: e.target.value as T['ish_by'] } })}>
                  <option value="hotel">The hotel</option>
                  <option value="channel">The platform</option>
                </select>
              </td>
              <td className="text-[11px] text-navy/55">{example(ch[k])}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 flex items-center gap-3">
        <button className={btn} onClick={save}>Save</button>
        {saved && <span className="text-[12px] text-emerald-300">Saved</span>}
        {err && <span className="text-[12px] text-red-300">{err}</span>}
      </div>
      <p className="mt-2 text-[11px] text-navy/45">
        Airbnb adds IVA and Oaxaca&apos;s lodging tax to the guest&apos;s price itself and pays the ISH to the state. Booking.com and Expedia
        send their taxes with each booking (from their extranet VAT/tax settings), so &quot;Automatic&quot; reads them; every channel booking&apos;s
        history shows the amount, the taxes and any tax the platform withheld, so you can check it against the extranet.
      </p>
    </section>
  )
}
