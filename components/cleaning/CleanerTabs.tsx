'use client'

import Link from 'next/link'

/** The cleaner's menu: their own feed, or the hotel's day at a glance. */
export default function CleanerTabs({ active }: { active: 'feed' | 'hotel' }) {
  const tab = (href: string, key: 'feed' | 'hotel', label: string) => (
    <Link
      href={href}
      className={`flex-1 rounded-xl py-2.5 text-center text-[15px] font-semibold ${active === key ? 'bg-white text-[#0b1633]' : 'text-[#cfdcff]'}`}
    >
      {label}
    </Link>
  )
  return (
    <nav className="mt-4 flex gap-1 rounded-2xl border border-[#8fb4ff]/25 bg-[#16285c]/70 p-1">
      {tab('/cleaner', 'feed', 'Mis tareas')}
      {tab('/cleaner/hotel', 'hotel', 'Hotel hoy')}
    </nav>
  )
}
