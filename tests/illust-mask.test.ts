import { describe, expect, it } from 'vitest'
import { applyMaskStroke } from '../src/shared/illust-mask'

describe('illustration mask strokes', () => {
  const width = 24, height = 16
  const blank = () => new Uint8ClampedArray(width * height)
  const at = (alpha: Uint8ClampedArray, x: number, y: number) => alpha[y * width + x]

  it('interpolates sparse pointer coordinates and preserves the input for undo', () => {
    const alpha = blank()
    const painted = applyMaskStroke(alpha, width, height, {
      mode: 'add', radius: 1, fill: false, points: [{ x: 3, y: 4 }, { x: 18, y: 4 }]
    })
    expect(at(painted, 11, 4)).toBe(255)
    expect(at(painted, 11, 6)).toBe(0)
    expect(at(alpha, 11, 4)).toBe(0)
    const erased = applyMaskStroke(painted, width, height, {
      mode: 'erase', radius: 1, fill: true, points: [{ x: 11, y: 4 }]
    })
    expect(at(erased, 11, 4)).toBe(0)
    expect(at(erased, 14, 4)).toBe(255)
  })

  it('fills a newly drawn loop without filling an unrelated hole or an open stroke', () => {
    const alpha = blank()
    for (let y = 3; y <= 11; y++) {
      for (let x = 15; x <= 22; x++) {
        if (x === 15 || x === 22 || y === 3 || y === 11) alpha[y * width + x] = 255
      }
    }
    const outline = [{ x: 2, y: 3 }, { x: 11, y: 3 }, { x: 11, y: 12 }, { x: 2, y: 12 }]
    const stroke = { mode: 'add', radius: 1, fill: true, points: outline } as const
    expect(at(applyMaskStroke(alpha, width, height, stroke), 6, 7)).toBe(0)
    const points = [...outline, outline[0]]
    const filled = applyMaskStroke(alpha, width, height, { ...stroke, points })
    expect(at(filled, 6, 7)).toBe(255)
    expect(at(filled, 18, 7)).toBe(0)
    expect(at(applyMaskStroke(alpha, width, height, { ...stroke, points, fill: false }), 6, 7)).toBe(0)
  })

  it('joins a nearly closed long stroke with enough points and clips stamps at the image edge', () => {
    const points = [{ x: 3, y: 3 }, { x: 8, y: 3 }, { x: 13, y: 3 }, { x: 13, y: 8 },
      { x: 13, y: 12 }, { x: 8, y: 12 }, { x: 3, y: 12 }, { x: 3, y: 6 }]
    expect(at(applyMaskStroke(blank(), width, height, { mode: 'add', radius: 1, fill: true, points }), 8, 8)).toBe(255)
    const corner = applyMaskStroke(blank(), width, height, {
      mode: 'add', radius: 2, fill: false, points: [{ x: 0, y: 0 }]
    })
    expect(at(corner, 0, 0)).toBe(255)
    expect(at(corner, width - 1, height - 1)).toBe(0)
  })
})
