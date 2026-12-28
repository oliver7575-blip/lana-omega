import { NextResponse } from 'next/server'

/** Web app manifest, per hotel: admin.lalozipo.mx installs as "Lalo", everything else as "Soirée". */
export async function GET(request: Request) {
  const host = (request.headers.get('host') ?? '').toLowerCase()
  const lalo = host.includes('lalozipo')
  const escalon = host.includes('escalon')
  const name = lalo ? 'Lalo' : escalon ? 'Escalón' : 'Soirée'
  const icon = lalo ? 'lalo' : 'soiree'
  return NextResponse.json(
    {
      name: `${name} · ${escalon ? 'Leo' : 'Lana'}`,
      short_name: name,
      start_url: '/inbox',
      scope: '/',
      display: 'standalone',
      background_color: lalo ? '#0f2d1e' : '#141418',
      theme_color: lalo ? '#0f2d1e' : '#141418',
      icons: [
        { src: `/icons/${icon}-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: `/icons/${icon}-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: `/icons/${icon}-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    },
    { headers: { 'content-type': 'application/manifest+json', 'cache-control': 'public, max-age=3600' } }
  )
}
