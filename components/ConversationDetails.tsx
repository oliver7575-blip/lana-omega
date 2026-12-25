'use client'

import { useState, type ReactNode } from 'react'

/** Phone/tablet: the guest details, quick actions, reservations, escalations and notes open in a pop-up so the chat gets the whole screen. */
export default function ConversationDetails({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="lg:hidden">
      <button onClick={() => setOpen(true)} className="mt-2 text-xs font-medium text-navy/70 hover:text-navy">Details</button>
      {open && (
        <div className="fixed inset-0 z-50 flex flex-col bg-[#0b1530]">
          <div className="flex shrink-0 items-center justify-between border-b border-line px-5 py-3">
            <span className="text-sm font-semibold text-white">Details</span>
            <button onClick={() => setOpen(false)} className="rounded-full border border-line px-4 py-1.5 text-sm text-navy hover:bg-white/5">Done</button>
          </div>
          <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">{children}</div>
        </div>
      )}
    </div>
  )
}
