import { describe, it, expect } from 'vitest'
import {
  COLLAGE_LAYOUTS, COLLAGE_MAX_PIXELS, COLLAGE_MAX_SIDE, DEFAULT_COLLAGE, LAYOUT_GROUPS, cellCount, isStack, layoutGroupOf,
  layoutsInGroup, planCollage, validCollageOptions, type Point
} from '../src/shared/collage'
import { SHAPE_LAYOUTS, clipPolygon, polygonArea, type NormPoint } from '../src/shared/collage-layouts'

/** Overlap area of two convex polygons: clip one by every edge line of the other. */
function overlap(a: readonly NormPoint[], b: readonly NormPoint[]) {
  const sign = polygonArea(b) > 0 ? 1 : -1
  let part: NormPoint[] = [...a]
  for (let index = 0; index < b.length && part.length >= 3; index++) {
    const [x1, y1] = b[index], [x2, y2] = b[(index + 1) % b.length]
    part = clipPolygon(part, [x1, y1, x2, y2], sign)
  }
  return part.length >= 3 ? Math.abs(polygonArea(part)) : 0
}
const convex = (points: readonly { x: number; y: number }[]) => {
  const n = points.length
  const turns = points.map((point, index) => {
    const next = points[(index + 1) % n], after = points[(index + 2) % n]
    return (next.x - point.x) * (after.y - next.y) - (next.y - point.y) * (after.x - next.x)
  }).filter(turn => Math.abs(turn) > 1e-9)
  return turns.every(turn => turn > 0) || turns.every(turn => turn < 0)
}
const area = (points: readonly Point[]) => Math.abs(polygonArea(points.map(point => [point.x, point.y] as const)))

describe('사진 합치기 레이아웃 데이터', () => {
  it('30가지 이상, 아이디가 겹치지 않고, 장수 탭마다 레이아웃이 있다', () => {
    expect(COLLAGE_LAYOUTS.length).toBeGreaterThanOrEqual(30)
    expect(new Set(COLLAGE_LAYOUTS.map(item => item.id)).size).toBe(COLLAGE_LAYOUTS.length)
    expect(new Set(COLLAGE_LAYOUTS.map(item => item.name)).size).toBe(COLLAGE_LAYOUTS.length)
    for (const group of LAYOUT_GROUPS) expect(layoutsInGroup(group.id).filter(item => !isStack(item)).length, group.name).toBeGreaterThanOrEqual(3)
    // Diagonal and comic-style layouts exist for several counts.
    expect(COLLAGE_LAYOUTS.filter(item => item.style === 'diagonal').length).toBeGreaterThanOrEqual(8)
    expect(COLLAGE_LAYOUTS.filter(item => item.style === 'comic').length).toBeGreaterThanOrEqual(5)
    expect(layoutGroupOf(2)).toBe('2'); expect(layoutGroupOf(6)).toBe('6'); expect(layoutGroupOf(9)).toBe('7+')
    for (const item of COLLAGE_LAYOUTS) expect(validCollageOptions({ ...DEFAULT_COLLAGE, layout: item.id })).toBe(true)
  })
  it('모든 모양 레이아웃: 칸이 캔버스 안, 볼록, 서로 겹치지 않고 빈틈 없이 채운다', () => {
    for (const spec of SHAPE_LAYOUTS) {
      expect(spec.cells.length, spec.id).toBe(cellCount(spec.id))
      expect(spec.name.startsWith(`${spec.cells.length}장`), spec.name).toBe(true)
      let total = 0
      for (const cell of spec.cells) {
        expect(cell.length).toBeGreaterThanOrEqual(3)
        for (const [x, y] of cell) { expect(x).toBeGreaterThanOrEqual(-1e-9); expect(x).toBeLessThanOrEqual(1 + 1e-9); expect(y).toBeGreaterThanOrEqual(-1e-9); expect(y).toBeLessThanOrEqual(1 + 1e-9) }
        expect(convex(cell.map(([x, y]) => ({ x, y }))), spec.id).toBe(true)
        // Big enough to hold a photo: at least 3% of the picture.
        expect(Math.abs(polygonArea(cell)), spec.id).toBeGreaterThan(0.03)
        total += Math.abs(polygonArea(cell))
      }
      expect(total, spec.id).toBeCloseTo(1, 9)
      for (const [index, a] of spec.cells.entries()) for (const b of spec.cells.slice(index + 1)) expect(overlap(a, b), spec.id).toBeLessThan(1e-9)
    }
  })
  it('모든 레이아웃·너비·간격에서 출력 칸이 캔버스 안, 한도 안, 칸 수가 맞다', () => {
    for (const layout of COLLAGE_LAYOUTS.filter(item => item.shape)) for (const width of [1080, 1600, 2000] as const) for (const gap of [0, 7, 40]) for (const margin of [true, false]) for (const radius of [0, 40]) {
      const plan = planCollage({ ...DEFAULT_COLLAGE, layout: layout.id, width, gap, margin, radius })
      expect(plan.width).toBe(width)
      expect(plan.width <= COLLAGE_MAX_SIDE && plan.height <= COLLAGE_MAX_SIDE && plan.width * plan.height <= COLLAGE_MAX_PIXELS).toBe(true)
      expect(plan.shapes).toHaveLength(cellCount(layout.id))
      expect(plan.cells).toHaveLength(cellCount(layout.id))
      for (const [index, shape] of plan.shapes!.entries()) {
        for (const point of shape) {
          expect(Number.isInteger(point.x) && Number.isInteger(point.y)).toBe(true)
          // A gap-0 slanted seam may reach one pixel past its line (anti-aliasing overlap), never outside the picture.
          expect(point.x).toBeGreaterThanOrEqual(margin ? gap : 0); expect(point.x).toBeLessThanOrEqual(width - (margin ? gap : 0))
          expect(point.y).toBeGreaterThanOrEqual(margin ? gap : 0); expect(point.y).toBeLessThanOrEqual(plan.height - (margin ? gap : 0))
        }
        expect(convex(shape), `${layout.id} ${gap}`).toBe(true)
        expect(area(shape)).toBeGreaterThan(1000)
        const box = plan.cells[index]
        expect(Math.min(...shape.map(point => point.x))).toBe(box.x)
        expect(Math.max(...shape.map(point => point.y))).toBe(box.y + box.height)
      }
    }
  })
  it('사선 경계도 간격이 정확하다 (2장 대각선, 4장 X자)', () => {
    const plan = planCollage({ ...DEFAULT_COLLAGE, layout: 'pair-diagonal', width: 1080, gap: 20, margin: false, radius: 0 })
    expect(plan).toMatchObject({ width: 1080, height: 1080 })
    // Upper-left triangle's long edge sits at x + y = 1080 − 20/√2·… : perpendicular distance between the two seams = gap.
    const [upper, lower] = plan.shapes!
    const seam = (points: Point[]) => points.filter(point => point.x !== 0 && point.y !== 0 && point.x !== 1080 && point.y !== 1080)
    expect(seam(upper)).toEqual([])
    const sumUpper = Math.max(...upper.map(point => point.x + point.y)), sumLower = Math.min(...lower.map(point => point.x + point.y))
    expect((sumLower - sumUpper) / Math.SQRT2).toBeGreaterThan(19); expect((sumLower - sumUpper) / Math.SQRT2).toBeLessThan(21.5)
    // No gap: the two triangles meet (overlap a pixel so no hairline shows).
    const flush = planCollage({ ...DEFAULT_COLLAGE, layout: 'pair-diagonal', width: 1080, gap: 0, margin: false, radius: 0 })
    expect(Math.max(...flush.shapes![0].map(point => point.x + point.y))).toBeGreaterThanOrEqual(Math.min(...flush.shapes![1].map(point => point.x + point.y)))
    const x = planCollage({ ...DEFAULT_COLLAGE, layout: 'quad-x', width: 1080, gap: 30, margin: true, radius: 0 })
    expect(x.shapes!.map(shape => shape.length)).toEqual([3, 3, 3, 3])
    const areas = x.shapes!.map(area)
    expect(Math.max(...areas) - Math.min(...areas)).toBeLessThan(2000)
  })
  it('곧은 경계는 기존과 같이 정수 칸·정확한 간격 (6장 2×3)', () => {
    const plan = planCollage({ ...DEFAULT_COLLAGE, layout: 'six-2x3', width: 1080, gap: 10, margin: true, radius: 0 })
    expect(plan.height).toBe(1620)
    expect(plan.cells[0]).toEqual({ x: 10, y: 10, width: 525, height: 528 })
    expect(plan.cells[1].x - (plan.cells[0].x + plan.cells[0].width)).toBe(10)
    expect(plan.cells[2].y - (plan.cells[0].y + plan.cells[0].height)).toBe(10)
  })
})
