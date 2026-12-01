import { describe, expect, it } from 'vitest'
import {
  CUTOUT_MAX_PIXELS, CUTOUT_MAX_SIDE, CUTOUT_SESSION_PIXELS, RequestGate, boxFromDrag, buildCutout, cutoutCropRect, cutoutName, cutoutPixels, cutoutPlacements,
  cutoutScale, cutoutWorkSize, edgeRadii, erodeAlpha, featherAlpha, fitsCutoutBudget, isCutoutAssetId, refineMatte
} from '../src/shared/cutout'
import type { Rgba } from '../src/shared/picture-import'

/** Alpha plane with an opaque square [from, to) on a transparent field. */
function square(size: number, from: number, to: number) {
  const alpha = new Uint8ClampedArray(size * size)
  for (let y = from; y < to; y++) for (let x = from; x < to; x++) alpha[y * size + x] = 255
  return alpha
}
const solid = (width: number, height: number, rgba: number[]): Rgba => {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) data.set(rgba, i * 4)
  return { data, width, height }
}

describe('target box', () => {
  it('turns a drag into a fraction box in any direction and ignores tiny drags', () => {
    expect(boxFromDrag({ x: 0.8, y: 0.9 }, { x: 0.2, y: 0.1 }, 1000, 500)).toEqual({ x: 0.2, y: 0.1, width: 0.6000000000000001, height: 0.8 })
    expect(boxFromDrag({ x: -0.5, y: 0.5 }, { x: 0.5, y: 1.4 }, 1000, 500)).toEqual({ x: 0, y: 0.5, width: 0.5, height: 0.5 })
    // 1% of 1000 px = 10 px < 16 px minimum.
    expect(boxFromDrag({ x: 0.5, y: 0.5 }, { x: 0.51, y: 0.9 }, 1000, 500)).toBeNull()
  })
  it('adds a context margin around the box and clamps it to the photo', () => {
    expect(cutoutCropRect(null, 4000, 3000)).toEqual({ x: 0, y: 0, width: 4000, height: 3000 })
    // Box 1000×500 px at (1000, 1000): margin 8% of 1000 = 80 px.
    expect(cutoutCropRect({ x: 0.25, y: 1 / 3, width: 0.25, height: 1 / 6 }, 4000, 3000)).toEqual({ x: 920, y: 920, width: 1160, height: 660 })
    // A box at the corner cannot reach outside the photo.
    expect(cutoutCropRect({ x: 0, y: 0, width: 0.5, height: 0.5 }, 1000, 1000)).toEqual({ x: 0, y: 0, width: 540, height: 540 })
    expect(cutoutCropRect({ x: 0.9, y: 0.9, width: 0.1, height: 0.1 }, 1000, 1000)).toEqual({ x: 892, y: 892, width: 108, height: 108 })
  })
})

describe('size limits', () => {
  it('keeps the long side ≤ 2048 and the area under the library sticker limit', () => {
    expect(cutoutScale(1000, 800)).toBe(1)
    expect(cutoutWorkSize(4096, 1024)).toEqual({ width: 2048, height: 512 })
    const square = cutoutWorkSize(5000, 5000)
    expect(square.width).toBeLessThanOrEqual(CUTOUT_MAX_SIDE)
    expect(square.width * square.height).toBeLessThanOrEqual(CUTOUT_MAX_PIXELS)
    expect(CUTOUT_MAX_PIXELS).toBeLessThan(4_000_000)
    const tall = cutoutWorkSize(3000, 9000)
    expect(tall.height).toBe(2048)
    expect(tall.width).toBe(682)
  })
})

describe('edge refine', () => {
  it('erodes a square by the radius on every side', () => {
    const out = erodeAlpha(square(20, 5, 15), 20, 20, 2)
    expect(out[10 * 20 + 7]).toBe(255)
    expect(out[10 * 20 + 6]).toBe(0)
    expect(out[10 * 20 + 12]).toBe(255)
    expect(out[10 * 20 + 13]).toBe(0)
    expect(out[7 * 20 + 10]).toBe(255)
    expect(out[6 * 20 + 10]).toBe(0)
  })
  it('feathers an edge into a ramp and keeps the inside opaque', () => {
    const out = featherAlpha(square(20, 5, 15), 20, 20, 1)
    expect(out[10 * 20 + 10]).toBe(255)
    expect(out[10 * 20 + 5]).toBe(170)
    expect(out[10 * 20 + 4]).toBe(85)
    expect(out[10 * 20 + 3]).toBe(0)
  })
  it('scales radii to the matte resolution and leaves level 0 untouched', () => {
    expect(edgeRadii(0, 800)).toEqual({ erode: 0, feather: 0 })
    expect(edgeRadii(2, 1024)).toEqual({ erode: 2, feather: 1 })
    expect(edgeRadii(3, 2048)).toEqual({ erode: 6, feather: 2 })
    expect(edgeRadii(9, 1024)).toEqual({ erode: 3, feather: 1 })
    const alpha = square(20, 5, 15)
    expect(refineMatte(alpha, 20, 20, 0)).toEqual(alpha)
    // Level 1 shrinks by one pixel: the old edge pixel turns partly transparent.
    const refined = refineMatte(alpha, 20, 20, 1)
    expect(refined[10 * 20 + 5]).toBeLessThan(255)
    expect(refined[10 * 20 + 10]).toBe(255)
  })
})

describe('build cutout', () => {
  it('applies the matte, trims transparent margins with padding and reports an empty matte', () => {
    const source = solid(40, 40, [200, 100, 50, 255])
    const alpha = new Uint8ClampedArray(40 * 40)
    for (let y = 10; y < 20; y++) for (let x = 20; x < 30; x++) alpha[y * 40 + x] = 255
    const out = buildCutout(source, alpha, 0, 4)!
    expect([out.width, out.height]).toEqual([18, 18])
    expect([...out.data.subarray(0, 4)]).toEqual([200, 100, 50, 0])
    const middle = (9 * 18 + 9) * 4
    expect([...out.data.subarray(middle, middle + 4)]).toEqual([200, 100, 50, 255])
    expect(buildCutout(source, new Uint8ClampedArray(40 * 40), 1)).toBeNull()
    // A faint matte (alpha ≤ 20 everywhere) is also "nothing found".
    expect(buildCutout(source, new Uint8ClampedArray(40 * 40).fill(15), 0)).toBeNull()
    expect(() => buildCutout(source, new Uint8ClampedArray(10), 0)).toThrow()
  })
})

describe('session budget and placement', () => {
  it('counts only cutout assets against the session budget', () => {
    const assets = [{ id: 'cutout-a', width: 2000, height: 1800 }, { id: 'sticker-1', width: 4000, height: 1000 }]
    expect(isCutoutAssetId('cutout-a')).toBe(true)
    expect(isCutoutAssetId('0123')).toBe(false)
    expect(cutoutPixels(assets)).toBe(3_600_000)
    expect(fitsCutoutBudget(assets, [{ width: 2000, height: 2000 }])).toBe(true)
    expect(fitsCutoutBudget(assets, Array.from({ length: 6 }, () => ({ width: 2000, height: 1800 })))).toBe(false)
    expect(fitsCutoutBudget([], [{ width: 4000, height: 6000 }])).toBe(CUTOUT_SESSION_PIXELS >= 24_000_000)
  })
  it('places cutouts at 40% of the canvas, staggered around the centre', () => {
    const [a, b] = cutoutPlacements([{ width: 1000, height: 500 }, { width: 300, height: 600 }], 1080)
    expect(a.width).toBeCloseTo(432); expect(a.height).toBeCloseTo(216)
    expect(b.height).toBeCloseTo(432); expect(b.width).toBeCloseTo(216)
    expect(a.x).toBeLessThan(540); expect(b.x).toBeGreaterThan(540)
    expect(b.x - a.x).toBeCloseTo(1080 * 0.06)
    const many = cutoutPlacements(Array.from({ length: 20 }, () => ({ width: 10, height: 10 })), 1080)
    expect(many.every(item => item.x >= 270 && item.x <= 810)).toBe(true)
  })
  it('names a library copy after the photo', () => {
    expect(cutoutName('제주 바다.JPG')).toBe('제주 바다_누끼')
    expect(cutoutName('.png')).toBe('사진_누끼')
    expect(cutoutName('가'.repeat(80) + '.png').length).toBe(49)
  })
})

describe('request gate', () => {
  it('discards results that arrive after cancel or a newer request', () => {
    const gate = new RequestGate()
    const first = gate.start()
    expect(gate.isCurrent(first)).toBe(true)
    const second = gate.start()
    expect(gate.isCurrent(first)).toBe(false)
    expect(gate.isCurrent(second)).toBe(true)
    gate.cancel()
    expect(gate.isCurrent(second)).toBe(false)
  })
})
