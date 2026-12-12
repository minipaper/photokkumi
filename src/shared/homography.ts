import type { Rgba } from './picture-import'

export interface Point { x: number; y: number }
/** Corners in order: top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Point, Point, Point, Point]
/** Row-major 3×3 matrix with m[8] = 1. */
export type Homography = [number, number, number, number, number, number, number, number, number]

export const FLATTEN_MAX_SIDE = 2000
const CORNER_INSET = 0.12

export function insetQuad(inset = CORNER_INSET): Quad {
  const far = 1 - inset
  return [{ x: inset, y: inset }, { x: far, y: inset }, { x: far, y: far }, { x: inset, y: far }]
}

export const scaleQuad = (quad: Quad, width: number, height: number) => quad.map(({ x, y }) => ({ x: x * width, y: y * height })) as Quad

/** True for a clockwise convex quad whose corners are not (nearly) on one line, so the projection is well defined. */
export function validQuad(quad: Quad): boolean {
  const perimeter = quad.reduce((sum, point, i) => sum + distance(point, quad[(i + 1) % 4]), 0)
  return perimeter > 0 && quad.every((point, i) => {
    const next = quad[(i + 1) % 4], after = quad[(i + 2) % 4]
    return (next.x - point.x) * (after.y - next.y) - (next.y - point.y) * (after.x - next.x) > perimeter * perimeter * 5e-4
  })
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

/** Size of the flattened picture from the average lengths of opposite edges, with the long side at most `max`. */
export function flattenedSize([tl, tr, br, bl]: Quad, max = FLATTEN_MAX_SIDE) {
  const width = (distance(tl, tr) + distance(bl, br)) / 2, height = (distance(tl, bl) + distance(tr, br)) / 2
  const scale = Math.min(1, max / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** Projective transform that maps the unit square onto the quad (closed form, Heckbert 1989). */
export function quadHomography([p0, p1, p2, p3]: Quad): Homography {
  const dx1 = p1.x - p2.x, dy1 = p1.y - p2.y, dx2 = p3.x - p2.x, dy2 = p3.y - p2.y
  const sx = p0.x - p1.x + p2.x - p3.x, sy = p0.y - p1.y + p2.y - p3.y
  const det = dx1 * dy2 - dx2 * dy1
  if (!det) throw new Error('모서리 네 개가 사각형을 이루지 않습니다.')
  const g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det
  return [p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x, p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y, g, h, 1]
}

export function project(m: Homography, u: number, v: number): Point {
  const w = m[6] * u + m[7] * v + m[8]
  return { x: (m[0] * u + m[1] * v + m[2]) / w, y: (m[3] * u + m[4] * v + m[5]) / w }
}

/** Flattens the quad of `source` (pixel coordinates) into a straight picture with bilinear sampling. */
export function flattenQuad(source: Rgba, quad: Quad, width: number, height: number): Rgba {
  const matrix = quadHomography(quad), { data: from } = source
  const data = new Uint8ClampedArray(width * height * 4)
  const maxX = source.width - 1, maxY = source.height - 1
  for (let y = 0, at = 0; y < height; y++) for (let x = 0; x < width; x++, at += 4) {
    const point = project(matrix, (x + 0.5) / width, (y + 0.5) / height)
    const px = Math.min(maxX, Math.max(0, point.x - 0.5)), py = Math.min(maxY, Math.max(0, point.y - 0.5))
    const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0
    const a = (y0 * source.width + x0) * 4, b = x0 < maxX ? a + 4 : a, down = y0 < maxY ? source.width * 4 : 0
    for (let channel = 0; channel < 4; channel++) {
      const top = from[a + channel] * (1 - fx) + from[b + channel] * fx
      const bottom = from[a + down + channel] * (1 - fx) + from[b + down + channel] * fx
      data[at + channel] = top * (1 - fy) + bottom * fy
    }
  }
  return { data, width, height }
}
