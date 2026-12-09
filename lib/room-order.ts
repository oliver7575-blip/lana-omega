/**
 * Fixed display order for rooms that aren't numbered (Lalo's houses), as the team walks them.
 * Rooms not listed keep natural order (numbers in number order) after these.
 */
const ORDER = ['Lalito', 'Los Periquitos', 'El Tabachin', 'El Pez Volador', 'El Sirenito', 'Muxe Muchacha', 'La Chachalaca']

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
const RANK = new Map(ORDER.map((n, i) => [norm(n), i]))

export function compareRooms(a: string, b: string): number {
  const ra = RANK.get(norm(a)) ?? Infinity
  const rb = RANK.get(norm(b)) ?? Infinity
  if (ra !== rb) return ra === Infinity ? 1 : rb === Infinity ? -1 : ra - rb
  return a.localeCompare(b, undefined, { numeric: true })
}
