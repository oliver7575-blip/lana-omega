'use client'

import { useEffect, useState } from 'react'

export type PmsKind = 'cloudbeds' | 'lodgify' | 'omega' | null

let cached: Promise<PmsKind> | null = null

/** Which PMS the signed-in hotel uses ('omega' = Omega's own PMS). undefined while loading. */
export function usePmsKind(): PmsKind | undefined {
  const [kind, setKind] = useState<PmsKind | undefined>(undefined)
  useEffect(() => {
    cached ??= fetch('/api/shell', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : {}))
      .then((j: { pms?: PmsKind }) => j.pms ?? null)
      .catch(() => null)
    let alive = true
    cached.then((k) => alive && setKind(k))
    return () => { alive = false }
  }, [])
  return kind
}

export const pmsLabel = (k: PmsKind | undefined) => (k === 'omega' ? 'the PMS' : k === 'lodgify' ? 'Lodgify' : k === 'cloudbeds' ? 'Cloudbeds' : 'the PMS')
