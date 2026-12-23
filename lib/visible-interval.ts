/**
 * Like setInterval, but only while someone can see the page: nothing runs while the tab is hidden,
 * minimised or the screen is locked, and `fn` runs once straight away when the page is seen again.
 * Returns a function that stops it.
 */
export function visibleInterval(fn: () => void, ms: number): () => void {
  const seen = () => typeof document === 'undefined' || document.visibilityState === 'visible'
  const t = setInterval(() => { if (seen()) fn() }, ms)
  const onVis = () => { if (seen()) fn() }
  document.addEventListener('visibilitychange', onVis)
  return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVis) }
}
