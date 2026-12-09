'use client'

/**
 * Stale-while-revalidate for the staff app: each tab (Hotel hoy / Mis tareas / Calendario) shows the last data it had
 * immediately and refreshes in the background, instead of a blank "Cargando…" while the server answers.
 */
const mem = new Map<string, { at: number; json: unknown }>()
const KEY = 'cleaner-swr:'

export function swrGet<T>(url: string): T | null {
  const m = mem.get(url)
  if (m) return m.json as T
  try {
    const raw = sessionStorage.getItem(KEY + url)
    if (raw) {
      const v = JSON.parse(raw) as { at: number; json: unknown }
      mem.set(url, v)
      return v.json as T
    }
  } catch {}
  return null
}

export function swrSet(url: string, json: unknown) {
  const v = { at: Date.now(), json }
  mem.set(url, v)
  try { sessionStorage.setItem(KEY + url, JSON.stringify(v)) } catch {}
}

export function swrAge(url: string): number {
  return Date.now() - (mem.get(url)?.at ?? 0)
}

/** Fetches a staff API url and stores the result. Rejects with the server's Spanish error message. */
const inflight = new Map<string, Promise<unknown>>()
export function swrFetch<T>(url: string): Promise<T> {
  // The same request already on its way is shared, so a page opened right after a change doesn't fetch twice.
  const running = inflight.get(url)
  if (running) return running as Promise<T>
  const p = (async () => {
    const res = await fetch(url, { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error((json as { error?: string }).error ?? 'No se pudo cargar')
    swrSet(url, json)
    return json as T
  })().finally(() => inflight.delete(url))
  inflight.set(url, p)
  return p
}

/** After a change (room taken / given back): drop the old copy and start fetching the new one straight away. */
export function swrRefresh(url: string) {
  mem.delete(url)
  try { sessionStorage.removeItem(KEY + url) } catch {}
  inflight.delete(url)
  swrFetch(url).catch(() => {})
}

/** Warms the other tabs' data so switching to them is instant. */
export function warmTabs(urls: string[]) {
  for (const u of urls) {
    if (swrAge(u) > 20000) swrFetch(u).catch(() => {})
  }
}

/** Forget everything (on sign-out, so the next person on this phone never sees the last one's data). */
export function swrClear() {
  mem.clear()
  try { Object.keys(sessionStorage).filter((k) => k.startsWith(KEY)).forEach((k) => sessionStorage.removeItem(k)) } catch {}
}
