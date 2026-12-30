'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { HOLO_BG } from '@/components/cloudbeds/ui'
import CleaningPanel from '@/components/cleaning/CleaningPanel'
import EscDashboard from '@/components/pms/EscDashboard'

/** Cleaning — its own side-menu section; the toggle at the top still switches to Maintenance.
 *  Escalón: the room-tile Cleaning view (same as the dashboard's), with the full list, checklists and staff below. */
export default function CleaningPage() {
  const router = useRouter()
  const [esc, setEsc] = useState<boolean | null>(null)
  useEffect(() => { setEsc(document.documentElement.dataset.brand === 'escalon') }, [])
  const panel = (
    <div className="min-h-[calc(100vh-1.5rem)] min-w-0 rounded-2xl p-3 text-[#eaf0fb] antialiased" style={{ background: HOLO_BG }}>
      <CleaningPanel onSwitch={(v) => { if (v === 'maintenance') router.push('/maintenance') }} />
    </div>
  )
  if (esc === null) return null
  if (esc) {
    return (
      <main className="min-w-0 overflow-x-hidden p-2 md:p-3">
        <EscDashboard forceView="cleaning" />
        <details className="mt-6">
          <summary className="cursor-pointer select-none text-[13px]" style={{ color: '#b9a4ff' }}>Room list, checklists &amp; cleaning staff</summary>
          <div className="mt-3">{panel}</div>
        </details>
      </main>
    )
  }
  return <main className="min-w-0 overflow-x-hidden p-2 md:p-3">{panel}</main>
}
