'use client'

import { useEscalon } from './useEscalon'
import Link from 'next/link'
import { useEffect } from 'react'
import { warmTabs } from '@/lib/cleaner-cache'

type Tab = 'feed' | 'hotel' | 'calendar'

/** The cleaner's menu: their own tasks, the hotel's day at a glance, and the calendar. */
export default function CleanerTabs({ active }: { active: Tab }) {
  const esc = useEscalon()
  // Fetch the other tabs' data in the background so tapping them is instant.
  useEffect(() => {
    const t = setTimeout(() => warmTabs(['/api/cleaner?view=hotel', '/api/cleaner', '/api/cleaner/calendar?days=21']), 400)
    return () => clearTimeout(t)
  }, [])
  const tab = (href: string, key: Tab, label: string) => (
    <Link
      href={href}
      className={`flex-1 rounded-xl py-2.5 text-center text-[14.5px] font-semibold ${active === key ? 'bg-white text-[#0b1633]' : 'text-[#cfdcff]'}`}
    >
      {label}
    </Link>
  )
  return (
    <nav className="mt-4 flex gap-1 rounded-2xl border border-[#8fb4ff]/25 bg-[#16285c]/70 p-1">
      {tab('/cleaner/hotel', 'hotel', 'Hotel hoy')}
      {!esc && tab('/cleaner', 'feed', 'Mis tareas')}
      {tab('/cleaner/calendar', 'calendar', 'Calendario')}
    </nav>
  )
}
