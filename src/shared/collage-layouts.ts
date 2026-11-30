/**
 * 사진 합치기 shape layouts: every cell is a convex polygon in normalized coordinates (0–1 across the inner area,
 * inside the outer margin). Most layouts are written as a cut tree — a line splits a region in two, each side is a
 * cell or is split again — so the cells always tile the area exactly; a few (pinwheel) list their polygons directly.
 * Geometry only: generic grids, big + small, strips, diagonal splits and comic-style slanted panels (docs/collage-layouts.md).
 */
export type NormPoint = readonly [number, number]
export type NormPolygon = readonly NormPoint[]
export interface Point { x: number; y: number }

/** A cut: line through (x1, y1)–(x2, y2) (extended); `a` is the left part for a mostly vertical line, else the top part. */
type CutNode = { line: readonly [number, number, number, number]; a: CutNode; b: CutNode } | null
const X: CutNode = null
/** Vertical cut at `x`, or slanted from `[top, bottom]`. */
const v = (x: number | readonly [number, number], a: CutNode, b: CutNode): CutNode => {
  const [top, bottom] = typeof x === 'number' ? [x, x] : x
  return { line: [top, 0, bottom, 1], a, b }
}
/** Horizontal cut at `y`, or slanted from `[left, right]`. */
const h = (y: number | readonly [number, number], a: CutNode, b: CutNode): CutNode => {
  const [left, right] = typeof y === 'number' ? [y, y] : y
  return { line: [0, left, 1, right], a, b }
}
/** Any line, e.g. a corner-to-corner diagonal. */
const d = (x1: number, y1: number, x2: number, y2: number, a: CutNode, b: CutNode): CutNode => ({ line: [x1, y1, x2, y2], a, b })
/** `n` equal columns / rows across the whole area (works inside any band that spans it). */
const cols = (n: number, from = 0, to = 1): CutNode => n <= 1 ? X : v(from + (to - from) / n, X, cols(n - 1, from + (to - from) / n, to))
const rows = (n: number, from = 0, to = 1): CutNode => n <= 1 ? X : h(from + (to - from) / n, X, rows(n - 1, from + (to - from) / n, to))
/** `c` × `r` grid, row by row. */
const grid = (c: number, r: number, from = 0, to = 1): CutNode => r <= 1 ? cols(c) : h(from + (to - from) / r, cols(c), grid(c, r - 1, from + (to - from) / r, to))
/** Slanted columns: each seam given as [x at top, x at bottom]. */
const slants = (seams: readonly (readonly [number, number])[]): CutNode => seams.length ? v(seams[0], X, slants(seams.slice(1))) : X
/** Slanted bands: each seam given as [y at left, y at right]. */
const bands = (seams: readonly (readonly [number, number])[], inner: readonly CutNode[] = []): CutNode =>
  seams.length ? h(seams[0], inner[0] ?? X, bands(seams.slice(1), inner.slice(1))) : inner[0] ?? X
const rect = (x0: number, y0: number, x1: number, y1: number): NormPolygon => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

const EPS = 1e-9
const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx
export function polygonArea(polygon: readonly NormPoint[]) {
  let sum = 0
  polygon.forEach(([x, y], index) => { const [nx, ny] = polygon[(index + 1) % polygon.length]; sum += x * ny - nx * y })
  return sum / 2
}
/** Drops repeated and collinear points so every vertex is a real corner. */
function tidy(polygon: NormPoint[]): NormPoint[] {
  let points = polygon.filter((point, index) => {
    const next = polygon[(index + 1) % polygon.length]
    return Math.hypot(point[0] - next[0], point[1] - next[1]) > 1e-7
  })
  let changed = true
  while (changed && points.length > 3) {
    changed = false
    for (let index = 0; index < points.length; index++) {
      const prev = points[(index + points.length - 1) % points.length], point = points[index], next = points[(index + 1) % points.length]
      if (Math.abs(cross(point[0] - prev[0], point[1] - prev[1], next[0] - point[0], next[1] - point[1])) < 1e-9) { points = points.filter((_, at) => at !== index); changed = true; break }
    }
  }
  return points
}
/** Part of a convex polygon on one side of a line (Sutherland–Hodgman). `sign` 1 keeps cross > 0, −1 keeps cross < 0. */
export function clipPolygon(polygon: readonly NormPoint[], line: readonly [number, number, number, number], sign: 1 | -1): NormPoint[] {
  const [x1, y1, x2, y2] = line
  const side = ([x, y]: NormPoint) => sign * cross(x2 - x1, y2 - y1, x - x1, y - y1)
  const out: NormPoint[] = []
  polygon.forEach((point, index) => {
    const next = polygon[(index + 1) % polygon.length]
    const a = side(point), b = side(next)
    if (a >= -EPS) out.push(point)
    if ((a > EPS && b < -EPS) || (a < -EPS && b > EPS)) {
      const t = a / (a - b)
      out.push([point[0] + (next[0] - point[0]) * t, point[1] + (next[1] - point[1]) * t])
    }
  })
  return tidy(out)
}
const centroid = (polygon: readonly NormPoint[]) => polygon.reduce((sum, [x, y]) => [sum[0] + x / polygon.length, sum[1] + y / polygon.length], [0, 0])
function compile(node: CutNode, region: NormPoint[] = [...rect(0, 0, 1, 1)]): NormPoint[][] {
  if (!node) return [region]
  const left = clipPolygon(region, node.line, 1), right = clipPolygon(region, node.line, -1)
  if (left.length < 3 || right.length < 3) throw new Error('Cut misses its region')
  const [x1, y1, x2, y2] = node.line
  const axis = Math.abs(x2 - x1) < Math.abs(y2 - y1) ? 0 : 1
  const [first, second] = centroid(left)[axis] <= centroid(right)[axis] ? [left, right] : [right, left]
  return [...compile(node.a, first), ...compile(node.b, second)]
}

export type LayoutStyle = 'grid' | 'big' | 'strip' | 'diagonal' | 'comic' | 'special'
export const LAYOUT_STYLE_NAMES: Record<LayoutStyle, string> = { grid: '격자', big: '큰 사진', strip: '띠', diagonal: '사선', comic: '만화 컷', special: '특수' }
export interface ShapeLayoutSpec {
  id: string
  /** Full name (aria-label, heading). */
  name: string
  /** Short caption under the picker icon. */
  short: string
  style: LayoutStyle
  /** Output height ÷ width. */
  aspect: number
  cells: NormPolygon[]
}
const shape = (id: string, name: string, short: string, style: LayoutStyle, aspect: number, cells: CutNode | NormPolygon[]): ShapeLayoutSpec =>
  ({ id, name, short, style, aspect, cells: Array.isArray(cells) ? cells : compile(cells as CutNode) })

/** Comic tiers: slanted bands, each split by a slanted seam. */
const comicTiers = (tiers: readonly (readonly [number, number])[], seams: readonly (readonly [number, number] | null)[]) =>
  bands(tiers, seams.map(seam => seam ? v(seam, X, X) : X))

export const SHAPE_LAYOUTS: readonly ShapeLayoutSpec[] = [
  // 2장
  shape('pair-big', '2장 큰 1 + 작은 1', '큰1+작1', 'big', 0.75, v(0.64, X, X)),
  shape('pair-slant-v', '2장 사선 세로', '사선 세로', 'diagonal', 0.75, v([0.6, 0.4], X, X)),
  shape('pair-slant-h', '2장 사선 가로', '사선 가로', 'diagonal', 1, h([0.6, 0.4], X, X)),
  shape('pair-diagonal', '2장 대각선', '대각선', 'diagonal', 1, d(1, 0, 0, 1, X, X)),
  // 3장
  shape('trio-v', '3장 세로', '세로', 'grid', 1.2, rows(3)),
  shape('trio-left', '3장 왼쪽 큰 1', '왼쪽 큰', 'big', 0.75, v(0.6, X, h(0.5, X, X))),
  shape('trio-right', '3장 오른쪽 큰 1', '오른쪽 큰', 'big', 0.75, v(0.4, h(0.5, X, X), X)),
  shape('trio-bottom', '3장 아래 큰 1', '아래 큰', 'big', 1, h(0.4, cols(2), X)),
  shape('trio-slant-v', '3장 사선 세로', '사선 세로', 'diagonal', 0.7, slants([[0.4, 0.28], [0.74, 0.62]])),
  shape('trio-slant-h', '3장 사선 가로', '사선 가로', 'diagonal', 1.2, bands([[0.38, 0.28], [0.72, 0.62]])),
  shape('trio-slant-big', '3장 사선 큰 1', '사선 큰', 'diagonal', 0.8, v([0.62, 0.46], X, h([0.58, 0.44], X, X))),
  shape('trio-comic', '3장 만화 컷', '만화 컷', 'comic', 1.3, h([0.46, 0.4], X, v([0.6, 0.5], X, X))),
  // 4장
  shape('quad-strip-v', '4장 네 컷 세로', '네 컷', 'strip', 2.8, rows(4)),
  shape('quad-strip-h', '4장 가로 띠', '가로 띠', 'strip', 0.4, cols(4)),
  shape('quad-left', '4장 왼쪽 큰 1', '왼쪽 큰', 'big', 0.75, v(0.62, X, rows(3))),
  shape('quad-top', '4장 위 큰 1', '위 큰', 'big', 1, h(0.62, X, cols(3))),
  shape('quad-x', '4장 X자', 'X자', 'diagonal', 1, d(0, 0, 1, 1, d(1, 0, 0, 1, X, X), d(1, 0, 0, 1, X, X))),
  shape('quad-slant', '4장 사선 세로', '사선 세로', 'diagonal', 0.6, slants([[0.3, 0.2], [0.55, 0.45], [0.8, 0.7]])),
  shape('quad-comic', '4장 만화 컷', '만화 컷', 'comic', 1.3, h([0.5, 0.44], v([0.58, 0.5], X, X), v([0.4, 0.48], X, X))),
  shape('quad-comic-tiers', '4장 만화 사선 단', '사선 단', 'comic', 1.4, bands([[0.22, 0.28], [0.52, 0.46], [0.76, 0.8]])),
  // 5장
  shape('five-2-3', '5장 2 + 3', '2+3', 'grid', 0.9, h(0.5, cols(2), cols(3))),
  shape('five-pinwheel', '5장 바람개비', '바람개비', 'grid', 1, [
    rect(0.3, 0.3, 0.7, 0.7), rect(0, 0, 0.7, 0.3), rect(0.7, 0, 1, 0.7), rect(0.3, 0.7, 1, 1), rect(0, 0.3, 0.3, 1)
  ]),
  shape('five-left', '5장 왼쪽 큰 1', '왼쪽 큰', 'big', 0.7, v(0.5, X, h(0.5, v(0.75, X, X), v(0.75, X, X)))),
  shape('five-top', '5장 위 큰 1', '위 큰', 'big', 1, h(0.65, X, cols(4))),
  shape('five-slant', '5장 사선 세로', '사선 세로', 'diagonal', 0.5, slants([[0.24, 0.16], [0.44, 0.36], [0.64, 0.56], [0.84, 0.76]])),
  shape('five-comic', '5장 만화 컷', '만화 컷', 'comic', 1.4, h([0.36, 0.3], v([0.55, 0.45], X, X), h([0.68, 0.72], X, v([0.42, 0.52], X, X)))),
  // 6장
  shape('six-2x3', '6장 2×3', '2×3', 'grid', 1.5, grid(2, 3)),
  shape('six-3x2', '6장 3×2', '3×2', 'grid', 2 / 3, grid(3, 2)),
  shape('six-big', '6장 큰 1 + 5', '큰1+5', 'big', 1, h(2 / 3, v(2 / 3, X, h(1 / 3, X, X)), cols(3))),
  shape('six-slant', '6장 사선 2단', '사선 2단', 'diagonal', 0.75, h(0.5, slants([[0.38, 0.3], [0.7, 0.62]]), slants([[0.38, 0.3], [0.7, 0.62]]))),
  shape('six-comic', '6장 만화 3단', '만화 3단', 'comic', 1.4, comicTiers([[0.32, 0.36], [0.66, 0.62]], [[0.6, 0.55], [0.38, 0.45], [0.62, 0.58]])),
  // 7장 이상
  shape('seven-big', '7장 큰 1 + 6', '큰1+6', 'big', 1.1, h(0.46, X, h(0.73, cols(3), cols(3)))),
  shape('eight-2x4', '8장 2×4', '2×4', 'grid', 1.6, grid(2, 4)),
  shape('eight-comic', '8장 만화 4단', '만화 4단', 'comic', 1.5,
    comicTiers([[0.24, 0.27], [0.5, 0.47], [0.75, 0.78]], [[0.56, 0.5], [0.42, 0.5], [0.6, 0.54], [0.45, 0.52]])),
  shape('nine-3x3', '9장 3×3', '3×3', 'grid', 1, grid(3, 3))
]

/**
 * Cell polygons in output pixels. Edges inside the area move in by half the gap so every seam — slanted ones too —
 * is exactly `gap` wide; edges on the outside stay put (the margin is around the whole area). With no gap a slanted
 * seam overlaps its neighbour by a pixel so the anti-aliased edges leave no background hairline (later cells draw on top).
 * Corners are rounded to whole pixels, so straight seams stay crisp.
 */
export function shapeCells(cells: readonly NormPolygon[], inner: { x: number; y: number; width: number; height: number }, gap: number): Point[][] {
  return cells.map(cell => {
    const n = cell.length
    const pts = cell.map(([x, y]) => ({ x: inner.x + x * inner.width, y: inner.y + y * inner.height }))
    const orientation = polygonArea(cell) > 0 ? 1 : -1
    const lines = cell.map((point, index) => {
      const next = cell[(index + 1) % n]
      const outer = (Math.abs(point[0] - next[0]) < 1e-6 && (Math.abs(point[0]) < 1e-6 || Math.abs(point[0] - 1) < 1e-6))
        || (Math.abs(point[1] - next[1]) < 1e-6 && (Math.abs(point[1]) < 1e-6 || Math.abs(point[1] - 1) < 1e-6))
      const a = pts[index], b = pts[(index + 1) % n]
      const length = Math.hypot(b.x - a.x, b.y - a.y)
      const dx = (b.x - a.x) / length, dy = (b.y - a.y) / length
      const straight = Math.abs(dx) < 1e-9 || Math.abs(dy) < 1e-9
      const offset = outer ? 0 : gap > 0 ? gap / 2 : straight ? 0 : -1
      const nx = -dy * orientation, ny = dx * orientation
      return { x: a.x + nx * offset, y: a.y + ny * offset, dx, dy }
    })
    return lines.map((line, index) => {
      const prev = lines[(index + n - 1) % n]
      const denominator = cross(prev.dx, prev.dy, line.dx, line.dy)
      const t = cross(line.x - prev.x, line.y - prev.y, line.dx, line.dy) / denominator
      // Clamped to the area: a seam pushed out by the no-gap overlap must not poke past the picture's edge.
      const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value)))
      return {
        x: clamp(prev.x + prev.dx * t, inner.x, inner.x + inner.width),
        y: clamp(prev.y + prev.dy * t, inner.y, inner.y + inner.height)
      }
    })
  })
}
