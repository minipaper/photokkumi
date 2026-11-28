import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PIECE_OPTIONS, addBorder, cutout, detectBoxes, distanceSquared, gridBoxes, pieceNames, pieceScale, processPiece, scaleBoxes, trimTransparent, type Rgba
} from '../src/shared/picture-import'

/** Synthetic RGBA image filled by `pixel(x, y)`. */
function image(width: number, height: number, pixel: (x: number, y: number) => number[]): Rgba {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4)
  return { data, width, height }
}
const at = (img: Rgba, x: number, y: number) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)]
const WHITE = [255, 255, 255, 255], DARK = [60, 40, 30, 255], CREAM = [255, 246, 228, 255], PURE = [255, 255, 255, 255]
/** White sheet with a dark ring (outline) at center 30,30 radius 10..14 filled with cream; a pure-white dot at its center. */
function ringed(fill = CREAM, size = 60) {
  return image(size, size, (x, y) => {
    const d = Math.hypot(x - 30, y - 30)
    if (d <= 2) return PURE
    if (d < 10) return fill
    if (d <= 14) return DARK
    return WHITE
  })
}

describe('cutout', () => {
  it('removes edge-connected white and keeps enclosed cream inside a dark outline', () => {
    const out = cutout(ringed(), { tolerance: 34, innerWhite: false })
    expect(at(out, 0, 0)[3]).toBe(0)
    expect(at(out, 59, 59)[3]).toBe(0)
    expect(at(out, 30, 30 - 12)).toEqual(DARK) // outline
    expect(at(out, 30 + 6, 30)).toEqual(CREAM) // cream fur kept
    expect(at(out, 30, 30)).toEqual(PURE) // enclosed white kept by default
  })
  it('inner-white option clears enclosed pure white but keeps warm cream', () => {
    const out = cutout(ringed(), { tolerance: 34, innerWhite: true })
    expect(at(out, 30, 30)[3]).toBe(0)
    expect(at(out, 30 + 6, 30)).toEqual(CREAM)
  })
  it('leaves the input untouched', () => {
    const source = ringed(), before = [...source.data]
    cutout(source, { tolerance: 34, innerWhite: true })
    expect([...source.data]).toEqual(before)
  })
  it('tolerance decides whether off-white background counts as background', () => {
    // Light grey (225) sheet edge with a dark square: low tolerance keeps the grey, high removes it.
    const sheet = image(40, 40, (x, y) => x >= 15 && x < 25 && y >= 15 && y < 25 ? DARK : x < 4 ? [225, 225, 225, 255] : WHITE)
    expect(at(cutout(sheet, { tolerance: 10, innerWhite: false }), 1, 20)[3]).toBe(255)
    expect(at(cutout(sheet, { tolerance: 40, innerWhite: false }), 1, 20)[3]).toBe(0)
    expect(at(cutout(sheet, { tolerance: 40, innerWhite: false }), 20, 20)).toEqual(DARK)
  })
  it('feathers near-background edge pixels but keeps strong colour opaque', () => {
    // A pale pixel (215) next to removed white with tolerance 34: between hard (34) and soft (56) distance → partial alpha.
    const sheet = image(20, 20, (x, y) => x === 10 && y === 10 ? [215, 215, 215, 255] : x >= 11 && x < 15 && y >= 8 && y < 13 ? DARK : WHITE)
    const out = cutout(sheet, { tolerance: 34, innerWhite: false })
    const alpha = at(out, 10, 10)[3]
    expect(alpha).toBeGreaterThan(0); expect(alpha).toBeLessThan(255)
    expect(at(out, 12, 10)[3]).toBe(255)
  })
})

describe('trim', () => {
  it('crops to the visible pixels plus padding and returns null for empty images', () => {
    const sheet = image(50, 40, (x, y) => x >= 20 && x < 30 && y >= 10 && y < 15 ? DARK : [0, 0, 0, 0])
    const trimmed = trimTransparent(sheet, 3)!
    expect([trimmed.width, trimmed.height]).toEqual([16, 11])
    expect(at(trimmed, 3, 3)).toEqual(DARK)
    expect(at(trimmed, 0, 0)[3]).toBe(0)
    expect(trimTransparent(image(5, 5, () => [0, 0, 0, 0]), 2)).toBeNull()
    // Padding is clamped at the image edge.
    expect(trimTransparent(image(4, 4, () => DARK), 10)!.width).toBe(4)
  })
})

describe('grid boxes', () => {
  it('splits evenly and applies margin and padding', () => {
    expect(gridBoxes(200, 100, 2, 2)).toEqual([
      { x: 0, y: 0, width: 100, height: 50 }, { x: 100, y: 0, width: 100, height: 50 },
      { x: 0, y: 50, width: 100, height: 50 }, { x: 100, y: 50, width: 100, height: 50 }
    ])
    // 10% margin → usable 160×80, cells 80×40; 10% padding → 8×4 inset each side.
    expect(gridBoxes(200, 100, 2, 2, 10, 10)[3]).toEqual({ x: 108, y: 54, width: 64, height: 32 })
    const odd = gridBoxes(301, 200, 3, 2)
    expect(odd).toHaveLength(6)
    expect(odd.reduce((sum, box) => sum + box.width, 0)).toBe(301 * 2) // no gaps or overlaps
    expect(gridBoxes(100, 100, 99, 0)).toHaveLength(6) // clamped to 6×1
  })
})

describe('auto detect', () => {
  // Two blobs and a small sparkle 6 px to the right of the first blob.
  const sheet = image(120, 60, (x, y) => {
    if (x >= 10 && x < 30 && y >= 10 && y < 30) return DARK
    if (x >= 36 && x < 40 && y >= 12 && y < 16) return [240, 80, 120, 255]
    if (x >= 80 && x < 100 && y >= 20 && y < 45) return [40, 120, 220, 255]
    return WHITE
  })
  it('merges nearby sparkles within the merge distance', () => {
    expect(detectBoxes(sheet, { tolerance: 34, mergeDistance: 8 })).toEqual([{ x: 10, y: 10, width: 30, height: 20 }, { x: 80, y: 20, width: 20, height: 25 }])
  })
  it('keeps them separate with a small merge distance and sorts in reading order', () => {
    const boxes = detectBoxes(sheet, { tolerance: 34, mergeDistance: 2, minPixels: 4 })
    expect(boxes.map(box => box.x)).toEqual([10, 36, 80])
  })
  it('orders rows top to bottom, then left to right', () => {
    const grid = image(100, 100, (x, y) => ((x >= 10 && x < 30) || (x >= 60 && x < 80)) && ((y >= 10 && y < 30) || (y >= 62 && y < 85)) ? DARK : WHITE)
    expect(detectBoxes(grid, { tolerance: 34, mergeDistance: 4 }).map(box => [box.x, box.y])).toEqual([[10, 10], [60, 10], [10, 62], [60, 62]])
  })
  it('scales boxes back with padding, clamped to the image', () => {
    expect(scaleBoxes([{ x: 1, y: 2, width: 10, height: 5 }], 4, 40, 100, 6)).toEqual([{ x: 0, y: 2, width: 40, height: 32 }])
  })
})

describe('border', () => {
  it('dilates the visible shape by the thickness in the chosen colour', () => {
    const dot = image(10, 10, (x, y) => x >= 4 && x < 6 && y >= 4 && y < 6 ? DARK : [0, 0, 0, 0])
    const out = addBorder(dot, 3, [255, 0, 0])
    expect([out.width, out.height]).toEqual([18, 18])
    expect(at(out, 8, 8)).toEqual(DARK) // original pixel at +4 offset
    expect(at(out, 8, 6)).toEqual([255, 0, 0, 255]) // 2 px above → inside the 3 px ring
    expect(at(out, 8, 1)[3]).toBe(0) // 4+ px away → outside
    expect(at(out, 0, 0)[3]).toBe(0)
    expect(addBorder(dot, 0, [255, 0, 0]).width).toBe(10)
  })
  it('distance transform matches brute force', () => {
    const inside = new Uint8Array(7 * 5); inside[2 * 7 + 3] = 1; inside[0] = 1
    const dist = distanceSquared(inside, 7, 5)
    for (let y = 0; y < 5; y++) for (let x = 0; x < 7; x++) expect(dist[y * 7 + x]).toBe(Math.min((x - 3) ** 2 + (y - 2) ** 2, x * x + y * y))
  })
})

describe('pieces', () => {
  it('processes a white-background piece into a trimmed transparent sticker', () => {
    const out = processPiece(ringed(), { ...DEFAULT_PIECE_OPTIONS, border: 4 })!
    // 29 px ring + 8 px padding each side + 5 px border growth each side.
    expect(out.width).toBe(29 + 16 + 10)
    expect(at(out, 0, 0)[3]).toBe(0)
    expect(processPiece(image(20, 20, () => WHITE), DEFAULT_PIECE_OPTIONS)).toBeNull()
    expect(processPiece(image(20, 20, () => WHITE), { ...DEFAULT_PIECE_OPTIONS, removeBackground: false })!.width).toBe(20)
  })
  it('scales pieces to stay within the sticker pixel limit', () => {
    const scale = pieceScale(4000, 4000, 24)
    const side = 4000 * scale + 2 * (24 + 1 + 8)
    expect(side * side).toBeLessThanOrEqual(3_800_000)
    expect(pieceScale(500, 500, 0)).toBe(1)
  })
  it('names pieces base_1..N', () => {
    expect(pieceNames('토끼', 1)).toEqual(['토끼'])
    expect(pieceNames(' 토/끼 ', 3)).toEqual(['토끼_1', '토끼_2', '토끼_3'])
    expect(pieceNames('', 1)).toEqual(['그림'])
  })
})
