'use client'

import { useState, type ReactNode } from 'react'

/** On phones, folds a side panel behind one tappable bar so the content above keeps the room. Always open on large screens. */
export default function MobileFold({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <aside className={`min-h-0 border-t border-line lg:border-l lg:border-t-0 ${className}`}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        className="flex w-full items-center justify-between px-5 py-2.5 text-left text-[13px] text-navy/70 lg:hidden">
        <span>{label}</span><span>{open ? 'Hide ▾' : 'Show ▴'}</span>
      </button>
      <div className={`${open ? 'max-h-[55vh]' : 'hidden'} space-y-6 overflow-y-auto px-5 pb-5 lg:block lg:max-h-none lg:h-full lg:py-5`}>
        {children}
      </div>
    </aside>
  )
}
