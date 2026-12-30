'use client'

import { useCallback, useEffect, useState } from 'react'
import { visibleInterval } from '@/lib/visible-interval'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { swrClear, swrFetch, swrGet, swrRefresh } from '@/lib/cleaner-cache'
import CleanerTabs from '@/components/cleaning/CleanerTabs'
import { useConfirm } from '@/components/cleaning/useConfirm'

interface Stay { guestName: string; status: string; end: string }
interface Room {
  id: string
  name: string
  occupancy: string
  need: 'checkout' | 'full' | 'half' | 'none'
  doneToday: boolean
  declinedToday: boolean
  clean: boolean
  departure: Stay | null
  arrival: Stay | null
  stay: Stay | null
  requests: { id: string; summary: string }[]
  readyGuest: 'arrival' | 'stay' | null
  notified: boolean
  /** Taken from the pot (or handed over) today — can be given back. */
  picked?: boolean
  /** Set for a sister hotel's house (Lalo). */
  hotelTenantId?: string
  hotel?: string
}
interface Req { id: string; code: string; room_name: string | null; summary: string; status: 'notified' | 'accepted'; created_at: string; info_only?: boolean }
type TaskKind = 'room_check' | 'half' | 'full' | 'request'
interface Task { id: string; room_id: string; room_name: string | null; kind: TaskKind; status: 'open' | 'done' | 'pending' | 'rejected'; created_at: string; done_at: string | null; decided_by: string | null; note?: string | null }
interface PickRoom { id: string; name: string; mine: boolean; owners: string[]; hotelTenantId?: string; hotel?: string }
interface HelpRequest { id: string; room_name: string | null; kind: TaskKind; staff_name: string | null; created_at: string }
const TASK_KINDS: { key: TaskKind; label: string; icon: string }[] = [
  { key: 'room_check', label: 'Room check', icon: '👀' },
  { key: 'half', label: 'Media limpieza', icon: '🧽' },
  { key: 'full', label: 'Limpieza completa', icon: '🛏' },
  { key: 'request', label: 'Pedido de huésped', icon: '🙋' },
]
const REQUEST_QUICK = ['Toallas', 'Almohadas', 'Sábanas', 'Papel de baño', 'Jabón']
const taskLabel = (k: TaskKind) => TASK_KINDS.find((t) => t.key === k)?.label ?? k

interface Data {
  checklists?: { checkout: string[]; full: string[]; half: string[] }
  hotel: string
  timezone: string
  staff: { name: string; clockedIn: boolean; clockedInAt: string | null; hasRooms: boolean }
  rooms: Room[]
  roomsError: string | null
  requests: Req[]
  tasks: Task[]
  allRooms: PickRoom[]
  helpRequests: HelpRequest[]
  role?: 'maintenance'
  maintTasks?: MaintTask[]
  hotelLabel?: string
  roleLabel?: string
}

interface MaintTask { id: string; task_code: string; title: string; description: string | null; location: string | null; priority: string; status: string; due_at: string | null; paused: boolean | null; completed_at: string | null; unassigned?: boolean }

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
  // Escalón has no «Mis tareas»: everything is on Hotel hoy.
  useEffect(() => { if (document.documentElement.dataset.brand === 'escalon') router.replace('/cleaner/hotel') }, [router])
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [confirmDialog, ask] = useConfirm()
  const [addRoom, setAddRoom] = useState<PickRoom | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [addKind, setAddKind] = useState<TaskKind | null>(null)
  const [reqNote, setReqNote] = useState('')
  const [maintRoom, setMaintRoom] = useState<Room | null>(null)
  const [checkRoom, setCheckRoom] = useState<Room | null>(null)
  const [ticked, setTicked] = useState<Set<number>>(new Set())
  const [maintOther, setMaintOther] = useState('')
  const [maintBusy, setMaintBusy] = useState(false)

  // Checklist for a room's clean today (her own hotel's lists; a stay-over room without a scheduled clean uses the half list).
  const checklistFor = (r: Room): string[] => {
    if (r.hotelTenantId) return []
    const c = data?.checklists
    if (!c) return []
    return r.need === 'checkout' ? c.checkout : r.need === 'full' ? c.full : r.need === 'half' ? c.half : r.occupancy === 'occupied' ? c.half : c.checkout
  }

  const load = useCallback(async () => {
    try {
      setData(await swrFetch('/api/cleaner'))
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar')
    }
  }, [])

  useEffect(() => {
    const c = swrGet<Data>('/api/cleaner')
    if (c) setData(c)
    load()
    const t = visibleInterval(load, 15000)
    return () => t()
  }, [load])

  async function act(action: string, extra: Record<string, string | undefined> = {}) {
    setBusy(action + (extra.roomId ?? extra.requestId ?? extra.taskId ?? ''))
    try {
      const res = await fetch('/api/cleaner', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...extra }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) setError(json.error ?? 'Algo salió mal')
      else swrRefresh('/api/cleaner?view=hotel')
    } catch {
      setError('Sin conexión')
    }
    setBusy(null)
    load()
  }


  async function sendMaint(issue: string) {
    const room = maintRoom
    if (!room || !issue.trim() || maintBusy) return
    setMaintBusy(true)
    try {
      const res = await fetch('/api/cleaner', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'maint_help', roomName: room.name, hotelTenantId: room.hotelTenantId, need: issue.trim() }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) setNotice(json.error ?? 'No se pudo enviar. Intenta de nuevo.')
      else setNotice(json.duplicate ? 'Esa solicitud ya estaba enviada a mantenimiento.' : `🔧 Listo: avisamos a mantenimiento (${issue.trim()} · habitación ${room.name}). Quien acepte la tarea te lo hará saber.`)
    } catch {
      setNotice('Sin conexión')
    }
    setMaintBusy(false)
    setMaintRoom(null)
    setMaintOther('')
  }

  async function signOut() {
    // Open tasks (or a guest request she accepted) must be finished first — signing out stops her notifications.
    const openTasks = data?.tasks.filter((t) => t.status === 'open').length ?? 0
    const openReqs = data?.requests.filter((q) => q.status === 'accepted' && !q.info_only).length ?? 0
    if (openTasks + openReqs > 0) {
      setNotice(`No puedes cerrar sesión: te falta terminar ${openTasks + openReqs === 1 ? '1 tarea' : `${openTasks + openReqs} tareas`}. Márcala${openTasks + openReqs === 1 ? '' : 's'} como hecha${openTasks + openReqs === 1 ? '' : 's'} en «Mis tareas» (o bórralas si no las harás).`)
      window.scrollTo({ top: 0, behavior: 'smooth' })
      return
    }
    swrClear(); await createClient().auth.signOut()
    router.push('/login')
    router.refresh()
  }

  const time = (iso: string | null) =>
    iso && data ? new Intl.DateTimeFormat('es-MX', { timeZone: data.timezone, hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(iso)) : ''

  async function addTask(kind: TaskKind, requestedBy: 'guest' | 'office', note?: string) {
    if (!addRoom) return
    const room = addRoom
    setAddOpen(false)
    setAddRoom(null)
    setAddKind(null)
    setReqNote('')
    setBusy('add_task')
    setNotice(null)
    try {
      const res = await fetch('/api/cleaner', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'add_task', roomId: room.id, roomName: room.name, kind, requestedBy, note, hotelTenantId: room.hotelTenantId }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) setNotice(json.error ?? 'No se pudo añadir la tarea')
      else if (json.pending) setNotice(`La habitación #${room.name} es de ${(json.ownerNames ?? []).join(' / ') || 'otra compañera'}. Le pedimos permiso — la tarea será tuya cuando acepte.`)
    } catch {
      setNotice('Sin conexión')
    }
    setBusy(null)
    load()
  }

  async function clockClick() {
    if (on) {
      // Leaving with a guest request she accepted but didn't mark done: ask about each one first.
      const open = data?.requests.filter((q) => q.status === 'accepted') ?? []
      let unfinished = 0
      for (const q of open) {
        const done = await ask(
          `Antes de salir: ¿terminaste la solicitud #${q.code}${q.room_name ? ` (habitación #${q.room_name})` : ''} — «${q.summary}»?`,
          { yes: 'Sí, terminé', no: 'No terminé' }
        )
        if (done) await act('done', { requestId: q.id })
        else unfinished++
      }
      const msg = unfinished
        ? `${unfinished === 1 ? 'La solicitud sin terminar se enviará' : 'Las solicitudes sin terminar se enviarán'} a tus compañeras. ¿Registrar tu salida?`
        : '¿Registrar tu salida? Ya no recibirás solicitudes.'
      if (await ask(msg)) act('clock_out')
    } else act('clock_in')
  }

  if (!data) {
    return (
      <main className="cleaner-app keep-white flex min-h-screen items-center justify-center bg-[#0b1633] p-6 text-center text-[#cfdcff]">
        <div>
          <p>{error ?? 'Cargando…'}</p>
          {error && <button onClick={signOut} className="mt-4 underline">Cerrar sesión</button>}
        </div>
      </main>
    )
  }

  // Maintenance login: their maintenance tasks, with the same three answers as the WhatsApp buttons.
  if (data.role === 'maintenance') {
    const open = (data.maintTasks ?? []).filter((t) => !t.completed_at && t.status !== 'done')
    const done = (data.maintTasks ?? []).filter((t) => t.completed_at || t.status === 'done')
    const STATUS: Record<string, string> = { scheduled: 'Pendiente', waiting: 'Esperando respuesta', in_progress: 'En proceso' }
    return (
      <main className="cleaner-app keep-white min-h-screen bg-[#0b1633] px-4 pb-16 pt-6 text-[#eaf0fb]">
        {confirmDialog}
        <div className="mx-auto max-w-md">
          <div className="flex items-center justify-between">
            <p className="text-[13px] uppercase tracking-[.18em] text-[#9fb3dc]">{data.hotelLabel ?? data.hotel} · Mantenimiento · {data.staff.name.split(' ')[0]}</p>
            <button onClick={signOut} className="text-[13px] text-[#9fb3dc] underline">Cerrar sesión</button>
          </div>
          <h1 className="mt-1 text-[26px] font-bold text-white">Hola, {data.staff.name.split(' ')[0]}</h1>
          <CleanerTabs active="feed" />
          {error && <p className="mt-4 rounded-xl bg-red-500/15 px-4 py-2 text-[14px] text-red-200">{error}</p>}
          <section className="mt-6">
            <h2 className="mb-2 text-[17px] font-semibold text-white">Tus tareas de mantenimiento</h2>
            {open.length === 0 && <p className="text-[14px] text-[#9fb3dc]">No tienes tareas abiertas. 🙌</p>}
            <div className="space-y-3">
              {open.map((t) => (
                <div key={t.id} className={`rounded-2xl border p-4 ${t.priority === 'urgent' ? 'border-red-400/50 bg-red-500/[0.08]' : 'border-[#8fb4ff]/35 bg-[#16285c]/70'}`}>
                  <p className="text-[13px] text-[#9fb3dc]">
                    #{t.task_code}{t.location ? ` · ${t.location}` : ''} · {t.paused ? 'En pausa' : STATUS[t.status] ?? t.status}{t.priority === 'urgent' ? ' · 🔴 Urgente' : ''}
                  </p>
                  <p className="mt-1 text-[17px] font-semibold text-white">{t.title}</p>
                  {t.description && <p className="mt-1 text-[14px] text-[#cfdcff]">{t.description}</p>}
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    {(t.unassigned || (t.status !== 'in_progress' && !t.paused)) && (
                      <button disabled={busy !== null} onClick={() => act('maint', { taskId: t.id, kind: 'accept' })} className="col-span-2 rounded-xl bg-[#5b95f5] py-3 text-[16px] font-bold text-white disabled:opacity-50">
                        {busy === 'maint' + t.id ? 'Guardando…' : 'Acepto'}
                      </button>
                    )}
                    {!t.paused && !t.unassigned && (
                      <button
                        disabled={busy !== null}
                        onClick={async () => { if (await ask(`¿Necesitas ayuda con la tarea #${t.task_code}? Se la pasamos a otra persona.`)) act('maint', { taskId: t.id, kind: 'help' }) }}
                        className="rounded-xl border border-amber-300/50 py-3 text-[15px] font-semibold text-amber-200 disabled:opacity-50"
                      >
                        Necesito ayuda
                      </button>
                    )}
                    {!t.unassigned && <button
                      disabled={busy !== null}
                      onClick={async () => { if (await ask(`¿Terminaste la tarea #${t.task_code}?`)) act('maint', { taskId: t.id, kind: 'done' }) }}
                      className={`rounded-xl bg-emerald-500 py-3 text-[16px] font-bold text-white disabled:opacity-50 ${t.paused ? 'col-span-2' : ''}`}
                    >
                      Terminado
                    </button>}
                  </div>
                </div>
              ))}
            </div>
          </section>
          {done.length > 0 && (
            <section className="mt-6">
              <h2 className="mb-2 text-[15px] font-semibold text-[#cfdcff]">Terminadas hoy</h2>
              <div className="space-y-2">
                {done.map((t) => (
                  <p key={t.id} className="rounded-xl border border-emerald-400/20 bg-emerald-500/[0.05] px-4 py-2 text-[14px] text-emerald-100">✓ #{t.task_code} · {t.title}</p>
                ))}
              </div>
            </section>
          )}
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
            {r.hotel && <p className="text-[11px] font-semibold uppercase tracking-wide text-[#9be0a9]">{r.hotel}</p>}
            <p className="text-[13px] text-[#9fb3dc]">{OCC[r.occupancy] ?? r.occupancy}{guest ? ` · ${guest}` : ''}</p>
            <button
              disabled={busy !== null || !on}
              onClick={() => { setMaintOther(''); setMaintRoom(r) }}
              className="mt-2 rounded-lg border border-white/20 bg-white/5 px-2.5 py-1 text-[12px] font-semibold text-[#cfdcff] disabled:opacity-40"
            >
              🔧 Mantenimiento
            </button>
          </div>
          <span className={`rounded-full px-3 py-1 text-[13px] font-semibold ${r.clean ? 'bg-emerald-500/20 text-emerald-200' : 'bg-red-500/20 text-red-200'}`}>
            {r.clean ? '● Limpia' : '● Sucia'}
          </span>
        </div>
        <p className="mt-2 text-[15px] text-[#eaf0fb]">{r.declinedToday ? '🚫 No quiso limpieza hoy' : r.doneToday ? '✓ Hecha hoy' : NEED[r.need]}</p>
        {r.requests.map((q) => <p key={q.id} className="mt-1 text-[13px] text-amber-200">🧻 {q.summary}</p>)}
        {pending && (
          <button
            disabled={busy !== null || !on}
            onClick={() => {
              // A checklist for this kind of clean: tick it first.
              const list = checklistFor(r)
              if (list.length) { setTicked(new Set()); setCheckRoom(r) }
              else act('clean', { roomId: r.id, hotelTenantId: r.hotelTenantId })
            }}
            className="mt-3 w-full rounded-xl bg-emerald-500 py-3 text-[17px] font-bold text-white active:scale-[.99] disabled:opacity-40"
          >
            {busy === 'clean' + r.id ? 'Guardando…' : '✓ Limpia y lista'}
          </button>
        )}
        {pending && (
          <button
            disabled={busy !== null || !on}
            onClick={async () => { if (await ask(`¿El huésped de la habitación ${r.name} no quiso limpieza? La habitación queda lista sin registrar limpieza.`)) act('declined', { roomId: r.id, hotelTenantId: r.hotelTenantId }) }}
            className="mt-2 w-full rounded-xl border border-white/15 py-2 text-[14px] font-semibold text-[#cfdcff] disabled:opacity-40"
          >
            No quiso limpieza
          </button>
        )}
        {r.picked && (
          <button
            disabled={busy !== null}
            onClick={async () => { if (await ask(`¿Devolver la habitación #${r.name}? Volverá a la lista de habitaciones para que otra persona la tome.`)) act('return_room', { roomId: r.id, hotelTenantId: r.hotelTenantId }) }}
            className="mt-2 w-full py-1.5 text-[13px] text-[#9fb3dc] underline disabled:opacity-40"
          >
            Devolver habitación
          </button>
        )}
        {!pending && r.readyGuest && (
          r.notified ? (
            <p className="mt-2 text-[14px] text-emerald-200">✓ Huésped avisado</p>
          ) : (
            <button
              disabled={busy !== null || !on}
              onClick={() => act('notify', { roomId: r.id, hotelTenantId: r.hotelTenantId })}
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
    <main className="cleaner-app keep-white min-h-screen bg-[#0b1633] px-4 pb-16 pt-6 text-[#eaf0fb]">
      <div className="mx-auto max-w-md">
        <div className="flex items-center justify-between">
          <p className="text-[13px] uppercase tracking-[.18em] text-[#9fb3dc]">{data.hotelLabel ?? data.hotel} · Limpieza · {data.staff.name.split(' ')[0]}</p>
          <button onClick={signOut} className="text-[13px] text-[#9fb3dc] underline">Cerrar sesión</button>
        </div>
        <h1 className="mt-1 text-[26px] font-bold text-white">Hola, {data.staff.name.split(' ')[0]}</h1>
        <CleanerTabs active="feed" />

        <button
          disabled={busy !== null}
          onClick={clockClick}
          className={`mt-5 w-full rounded-2xl py-5 text-[22px] font-bold shadow-lg active:scale-[.99] disabled:opacity-60 ${on ? 'bg-emerald-500 text-white' : 'bg-[#4a7fe0] text-white'}`}
        >
          {busy?.startsWith('clock') ? '…' : on ? '✓ Registrada' : (
            <>
              {`Bienvenida a ${data.hotel}`}
              <span className="mt-0.5 block text-[12.5px] font-normal opacity-80">Haz click para activar</span>
            </>
          )}
        </button>
        <p className="mt-2 flex items-center justify-center gap-2 text-center text-[14px] text-[#cfdcff]">
          <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${on ? 'bg-emerald-400' : 'bg-slate-400'}`} />
          {on ? `Disponible - recibes solicitudes desde las ${time(data.staff.clockedInAt)}` : 'No disponible - no recibes solicitudes.'}
        </p>
        {on && <p className="mt-1 text-center text-[12px] text-[#9fb3dc]">Toca «Registrada» para registrar tu salida.</p>}

        {error && <p className="mt-4 rounded-xl bg-red-500/15 px-4 py-2 text-[14px] text-red-200">{error}</p>}

        {data.requests.length > 0 && (
          <section className="mt-6">
            <h2 className="mb-2 text-[17px] font-semibold text-white">Solicitudes de huéspedes</h2>
            <div className="space-y-3">
              {data.requests.map((q) => (
                <div key={q.id} className={`rounded-2xl border p-4 ${q.status === 'accepted' ? 'border-emerald-400/40 bg-emerald-500/10' : 'border-amber-400/40 bg-amber-500/10'}`}>
                  <p className={`text-[13px] ${q.status === 'accepted' ? 'text-emerald-200/90' : 'text-amber-200/80'}`}>
                    {q.info_only ? 'ℹ️ Aviso' : q.status === 'accepted' ? '✓ Tuya' : 'Nueva - la primera en aceptar se la lleva'} · #{q.code}{q.room_name ? <> · <span className="font-bold text-red-400">#{q.room_name}</span></> : ''}
                  </p>
                  <p className="mt-1 text-[16px] text-white">{q.summary}</p>
                  {q.status === 'notified' ? (
                    <button disabled={busy !== null} onClick={() => act('accept', { requestId: q.id })} className="mt-3 w-full rounded-xl bg-[#5b95f5] py-3 text-[16px] font-bold text-white disabled:opacity-50">
                      {q.info_only ? 'OK' : 'Acepto'}
                    </button>
                  ) : (
                    <button disabled={busy !== null} onClick={() => act('done', { requestId: q.id })} className="mt-3 w-full rounded-xl bg-emerald-500 py-3 text-[16px] font-bold text-white disabled:opacity-50">
                      Listo - avisar al huésped
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="mt-6">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-[17px] font-semibold text-white">Tus habitaciones hoy</h2>
            {data.allRooms.length > 0 && (
              <button
                disabled={!on || busy !== null}
                onClick={() => { setAddRoom(null); setAddKind(null); setAddOpen(true) }}
                className="rounded-full border border-[#8fb4ff]/40 bg-[#16285c] px-3.5 py-1.5 text-[14px] font-semibold text-white disabled:opacity-40"
              >
                + Tareas
              </button>
            )}
          </div>
          {notice && (
            <p className="mb-3 rounded-xl bg-white/10 px-4 py-2.5 text-[14px] text-white" onClick={() => setNotice(null)}>{notice}</p>
          )}
          {data.helpRequests.length > 0 && (
            <div className="mb-3 space-y-2">
              {data.helpRequests.map((h) => (
                <div key={h.id} className="rounded-2xl border border-amber-400/40 bg-amber-500/10 p-4">
                  <p className="text-[13px] text-amber-200">🤝 Solicitud de ayuda</p>
                  <p className="mt-1 text-[16px] text-white"><b>{h.staff_name}</b> quiere encargarse de <b>{taskLabel(h.kind)}</b> en la habitación <b>#{h.room_name}</b>.</p>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <button disabled={busy !== null} onClick={() => act('transfer_reject', { taskId: h.id })} className="rounded-xl bg-white/10 py-3 text-[15px] font-semibold text-white disabled:opacity-50">Rechazar</button>
                    <button disabled={busy !== null} onClick={() => act('transfer_accept', { taskId: h.id })} className="rounded-xl bg-emerald-500 py-3 text-[15px] font-bold text-white disabled:opacity-50">Aceptar</button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {data.tasks.length > 0 && (
            <div className="mb-3 space-y-2">
              {data.tasks.map((t) => (
                <div key={t.id} className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 ${t.status === 'done' ? 'border-emerald-400/20 bg-emerald-500/[0.05]' : t.status === 'pending' ? 'border-amber-400/30 bg-amber-500/[0.06]' : t.status === 'rejected' ? 'border-red-400/20 bg-red-500/[0.05] opacity-70' : 'border-[#8fb4ff]/35 bg-[#16285c]/70'}`}>
                  <div className="min-w-0">
                    <p className="text-[16px] font-semibold text-white">#{t.room_name} · {taskLabel(t.kind)}{t.note ? `: ${t.note}` : ''}</p>
                    <p className={`text-[12px] ${t.status === 'pending' ? 'text-amber-200' : t.status === 'rejected' ? 'text-red-300' : 'text-[#9fb3dc]'}`}>
                      {t.status === 'done'
                        ? `✓ Hecha ${time(t.done_at)}`
                        : t.status === 'pending'
                          ? `⏳ Esperando permiso de ${data.allRooms.find((r) => r.id === t.room_id)?.owners.join(' / ') || 'la compañera'}`
                          : t.status === 'rejected'
                            ? `✗ ${t.decided_by ?? 'La compañera'} no aceptó`
                            : `Añadida ${time(t.created_at)}`}
                    </p>
                  </div>
                  {(t.status === 'open' || t.status === 'pending') && (
                    <button
                      disabled={busy !== null}
                      onClick={async () => { if (await ask(`¿Borrar «${taskLabel(t.kind)}» en #${t.room_name}?`)) act('task_delete', { taskId: t.id }) }}
                      aria-label="Borrar tarea"
                      className="shrink-0 rounded-xl border border-white/15 px-3 py-2.5 text-[15px] text-[#cfdcff] disabled:opacity-40"
                    >
                      🗑
                    </button>
                  )}
                  {t.status === 'open' && (
                    <button
                      disabled={busy !== null || !on}
                      onClick={() => act('task_done', { taskId: t.id })}
                      className="shrink-0 rounded-xl bg-emerald-500 px-4 py-2.5 text-[15px] font-bold text-white disabled:opacity-40"
                    >
                      {busy === 'task_done' + t.id ? '…' : '✓ Hecha'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          {!data.staff.hasRooms && <p className="text-[15px] text-[#cfdcff]">Todavía no tienes habitaciones hoy. Ve a «Hotel hoy» y toca las habitaciones que vas a limpiar.</p>}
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

      {confirmDialog}

      {checkRoom && (() => {
        const list = checklistFor(checkRoom)
        const all = ticked.size === list.length
        return (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-3 sm:items-center" onClick={() => setCheckRoom(null)}>
            <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-white/15 bg-[#0d1424] p-4" onClick={(e) => e.stopPropagation()}>
              <p className="text-[13px] text-[#9fb3dc]">Lista de limpieza</p>
              <p className="mt-1 text-[20px] font-bold text-white">Habitación {checkRoom.name}</p>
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
              <button disabled={!all || busy !== null}
                onClick={() => { const r = checkRoom; setCheckRoom(null); act('clean', { roomId: r.id, hotelTenantId: r.hotelTenantId, checklist: `${list.length}/${list.length} ✓ ${list.join(' · ')}` }) }}
                className="mt-4 w-full rounded-xl bg-emerald-500 py-3 text-[17px] font-bold text-white disabled:opacity-40">
                {all ? '✓ Limpia y lista' : `Faltan ${list.length - ticked.size}`}
              </button>
              <button onClick={() => setCheckRoom(null)} className="mt-2 w-full py-2 text-[14px] text-[#9fb3dc]">Cancelar</button>
            </div>
          </div>
        )
      })()}

      {maintRoom && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center" onClick={() => !maintBusy && setMaintRoom(null)}>
          <div className="w-full max-w-sm rounded-2xl border border-white/15 bg-[#0f1f47] p-5" onClick={(e) => e.stopPropagation()}>
            <p className="text-[13px] uppercase tracking-wide text-[#9fb3dc]">🔧 Pedir ayuda a mantenimiento</p>
            <p className="mt-1 text-[20px] font-bold text-white">Habitación {maintRoom.name}</p>
            <p className="mt-1 text-[14px] text-[#9fb3dc]">¿Qué necesitas? Se avisa a todo el personal de mantenimiento disponible.</p>
            <div className="mt-4 grid gap-2">
              {['Fuga de agua', 'Focos nuevos', 'Limpiar ventilador', 'Mantenimiento al AC', 'Garrafón de agua'].map((o) => (
                <button key={o} disabled={maintBusy} onClick={() => sendMaint(o)} className="rounded-xl bg-white/10 py-3 text-[16px] font-semibold text-white active:scale-[.99] disabled:opacity-50">
                  {o}
                </button>
              ))}
              <div className="mt-1 rounded-xl border border-white/15 p-2">
                <input value={maintOther} onChange={(e) => setMaintOther(e.target.value)} placeholder="Otros: escribe qué necesitas" maxLength={160} className="w-full rounded-lg bg-white/10 px-3 py-2 text-[15px] text-white placeholder:text-[#9fb3dc]" />
                <button disabled={maintBusy || !maintOther.trim()} onClick={() => sendMaint(maintOther)} className="mt-2 w-full rounded-lg bg-[#5b95f5] py-2.5 text-[15px] font-bold text-white disabled:opacity-40">
                  {maintBusy ? 'Enviando…' : 'Enviar'}
                </button>
              </div>
            </div>
            <button disabled={maintBusy} onClick={() => setMaintRoom(null)} className="mt-3 w-full py-2 text-[14px] text-[#9fb3dc] underline">Cancelar</button>
          </div>
        </div>
      )}

      {addOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center" onClick={() => setAddOpen(false)}>
          <div className="w-full max-w-sm rounded-2xl border border-[#8fb4ff]/25 bg-[#13234d] p-5" onClick={(e) => e.stopPropagation()}>
            <p className="text-[20px] font-bold text-white">{addRoom ? (addRoom.hotelTenantId ? addRoom.name : `Habitación #${addRoom.name}`) : 'Nueva tarea'}</p>
            <p className="mb-4 text-[14px] text-[#9fb3dc]">
              {addRoom && addKind ? 'Último paso' : addRoom ? (addRoom.mine || !addRoom.owners.length ? '¿Qué tipo de tarea?' : `Es de ${addRoom.owners.join(' / ')} — le pediremos permiso. ¿Qué tipo de tarea?`) : '¿En qué habitación?'}
            </p>
            {addRoom && addKind === 'request' ? (
              <div className="space-y-2">
                <p className="rounded-xl bg-white/[0.06] px-4 py-3 text-[15px] text-white">🙋 Pedido de huésped en {addRoom.hotelTenantId ? addRoom.name : `#${addRoom.name}`}</p>
                <p className="pt-1 text-[15px] font-semibold text-white">¿Qué pidió el huésped?</p>
                <div className="flex flex-wrap gap-2">
                  {REQUEST_QUICK.map((q) => (
                    <button key={q} onClick={() => setReqNote(q)} className={`rounded-full border px-3.5 py-2 text-[15px] ${reqNote === q ? 'border-emerald-400 bg-emerald-500/20 text-white' : 'border-[#8fb4ff]/30 bg-[#16285c] text-[#cfdcff]'}`}>{q}</button>
                  ))}
                </div>
                <input value={reqNote} onChange={(e) => setReqNote(e.target.value)} maxLength={120} placeholder="Otro: escribe qué pidió" className="w-full rounded-xl border border-[#8fb4ff]/30 bg-[#0e1b3d] px-4 py-3 text-[16px] text-white placeholder:text-[#6f84b3]" />
                <button disabled={!reqNote.trim()} onClick={() => addTask('request', 'guest', reqNote.trim())} className="w-full rounded-xl bg-emerald-500 px-4 py-3.5 text-[17px] font-bold text-white disabled:opacity-40">Añadir tarea</button>
                <button onClick={() => { setAddKind(null); setReqNote('') }} className="w-full py-2 text-[14px] text-[#9fb3dc]">‹ Otro tipo de tarea</button>
              </div>
            ) : addRoom && addKind ? (
              <div className="space-y-2">
                <p className="rounded-xl bg-white/[0.06] px-4 py-3 text-[15px] text-white">
                  {TASK_KINDS.find((k) => k.key === addKind)?.icon} {taskLabel(addKind)} en {addRoom.hotelTenantId ? addRoom.name : `#${addRoom.name}`}
                </p>
                <p className="pt-1 text-[15px] font-semibold text-white">Confirma: ¿quién te pidió esta tarea?</p>
                <button onClick={() => addTask(addKind, 'guest')} className="w-full rounded-xl bg-emerald-500 px-4 py-3.5 text-left text-[17px] font-bold text-white">
                  🙋 Lo pidió el huésped
                </button>
                <button onClick={() => addTask(addKind, 'office')} className="w-full rounded-xl bg-[#4a7fe0] px-4 py-3.5 text-left text-[17px] font-bold text-white">
                  🏨 Lo pidió la administración
                </button>
                <button onClick={() => setAddKind(null)} className="w-full py-2 text-[14px] text-[#9fb3dc]">‹ Otro tipo de tarea</button>
              </div>
            ) : !addRoom ? (
              <div className="grid max-h-[55vh] grid-cols-3 gap-2 overflow-y-auto">
                {data.allRooms.map((r) => (
                  <button key={r.id} onClick={() => setAddRoom(r)} className={`rounded-xl border py-2.5 text-center ${r.mine ? 'border-emerald-400/50 bg-emerald-500/15' : 'border-[#8fb4ff]/30 bg-[#16285c]'}`}>
                    <span className={`block font-bold text-white ${r.hotelTenantId ? 'px-1 text-[13px] leading-tight' : 'text-[18px]'}`}>{r.hotelTenantId ? r.name : `#${r.name}`}</span>
                    <span className="block truncate px-1 text-[10.5px] text-[#9fb3dc]">{r.mine ? 'tuya' : r.owners.length ? `de ${r.owners.join(', ')}` : 'libre'}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="space-y-2">
                {TASK_KINDS.filter((k) => k.key !== 'room_check').map((k) => (
                  <button key={k.key} onClick={() => setAddKind(k.key)} className="w-full rounded-xl border border-[#8fb4ff]/30 bg-[#16285c] px-4 py-3.5 text-left text-[17px] font-semibold text-white">
                    {k.icon} {k.label}
                  </button>
                ))}
                <button onClick={() => setAddRoom(null)} className="w-full py-2 text-[14px] text-[#9fb3dc]">‹ Otra habitación</button>
              </div>
            )}
            <button onClick={() => setAddOpen(false)} className="mt-3 w-full rounded-xl bg-white/10 py-3 text-[15px] font-semibold text-white">Cancelar</button>
          </div>
        </div>
      )}
    </main>
  )
}
