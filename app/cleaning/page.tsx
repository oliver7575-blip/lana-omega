'use client'

import { useRouter } from 'next/navigation'
import { HOLO_BG } from '@/components/cloudbeds/ui'
import CleaningPanel from '@/components/cleaning/CleaningPanel'

/** Cleaning — its own side-menu section; the toggle at the top still switches to Maintenance. */
export default function CleaningPage() {
  const router = useRouter()
  return (
    <main className="min-w-0 overflow-x-hidden p-2 md:p-3">
      <div className="min-h-[calc(100vh-1.5rem)] min-w-0 rounded-2xl p-3 text-[#eaf0fb] antialiased" style={{ background: HOLO_BG }}>
        <CleaningPanel onSwitch={(v) => { if (v === 'maintenance') router.push('/maintenance') }} />
      </div>
    </main>
  )
}
