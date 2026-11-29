'use client'
import { useEffect, useState } from 'react'

/**
 * A time shown in the viewer's own time zone (their browser's), not the hotel's.
 * Pages rendered on the server can't know the browser's zone, so the text is filled in once the page is in the browser.
 */
export default function LocalTime({ iso, opts, locale = 'en-GB' }: { iso: string; opts: Intl.DateTimeFormatOptions; locale?: string }) {
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    try {
      setText(new Intl.DateTimeFormat(locale, opts).format(new Date(iso)))
    } catch {
      setText(new Date(iso).toLocaleString())
    }
    // opts is a fresh object on every render; the values that matter are iso and locale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [iso, locale])
  return <span style={text === null ? { visibility: 'hidden' } : undefined}>{text ?? '00:00'}</span>
}
