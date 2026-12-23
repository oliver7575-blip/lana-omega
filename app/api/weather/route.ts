import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'

// Each hotel's own spot (tenants.booking_config.weather_location {lat, lon, name}); Zipolite, Oaxaca by default.
// Open-Meteo first; when it refuses (its free tier has a daily limit that Vercel's shared servers can use up),
// the Norwegian Met Institute (api.met.no, free) answers instead. Results are cached for 30 minutes per place.
const ZIPOLITE = { lat: 15.666, lon: -96.517, name: 'Zipolite' }
const TZ = 'America/Mexico_City'
const openMeteoUrl = (lat: number, lon: number) =>
  `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
  '&current=temperature_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
  `&timezone=${encodeURIComponent(TZ)}&forecast_days=6`

export interface WeatherDay { date: string; code: number; max: number; min: number; rain: number }
export interface WeatherData { now: { temp: number; code: number }; days: WeatherDay[]; place?: string }

const cache = new Map<string, { at: number; data: WeatherData }>()

async function fromOpenMeteo(lat: number, lon: number): Promise<WeatherData> {
  const res = await fetch(openMeteoUrl(lat, lon), { signal: AbortSignal.timeout(10000) })
  if (!res.ok) throw new Error(`Open-Meteo said ${res.status}: ${(await res.text()).slice(0, 120)}`)
  const j = await res.json()
  const d = j.daily
  return {
    now: { temp: Number(j.current.temperature_2m), code: Number(j.current.weather_code) },
    days: (d.time as string[]).map((date, i) => ({
      date, code: Number(d.weather_code[i]), max: Number(d.temperature_2m_max[i]), min: Number(d.temperature_2m_min[i]), rain: Number(d.precipitation_probability_max[i] ?? 0),
    })),
  }
}

/** MET Norway symbol codes → the WMO weather codes the panel already understands. */
function wmo(symbol: string | undefined): number {
  const s = (symbol ?? '').replace(/_(day|night|polartwilight)$/, '')
  if (s.includes('thunder')) return 95
  if (s.includes('showers')) return 80
  if (s.includes('sleet') || s.includes('snow')) return 71
  if (s.includes('rain')) return s.startsWith('light') ? 51 : 61
  if (s === 'fog') return 45
  if (s === 'cloudy') return 3
  if (s === 'partlycloudy') return 2
  if (s === 'fair') return 1
  return 0
}

async function fromMetNo(lat: number, lon: number): Promise<WeatherData> {
  const res = await fetch(`https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`, {
    headers: { 'User-Agent': 'LanaOmega/1.0 (hotel panel; admin.escalon.mx)' }, signal: AbortSignal.timeout(10000),
  })
  if (!res.ok) throw new Error(`MET Norway said ${res.status}`)
  const j = await res.json()
  type Step = { time: string; data: { instant: { details: { air_temperature: number } }; next_1_hours?: { summary: { symbol_code: string }; details?: { probability_of_precipitation?: number; precipitation_amount?: number } }; next_6_hours?: { summary: { symbol_code: string }; details?: { probability_of_precipitation?: number; precipitation_amount?: number } } } }
  const steps = (j.properties?.timeseries ?? []) as Step[]
  if (!steps.length) throw new Error('MET Norway returned no forecast')
  const localDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso))
  const localHour = (iso: string) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(new Date(iso)))
  const byDay = new Map<string, Step[]>()
  for (const s of steps) byDay.set(localDay(s.time), [...(byDay.get(localDay(s.time)) ?? []), s])
  const days: WeatherDay[] = [...byDay.entries()].slice(0, 6).map(([date, list]) => {
    const temps = list.map((s) => s.data.instant.details.air_temperature)
    const mid = list.find((s) => localHour(s.time) >= 11 && localHour(s.time) <= 14) ?? list[Math.floor(list.length / 2)]
    const rainChances = list.map((s) => {
      const p = s.data.next_1_hours?.details ?? s.data.next_6_hours?.details
      return p?.probability_of_precipitation ?? ((p?.precipitation_amount ?? 0) > 0.5 ? 60 : 0)
    })
    return {
      date, max: Math.max(...temps), min: Math.min(...temps), rain: Math.round(Math.max(0, ...rainChances)),
      code: wmo(mid.data.next_6_hours?.summary.symbol_code ?? mid.data.next_1_hours?.summary.symbol_code),
    }
  })
  const first = steps[0]
  return { now: { temp: first.data.instant.details.air_temperature, code: wmo(first.data.next_1_hours?.summary.symbol_code ?? first.data.next_6_hours?.summary.symbol_code) }, days }
}

export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: tenantId } = await supabase.rpc('current_tenant_id')
  const { data: t } = await supabase.from('tenants').select('booking_config').eq('id', tenantId as string).maybeSingle()
  const loc = ((t?.booking_config ?? {}) as { weather_location?: { lat?: number; lon?: number; name?: string } }).weather_location
  const spot = loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lon)) ? { lat: Number(loc.lat), lon: Number(loc.lon), name: loc.name || '' } : ZIPOLITE
  const key = `${spot.lat},${spot.lon}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return NextResponse.json(hit.data)
  // Shared copy (all servers): one fetch per place per 30 minutes keeps us well inside the free weather limits.
  const svc = createServiceClient()
  const { data: shared } = await svc.from('weather_cache').select('data, fetched_at').eq('key', key).maybeSingle()
  if (shared && Date.now() - Date.parse(shared.fetched_at as string) < 30 * 60 * 1000) {
    const d = { ...(shared.data as WeatherData), place: spot.name }
    cache.set(key, { at: Date.parse(shared.fetched_at as string), data: d })
    return NextResponse.json(d)
  }
  let data: WeatherData | null = null
  const errors: string[] = []
  for (const source of [fromOpenMeteo, fromMetNo]) {
    try { data = await source(spot.lat, spot.lon); break } catch (e) { errors.push(e instanceof Error ? e.message : String(e)) }
  }
  if (!data) {
    console.error('weather failed', errors.join(' | '))
    if (hit) return NextResponse.json(hit.data) // an older forecast beats none
    if (shared) return NextResponse.json({ ...(shared.data as WeatherData), place: spot.name })
    return NextResponse.json({ error: 'Weather is unavailable right now' }, { status: 502 })
  }
  const out = { ...data, place: spot.name }
  cache.set(key, { at: Date.now(), data: out })
  await svc.from('weather_cache').upsert({ key, data: out, fetched_at: new Date().toISOString() }).then(() => {}, () => {})
  return NextResponse.json(out)
}
