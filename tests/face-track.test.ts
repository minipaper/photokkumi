import { describe, expect, it } from 'vitest'
import { faceAt, followFace, linkFaces, trackFps, trackRegion, MAX_TRACK_FRAMES, type FaceSample } from '../src/shared/face-track'
import { placementAt } from '../src/shared/motion'

const face = (x: number, y: number, size = 40, score = 0.9) => ({ x, y, width: size, height: size, score })
/** Two faces crossing paths slowly, one fast face, and a one-frame false detection. */
function samples(): FaceSample[] {
  return Array.from({ length: 30 }, (_, i) => {
    const t = 1 + i * 0.1
    const faces = [face(100 + i * 4, 100), face(400 - i * 4, 300), face(50 + i * 30, 500, 60)]
    if (i === 12) faces.push(face(900, 50, 20, 0.62))
    if (i >= 10 && i <= 13) faces.splice(1, 1) // the second face is missed for 0.4 s
    return { t, faces }
  })
}

describe('얼굴 잇기', () => {
  it('사람마다 한 트랙, 잠깐 놓쳐도 이어지고, 한 번 잡힌 오검출은 버린다', () => {
    const tracks = linkFaces(samples())
    expect(tracks).toHaveLength(3)
    const [first, second, fast] = tracks
    expect(first.boxes).toHaveLength(30)
    expect(first.boxes.every((box, i) => box.x === 100 + i * 4)).toBe(true)
    expect(second.boxes).toHaveLength(26)
    expect(second.boxes.every(box => box.y === 300)).toBe(true)
    expect(fast.boxes).toHaveLength(30)
    expect(fast.boxes.every(box => box.y === 500)).toBe(true)
  })
  it('너무 오래 사라지면 새 트랙, 크기가 크게 다르면 다른 얼굴', () => {
    const gap = [0, 0.1, 0.2, 1.2, 1.3, 1.4].map(t => ({ t, faces: [face(100, 100)] }))
    expect(linkFaces(gap)).toHaveLength(2)
    const sizes = [0, 0.1, 0.2].map(t => ({ t, faces: [face(100, 100, 40), face(100, 100, 100)] }))
    expect(linkFaces(sizes).map(track => track.boxes.length)).toEqual([3, 3])
  })
  it('표본이 적으면 한 번만 잡힌 얼굴도 남긴다', () => {
    expect(linkFaces([{ t: 0, faces: [face(0, 0)] }])).toHaveLength(1)
  })
  it('분석 프레임 수는 1200 이하', () => {
    expect(trackFps(30)).toBe(10)
    expect(trackFps(600)).toBe(2)
    for (const span of [0.3, 7, 119, 121, 300, 600]) expect(Math.ceil(span * trackFps(span))).toBeLessThanOrEqual(MAX_TRACK_FRAMES)
  })
})

describe('얼굴 트랙 → 가림·스티커', () => {
  const track = linkFaces(samples())[0]
  const region = trackRegion(track, 0.1, 10)
  it('가림은 얼굴보다 조금 큰 타원, 앞뒤로 한 간격 더 보인다', () => {
    expect(region.keys).toHaveLength(30)
    expect(region.keys[5]).toMatchObject({ x: 100 + 5 * 4 + 20, y: 120, width: 52, height: 56, rotation: 0 })
    expect(region.from).toBeCloseTo(0.9)
    expect(region.to).toBeCloseTo(4)
    expect(trackRegion(track, 0.1, 3.5).to).toBe(3.5)
  })
  it('흔들림을 이웃 표본과 섞어 줄인다', () => {
    const jitter = { boxes: [0, 1, 2, 3, 4].map(i => ({ ...face(100 + (i % 2 ? 6 : 0), 100), t: i * 0.1 })) }
    const keys = trackRegion(jitter, 0.1, 10).keys
    expect(keys[0].x).toBe(120)
    // 120, 126, 120, 126, 120 → the middle keys settle at 123.
    expect(keys.slice(1, 4).map(key => key.x)).toEqual([123, 123, 123])
  })
  it('스티커는 얼굴과의 거리·크기 비율을 지키며 따라간다', () => {
    const at = placementAt(region, 2)
    const sticker = { x: at.x + at.width / 2, y: at.y - at.height, width: at.width / 2, height: at.width / 4, rotation: 15 }
    const ride = followFace(region, sticker, 2)!
    expect(placementAt(ride, 2)).toMatchObject({ x: expect.closeTo(sticker.x, 6), y: expect.closeTo(sticker.y, 6), width: expect.closeTo(sticker.width, 6), rotation: 15 })
    const later = placementAt(region, 3.5), moved = placementAt(ride, 3.5)
    expect(moved.x - later.x).toBeCloseTo(later.width / 2)
    expect(moved.y - later.y).toBeCloseTo(-later.height)
    expect([ride.from, ride.to]).toEqual([region.from, region.to])
    expect(followFace(region, sticker, 6)).toBeNull()
  })
  it('가까운 얼굴 고르기: 그 시점에 보이는 얼굴 중 가장 가까운 것', () => {
    const faces = linkFaces(samples()).map(item => trackRegion(item, 0.1, 10))
    const second = placementAt(faces[1], 1.5)
    expect(faceAt(faces, 1.5, { x: second.x + 3, y: second.y })).toBe(faces[1])
    expect(faceAt(faces, 8, { x: 0, y: 0 })).toBeNull()
  })
})
