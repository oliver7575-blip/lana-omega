'use client'

import Link from 'next/link'

type Tab = 'feed' | 'hotel' | 'calendar'

/** The cleaner's menu: their own tasks, the hotel's day at a glance, and the calendar. */
export default function CleanerTabs({ active }: { active: Tab }) {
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
      {tab('/cleaner', 'feed', 'Mis tareas')}
      {tab('/cleaner/calendar', 'calendar', 'Calendario')}
    </nav>
  )
}
