'use client'

import WaitlistCalendar from '@/components/WaitlistCalendar'

/** Direct link to the waitlist (the side menu opens the same calendar as a popup). */
export default function WaitlistPage() {
  return (
    <div className="flex justify-center pt-6">
      <WaitlistCalendar />
    </div>
  )
}
