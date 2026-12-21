'use client'

import ChannelSwitches from '@/components/ChannelSwitches'
import { useEffect, useState } from 'react'
import { INTEGRATIONS, type IntegrationDef, type IntegrationGroup, type IntegrationType } from '@/lib/integrations'
import { usePmsKind } from '@/components/usePmsKind'

const GROUPS: { key: IntegrationGroup; title: string; help: string }[] = [
  { key: 'messaging', title: 'Messaging', help: 'How Lana and the team talk to guests and staff.' },
  { key: 'pms', title: 'Reservations & channels', help: 'Where bookings, rooms and rates come from.' },
  { key: 'payments', title: 'Payments', help: 'Taking deposits and payments online.' },
  { key: 'tools', title: 'Tools', help: 'Extras that make Lana and the panel work better.' },
]

const card = 'rounded-xl border border-line bg-surface px-4 py-3'
const btnPrimary = 'rounded-md bg-clay px-3 py-1 text-[12.5px] font-medium text-white hover:opacity-90 disabled:opacity-50'
const btnGhost = 'rounded-md border border-line px-3 py-1 text-[12.5px] text-navy/85 hover:bg-white/5 disabled:opacity-50'
const field = 'w-full rounded-md border border-line bg-white/[0.04] px-2.5 py-1.5 text-[13px] text-white outline-none focus:border-clay/60'

interface IntegrationStatus {
  integration_type: IntegrationType
  status: 'disconnected' | 'connected' | 'error'
  config: Record<string, string> | null
  connected_at: string | null
  last_checked_at: string | null
  last_check_ok: boolean | null
  last_error: string | null
}

const TESTABLE: IntegrationType[] = ['whatsapp', 'pms_cloudbeds', 'pms_lodgify', 'transcription_deepgram', 'costs_anthropic', 'instagram', 'channel_channex', 'payments_stripe']

export default function IntegrationsPage() {
  const pms = usePmsKind()
  const [statuses, setStatuses] = useState<Record<string, IntegrationStatus>>({})
  const [loading, setLoading] = useState(true)
  const [openForm, setOpenForm] = useState<IntegrationType | null>(null)
  const [formValues, setFormValues] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState<IntegrationType | null>(null)
  const [testDetail, setTestDetail] = useState<Record<string, string>>({})
  const [message, setMessage] = useState<string | null>(null)

  async function loadStatuses() {
    const res = await fetch('/api/integrations')
    const json = await res.json()
    const map: Record<string, IntegrationStatus> = {}
    for (const row of json.integrations ?? []) {
      map[row.integration_type] = row
    }
    setStatuses(map)
    setLoading(false)
  }

  useEffect(() => {
    loadStatuses()
  }, [])

  function openConnectForm(type: IntegrationType) {
    setOpenForm(type)
    setFormValues({})
    setMessage(null)
  }

  async function handleConnect(type: IntegrationType) {
    setSaving(true)
    setMessage(null)

    const def = INTEGRATIONS.find((d) => d.type === type)!
    const credentials: Record<string, string> = {}
    const config: Record<string, string> = {}
    for (const field of def.credentialFields) {
      if (formValues[field.key]) credentials[field.key] = formValues[field.key]
    }
    for (const field of def.configFields) {
      if (formValues[field.key]) config[field.key] = formValues[field.key]
    }

    const res = await fetch('/api/integrations/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ integrationType: type, credentials, config }),
    })
    const json = await res.json()
    setSaving(false)
    if (!res.ok) {
      setMessage(`Error: ${json.error}`)
      return
    }
    setOpenForm(null)
    setTestDetail((prev) => ({ ...prev, [type]: '' }))
    setMessage('Connected successfully.')
    loadStatuses()
  }

  async function handleDisconnect(type: IntegrationType) {
    setSaving(true)
    setMessage(null)
    const res = await fetch('/api/integrations/disconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ integrationType: type }),
    })
    const json = await res.json()
    setSaving(false)
    if (!res.ok) {
      setMessage(`Error: ${json.error}`)
      return
    }
    setMessage('Disconnected.')
    loadStatuses()
  }

  async function handleTest(type: IntegrationType) {
    setTesting(type)
    setMessage(null)
    try {
      const res = await fetch('/api/integrations/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ integrationType: type }),
      })

      // Read as text first: a timeout or crash returns a non-JSON error
      // page, and parsing that directly is what used to freeze the button.
      const text = await res.text()
      let json: { ok?: boolean; detail?: string; error?: string } | null = null
      try {
        json = JSON.parse(text)
      } catch {
        json = null
      }

      if (!json) {
        setMessage(
          `Test failed: the server returned an unexpected response (HTTP ${res.status}). It may have timed out.`
        )
        return
      }
      if (!res.ok) {
        setMessage(`Error: ${json.error ?? `HTTP ${res.status}`}`)
        return
      }
      setTestDetail((prev) => ({ ...prev, [type]: json?.detail ?? '' }))
      await loadStatuses()
    } catch (err) {
      setMessage(`Test failed: ${err instanceof Error ? err.message : 'network error'}`)
    } finally {
      setTesting(null)
    }
  }

  if (loading || pms === undefined) {
    return <main className="w-full max-w-3xl text-[13px] text-navy/55">Loading…</main>
  }

  // Omega PMS hotels never see Cloudbeds or Lodgify; Cloudbeds/Lodgify hotels don't see Omega-only cards.
  const visible = (d: IntegrationDef) => !d.onlyFor || (d.onlyFor === 'omega' ? pms === 'omega' : pms !== 'omega')

  function renderCard(def: IntegrationDef) {
    const status = statuses[def.type]
    const isConnected = status?.status === 'connected'
    const canTest = isConnected && TESTABLE.includes(def.type)
    const checked = status?.last_checked_at != null
    const healthy = status?.last_check_ok === true
    return (
      <div key={def.type} className={card}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[13.5px] font-semibold text-white">
              {def.label}
              <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${isConnected ? (checked && !healthy ? 'bg-red-400/15 text-red-200' : 'bg-emerald-400/15 text-emerald-200') : 'bg-white/[0.06] text-navy/55'}`}>
                {isConnected ? (checked && !healthy ? 'Check failed' : 'Connected') : 'Not connected'}
              </span>
            </p>
            {def.description && <p className="mt-0.5 text-[12px] text-navy/55">{def.description}</p>}
          </div>
          <div className="flex shrink-0 gap-2">
            {canTest && (
              <button className={btnGhost} disabled={testing !== null || saving} onClick={() => handleTest(def.type)}>
                {testing === def.type ? 'Testing…' : 'Test'}
              </button>
            )}
            {isConnected ? (
              <>
                <button className={btnGhost} disabled={saving} onClick={() => openConnectForm(def.type)}>Update</button>
                <button className={btnGhost} disabled={saving} onClick={() => { if (window.confirm(`Disconnect ${def.label}?`)) handleDisconnect(def.type) }}>Disconnect</button>
              </>
            ) : (
              <button className={btnPrimary} disabled={saving} onClick={() => openConnectForm(def.type)}>Connect</button>
            )}
          </div>
        </div>

        {isConnected && checked && (
          <div className={`mt-2 rounded-md px-2.5 py-1.5 text-[12px] ${healthy ? 'bg-emerald-400/10 text-emerald-200' : 'bg-red-400/10 text-red-200'}`}>
            {healthy ? '✓ Last check passed' : '✗ Last check failed'} · {new Date(status.last_checked_at!).toLocaleString()}
            {healthy && testDetail[def.type] && <div className="mt-0.5 text-emerald-100/80">{testDetail[def.type]}</div>}
            {!healthy && status.last_error && <div className="mt-0.5 break-words">{status.last_error}</div>}
          </div>
        )}
        {canTest && !checked && <p className="mt-1.5 text-[11.5px] text-navy/45">Not tested yet.</p>}

        {openForm === def.type && (
          <div className="mt-3 space-y-2 border-t border-line pt-3">
            {isConnected && <p className="text-[11.5px] text-navy/55">Saved keys are never shown. Fill in everything again to replace them.</p>}
            {[...def.configFields, ...def.credentialFields].map((f) => (
              <label key={f.key} className="block">
                <span className="mb-0.5 block text-[11.5px] text-navy/60">{f.label}</span>
                <input
                  type={f.type}
                  autoComplete="off"
                  className={field}
                  value={formValues[f.key] ?? ''}
                  onChange={(e) => setFormValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                />
              </label>
            ))}
            <div className="flex gap-2 pt-1">
              <button className={btnPrimary} disabled={saving} onClick={() => handleConnect(def.type)}>{saving ? 'Saving…' : 'Save & connect'}</button>
              <button className={btnGhost} onClick={() => setOpenForm(null)}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <main className="w-full max-w-3xl">
      <h1 className="mb-1 text-[20px] font-semibold leading-tight tracking-tight text-white">Integrations</h1>
      <p className="mb-2 text-[12.5px] text-navy/55">Connect the services Omega works with. Keys are encrypted and never shown again after saving.</p>
      <p className="mb-5 flex flex-wrap gap-x-5 text-[12.5px]"><a href="/pms/channels" className="underline">Channels (Booking.com, Airbnb, Expedia) →</a><a href="/developers" className="underline">API keys for other systems →</a></p>
      {message && (
        <p className={`mb-4 rounded-md px-3 py-2 text-[13px] ${message.startsWith('Error') || message.startsWith('Test failed') ? 'bg-red-500/10 text-red-300' : 'bg-emerald-400/10 text-emerald-200'}`}>{message}</p>
      )}
      <ChannelSwitches />
      {GROUPS.map((g) => {
        const defs = INTEGRATIONS.filter((d) => (d.group ?? 'tools') === g.key && visible(d))
        if (!defs.length && !(g.key === 'pms' && pms === 'omega')) return null
        return (
          <section key={g.key} className="mb-6">
            <h2 className="!mb-1 text-[14px] font-semibold text-white">{g.title}</h2>
            <p className="mb-2.5 text-[12px] text-navy/55">{g.help}</p>
            <div className="space-y-2">
              {g.key === 'pms' && pms === 'omega' && (
                <div className={card}>
                  <p className="flex items-center gap-2 text-[13.5px] font-semibold text-white">
                    Omega PMS
                    <span className="rounded-full bg-emerald-400/15 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-200">Built in</span>
                  </p>
                  <p className="mt-0.5 text-[12px] text-navy/55">
                    Reservations, rooms, rates and guest bills live in Omega itself. Manage them under <a href="/pms" className="text-clay hover:underline">PMS</a>; nothing to connect.
                  </p>
                </div>
              )}
              {defs.map(renderCard)}
            </div>
          </section>
        )
      })}
    </main>
  )
}
