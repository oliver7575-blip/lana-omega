/**
 * Escalón seen from above (drone view): palapa top left, the pool and its deck along the left, the garden in the
 * middle where the tables stand, and the two room buildings on the right. Drawn in a 100 × 62.5 box (16:10) that
 * stretches to the map; table and room tiles are placed on top of it by the bar page.
 */
export const MAP_ASPECT = 100 / 62.5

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

export default function SiteBackdrop() {
  const thatch = Array.from({ length: 29 }, (_, i) => 3 + i * 1.05)
  const leaves = [
    [1, 2, 3.5], [30, 2, 2.6], [1, 61.5, 2.4], [32, 62, 1.8], [1, 31.7, 1.6], [33, 31.7, 1.4], [62.5, 31, 2.2], [98, 30.5, 2.2], [62, 61, 2.4], [98.5, 61.5, 2.5],
    [34, 4, 1.0], [34, 18, 0.9], [34, 44, 1.0], [34, 56, 0.9], [61, 10, 1.1], [61, 24, 1.2], [61, 40, 1.1], [61, 54, 1.2],
  ]
  return (
    <svg viewBox="0 0 100 62.5" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
      <defs>
        <linearGradient id="pool" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#2aa7a0" /><stop offset="1" stopColor="#13706d" />
        </linearGradient>
        <linearGradient id="sand" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4a3e2b" /><stop offset="1" stopColor="#3d3324" />
        </linearGradient>
        <pattern id="ripple" width="6" height="3" patternUnits="userSpaceOnUse">
          <path d="M0 1.5 Q1.5 0.6 3 1.5 T6 1.5" fill="none" stroke="rgba(255,255,255,.16)" strokeWidth=".18" />
        </pattern>
      </defs>

      {/* jungle */}
      <rect width="100" height="62.5" fill="#17220f" />
      {leaves.map(([x, y, r], i) => <ellipse key={i} cx={x} cy={y} rx={r} ry={r * 0.9} fill={i % 3 ? '#22331a' : '#2a3d1d'} />)}

      {/* palapa (thatched pergola) */}
      <rect x="2" y="3" width="31" height="27.5" rx="0.6" fill="#7a5d34" />
      {thatch.map((x) => <line key={x} x1={x} y1="3.4" x2={x - 0.6} y2="30.1" stroke="#9a7a48" strokeWidth=".35" />)}
      <rect x="2" y="3" width="31" height="27.5" rx="0.6" fill="none" stroke="#a8874f" strokeWidth=".3" />

      {/* pool deck + pool */}
      <rect x="2" y="33" width="31" height="27.5" rx="0.6" fill="#3b3e38" />
      <rect x="5" y="35.5" width="14" height="22.5" rx="0.5" fill="url(#pool)" />
      <rect x="5" y="35.5" width="14" height="22.5" rx="0.5" fill="url(#ripple)" />
      <rect x="5" y="35.5" width="14" height="22.5" rx="0.5" fill="none" stroke="#7fd0c9" strokeOpacity=".5" strokeWidth=".3" />

      {/* garden */}
      <rect x="35" y="3" width="26.5" height="57.5" rx="0.6" fill="url(#sand)" />
      <path d="M33 46 L35 46" stroke="#3b3e38" strokeWidth="3" />

      {/* buildings: grey concrete, wooden window frames */}
      {[[64, 3, 34, 26.5], [64, 33.5, 34, 27]].map(([x, y, w, h], i) => (
        <g key={i}>
          <rect x={x} y={y} width={w} height={h} rx="0.5" fill="#4b4e4a" />
          <rect x={x} y={y} width={w} height={h} rx="0.5" fill="none" stroke="#c48a4a" strokeWidth=".35" strokeOpacity=".7" />
          <rect x={x - 0.6} y={y + 2} width="0.6" height={h - 4} fill="#c48a4a" opacity=".55" />
        </g>
      ))}
    </svg>
  )
}

/** Small area names drawn over the map (as HTML so they stay sharp and undistorted). */
export const MAP_LABELS: { text: string; x: number; y: number }[] = [
  { text: 'Palapa', x: 0.175, y: 0.035 }, { text: 'Pool', x: 0.12, y: 0.74 }, { text: 'Garden', x: 0.4825, y: 0.035 },
  { text: 'Building A', x: 0.81, y: 0.035 }, { text: 'Building B', x: 0.81, y: 0.55 },
]
