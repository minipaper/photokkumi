import { describe, expect, it } from 'vitest'
import { computeSnap, rotatedHalfExtents } from '../src/shared/snap'

const FRAME = { x: 0, y: 0, width: 1000, height: 800 }

describe('computeSnap', () => {
  it('프레임 가로·세로 중앙 근처로 끌면 중앙에 자석 스냅되고 중앙 가이드를 돌려준다', () => {
    const res = computeSnap({ id: 'a', x: 504, y: 396, width: 120, height: 80 }, [], FRAME, 6)
    expect(res.x).toBe(500)
    expect(res.y).toBe(400)
    expect(res.guides).toHaveLength(2)
    expect(res.guides[0]).toMatchObject({ orientation: 'vertical', position: 500, start: 0, end: 800, center: true })
    expect(res.guides[1]).toMatchObject({ orientation: 'horizontal', position: 400, start: 0, end: 1000, center: true })
  })

  it('허용 오차 밖이거나 threshold <= 0이면 원래 좌표를 유지한다', () => {
    const far = computeSnap({ id: 'a', x: 520, y: 420, width: 120, height: 80 }, [], FRAME, 6)
    expect(far).toEqual({ x: 520, y: 420, guides: [] })
    const disabled = computeSnap({ id: 'a', x: 501, y: 401, width: 120, height: 80 }, [], FRAME, 0)
    expect(disabled).toEqual({ x: 501, y: 401, guides: [] })
  })

  it('프레임 가장자리(좌/우/상/하)에 아이템 가장자리가 맞으면 스냅된다', () => {
    const res = computeSnap({ id: 'a', x: 53, y: 763, width: 100, height: 80 }, [], FRAME, 6)
    // left = 53 - 50 = 3 -> snaps to 0 (x = 50), bottom = 763 + 40 = 803 -> snaps to 800 (y = 760)
    expect(res.x).toBe(50)
    expect(res.y).toBe(760)
    expect(res.guides.map(g => g.center)).toEqual([false, false])
  })

  it('다른 요소의 중심과 경계에 스냅되고 자기 자신과는 스냅하지 않는다', () => {
    const peer = { id: 'b', x: 250, y: 200, width: 100, height: 100 }
    const self = { id: 'a', x: 254, y: 353, width: 100, height: 80 }
    const res = computeSnap(self, [self, peer], FRAME, 6)
    expect(res.x).toBe(250)
    expect(res.y).toBe(353)
    expect(res.guides).toHaveLength(1)
    expect(res.guides[0]).toMatchObject({ orientation: 'vertical', position: 250, start: 150, end: 393, center: false })
  })

  it('90도 회전한 요소의 외접 경계로 가장자리 스냅을 계산한다', () => {
    expect(rotatedHalfExtents(200, 100, 90)).toEqual({ halfW: 50, halfH: 100 })
    const res = computeSnap({ id: 'a', x: 52, y: 400, width: 200, height: 100, rotation: 90 }, [], FRAME, 6)
    // Rotated halfW = 50 -> left = 2 -> snaps to frame left 0 -> x = 50
    expect(res.x).toBe(50)
  })
})
