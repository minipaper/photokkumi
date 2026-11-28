import { describe, expect, it } from 'vitest'
import { keyNear, motionExpression, motionImageSize, placementAt, removeKey, sceneAt, setKey, simplifyKeys, startMotion, validMotion, visibleAt, MAX_MOTION_KEYS, type Motion, type MotionKey } from '../src/shared/motion'

const key = (t: number, x: number, y = 0, width = 10, height = 10, rotation = 0): MotionKey => ({ t, x, y, width, height, rotation })
const video = { width: 1920, height: 1080, duration: 10 }
/** Evaluates a motionExpression the way ffmpeg would (if/lt/clip and arithmetic). */
function evaluate(expression: string, t: number): number {
  const js = expression.replace(/\bif\(/g, 'IF(').replace(/\blt\(/g, 'LT(').replace(/\bclip\(/g, 'CLIP(')
  return new Function('t', 'IF', 'LT', 'CLIP', `return ${js}`)(t, (c: number, a: number, b: number) => c ? a : b, (a: number, b: number) => a < b ? 1 : 0, (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v)))
}

describe('움직임 보간', () => {
  const motion: Motion = { keys: [key(1, 0, 0, 10, 20, 0), key(3, 100, 50, 30, 40, 90)], from: 0.5, to: 4 }
  it('키 사이는 직선, 앞뒤는 첫/마지막 키를 유지', () => {
    expect(placementAt(motion, 2)).toEqual({ x: 50, y: 25, width: 20, height: 30, rotation: 45 })
    expect(placementAt(motion, 0)).toMatchObject({ x: 0, width: 10 })
    expect(placementAt(motion, 9)).toMatchObject({ x: 100, rotation: 90 })
    expect(placementAt({ keys: [key(2, 7)], from: 0, to: 5 }, 4)).toMatchObject({ x: 7 })
  })
  it('보이는 구간 밖은 숨김, sceneAt은 움직이는 항목만 바꾼다', () => {
    expect([visibleAt(motion, 0.4), visibleAt(motion, 0.5), visibleAt(motion, 4), visibleAt(motion, 4.1)]).toEqual([false, true, true, false])
    const still = { id: 's', x: 5, y: 5, width: 1, height: 1, rotation: 0 }
    const scene = { regions: [{ id: 'r', x: 0, y: 0, width: 1, height: 1, rotation: 0, motion }, still], stickers: [], other: 1 }
    expect(sceneAt(scene, 2).regions).toEqual([{ id: 'r', motion, x: 50, y: 25, width: 20, height: 30, rotation: 45 }, still])
    expect(sceneAt(scene, 5).regions).toEqual([still])
    expect(sceneAt(scene, 5).other).toBe(1)
  })
  it('키 기록: 가까운 키는 바꾸고, 아니면 추가하며 보이는 구간을 넓힌다', () => {
    const one = startMotion({ x: 1, y: 2, width: 3, height: 4, rotation: 0 }, 2, 10)
    expect(one).toEqual({ keys: [key(2, 1, 2, 3, 4)], from: 0, to: 10 })
    const replaced = setKey(one, 2.04, { x: 9, y: 9, width: 3, height: 4, rotation: 0 }, 0.05)
    expect(replaced.keys).toEqual([key(2, 9, 9, 3, 4)])
    const added = setKey({ ...one, from: 1, to: 3 }, 5, { x: 0, y: 0, width: 3, height: 4, rotation: 0 }, 0.05)
    expect(added.keys.map(item => item.t)).toEqual([2, 5])
    expect([added.from, added.to]).toEqual([1, 5])
    expect(keyNear(added, 4.97, 0.05)?.t).toBe(5)
    expect(keyNear(added, 4.9, 0.05)).toBeUndefined()
    expect(removeKey(added, 5.01, 0.05)!.keys.map(item => item.t)).toEqual([2])
    expect(removeKey(one, 2, 0.05)).toBeNull()
    expect(removeKey(one, 7, 0.05)).toBe(one)
    const full: Motion = { keys: Array.from({ length: MAX_MOTION_KEYS }, (_, i) => key(i, 0)), from: 0, to: MAX_MOTION_KEYS }
    expect(() => setKey(full, -5, one.keys[0], 0.05)).toThrow('3000')
  })
  it('보낼 이미지 크기는 가장 큰 크기, 2048에 맞춤', () => {
    expect(motionImageSize(motion)).toEqual({ width: 30, height: 40 })
    expect(motionImageSize({ keys: [key(0, 0, 0, 4096, 1000)], from: 0, to: 1 })).toEqual({ width: 2048, height: 500 })
  })
})

describe('ffmpeg 식', () => {
  it('보간과 같은 값을 내고, 앞뒤는 유지하며, 깊이는 log2(키 수) 수준', () => {
    const keys = Array.from({ length: 101 }, (_, i) => key(2 + i * 0.1, Math.sin(i / 7) * 300 + 500, i * 3, 50 + i, 60, i * 2))
    const motion: Motion = { keys, from: 0, to: 20 }
    for (const field of ['x', 'y', 'width', 'rotation'] as const) {
      const expression = motionExpression(keys, field, 1.5)
      for (const t of [0, 0.5, 0.53, 3.77, 7.1, 11.5, 15]) expect(evaluate(expression, t)).toBeCloseTo(placementAt(motion, t + 1.5)[field], 2)
      let depth = 0, most = 0
      for (const char of expression) { if (char === '(') most = Math.max(most, ++depth); else if (char === ')') depth-- }
      expect(most).toBeLessThan(20)
    }
    expect(motionExpression([key(3, 12.3456)], 'x', 0)).toBe('12.346')
    expect(motionExpression(keys, 'x', 0)).not.toMatch(/e[+-]|NaN|Infinity/)
  })
  it('단순화: 직선 위 키는 빼고 꺾이는 곳은 남긴다', () => {
    const line = Array.from({ length: 50 }, (_, i) => key(i, i * 2, 5))
    expect(simplifyKeys(line).map(item => item.t)).toEqual([0, 49])
    const bend = [...Array.from({ length: 10 }, (_, i) => key(i, i * 10)), ...Array.from({ length: 10 }, (_, i) => key(10 + i, 100 - i * 10))]
    expect(simplifyKeys(bend).map(item => item.t)).toEqual([0, 10, 19])
    const noisy = Array.from({ length: 30 }, (_, i) => key(i, i * 4 + (i % 2 ? 0.3 : -0.3)))
    const kept = simplifyKeys(noisy, 0.5)
    for (let t = 0; t <= 29; t += 0.5) expect(Math.abs(placementAt({ keys: kept, from: 0, to: 29 }, t).x - placementAt({ keys: noisy, from: 0, to: 29 }, t).x)).toBeLessThanOrEqual(0.6 + 1e-9)
  })
})

describe('검증', () => {
  const good: Motion = { keys: [key(0, 10), key(1, 20)], from: 0, to: 2 }
  it('올바른 움직임은 통과', () => expect(validMotion(good, video)).toBe(true))
  it.each([
    ['키 없음', { ...good, keys: [] }],
    ['추가 키', { ...good, extra: 1 }],
    ['키에 추가 항목', { ...good, keys: [{ ...key(0, 1), z: 1 }] }],
    ['시간 역순', { ...good, keys: [key(1, 0), key(0.5, 0)] }],
    ['같은 시간', { ...good, keys: [key(1, 0), key(1, 0)] }],
    ['NaN', { ...good, keys: [key(0, Number.NaN)] }],
    ['문자열', { ...good, keys: [{ ...key(0, 0), x: '1' }] }],
    ['영상 밖 시간', { ...good, keys: [key(12, 0)] }],
    ['너무 큼', { ...good, keys: [key(0, 0, 0, 9000)] }],
    ['0 크기', { ...good, keys: [key(0, 0, 0, 0)] }],
    ['from > to', { ...good, from: 3, to: 2 }],
    ['키가 너무 많음', { ...good, keys: Array.from({ length: MAX_MOTION_KEYS + 1 }, (_, i) => key(i / 1000, 0)) }],
    ['배열', [good]]
  ])('거부: %s', (_name, value) => expect(validMotion(value, video)).toBe(false))
})
