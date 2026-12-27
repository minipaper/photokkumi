import { describe, expect, it } from 'vitest'
import { cameraShift, coverFace, faceAt, followFace, followLook, linkFaces, trackFps, trackRegion, trackSide, MAX_TRACK_FRAMES, type FaceSample, type GrayFrame } from '../src/shared/face-track'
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
    const gap = [0, 0.1, 0.2, 2.2, 2.3, 2.4].map(t => ({ t, faces: [face(100, 100)] }))
    expect(linkFaces(gap)).toHaveLength(2)
    const sizes = [0, 0.1, 0.2].map(t => ({ t, faces: [face(100, 100, 40), face(100, 100, 100)] }))
    expect(linkFaces(sizes).map(track => track.boxes.length)).toEqual([3, 3])
  })
  it('흐릿해진(점수 낮은) 얼굴도 이미 찾은 얼굴이면 앞뒤로 이어지고, 혼자서는 얼굴이 되지 않는다', () => {
    const score = (i: number) => i < 4 || (i > 8 && i < 14) ? 0.4 : 0.8
    const tracks = linkFaces(Array.from({ length: 20 }, (_, i) => ({ t: i * 0.1, faces: [face(100 + i * 5, 100, 40, score(i)), face(600, 50, 30, 0.45)] })))
    expect(tracks).toHaveLength(1)
    expect(tracks[0].boxes.map(box => box.x)).toEqual(Array.from({ length: 20 }, (_, i) => 100 + i * 5))
  })
  it('1초쯤 사라졌다 같은 자리에 나타나면 한 사람, 그 사이 다른 얼굴이 앞을 가리면 나눈다', () => {
    const at = (passing: boolean) => Array.from({ length: 30 }, (_, i) => ({ t: i * 0.1, faces: [
      ...(i < 10 || i > 20 ? [face(100, 100)] : []), ...(passing ? [face(-40 + i * 10, 95, 60)] : [])] }))
    expect(linkFaces(at(false))).toHaveLength(1)
    expect(linkFaces(at(true)).filter(track => track.boxes[0].width === 40)).toHaveLength(2)
  })
  it('표본이 적으면 한 번만 잡힌 얼굴도 남긴다', () => {
    expect(linkFaces([{ t: 0, faces: [face(0, 0)] }])).toHaveLength(1)
  })
  it('분석 프레임 수는 1200 이하', () => {
    expect(trackFps(30)).toBe(10)
    expect(trackFps(600)).toBe(2)
    expect([trackSide(110), trackSide(600), trackSide(1200)]).toEqual([1280, 960, 640])
    for (const span of [0.3, 7, 119, 121, 300, 600]) expect(Math.ceil(span * trackFps(span))).toBeLessThanOrEqual(MAX_TRACK_FRAMES)
  })
})

describe('얼굴 트랙 → 가림·스티커', () => {
  const track = linkFaces(samples())[0]
  const region = trackRegion(track, 0.1, 10)
  it('가림은 얼굴보다 조금 큰 타원, 앞뒤로 두 간격 더 보인다', () => {
    expect(region.keys).toHaveLength(30)
    expect(region.keys[5]).toMatchObject({ x: 100 + 5 * 4 + 20, y: 120, width: 52, height: 56, rotation: 0 })
    expect(region.from).toBeCloseTo(0.8)
    expect(region.to).toBeCloseTo(4.1)
    expect(trackRegion(track, 0.1, 3.5).to).toBe(3.5)
  })
  it('한 표본만 튄 좌표는 버리고, 놓친 사이는 이어 채우며, 고른 움직임은 그대로 둔다', () => {
    const boxes = Array.from({ length: 11 }, (_, i) => ({ ...face(100 + i * 10, 100), t: i * 0.1 }))
    boxes[5] = { ...boxes[5], x: 400, y: 10, width: 60 }
    const keys = trackRegion({ boxes: boxes.filter((_, i) => i !== 2 && i !== 3) }, 0.1, 10).keys
    expect(keys).toHaveLength(11)
    for (const [i, key] of keys.entries()) { expect(Math.abs(key.x - (120 + i * 10)), `key ${i}`).toBeLessThan(8); expect(key.y).toBeCloseTo(120, 0); expect(key.width).toBeCloseTo(52) }
  })
  it('흔들림을 이웃 표본과 섞어 줄인다', () => {
    const jitter = { boxes: [0, 1, 2, 3, 4].map(i => ({ ...face(100 + (i % 2 ? 6 : 0), 100), t: i * 0.1 })) }
    const keys = trackRegion(jitter, 0.1, 10).keys
    expect(keys[0].x).toBe(120)
    // 120, 126, 120, 126, 120 → alternating samples settle within 2 px.
    const middle = keys.slice(1, 4).map(key => key.x)
    expect(Math.max(...middle) - Math.min(...middle)).toBeLessThanOrEqual(2)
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
  it('얼굴을 덮는 스티커: 비율을 지키며 가림 영역을 다 덮고 같은 길을 따라간다', () => {
    for (const sticker of [{ width: 200, height: 100 }, { width: 90, height: 300 }]) {
      const worn = coverFace(region, sticker, 1.2)
      worn.keys.forEach((key, i) => {
        expect(key).toMatchObject({ t: region.keys[i].t, x: region.keys[i].x, y: region.keys[i].y, rotation: 0 })
        expect(key.width / key.height).toBeCloseTo(sticker.width / sticker.height)
        expect(key.width).toBeGreaterThan(region.keys[i].width); expect(key.height).toBeGreaterThan(region.keys[i].height)
      })
      expect([worn.from, worn.to]).toEqual([region.from, region.to])
    }
  })
  it('가까운 얼굴 고르기: 그 시점에 보이는 얼굴 중 가장 가까운 것', () => {
    const faces = linkFaces(samples()).map(item => trackRegion(item, 0.1, 10))
    const second = placementAt(faces[1], 1.5)
    expect(faceAt(faces, 1.5, { x: second.x + 3, y: second.y })).toBe(faces[1])
    expect(faceAt(faces, 8, { x: 0, y: 0 })).toBeNull()
  })
})

describe('얼굴이 안 보일 때 머리 모양 따라가기', () => {
  /** A textured room moved by the camera, with a dark head over a light collar at (x, y) in the frame. */
  function frame(camera: number, head: { x: number; y: number } | null): GrayFrame {
    const width = 320, height = 180, data = new Uint8Array(width * height)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const wx = x + camera
      let value = 170 + 35 * Math.sin(wx / 23) * Math.cos(y / 17) + 25 * Math.sin(wx / 71 + y / 40)
      if (head) {
        if (Math.hypot((x - head.x) / 9, (y - head.y) / 11) < 1) value = y < head.y ? 30 : 140
        else if (Math.abs(x - head.x) < 14 && y >= head.y + 11 && y < head.y + 40) value = 60
      }
      data[y * width + x] = value
    }
    return { width, height, data }
  }
  const track = { boxes: [0, 1, 2].map(i => ({ x: 192, y: 63, width: 16, height: 18, score: 0.9, t: i * 0.1 })) }
  const head = (camera: number, own = 0) => ({ x: 200 - camera + own, y: 70 })
  const from = (camera: (step: number) => number, visible: (step: number) => boolean, last = 20) => async (step: number) =>
    step > last ? null : { t: 0.2 + step * 0.1, frame: frame(camera(step), visible(step) ? head(camera(step), step) : null) }

  it('카메라가 휙 돌아도(한 표본에 얼굴 폭 3배) 머리를 따라간다', async () => {
    const camera = (step: number) => Math.min(150, step * 48)
    const shift = cameraShift(frame(0, null), frame(48, null))
    expect(Math.abs(shift.x + 48)).toBeLessThanOrEqual(4); expect(Math.abs(shift.y)).toBeLessThanOrEqual(4)
    const added = await followLook(track, 'last', from(camera, () => true, 5))
    expect(added).toHaveLength(5)
    added.forEach((box, i) => expect(Math.abs(box.x + 8 - head(camera(i + 1), i + 1).x), `step ${i + 1}`).toBeLessThan(5))
  })
  it('머리가 사라지면 멈추고, 1.5초를 넘기지 않는다', async () => {
    expect((await followLook(track, 'last', from(() => 0, step => step < 4))).length).toBe(3)
    expect((await followLook(track, 'last', from(() => 0, () => true, 40))).length).toBe(15)
  })
  it('다른 얼굴이 그 자리를 가리면 멈춘다', async () => {
    const other = { boxes: [{ x: 196, y: 64, width: 20, height: 22, score: 0.9, t: 0.5 }] }
    expect((await followLook(track, 'last', from(() => 0, () => true), [track, other])).length).toBe(2)
  })
})
