'use client'

import { useEffect, useState } from 'react'
import { cbApi } from './shared'

interface Info { enabled: boolean; system?: string; completedAt?: string | null; unsaved?: string | null; alertFailed?: boolean }

/** "Online check-in" line in the reservation window: whether the guest has done it, and their private link to copy. */
export default function CheckinLink({ id, rowClass, labelClass, buttonClass }: { id: string; rowClass: string; labelClass: string; buttonClass: string }) {
  const [info, setInfo] = useState<Info | null>(null)
  const [url, setUrl] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let stop = false
    setInfo(null); setUrl(''); setError('')
    cbApi<Info>(`/api/cloudbeds/reservation/${id}/checkin`).then((j) => { if (!stop) setInfo(j) }).catch(() => {})
    return () => { stop = true }
  }, [id])

  if (!info?.enabled) return null

  async function copy() {
    setBusy(true); setError('')
    try {
      const link = url || (await cbApi<{ url: string }>(`/api/cloudbeds/reservation/${id}/checkin`, 'POST', {})).url
      setUrl(link)
      await navigator.clipboard.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) }).catch(() => {})
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the link')
    }
    setBusy(false)
  }

  return (
    <>
      <div className={rowClass}>
        <span className={labelClass}>Online</span>
        <span>
          <button disabled={busy} onClick={copy} title="Copy the guest's online check-in link" className={buttonClass}>{busy ? '…' : copied ? 'copied ✓' : 'copy link'}</button>
          {info.completedAt
            ? <span className="font-medium text-[#0e6b4a]">Check-in done {new Date(info.completedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
            : <span className="text-[#667085]">Check-in not done yet</span>}
        </span>
      </div>
      {url && <input readOnly value={url} aria-label="Online check-in link" onFocus={(e) => e.currentTarget.select()} className="mt-1 h-[28px] w-full rounded-lg border border-gray-300 px-2 text-[11px]" style={{ backgroundColor: '#f6f8fb', color: '#2456b8', colorScheme: 'light' }} />}
      {info.unsaved && <p className="mt-1 text-[11.5px] leading-snug text-[#b42318]">Not everything was saved in {info.system}. The guest wrote: {info.unsaved}</p>}
      {info.alertFailed && <p className="mt-1 text-[11.5px] leading-snug text-[#b42318]">Late arrival: the WhatsApp alert to the team was not sent.</p>}
      {error && <p className="mt-1 text-[11.5px] text-[#b42318]">{error}</p>}
    </>
  )
}
