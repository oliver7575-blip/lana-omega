'use client'

import { useState } from 'react'

/**
 * The reservation popup's page. Hidden until it has loaded, over the panel's own violet, so it never
 * flashes white while the page inside starts.
 */
export default function ResPopupFrame({ id }: { id: string }) {
  const [ready, setReady] = useState(false)
  return (
    <div className="relative min-h-0 w-full flex-1" style={{ background: '#1d1730' }}>
      {!ready && <p className="absolute left-4 top-4 text-[13px]" style={{ color: '#8a8597' }}>Loading…</p>}
      <iframe src={`/pms/reservations/${id}/popup`} title="Reservation" onLoad={() => setReady(true)}
        className="absolute inset-0 h-full w-full border-0" style={{ visibility: ready ? 'visible' : 'hidden', background: '#1d1730', colorScheme: 'dark' }} />
    </div>
  )
}
