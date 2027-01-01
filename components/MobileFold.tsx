'use client'

import { useState, type ReactNode } from 'react'

/** On phones, folds a side panel behind one tappable bar; opened, it takes the whole screen. Always open on large screens. */
export default function MobileFold({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <aside className={`min-h-0 border-t border-line lg:border-l lg:border-t-0 ${open ? 'max-lg:fixed max-lg:inset-0 max-lg:z-[80] max-lg:flex max-lg:flex-col max-lg:border-t-0 max-lg:bg-[var(--page,#1d1730)]' : ''} ${className}`}
      style={open ? { background: 'var(--esc-page, #1d1730)' } : undefined}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        className="flex w-full shrink-0 items-center justify-between border-b border-line px-5 py-3.5 text-left text-[15px] font-medium text-white lg:hidden">
        <span>{open ? '← Back to conversation' : label}</span><span className="text-[14px] text-navy/70">{open ? 'Close ✕' : 'Show ▴'}</span>
      </button>
      <div className={`${open ? 'flex-1' : 'hidden'} space-y-6 overflow-y-auto px-5 py-5 lg:block lg:h-full`}>
        {children}
      </div>
    </aside>
  )
}
