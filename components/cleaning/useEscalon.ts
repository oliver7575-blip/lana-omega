'use client'

import { useEffect, useState } from 'react'

/** True on Escalón (simple cleaner app: Hotel hoy + Calendario, violet look). Set by the root layout's brand script. */
export function useEscalon(): boolean {
  const [esc, setEsc] = useState(false)
  useEffect(() => { setEsc(document.documentElement.dataset.brand === 'escalon') }, [])
  return esc
}
