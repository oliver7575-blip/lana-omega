import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

// Each hotel's own spot (tenants.booking_config.weather_location {lat, lon, name}); Zipolite, Oaxaca by default.
// Open-Meteo is free and keyless; results are cached for 30 minutes per place.
const ZIPOLITE = { lat: 15.666, lon: -96.517, name: 'Zipolite' }
const urlFor = (lat: number, lon: number) =>
  `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
  '&current=temperature_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
  '&timezone=America%2FMexico_City&forecast_days=6'

export interface WeatherDay { date: string; code: number; max: number; min: number; rain: number }
export interface WeatherData { now: { temp: number; code: number }; days: WeatherDay[]; place?: string }

const cache = new Map<string, { at: number; data: WeatherData }>()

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
  try {
    const res = await fetch(urlFor(spot.lat, spot.lon), { signal: AbortSignal.timeout(10000) })
    if (!res.ok) throw new Error(`Weather service said ${res.status}: ${(await res.text()).slice(0, 120)}`)
    const j = await res.json()
    const d = j.daily
    const days: WeatherDay[] = (d.time as string[]).map((date, i) => ({
      date,
      code: Number(d.weather_code[i]),
      max: Number(d.temperature_2m_max[i]),
      min: Number(d.temperature_2m_min[i]),
      rain: Number(d.precipitation_probability_max[i] ?? 0),
    }))
    const out: WeatherData = { now: { temp: Number(j.current.temperature_2m), code: Number(j.current.weather_code) }, days, place: spot.name }
    cache.set(key, { at: Date.now(), data: out })
    return NextResponse.json(out)
  } catch (e) {
    console.error('weather failed', e)
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Weather unavailable' }, { status: 502 })
  }
}
