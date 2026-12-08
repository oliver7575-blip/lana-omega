'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import CleanerTabs from '@/components/cleaning/CleanerTabs'

interface Stay { guestName: string; status: string; end: string }
interface Room {
  id: string
  name: string
  occupancy: string
  need: 'checkout' | 'full' | 'half' | 'none'
  doneToday: boolean
  clean: boolean
  departure: Stay | null
  arrival: Stay | null
  stay: Stay | null
  requests: { id: string; summary: string }[]
  readyGuest: 'arrival' | 'stay' | null
  notified: boolean
}
interface Req { id: string; code: string; room_name: string | null; summary: string; status: 'notified' | 'accepted'; created_at: string }
interface Data {
  hotel: string
  timezone: string
  staff: { name: string; clockedIn: boolean; clockedInAt: string | null; hasRooms: boolean }
  rooms: Room[]
  roomsError: string | null
  requests: Req[]
}

const NEED: Record<Room['need'], string> = {
  checkout: '🛏 Limpieza completa · salida',
  full: '🛏 Limpieza completa · sábanas y toallas',
  half: '🧽 Media limpieza',
  none: '— Sin limpieza hoy',
}

const OCC: Record<string, string> = {
  vacant: 'Libre',
  occupied: 'Ocupada',
  departing: 'Sale hoy',
  checked_out: 'Ya salió',
  arriving: 'Llega hoy',
  arrived: 'Ya llegó',
  turnover: 'Sale y llega hoy',
}

/** A cleaner's own page: clock in / out, today's rooms and the guest requests sent to them. Spanish, phone-first. */
export default function CleanerPage() {
  const router = useRouter()
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/cleaner', { cache: 'no-store' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'No se pudo cargar')
      setData(json)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar')
    }
  }, [])

  useEffect(() => {
    load()
    const t = setInterval(load, 30000)
    return () => clearInterval(t)
  }, [load])

  async function act(action: string, extra: Record<string, string> = {}) {
    setBusy(action + (extra.roomId ?? extra.requestId ?? ''))
    try {
      const res = await fetch('/api/cleaner', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...extra }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) setError(json.error ?? 'Algo salió mal')
    } catch {
      setError('Sin conexión')
    }
    setBusy(null)
    load()
  }

  async function signOut() {
    await createClient().auth.signOut()
    router.push('/cleaner/login')
    router.refresh()
  }

  const time = (iso: string | null) =>
    iso && data ? new Intl.DateTimeFormat('es-MX', { timeZone: data.timezone, hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : ''

  if (!data) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#0b1633] p-6 text-center text-[#cfdcff]">
        <div>
          <p>{error ?? 'Cargando…'}</p>
          {error && <button onClick={signOut} className="mt-4 underline">Cerrar sesión</button>}
        </div>
      </main>
    )
  }

  const on = data.staff.clockedIn
  const toDo = data.rooms.filter((r) => (r.need !== 'none' && !r.doneToday) || !r.clean)
  // Just cleaned, guest not told yet: stays in view with the "tell the guest" button.
  const toTell = data.rooms.filter((r) => !toDo.includes(r) && r.readyGuest && !r.notified)
  const rest = data.rooms.filter((r) => !toDo.includes(r) && !toTell.includes(r))

  const roomCard = (r: Room) => {
    const pending = (r.need !== 'none' && !r.doneToday) || !r.clean
    const guest = r.departure?.guestName ?? r.arrival?.guestName ?? r.stay?.guestName
    return (
      <div key={r.id} className={`rounded-2xl border p-4 ${pending ? 'border-red-400/40 bg-red-500/[0.08]' : 'border-emerald-400/30 bg-emerald-500/[0.06]'}`}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[22px] font-bold leading-tight text-white">{r.name}</p>
            <p className="text-[13px] text-[#9fb3dc]">{OCC[r.occupancy] ?? r.occupancy}{guest ? ` · ${guest}` : ''}</p>
          </div>
          <span className={`rounded-full px-3 py-1 text-[13px] font-semibold ${r.clean ? 'bg-emerald-500/20 text-emerald-200' : 'bg-red-500/20 text-red-200'}`}>
            {r.clean ? '● Limpia' : '● Sucia'}
          </span>
        </div>
        <p className="mt-2 text-[15px] text-[#eaf0fb]">{r.doneToday ? '✓ Hecha hoy' : NEED[r.need]}</p>
        {r.requests.map((q) => <p key={q.id} className="mt-1 text-[13px] text-amber-200">🧻 {q.summary}</p>)}
        {pending && (
          <button
            disabled={busy !== null || !on}
            onClick={() => act('clean', { roomId: r.id })}
            className="mt-3 w-full rounded-xl bg-emerald-500 py-3 text-[17px] font-bold text-white active:scale-[.99] disabled:opacity-40"
          >
            {busy === 'clean' + r.id ? 'Guardando…' : '✓ Limpia y lista'}
          </button>
        )}
        {!pending && r.readyGuest && (
          r.notified ? (
            <p className="mt-2 text-[14px] text-emerald-200">✓ Huésped avisado</p>
          ) : (
            <button
              disabled={busy !== null || !on}
              onClick={() => act('notify', { roomId: r.id })}
              className="mt-3 w-full rounded-xl bg-[#8b6cf0] py-3 text-[17px] font-bold text-white active:scale-[.99] disabled:opacity-40"
            >
              {busy === 'notify' + r.id ? 'Enviando…' : `Avisar a ${((r.readyGuest === 'arrival' ? r.arrival : r.stay)?.guestName ?? '').split(' ')[0] || 'el huésped'} que está lista`}
            </button>
          )
        )}
      </div>
    )
  }

  return (
    <main className="min-h-screen bg-[#0b1633] px-4 pb-16 pt-6 text-[#eaf0fb]">
      <div className="mx-auto max-w-md">
        <div className="flex items-center justify-between">
          <p className="text-[13px] uppercase tracking-[.18em] text-[#9fb3dc]">{data.hotel} · Limpieza</p>
          <button onClick={signOut} className="text-[13px] text-[#9fb3dc] underline">Cerrar sesión</button>
        </div>
        <h1 className="mt-1 text-[26px] font-bold text-white">Hola, {data.staff.name.split(' ')[0]}</h1>
        <CleanerTabs active="feed" />

        <button
          disabled={busy !== null}
          onClick={() => act(on ? 'clock_out' : 'clock_in')}
          className={`mt-5 w-full rounded-2xl py-5 text-[22px] font-bold shadow-lg active:scale-[.99] disabled:opacity-60 ${on ? 'bg-[#ef4d3f] text-white' : 'bg-emerald-500 text-white'}`}
        >
          {busy?.startsWith('clock') ? '…' : on ? 'Registrar salida' : 'Registrar entrada'}
        </button>
        <p className="mt-2 text-center text-[14px] text-[#cfdcff]">
          {on ? `🟢 Trabajando desde las ${time(data.staff.clockedInAt)} — recibes las solicitudes de los huéspedes.` : '⚪ Fuera de turno — no recibes solicitudes.'}
        </p>

        {error && <p className="mt-4 rounded-xl bg-red-500/15 px-4 py-2 text-[14px] text-red-200">{error}</p>}

        {data.requests.length > 0 && (
          <section className="mt-6">
            <h2 className="mb-2 text-[17px] font-semibold text-white">Solicitudes de huéspedes</h2>
            <div className="space-y-3">
              {data.requests.map((q) => (
                <div key={q.id} className="rounded-2xl border border-amber-400/40 bg-amber-500/10 p-4">
                  <p className="text-[13px] text-amber-200/80">#{q.code}{q.room_name ? ` · Habitación ${q.room_name}` : ''}</p>
                  <p className="mt-1 text-[16px] text-white">{q.summary}</p>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    {q.status === 'notified' && (
                      <button disabled={busy !== null} onClick={() => act('accept', { requestId: q.id })} className="rounded-xl bg-[#5b95f5] py-3 text-[16px] font-bold text-white disabled:opacity-50">
                        Acepto
                      </button>
                    )}
                    <button disabled={busy !== null} onClick={() => act('done', { requestId: q.id })} className={`rounded-xl bg-emerald-500 py-3 text-[16px] font-bold text-white disabled:opacity-50 ${q.status === 'accepted' ? 'col-span-2' : ''}`}>
                      Listo
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="mt-6">
          <h2 className="mb-2 text-[17px] font-semibold text-white">Tus habitaciones hoy</h2>
          {!data.staff.hasRooms && <p className="text-[15px] text-[#cfdcff]">Todavía no tienes habitaciones asignadas. Pide a la oficina que te las asigne.</p>}
          {data.roomsError && <p className="text-[14px] text-red-200">{data.roomsError}</p>}
          {!on && toDo.length > 0 && <p className="mb-2 text-[13px] text-[#9fb3dc]">Registra tu entrada para marcar habitaciones como limpias.</p>}
          <div className="space-y-3">
            {toTell.map(roomCard)}
            {toDo.map(roomCard)}
            {data.staff.hasRooms && toDo.length === 0 && toTell.length === 0 && !data.roomsError && <p className="text-[15px] text-emerald-200">✓ Todo limpio por hoy.</p>}
          </div>
          {rest.length > 0 && (
            <details className="mt-4">
              <summary className="cursor-pointer text-[14px] text-[#9fb3dc]">Habitaciones sin pendientes ({rest.length})</summary>
              <div className="mt-3 space-y-3">{rest.map(roomCard)}</div>
            </details>
          )}
        </section>
      </div>
    </main>
  )
}
