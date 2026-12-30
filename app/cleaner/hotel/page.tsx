'use client'

import { useCallback, useEffect, useState } from 'react'
import { visibleInterval } from '@/lib/visible-interval'
import { swrClear, swrFetch, swrGet, swrRefresh } from '@/lib/cleaner-cache'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import CleanerTabs from '@/components/cleaning/CleanerTabs'
import { useConfirm } from '@/components/cleaning/useConfirm'

interface Arrival { hotel: string; hotelTenantId?: string; canCheckIn: boolean; reservationID: string; room: string; roomAssigned: boolean; guest: string; time: string | null; in: boolean; ready: boolean | null }
interface Departure { hotel: string; statusKnown: boolean; room: string; guest: string; out: boolean; clean: boolean; doneToday: boolean }

interface RoomBtn { id: string; name: string; occupancy: string; clean: boolean; need: string; doneToday: boolean; cleaners: string[]; takenBy: string[]; mine: boolean; picked?: boolean; guest: string | null; hotelTenantId?: string }

/** "la habitación #4" for Soirée rooms, "la casa El Tabachín" for Lalo houses. */
const place = (r: { name: string; hotelTenantId?: string }) => (r.hotelTenantId ? `la casa ${r.name}` : `la habitación #${r.name}`)
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)

/** Red = full clean, yellow = half clean, green = clean and ready for check-in. */
function roomColor(r: RoomBtn): 'red' | 'yellow' | 'green' {
  const pending = !r.clean || (r.need !== 'none' && !r.doneToday)
  if (!pending) return 'green'
  return r.need === 'half' ? 'yellow' : 'red'
}
const COLOR = {
  red: { box: 'border-red-400/50 bg-red-500/[0.14]', dot: 'bg-red-400', label: 'Limpieza completa' },
  yellow: { box: 'border-amber-300/50 bg-amber-400/[0.14]', dot: 'bg-amber-300', label: 'Media limpieza' },
  green: { box: 'border-emerald-400/40 bg-emerald-500/[0.10]', dot: 'bg-emerald-400', label: 'Limpia y lista' },
}

interface Data {
  hotel: string
  hotels: string[]
  timezone: string
  staff: { name: string; clockedIn: boolean }
  canPick?: boolean
  hotelLabel?: string
  roleLabel?: string
  houses?: { hotel: string; hotelTenantId: string; rooms: RoomBtn[] }[]
  today: string
  counts: { arrivals: number; departures: number; inHouse: number; toClean: number; clean: number; total: number }
  arrivals: { today: Arrival[]; tomorrow: Arrival[] }
  departures: { today: Departure[]; tomorrow: Departure[] }
  rooms: RoomBtn[]
  onShift: string[]
  simple?: boolean
  checklists?: { checkout: string[]; full: string[]; half: string[] }
  requests?: { id: string; code: string; room_name: string | null; summary: string; status: string; info_only: boolean }[]
}

const OCC: Record<string, string> = {
  vacant: 'Libre',
  occupied: 'Ocupada',
  departing: 'Sale hoy',
  checked_out: 'Ya salió',
  arriving: 'Llega hoy',
  arrived: 'Ya llegó',
  turnover: 'Sale y llega',
}

/** "Hotel hoy" for cleaning staff: arrivals, departures, who is in and every room's state. Read-only. */
export default function CleanerHotelPage() {
  const router = useRouter()
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [arrDay, setArrDay] = useState<'today' | 'tomorrow'>('today')
  const [depDay, setDepDay] = useState<'today' | 'tomorrow'>('today')
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmDialog, ask] = useConfirm()
  const [flash, setFlash] = useState<string | null>(null)
  // Simple mode (Escalón): tap any room → its cleaning list → «Limpia y lista».
  const [openRoom, setOpenRoom] = useState<RoomBtn | null>(null)
  const [ticked, setTicked] = useState<Set<number>>(new Set())
  const simple = !!data?.simple
  const checklistFor = (r: RoomBtn): string[] => {
    const c = data?.checklists
    if (!c || r.hotelTenantId) return []
    return r.need === 'checkout' ? c.checkout : r.need === 'full' ? c.full : r.need === 'half' ? c.half : r.occupancy === 'occupied' ? c.half : c.checkout
  }
  async function post(body: Record<string, unknown>, ok: string) {
    setBusy(String(body.action) + (body.roomId ?? body.requestId ?? ''))
    setFlash(null)
    try {
      const res = await fetch('/api/cleaner', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const json = await res.json().catch(() => ({}))
      setFlash(res.ok ? ok : json.error ?? 'No se pudo guardar')
    } catch {
      setFlash('Sin conexión')
    }
    setBusy(null)
    load()
  }

  // The room shows "Guardando…" for a short moment (at least ~0.5 s, so the tap visibly registers),
  // then changes once the server has saved it.
  async function saving<T>(p: Promise<T>): Promise<T> {
    const [r] = await Promise.all([p, new Promise((ok) => setTimeout(ok, 500))])
    return r
  }

  function patchRoom(id: string, patch: Partial<RoomBtn>) {
    const fix = (x: RoomBtn) => (x.id === id ? { ...x, ...patch } : x)
    setData((d) => (d ? { ...d, rooms: d.rooms.map(fix), houses: d.houses?.map((g) => ({ ...g, rooms: g.rooms.map(fix) })) } : d))
  }

  // Tap a room button: take it from the pot (or ask whoever has it).
  async function pickRoom(r: RoomBtn) {
    if (r.mine) {
      if (!r.picked) {
        setFlash(`${cap(place(r))} está asignada a ti. Para cambiarlo, habla con la administración.`)
        return
      }
      // Tapping a room she took again gives it back to the pot.
      if (!(await ask(`¿Quitar ${place(r)} de tus tareas? Vuelve a quedar libre para otra persona.`))) return
      setBusy('pick' + r.id)
      setFlash(null)
      try {
        const res = await saving(fetch('/api/cleaner', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'return_room', roomId: r.id, hotelTenantId: r.hotelTenantId }) }))
        const json = await res.json().catch(() => ({}))
        if (res.ok) {
          patchRoom(r.id, { mine: false, picked: false, takenBy: [] })
          swrRefresh('/api/cleaner')
          setFlash(`✓ ${cap(place(r))} ya no está en tus tareas.`)
        } else setFlash(json.error ?? 'No se pudo quitar la habitación')
      } catch {
        setFlash('Sin conexión')
      }
      setBusy(null)
      load()
      return
    }
    const color = roomColor(r)
    if (color === 'green' && !r.takenBy.length) {
      setFlash(`${cap(place(r))} está limpia y lista — no hay nada que limpiar.`)
      return
    }
    const owner = r.takenBy.map((n) => n.replace(' (hoy)', '')).join(' / ')
    const q = r.takenBy.length
      ? `${cap(place(r))} es de ${owner}. ¿Pedirle que te la pase a tus tareas?`
      : `¿Añadir ${place(r)} (${COLOR[color].label}) a tus tareas?`
    if (!(await ask(q))) return
    setBusy('pick' + r.id)
    setFlash(null)
    try {
      const res = await saving(
        fetch('/api/cleaner', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'pick_room', roomId: r.id, roomName: r.name, need: r.need, clean: r.clean, hotelTenantId: r.hotelTenantId }),
        })
      )
      const json = await res.json().catch(() => ({}))
      if (!res.ok) setFlash(json.error ?? 'No se pudo tomar la habitación')
      else if (json.status === 'requested') setFlash(`Le pedimos permiso a ${(json.ownerNames ?? []).join(' / ') || owner}. La habitación será tuya cuando acepte.`)
      else {
        patchRoom(r.id, { mine: true, picked: true })
        swrRefresh('/api/cleaner')
        setFlash(`✓ ${cap(place(r))} está en tus tareas.`)
      }
    } catch {
      setFlash('Sin conexión')
    }
    setBusy(null)
    load()
  }

  async function doCheckIn(a: Arrival) {
    if (!(await ask(a.hotelTenantId ? `¿Hacer check-in de ${a.guest} en ${a.room} (${a.hotel})?` : `¿Hacer check-in de ${a.guest} en la habitación #${a.room}?`))) return
    setBusy(a.reservationID)
    setFlash(null)
    try {
      const res = await fetch('/api/cleaner', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'check_in', reservationId: a.reservationID, hotelTenantId: a.hotelTenantId }) })
      const json = await res.json().catch(() => ({}))
      setFlash(res.ok ? `✓ ${a.guest} ya tiene check-in en ${a.hotelTenantId ? a.room : `la habitación ${a.room}`}.` : json.error ?? 'No se pudo hacer el check-in')
    } catch {
      setFlash('Sin conexión')
    }
    setBusy(null)
    load()
  }

  const load = useCallback(async () => {
    try {
      setData(await swrFetch('/api/cleaner?view=hotel'))
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar')
    }
  }, [])

  useEffect(() => {
    const c = swrGet<Data>('/api/cleaner?view=hotel')
    if (c) setData(c)
    load()
    const t = visibleInterval(load, 60000)
    return () => t()
  }, [load])

  async function signOut() {
    swrClear(); await createClient().auth.signOut()
    router.push('/login')
    router.refresh()
  }

  const dayToggle = (value: 'today' | 'tomorrow', set: (v: 'today' | 'tomorrow') => void) => (
    <div className="flex rounded-full border border-[#8fb4ff]/25 bg-[#16285c]/70 p-0.5 text-[13px]">
      {(['today', 'tomorrow'] as const).map((d) => (
        <button key={d} onClick={() => set(d)} className={`rounded-full px-3 py-1 font-semibold ${value === d ? 'bg-white text-[#0b1633]' : 'text-[#cfdcff]'}`}>
          {d === 'today' ? 'Hoy' : 'Mañana'}
        </button>
      ))}
    </div>
  )

  const multi = (data?.hotels.length ?? 1) > 1
  const hotelTag = (h: string) =>
    multi ? <span className={`mr-1.5 rounded px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide ${h === data?.hotel ? 'bg-[#5b95f5]/25 text-[#a9c6ff]' : 'bg-[#439654]/30 text-[#9be0a9]'}`}>{h}</span> : null

  // Soirée rooms as "#4" in red; sister hotels (Lalo) keep the house name written out.
  const roomLabel = (room: string, own: boolean) => {
    if (!own || /unassigned|^—$/.test(room)) return <span className="text-[#cfdcff]">{room.replace('(unassigned)', '(sin asignar)')}</span>
    return <span className="font-bold text-[#ff6b6b]">{room.split(/,\s*/).map((r) => `#${r.replace(/^Room\s*/i, '')}`).join(', ')}</span>
  }

  const card = (label: string, value: string | number, color: string) => (
    <div className="rounded-2xl border border-[#8fb4ff]/20 bg-[#16285c]/60 px-3 py-3 text-center">
      <p className="text-[26px] font-bold leading-none" style={{ color }}>{value}</p>
      <p className="mt-1 text-[12px] text-[#9fb3dc]">{label}</p>
    </div>
  )

  const roomButton = (r: RoomBtn) => {
    const c = roomColor(r)
    const taken = r.takenBy.length > 0
    return (
      <button
        key={r.id}
        disabled={busy !== null}
        onClick={() => (simple ? (setTicked(new Set()), setOpenRoom(r)) : data?.canPick === false ? undefined : pickRoom(r))}
        className={`relative rounded-xl border-2 px-3 py-2.5 text-left ${data?.canPick === false && !simple ? 'cursor-default' : 'active:scale-[.98]'} ${COLOR[c].box} ${r.mine ? '!border-white ring-2 ring-white/60' : taken ? 'border-dashed opacity-80' : ''}`}
      >
        <div className="flex items-center justify-between">
          <p className={`font-bold text-white ${r.hotelTenantId ? 'text-[15px] leading-tight' : 'text-[20px]'}`}>{r.hotelTenantId ? r.name : `#${r.name.replace(/^Room\s*/i, '')}`}</p>
          <span className={`h-3 w-3 rounded-full ${COLOR[c].dot}`} />
        </div>
        <p className="text-[12px] text-[#eaf0fb]">{COLOR[c].label}</p>
        <p className="text-[11.5px] text-[#cfdcff]">{OCC[r.occupancy] ?? r.occupancy}</p>
        {simple ? (
          busy === 'clean' + r.id ? <p className="mt-1.5 text-center text-[12px] font-semibold text-white">Guardando…</p>
            : <p className="mt-1.5 text-center text-[11.5px] text-[#9fb3dc]">{c === 'green' ? 'Lista ✓' : 'Toca al terminar'}</p>
        ) : busy === 'pick' + r.id ? (
          <p className="mt-1.5 flex items-center justify-center gap-1.5 rounded-md bg-black/40 px-2 py-0.5 text-center text-[12px] font-semibold text-white">
            <span className="h-3 w-3 animate-spin rounded-full border-2 border-white/30 border-t-white" /> Guardando…
          </p>
        ) : r.mine ? (
          <p className="mt-1.5 rounded-md bg-white px-2 py-0.5 text-center text-[12px] font-bold text-[#0b1633]">✓ Tuya{r.picked ? <span className="font-normal opacity-60"> · toca para quitar</span> : null}</p>
        ) : taken ? (
          <p className="mt-1.5 truncate rounded-md bg-black/40 px-2 py-0.5 text-center text-[12px] font-semibold text-white">🙋 {r.takenBy.map((n) => n.replace(' (hoy)', '')).join(', ')}</p>
        ) : (
          <p className="mt-1.5 text-center text-[11.5px] text-[#9fb3dc]">Libre</p>
        )}
      </button>
    )
  }

  return (
    <main className="cleaner-app keep-white min-h-screen bg-[#0b1633] px-4 pb-16 pt-6 text-[#eaf0fb]">
      <div className="mx-auto max-w-md">
        <div className="flex items-center justify-between">
          <p className="text-[13px] uppercase tracking-[.18em] text-[#9fb3dc]">{data?.hotelLabel ?? data?.hotel ?? ''} · {data?.roleLabel ?? (data?.canPick === false ? 'Mantenimiento' : 'Limpieza')}{data ? ` · ${data.staff.name.split(' ')[0]}` : ''}</p>
          <button onClick={signOut} className="text-[13px] text-[#9fb3dc] underline">Cerrar sesión</button>
        </div>
        <h1 className="mt-1 text-[26px] font-bold text-white">Hotel hoy</h1>
        {data && data.hotels.length > 1 && <p className="text-[13px] text-[#9fb3dc]">Llegadas y salidas de {data.hotels.join(' y ')}</p>}
        <CleanerTabs active="hotel" />

        {error && <p className="mt-4 rounded-xl bg-red-500/15 px-4 py-2 text-[14px] text-red-200">{error}</p>}
        {flash && <p className="mt-4 rounded-xl bg-white/10 px-4 py-2 text-[14px] text-white" onClick={() => setFlash(null)}>{flash}</p>}
        {!data && !error && <p className="mt-6 text-center text-[#cfdcff]">Cargando…</p>}

        {data && (
          <>
            <div className="mt-5 grid grid-cols-3 gap-2">
              {card('Llegadas', data.counts.arrivals, '#b9a4ff')}
              {card('Salidas', data.counts.departures, '#f6a35c')}
              {card('Huéspedes', data.counts.inHouse, '#8fb4ff')}
              {card('Por limpiar', data.counts.toClean, '#f0b548')}
              {card('Limpias', `${data.counts.clean}/${data.counts.total}`, '#3ccf8a')}
              {!simple && card('En turno', data.onShift.length, '#7be8b4')}
            </div>
            {!simple && data.onShift.length > 0 && <p className="mt-2 text-[13px] text-[#9fb3dc]">En turno: {data.onShift.join(', ')}</p>}

            {simple && (data.requests ?? []).length > 0 && (
              <section className="mt-6">
                <h2 className="mb-2 text-[17px] font-semibold text-white">Solicitudes de huéspedes</h2>
                <div className="space-y-2">
                  {(data.requests ?? []).map((q) => (
                    <div key={q.id} className={`rounded-2xl border p-4 ${q.status === 'accepted' ? 'border-emerald-400/40 bg-emerald-500/10' : 'border-amber-400/40 bg-amber-500/10'}`}>
                      <p className={`text-[13px] ${q.status === 'accepted' ? 'text-emerald-200/90' : 'text-amber-200/80'}`}>
                        {q.info_only ? 'Aviso' : q.status === 'accepted' ? '✓ Tuya' : 'Nueva'}{q.room_name ? <> · <span className="font-bold text-[#ff6b6b]">#{q.room_name}</span></> : ''}
                      </p>
                      <p className="mt-1 text-[16px] text-white">{q.summary}</p>
                      {q.status === 'notified' ? (
                        <button disabled={busy !== null} onClick={() => post({ action: 'accept', requestId: q.id }, '✓ Solicitud aceptada.')} className="mt-3 w-full rounded-xl bg-[#5b95f5] py-3 text-[16px] font-bold text-white disabled:opacity-50">{q.info_only ? 'OK' : 'Acepto'}</button>
                      ) : (
                        <button disabled={busy !== null} onClick={() => post({ action: 'done', requestId: q.id }, '✓ Listo. Avisamos al huésped.')} className="mt-3 w-full rounded-xl bg-emerald-500 py-3 text-[16px] font-bold text-white disabled:opacity-50">Listo - avisar al huésped</button>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="mt-6">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-[17px] font-semibold text-white">Llegadas</h2>
                {dayToggle(arrDay, setArrDay)}
              </div>
              {data.arrivals[arrDay].length === 0 && <p className="text-[14px] text-[#9fb3dc]">Nadie llega {arrDay === 'today' ? 'hoy' : 'mañana'}.</p>}
              <div className="divide-y divide-[#8fb4ff]/15 rounded-2xl border border-[#8fb4ff]/20 bg-[#16285c]/40">
                {data.arrivals[arrDay].map((a, i) => (
                  <div key={i} className="px-4 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-[15px] text-white">{a.guest}</p>
                      <p className="text-[13px] text-[#9fb3dc]">{hotelTag(a.hotel)}{roomLabel(a.room, a.hotel === data.hotel)}{a.time ? ` · llega ${a.time}` : ''}</p>
                    </div>
                    {arrDay === 'today' && a.canCheckIn && (
                      <span className={`shrink-0 rounded-full px-2.5 py-1 text-[12px] font-semibold ${a.in ? 'bg-emerald-500/20 text-emerald-200' : a.ready ? 'bg-violet-500/20 text-violet-200' : a.ready === null ? 'bg-amber-500/20 text-amber-200' : 'bg-red-500/20 text-red-200'}`}>
                        {a.in ? 'Ya llegó' : a.ready ? 'Lista' : a.ready === null ? 'Por llegar' : 'Sin limpiar'}
                      </span>
                    )}
                  </div>
                  {arrDay === 'today' && a.canCheckIn && !a.in && (
                    a.roomAssigned && a.ready === false ? (
                      <p className="mt-2 rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-200">
                        Habitación sin limpiar — márcala «Limpia y lista» antes del check-in.
                      </p>
                    ) : a.roomAssigned ? (
                      <button disabled={busy !== null} onClick={() => doCheckIn(a)} className="mt-2 w-full rounded-xl bg-[#5b95f5] py-2.5 text-[15px] font-bold text-white disabled:opacity-50">
                        {busy === a.reservationID ? 'Haciendo check-in…' : 'Hacer check-in'}
                      </button>
                    ) : (
                      <p className="mt-1.5 text-[12px] text-amber-200">Sin habitación asignada — la administración debe asignarla antes del check-in.</p>
                    )
                  )}
                  </div>
                ))}
              </div>
            </section>

            <section className="mt-6">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-[17px] font-semibold text-white">Salidas</h2>
                {dayToggle(depDay, setDepDay)}
              </div>
              {data.departures[depDay].length === 0 && <p className="text-[14px] text-[#9fb3dc]">Nadie sale {depDay === 'today' ? 'hoy' : 'mañana'}.</p>}
              <div className="divide-y divide-[#8fb4ff]/15 rounded-2xl border border-[#8fb4ff]/20 bg-[#16285c]/40">
                {data.departures[depDay].map((d, i) => (
                  <div key={i} className="flex items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-[15px] text-white">{d.guest}</p>
                      <p className="text-[13px] text-[#9fb3dc]">{hotelTag(d.hotel)}{roomLabel(d.room, d.hotel === data.hotel)}</p>
                    </div>
                    {depDay === 'today' && !d.statusKnown && d.hotel !== data.hotel && (
                      <span className={`shrink-0 rounded-full px-2.5 py-1 text-[12px] font-semibold ${d.out ? 'bg-amber-500/20 text-amber-200' : 'bg-white/10 text-[#cfdcff]'}`}>
                        {d.out ? 'Ya salió' : 'Todavía dentro'}
                      </span>
                    )}
                    {depDay === 'today' && d.statusKnown && (
                      <span className={`shrink-0 rounded-full px-2.5 py-1 text-[12px] font-semibold ${d.doneToday ? 'bg-emerald-500/20 text-emerald-200' : d.out ? 'bg-amber-500/20 text-amber-200' : 'bg-white/10 text-[#cfdcff]'}`}>
                        {d.doneToday ? 'Limpia' : d.out ? 'Ya salió · limpiar' : 'Todavía dentro'}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </section>

            {data.rooms.length > 0 && (
            <section className="mt-6">
              <h2 className="text-[17px] font-semibold text-white">Habitaciones · {data.hotel}</h2>
              {simple ? <p className="mb-2 text-[12.5px] text-[#9fb3dc]">Toca una habitación cuando la termines de limpiar.</p>
                : data.canPick !== false && <p className="mb-2 text-[12.5px] text-[#9fb3dc]">Toca una habitación para añadirla a tus tareas.</p>}
              <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-[#cfdcff]">
                <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-red-400" />Completa</span>
                <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-amber-300" />Media</span>
                <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-emerald-400" />Lista</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {data.rooms.map(roomButton)}
              </div>
            </section>
            )}

            {/* Sister hotels (Lalo): their houses work the same way (pick, clean, give back). */}
            {(data.houses ?? []).map((g) => (
              <section key={g.hotelTenantId} className="mt-6">
                <h2 className="text-[17px] font-semibold text-white">Habitaciones · {g.hotel}</h2>
                {data.canPick !== false && <p className="mb-2 text-[12.5px] text-[#9fb3dc]">Toca una casa para añadirla a tus tareas.</p>}
                <div className="grid grid-cols-2 gap-2">{g.rooms.map(roomButton)}</div>
              </section>
            ))}
          </>
        )}
      </div>
      {openRoom && (() => {
        const r = openRoom
        const list = checklistFor(r)
        const done = roomColor(r) === 'green'
        const all = ticked.size === list.length
        return (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-3 sm:items-center" onClick={() => setOpenRoom(null)}>
            <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-white/15 bg-[#0d1424] p-4" onClick={(e) => e.stopPropagation()}>
              <p className="text-[13px] text-[#9fb3dc]">{COLOR[roomColor(r)].label} · {OCC[r.occupancy] ?? r.occupancy}</p>
              <p className="mt-1 text-[20px] font-bold text-white">Habitación {r.name.replace(/^Room\s*/i, '')}</p>
              {r.guest && <p className="text-[14px] text-[#cfdcff]">{r.guest}</p>}
              {done ? (
                <p className="mt-3 rounded-xl bg-emerald-500/15 px-3 py-3 text-[15px] text-emerald-200">✓ Ya está limpia y lista.</p>
              ) : (
                <>
                  {list.length > 0 && (
                    <ul className="mt-3 space-y-2">
                      {list.map((item, i) => (
                        <li key={i}>
                          <button onClick={() => { const n = new Set(ticked); if (n.has(i)) n.delete(i); else n.add(i); setTicked(n) }}
                            className={`flex w-full items-center gap-3 rounded-xl border px-3 py-3 text-left text-[16px] ${ticked.has(i) ? 'border-emerald-400/50 bg-emerald-500/15 text-white' : 'border-white/15 bg-white/5 text-[#eaf0fb]'}`}>
                            <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${ticked.has(i) ? 'border-emerald-300 bg-emerald-500 text-white' : 'border-white/30'}`}>{ticked.has(i) ? '✓' : ''}</span>
                            {item}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <button disabled={!all || busy !== null}
                    onClick={() => { setOpenRoom(null); post({ action: 'clean', roomId: r.id, ...(list.length ? { checklist: `${list.length}/${list.length} ✓ ${list.join(' · ')}` } : {}) }, `✓ Habitación ${r.name} limpia y lista.`) }}
                    className="mt-4 w-full rounded-xl bg-emerald-500 py-3 text-[17px] font-bold text-white disabled:opacity-40">
                    {all ? '✓ Limpia y lista' : `Faltan ${list.length - ticked.size}`}
                  </button>
                </>
              )}
              <button onClick={() => setOpenRoom(null)} className="mt-2 w-full py-2 text-[14px] text-[#9fb3dc]">Cerrar</button>
            </div>
          </div>
        )
      })()}
      {confirmDialog}
    </main>
  )
}
