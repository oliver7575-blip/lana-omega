'use client'

import { useRef } from 'react'

/**
 * Escalón seen from above (drone view). The jungle is the background; the areas on it (palapa, pool deck, pool,
 * garden, buildings…) are boxes the hotel can move, resize, rename, add and delete in "Shape areas" mode.
 * All positions are fractions 0–1 of the map (left→right, top→bottom); the map is 16:10.
 */
export const MAP_ASPECT = 100 / 62.5

export type AreaKind = 'palapa' | 'deck' | 'pool' | 'garden' | 'building' | 'bar' | 'lounge' | 'beach'
export interface MapArea { id: string; kind: AreaKind; label: string; x: number; y: number; w: number; h: number }

export const AREA_KINDS: { kind: AreaKind; name: string }[] = [
  { kind: 'palapa', name: 'Palapa' }, { kind: 'deck', name: 'Deck / terrace' }, { kind: 'pool', name: 'Pool' },
  { kind: 'garden', name: 'Garden' }, { kind: 'building', name: 'Building' }, { kind: 'bar', name: 'Bar' },
  { kind: 'lounge', name: 'Lounge' }, { kind: 'beach', name: 'Sand / beach' },
]

export const DEFAULT_AREAS: MapArea[] = [
  { id: 'palapa', kind: 'palapa', label: 'Palapa', x: 0.02, y: 0.048, w: 0.31, h: 0.44 },
  { id: 'deck', kind: 'deck', label: 'Pool deck', x: 0.02, y: 0.528, w: 0.31, h: 0.44 },
  { id: 'pool', kind: 'pool', label: 'Pool', x: 0.05, y: 0.568, w: 0.14, h: 0.36 },
  { id: 'garden', kind: 'garden', label: 'Garden', x: 0.35, y: 0.048, w: 0.265, h: 0.92 },
  { id: 'bldg-a', kind: 'building', label: 'Building A', x: 0.64, y: 0.048, w: 0.34, h: 0.424 },
  { id: 'bldg-b', kind: 'building', label: 'Building B', x: 0.64, y: 0.536, w: 0.34, h: 0.432 },
]

/** Default spots (centre, 0–1) when nothing has been dragged yet. */
export const DEFAULT_ROOM_SPOTS: Record<number, { x: number; y: number }> = {
  1: { x: 0.735, y: 0.17 }, 2: { x: 0.895, y: 0.17 }, 3: { x: 0.735, y: 0.355 }, 4: { x: 0.895, y: 0.355 },
  5: { x: 0.735, y: 0.66 }, 6: { x: 0.895, y: 0.66 }, 7: { x: 0.735, y: 0.845 }, 8: { x: 0.895, y: 0.845 },
}
const TABLE_SPOTS = [
  { x: 0.08, y: 0.17 }, { x: 0.175, y: 0.17 }, { x: 0.27, y: 0.17 },
  { x: 0.08, y: 0.37 }, { x: 0.175, y: 0.37 }, { x: 0.27, y: 0.37 },
  { x: 0.26, y: 0.63 }, { x: 0.26, y: 0.85 },
  { x: 0.42, y: 0.2 }, { x: 0.555, y: 0.2 }, { x: 0.42, y: 0.45 }, { x: 0.555, y: 0.45 },
  { x: 0.42, y: 0.7 }, { x: 0.555, y: 0.7 },
]
export const defaultTableSpot = (i: number) => TABLE_SPOTS[i] ?? { x: 0.36 + ((i * 0.07) % 0.26), y: 0.1 + ((Math.floor(i / 4) * 0.2) % 0.8) }

const LOOK: Record<AreaKind, React.CSSProperties> = {
  palapa: { background: 'var(--pos-area-palapa)', border: '1px solid var(--pos-area-palapa-line)' },
  deck: { background: 'var(--pos-area-deck)' },
  pool: {
    background: 'var(--pos-area-pool)',
    border: '1px solid var(--pos-area-pool-line)',
  },
  garden: { background: 'var(--pos-area-garden)' },
  building: { background: 'var(--pos-area-building)', border: '1.5px solid var(--pos-area-building-line)' },
  bar: { background: '#3a2e22', border: '1px solid #8c6a44' },
  lounge: { background: '#2f3a22', border: '1px solid rgba(var(--pos-accent-hi-rgb),.5)' },
  beach: { background: 'linear-gradient(#a8936a, #8f7b55)' },
}

/** The jungle background with a few trees. */
export default function SiteBackdrop() {
  const leaves = [
    [1, 2, 3.5], [33.5, 1.5, 2.2], [1, 61.5, 2.4], [32, 62, 1.8], [1, 31.7, 1.6], [33, 31.7, 1.4], [62.5, 31, 2.2],
    [98, 30.5, 2.2], [62, 61, 2.4], [98.5, 61.5, 2.5], [34, 18, 0.9], [34, 44, 1.0], [61.5, 10, 1.1], [61.5, 50, 1.1],
  ]
  return (
    <svg viewBox="0 0 100 62.5" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
      <rect width="100" height="62.5" style={{ fill: 'var(--pos-map-bg)' }} />
      {leaves.map(([x, y, r], i) => <ellipse key={i} cx={x} cy={y} rx={r} ry={r * 0.9} style={{ fill: i % 3 ? 'var(--pos-leaf-1)' : 'var(--pos-leaf-2)' }} />)}
    </svg>
  )
}

type Handle = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
const HANDLES: Handle[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']
const MIN = 0.03
const r3 = (v: number) => Math.round(v * 1000) / 1000

/**
 * The areas on the map. With `editing` on, an area can be dragged to move it and pulled at its edges or corners
 * to make it smaller or larger; tapping one selects it (for renaming / deleting below the map).
 */
export function SiteAreas({ areas, editing, selected, canvasRef, onSelect, onChange, onCommit }: {
  areas: MapArea[]; editing: boolean; selected: string | null; canvasRef: React.RefObject<HTMLDivElement | null>
  onSelect: (id: string | null) => void; onChange: (a: MapArea[]) => void; onCommit: (a: MapArea[]) => void
}) {
  const drag = useRef<{ id: string; h: Handle; sx: number; sy: number; start: MapArea; cw: number; ch: number; moved: boolean } | null>(null)
  const latest = useRef(areas)
  latest.current = areas

  function down(e: React.PointerEvent, a: MapArea, h: Handle) {
    if (!editing) return
    e.stopPropagation()
    const cv = canvasRef.current
    if (!cv) return
    const r = cv.getBoundingClientRect()
    drag.current = { id: a.id, h, sx: e.clientX, sy: e.clientY, start: { ...a }, cw: r.width, ch: r.height, moved: false }
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
    onSelect(a.id)
  }
  function move(e: React.PointerEvent) {
    const d = drag.current
    if (!d) return
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return
    d.moved = true
    const dx = (e.clientX - d.sx) / d.cw, dy = (e.clientY - d.sy) / d.ch
    const s = d.start
    let { x, y, w, h } = s
    if (d.h === 'move') {
      x = Math.min(1 - w, Math.max(0, s.x + dx)); y = Math.min(1 - h, Math.max(0, s.y + dy))
    } else {
      if (d.h.includes('e')) w = Math.min(1 - s.x, Math.max(MIN, s.w + dx))
      if (d.h.includes('s')) h = Math.min(1 - s.y, Math.max(MIN, s.h + dy))
      if (d.h.includes('w')) { const nx = Math.min(s.x + s.w - MIN, Math.max(0, s.x + dx)); w = s.w + (s.x - nx); x = nx }
      if (d.h.includes('n')) { const ny = Math.min(s.y + s.h - MIN, Math.max(0, s.y + dy)); h = s.h + (s.y - ny); y = ny }
    }
    onChange(latest.current.map((a) => (a.id === d.id ? { ...a, x: r3(x), y: r3(y), w: r3(w), h: r3(h) } : a)))
  }
  function up() {
    const d = drag.current
    drag.current = null
    if (d?.moved) onCommit(latest.current)
  }

  const handleStyle = (h: Handle): React.CSSProperties => {
    const s: React.CSSProperties = { position: 'absolute', width: 20, height: 20, borderRadius: 10, background: 'var(--pos-accent-hi)', border: '2px solid var(--pos-bg)', touchAction: 'none', zIndex: 2 }
    const mid = 'calc(50% - 10px)'
    if (h.includes('n')) s.top = -10
    if (h.includes('s')) s.bottom = -10
    if (h.includes('w')) s.left = -10
    if (h.includes('e')) s.right = -10
    if (h === 'n' || h === 's') s.left = mid
    if (h === 'e' || h === 'w') s.top = mid
    s.cursor = h === 'n' || h === 's' ? 'ns-resize' : h === 'e' || h === 'w' ? 'ew-resize' : h === 'ne' || h === 'sw' ? 'nesw-resize' : 'nwse-resize'
    return s
  }

  return (
    <>
      {areas.map((a) => {
        const sel = editing && selected === a.id
        return (
          <div key={a.id}
            className={`absolute rounded-md ${editing ? 'select-none' : 'pointer-events-none'}`}
            style={{
              ...(LOOK[a.kind] ?? LOOK.lounge), left: `${a.x * 100}%`, top: `${a.y * 100}%`, width: `${a.w * 100}%`, height: `${a.h * 100}%`,
              touchAction: editing ? 'none' : undefined, cursor: editing ? 'move' : undefined,
              outline: sel ? '2px solid var(--pos-accent-hi)' : editing ? '1px dashed rgba(var(--pos-accent-hi-rgb),.6)' : undefined, outlineOffset: 2,
            }}
            onPointerDown={(e) => down(e, a, 'move')} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null }}>
            <span className="pointer-events-none absolute inset-x-0 top-2.5 truncate px-1 text-center text-[10px] font-semibold uppercase tracking-[0.25em]"
              style={{ color: 'var(--pos-area-label)', textShadow: '0 1px 2px rgba(0,0,0,.6)' }}>{a.label}</span>
            {sel && HANDLES.map((h) => (
              <span key={h} style={handleStyle(h)} onPointerDown={(e) => down(e, a, h)} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null }} />
            ))}
          </div>
        )
      })}
    </>
  )
}
