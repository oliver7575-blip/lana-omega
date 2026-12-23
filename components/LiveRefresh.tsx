'use client'

import { useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'

/**
 * Keeps a page up to date without manual refreshes: listens for database changes (Supabase Realtime)
 * and re-renders, with a slow poll as a safety net. While nobody can see the page (other tab, minimised,
 * screen locked) it goes quiet — no polling, no live connection — and catches up the moment it is seen again.
 */
export default function LiveRefresh({
  tables,
  onChange,
  pollMs = 60000,
}: {
  tables: string[]
  onChange?: () => void
  pollMs?: number
}) {
  const router = useRouter()
  const cb = useRef(onChange)
  cb.current = onChange

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const refresh = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => (cb.current ? cb.current() : router.refresh()), 400)
    }
    const supabase = createClient()
    let channel: ReturnType<typeof supabase.channel> | null = null
    let poll: ReturnType<typeof setInterval> | null = null

    const start = () => {
      if (channel) return
      channel = supabase.channel(`live-${tables.join('-')}-${Math.random().toString(36).slice(2)}`)
      for (const table of tables) channel.on('postgres_changes', { event: '*', schema: 'public', table }, refresh)
      channel.subscribe()
      poll = setInterval(refresh, pollMs)
    }
    const stop = () => {
      if (poll) clearInterval(poll)
      poll = null
      if (channel) supabase.removeChannel(channel)
      channel = null
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') { refresh(); start() } else stop()
    }

    if (document.visibilityState === 'visible') start()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      stop()
    }
  }, [tables.join(','), pollMs]) // eslint-disable-line react-hooks/exhaustive-deps

  return null
}
