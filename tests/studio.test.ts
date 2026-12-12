import { describe, expect, it } from 'vitest'
import { STUDIO_SCENE_IDS, STUDIO_SIZES } from '../src/shared/ai-studio'
import { flattenQuad, flattenedSize, insetQuad, project, quadHomography, scaleQuad, validQuad, type Quad } from '../src/shared/homography'
import { ILLUST_SIZES, spreadIllustPlacements, validIllustSaveRequest } from '../src/shared/illust-compose'
import type { Rgba } from '../src/shared/picture-import'
import { CENTER_CROP, STUDIO_RATIOS, cropWindow, moveCrop, nearestRatio } from '../src/shared/studio-crop'
import { EDGE_TOLERANCE, OBJECT_FOUND, blendProduct, closeGaps, edgeShifts, findObject, flatGuides, objectGuides, objectMatch, productMask, relightGains, softBlur, solidProduct } from '../src/shared/studio-harmony'
import { applyTone, blendChanges, changeMask, matchTone } from '../src/shared/studio-patch'
import { STUDIO_SCENES } from '../src/shared/studio-prompts'
import { SCENE_BASE, podiumFor, productRect, scenesFirstFor } from '../src/shared/studio-scene'

const image = (width: number, height: number, pixel: (x: number, y: number) => readonly number[]): Rgba => {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const [r, g, b, a = 255] = pixel(x, y); data.set([r, g, b, a], (y * width + x) * 4) }
  return { data, width, height }
}
const at = ({ data, width }: Rgba, x: number, y: number) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]

describe('비율과 자르기', () => {
  it('가장 적게 잘리는 비율을 고른다', () => {
    expect(nearestRatio({ width: 3000, height: 4000 })).toBe('3:4')
    expect(nearestRatio({ width: 1080, height: 1920 })).toBe('3:4')
    expect(nearestRatio({ width: 1920, height: 1080 })).toBe('4:3')
    expect(nearestRatio({ width: 1000, height: 1080 })).toBe('1:1')
  })
  it('프롬프트로 수정은 사진에 더 가까운 비율까지 쓰고, 생성 크기와 저장 크기의 비율이 같다', () => {
    expect(nearestRatio({ width: 1080, height: 1920 }, STUDIO_RATIOS)).toBe('9:16')
    expect(nearestRatio({ width: 6000, height: 4000 }, STUDIO_RATIOS)).toBe('3:2')
    expect(nearestRatio({ width: 3000, height: 4000 }, STUDIO_RATIOS)).toBe('3:4')
    for (const ratio of STUDIO_RATIOS) {
      const small = STUDIO_SIZES[ratio], size = ILLUST_SIZES[ratio]
      expect(small.width % 16 + small.height % 16, ratio).toBe(0)
      expect(size.width * small.height, ratio).toBe(size.height * small.width)
    }
  })
  it('가운데를 자르고 끌면 사진 끝에서 멈춘다', () => {
    const photo = { width: 2000, height: 1000 }, canvas = { width: 1200, height: 1600 }
    expect(cropWindow(photo, canvas, CENTER_CROP)).toEqual({ x: 625, y: 0, width: 750, height: 1000 })
    // 오른쪽으로 끌면 왼쪽이 더 보인다.
    expect(cropWindow(photo, canvas, moveCrop(photo, canvas, CENTER_CROP, 100, 50)).x).toBeCloseTo(562.5)
    expect(moveCrop(photo, canvas, CENTER_CROP, 1e5, 0)).toEqual({ x: 0, y: 0.5 })
  })
})

describe('모서리 펴기', () => {
  const quad: Quad = [{ x: 20, y: 10 }, { x: 180, y: 40 }, { x: 170, y: 190 }, { x: 30, y: 150 }]
  it('단위 사각형의 네 모서리를 정확히 네 점으로 보낸다', () => {
    const matrix = quadHomography(quad)
    for (const [[u, v], corner] of [[[0, 0], quad[0]], [[1, 0], quad[1]], [[1, 1], quad[2]], [[0, 1], quad[3]]] as const) {
      expect(project(matrix, u, v).x).toBeCloseTo(corner.x, 8)
      expect(project(matrix, u, v).y).toBeCloseTo(corner.y, 8)
    }
  })
  it('원근 변환이라 중심은 대각선의 교점이다(평균 위치가 아니다)', () => {
    const trapezoid: Quad = [{ x: 40, y: 0 }, { x: 60, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]
    const center = project(quadHomography(trapezoid), 0.5, 0.5)
    expect(center.x).toBeCloseTo(50, 8)
    expect(center.y).toBeCloseTo(100 / 6, 8)
  })
  it('기울어진 면의 네 구역 색이 제자리로 펴진다', () => {
    const matrix = quadHomography(quad), colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]]
    const photo = image(200, 200, () => [9, 9, 9])
    for (let v = 0; v < 1; v += 0.002) for (let u = 0; u < 1; u += 0.002) {
      const p = project(matrix, u, v)
      photo.data.set(colors[(v < 0.5 ? 0 : 2) + (u < 0.5 ? 0 : 1)], (Math.floor(p.y) * 200 + Math.floor(p.x)) * 4)
    }
    const flat = flattenQuad(photo, quad, 100, 100)
    expect([at(flat, 25, 25), at(flat, 75, 25), at(flat, 25, 75), at(flat, 75, 75)].map(pixel => pixel.slice(0, 3))).toEqual(colors)
  })
  it('마주 보는 변의 길이로 비율을 정하고 긴 변을 2000px로 제한한다', () => {
    expect(flattenedSize([{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 400 }, { x: 0, y: 400 }])).toEqual({ width: 300, height: 400 })
    expect(flattenedSize(scaleQuad([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], 3000, 4000))).toEqual({ width: 1500, height: 2000 })
  })
  it('엇갈리거나 한 줄로 선 네 점은 거절한다', () => {
    expect(insetQuad()[0]).toEqual({ x: 0.12, y: 0.12 })
    expect(validQuad(insetQuad())).toBe(true)
    const [a, b, c, d] = insetQuad()
    expect(validQuad([b, a, c, d])).toBe(false)
    expect(validQuad([a, a, c, d])).toBe(false)
    expect(validQuad([a, b, { x: 0.5, y: 0.12 }, d])).toBe(false)
  })
})

describe('프롬프트로 수정 합성', () => {
  // A textured photo; the engine redraws it warmer, with slightly different grain and one new red square.
  const photo = image(200, 160, (x, y) => [80 + (x * 7 + y * 13) % 90, 90 + (x * 5 + y * 3) % 80, 100 + (x + y * 11) % 70])
  const redrawn = (change: (x: number, y: number) => boolean) => image(200, 160, (x, y) => {
    const [r, g, b] = at(photo, x, y), grain = (x + y) % 2 ? 4 : -4
    return change(x, y) ? [230, 20, 20] : [r * 1.05 + 12 + grain, g + grain, b * 0.95 - 4 + grain]
  })
  const square = (x: number, y: number) => x >= 60 && x < 110 && y >= 50 && y < 100
  it('바뀐 곳만 새 그림을 쓰고 나머지는 원본 화소를 그대로 둔다', () => {
    const edited = redrawn(square), tone = matchTone(photo, edited)
    applyTone(edited, tone)
    const mask = changeMask(photo, edited) as Float32Array
    expect(mask).toBeInstanceOf(Float32Array)
    const out = { ...photo, data: new Uint8ClampedArray(photo.data) }
    blendChanges(out, edited, mask, 200, 160)
    expect(at(out, 85, 75)[0]).toBeGreaterThan(200)
    expect(at(out, 20, 20)).toEqual(at(photo, 20, 20))
    expect(at(out, 180, 140)).toEqual(at(photo, 180, 140))
  })
  it('달라진 것이 없으면 none, 거의 다 바뀌면 whole', () => {
    const same = redrawn(() => false)
    applyTone(same, matchTone(photo, same))
    expect(changeMask(photo, same)).toBe('none')
    // Small specks all over are noise, however many there are.
    const large = image(1024, 768, () => [120, 120, 120]), specks = image(1024, 768, (x, y) => x % 100 < 14 && y % 100 < 14 ? [220, 120, 120] : [120, 120, 120])
    expect(changeMask(large, specks)).toBe('none')
    expect(changeMask(large, image(1024, 768, (x, y) => x < 70 && y < 70 ? [220, 120, 120] : [120, 120, 120]))).toBeInstanceOf(Float32Array)
    const night = image(200, 160, (x, y) => at(photo, x, y).slice(0, 3).map(value => value * 0.3))
    expect(matchTone(photo, night)).toEqual({ gain: [1, 1, 1], offset: [0, 0, 0] })
    expect(changeMask(photo, night)).toBe('whole')
  })
})

describe('장면 배치', () => {
  const canvas = STUDIO_SIZES['3:4'], bottle = { width: 300, height: 900 }
  it('받침대 장면은 바닥선에 세우고 린넨은 가운데 눕힌다', () => {
    const standing = productRect(bottle, canvas, 'stone_podium', 'object', 1), lying = productRect(bottle, canvas, 'linen_flatlay', 'flat', 1)
    expect(standing.y + standing.height).toBeCloseTo(canvas.height * SCENE_BASE)
    expect(standing.x + standing.width / 2).toBeCloseTo(canvas.width / 2)
    expect(lying.y + lying.height / 2).toBeCloseTo(canvas.height / 2)
  })
  it('책·상자에는 눕힌 배경을 먼저 보여준다', () => {
    expect(scenesFirstFor('flat', STUDIO_SCENES).slice(0, 5).map(item => item.id)).toEqual(['linen_flatlay', 'linen_plain', 'marble_flatlay', 'wood_flatlay', 'leaf_flatlay'])
    expect(scenesFirstFor('flat', STUDIO_SCENES)).toHaveLength(STUDIO_SCENES.length)
    expect(scenesFirstFor('object', STUDIO_SCENES)[0].id).toBe('stone_podium')
  })
  it.each(Object.entries(STUDIO_SIZES))('가장 크게 해도 %s 캔버스 안에 들어온다', (_ratio, size) => {
    for (const scene of STUDIO_SCENE_IDS) for (const product of [bottle, { width: 900, height: 200 }]) {
      const rect = productRect(product, size, scene, 'object', 1.4)
      expect(rect.x).toBeGreaterThanOrEqual(0)
      expect(rect.y).toBeGreaterThanOrEqual(0)
      expect(rect.width / rect.height).toBeCloseTo(product.width / product.height)
    }
  })
  it('받침대 너비는 제품 너비를 따라가고 캔버스를 넘지 않는다', () => {
    const podium = (width: number) => podiumFor({ x: 0, y: 0, width, height: 300 }, canvas)
    expect(podium(400).rx).toBeGreaterThan(podium(300).rx)
    expect(podium(300).rx * 2).toBeGreaterThan(300)
    expect(podium(700).rx * 2).toBeLessThan(canvas.width)
  })
})

// Searching for the product takes over a second on slow CI machines.
describe('원본 제품 되돌리기', { timeout: 30_000 }, () => {
  const W = 200, H = 240, rect = { x: 50, y: 60, width: 100, height: 120 }
  const inside = (x: number, y: number) => x >= 50 && x < 150 && y >= 60 && y < 180
  const label = (x: number, y: number) => ((x * 7 + y * 13) % 23 < 9 ? [40, 60, 90] : [210, 190, 160])
  const product = image(W, H, (x, y) => inside(x, y) ? [...label(x, y), 255] : [0, 0, 0, 0])
  const scene = (dx = 0, tint = [1, 1, 1], plain = false) => image(W, H, (x, y) => inside(x - dx, y) ? (plain ? [225, 225, 225] : label(x - dx, y)).map((value, c) => value * tint[c]) : [120, 110, 100])

  it('흐리기는 평균 밝기를 지킨다', () => {
    const flat = softBlur(new Float32Array(400).fill(7), 20, 20, 1, 3)
    expect(Math.max(...flat)).toBeCloseTo(7)
    expect(Math.min(...flat)).toBeCloseTo(7)
  })
  it('누끼 둘레의 흐린 얼룩을 지우고 실제 제품 크기로 자른다', () => {
    const hazy = image(W, H, (x, y) => inside(x, y) ? [200, 100, 50, 255] : y < 230 ? [120, 120, 120, 30] : [0, 0, 0, 0])
    const solid = solidProduct(hazy)!
    expect([solid.width, solid.height]).toEqual([102, 122])
    expect(at(solid, 0, 0)[3]).toBe(0); expect(at(solid, 1, 1)).toEqual([200, 100, 50, 255])
    expect(solidProduct(image(W, H, () => [10, 10, 10, 40]))).toBeNull()
  })
  it('마스크는 가장자리를 안쪽으로 줄이고 부드럽게 한다', () => {
    const mask = productMask(product), edge = (x: number) => mask[120 * W + x]
    expect(edge(49)).toBeLessThan(0.1)
    expect(edge(51)).toBeGreaterThan(edge(50))
    expect(edge(100)).toBeCloseTo(1)
  })
  it('AI의 은은한 빛은 옮기되 변화 폭을 제한하고 무늬는 원본을 지킨다', () => {
    const gains = relightGains(scene(0, [1, 0.8, 0.6]), product, 'object'), middle = (120 * W + 100) * 3
    expect(gains[middle]).toBeCloseTo(1, 1)
    expect(gains[middle + 2]).toBeLessThan(0.75)
    expect(relightGains(image(W, H, () => [0, 0, 0]), product, 'object').reduce((low, value) => Math.min(low, value))).toBeGreaterThanOrEqual(1 - 0.45 * 0.75 - 1e-6)
    const out = scene(0, [1, 1, 1], true)
    blendProduct(out, product, productMask(product), new Float32Array(W * H * 3).fill(1), W, H)
    expect(at(out, 100, 120)).toEqual(at(product, 100, 120))
    expect(at(out, 10, 10)).toEqual([120, 110, 100, 255])
  })
  it('물건은 조금 밀리거나 커져도 찾아서 되돌리고, 다른 물건이면 거절한다', () => {
    const still = objectGuides(scene(0, [0.9, 0.85, 0.8]), product, rect)!
    expect(still.x.from.map(Math.round)).toEqual(still.x.to)
    const moved = objectGuides(scene(4), product, rect)!
    expect(moved.x.to).toEqual([0, 50, 150, W])
    expect(Math.abs(moved.x.from[1] - 54)).toBeLessThan(1.5); expect(Math.abs(moved.x.from[2] - 154)).toBeLessThan(1.5)
    // Drawn longer: the top fits but the lower label sits further down, so it would show twice.
    const longer = image(W, H, (x, y) => inside(x, Math.min(y, 170)) ? (y < 120 ? label(x, y) : y < 136 ? [210, 190, 160] : label(x, y - 16)) : [120, 110, 100])
    expect(findObject(longer, product, rect).stretch).toBeGreaterThan(0.25)
    expect(objectGuides(longer, product, rect)).toBeNull()
    const other = image(W, H, (x, y) => inside(x, y) ? [(x * 37 + y * 91) % 200, (x * 53 + y * 17) % 200, 90, 255] : [120, 110, 100, 255])
    expect(findObject(other, product, rect).score).toBeLessThan(OBJECT_FOUND)
    expect(objectGuides(other, product, rect)).toBeNull()
  })
  it('무늬 없는 물건은 윤곽으로 판단한다', () => {
    const plain = image(W, H, (x, y) => inside(x, y) ? [220, 220, 220, 255] : [0, 0, 0, 0])
    expect(objectMatch(scene(0, [1, 1, 1], true), plain)).toBeNull()
    expect(objectGuides(scene(0, [1, 1, 1], true), plain, rect)).not.toBeNull()
    expect(objectGuides(scene(5, [1, 1, 1], true), plain, rect)).toBeNull()
  })
  it('누끼 안쪽이 반투명하게 빈 곳은 메우고, 손잡이처럼 뚫린 곳은 남긴다', () => {
    const size = 100, alpha = new Uint8ClampedArray(size * size)
    for (let y = 10; y < 90; y++) for (let x = 10; x < 90; x++) alpha[y * size + x] = x >= 20 && x < 45 && y >= 30 && y < 60 ? 70 : x >= 60 && x < 80 && y >= 30 && y < 60 ? 0 : x === 10 ? 140 : 230
    const closed = closeGaps(alpha, size, size), value = (x: number, y: number) => closed[y * size + x]
    expect(value(30, 45)).toBe(255); expect(value(50, 75)).toBe(255)
    expect(value(70, 45)).toBe(0); expect(value(5, 5)).toBe(0); expect(value(10, 50)).toBe(140)
  })
  it('책·상자는 안쪽 글자가 사라져도 네 변으로 맞추고, 밀린 만큼 되돌리며, 변이 없으면 거절한다', () => {
    const guides = flatGuides(scene(0, [1, 1, 1], true), product, rect)!
    expect(guides.x.to).toEqual([0, 50, 150, W]); expect(guides.x.from).toEqual([0, 50, 150, W])
    expect(Math.abs(edgeShifts(scene(4, [1, 1, 1], true), product, rect).left)).toBeGreaterThan(EDGE_TOLERANCE)
    // A slip is undone: what the AI drew at 54~154 lands back on 50~150.
    const moved = flatGuides(scene(4, [1, 1, 1], true), product, rect)!
    expect(moved.x.to).toEqual([0, 50, 150, W])
    expect(moved.x.from.map(Math.round)).toEqual([0, 54, 154, W]); expect(moved.y.from.map(Math.round)).toEqual([0, 60, 180, H])
    expect(flatGuides(image(W, H, () => [200, 200, 200]), product, rect)).toBeNull()
  })
  it('표지에 인쇄된 진한 테두리는 밀린 변으로 보지 않는다', () => {
    // 배경과 비슷한 바깥 여백 안쪽 5px에 진한 테두리가 있는 표지
    const cover = (x: number, y: number) => x < 55 || x >= 145 || y < 65 || y >= 175 ? [140, 130, 120] : [20, 30, 60]
    const framed = image(W, H, (x, y) => inside(x, y) ? [...cover(x, y), 255] : [0, 0, 0, 0])
    const drawn = (dx: number) => image(W, H, (x, y) => inside(x - dx, y) ? cover(x - dx, y) : [120, 110, 100])
    expect(flatGuides(drawn(0), framed, rect)!.x.from).toEqual([0, 50, 150, W])
    // Moved by exactly the width of that margin its edges alone cannot tell, but its print does.
    const moved = flatGuides(drawn(5), framed, rect)!
    expect(Math.abs(moved.x.from[1] - 55)).toBeLessThan(1.5); expect(Math.abs(moved.x.from[2] - 155)).toBeLessThan(1.5)
  })
  it('표지가 크게 그려져도 안쪽 글자를 변으로 착각하지 않는다', () => {
    // A title line, a sun and a dark band with a thin line of small print near the bottom edge.
    const art = (x: number, y: number) => y > 150 ? (y > 168 && y < 171 && x > 60 && x < 100 ? [230, 230, 220] : [25, 50, 55]) : y > 75 && y < 84 && x > 60 && x < 120 ? [240, 235, 215] : Math.hypot(x - 105, y - 118) < 20 ? [240, 190, 90] : [40, 90, 85]
    const cover = image(W, H, (x, y) => inside(x, y) ? [...art(x, y), 255] : [0, 0, 0, 0])
    const grown = image(W, H, (x, y) => { const px = 100 + (x - 100) / 1.06, py = 120 + (y - 130) / 1.06; return inside(px, py) ? art(px, py) : [200, 195, 190] })
    const guides = flatGuides(grown, cover, rect)!
    ;[[guides.x.from[1], 47], [guides.x.from[2], 153], [guides.y.from[1], 66.4], [guides.y.from[2], 193.6]].forEach(([found, real]) => expect(Math.abs(found - real)).toBeLessThan(2.5))
  })
})

describe('저장 요청', () => {
  it('타이틀 없는 결과도 PNG·JPG를 고를 수 있고 다른 형식은 거절한다', () => {
    const request = { sourceName: 'a.jpg', kind: 'result', png: new Uint8Array(1) }
    expect(validIllustSaveRequest(request)).toBe(true)
    expect(validIllustSaveRequest({ ...request, format: 'jpg' })).toBe(true)
    expect(validIllustSaveRequest({ ...request, format: 'webp' })).toBe(false)
    expect(validIllustSaveRequest({ ...request, kind: 'title' })).toBe(false)
    expect(validIllustSaveRequest({ sourceName: 'a.jpg', png: new Uint8Array(1), format: 'jpg' })).toBe(false)
  })
})

describe('누끼 첫 배치', () => {
  const sources = Array.from({ length: 8 }, (_, i) => ({ width: 400 + i * 90, height: 700 - i * 60 }))
  it.each(Object.values(ILLUST_SIZES))('$width×$height에 1~8개가 캔버스 안에서 겹치지 않고 비율을 지킨다', canvas => {
    for (let count = 1; count <= 8; count++) {
      const list = spreadIllustPlacements(sources.slice(0, count), canvas)
      expect(list).toHaveLength(count)
      list.forEach((item, i) => {
        expect(item.width / item.height).toBeCloseTo(sources[i].width / sources[i].height)
        expect(item.x - item.width / 2).toBeGreaterThanOrEqual(-canvas.width * 0.04); expect(item.x + item.width / 2).toBeLessThanOrEqual(canvas.width * 1.04)
        expect(item.y - item.height / 2).toBeGreaterThanOrEqual(0); expect(item.y + item.height / 2).toBeLessThanOrEqual(canvas.height)
        for (const other of list.slice(i + 1)) expect(Math.abs(item.x - other.x) >= (item.width + other.width) / 2 - 1 || Math.abs(item.y - other.y) >= (item.height + other.height) / 2 - 1).toBe(true)
      })
    }
  })
})
