import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_INSET, INSET_BASE_SIZE, INSET_POLAROID_HEIGHT, MAX_INSET_CAPTION, insetName, insetPhotoPlacement, planPhotoInset, validPhotoInset, type PhotoInsetOptions } from '../src/shared/photo-inset'
import { drawPhotoInset } from '../src/renderer/photo-inset'

describe('원형·액자 사진 데이터', () => {
  it('유효한 설정을 통과시키고 잘못된 모양·범위·색·문구 길이를 거부한다', () => {
    expect(validPhotoInset(DEFAULT_INSET)).toBe(true)
    expect(validPhotoInset({ ...DEFAULT_INSET, shape: 'polaroid', caption: 'B1 캡슐팡', borderWidth: 24, zoom: 180 })).toBe(true)
    for (const bad of [
      { shape: 'star' },
      { zoom: 99 },
      { zoom: 301 },
      { focusX: -1 },
      { focusY: 101 },
      { borderColor: '#fff' },
      { borderWidth: 41 },
      { shadow: 'yes' },
      { caption: 'a'.repeat(MAX_INSET_CAPTION + 1) }
    ]) {
      expect(validPhotoInset({ ...DEFAULT_INSET, ...bad })).toBe(false)
    }
  })

  it('원형·둥근 사각·폴라로이드 배치와 그림자 여백을 결정적으로 계산한다', () => {
    const circle = planPhotoInset({ ...DEFAULT_INSET, shape: 'circle', borderWidth: 20, shadow: true })
    expect([circle.canvasWidth, circle.canvasHeight]).toEqual([INSET_BASE_SIZE + 72, INSET_BASE_SIZE + 72])
    expect(circle.frame).toEqual({ x: 36, y: 36, width: INSET_BASE_SIZE, height: INSET_BASE_SIZE })
    expect(circle.photo).toEqual({ x: 56, y: 56, width: INSET_BASE_SIZE - 40, height: INSET_BASE_SIZE - 40 })
    expect(circle.captionRect).toBeNull()

    const noShadow = planPhotoInset({ ...DEFAULT_INSET, shape: 'rounded', borderWidth: 12, shadow: false })
    expect(noShadow.pad).toBe(4)
    expect(noShadow.outerRadius).toBeGreaterThan(noShadow.innerRadius)

    const polaroid = planPhotoInset({ ...DEFAULT_INSET, shape: 'polaroid', borderWidth: 18, shadow: true })
    expect([polaroid.canvasWidth, polaroid.canvasHeight]).toEqual([INSET_BASE_SIZE + 72, INSET_POLAROID_HEIGHT + 72])
    expect(polaroid.captionRect).not.toBeNull()
    expect(polaroid.captionRect!.height).toBe(144)
    expect(polaroid.photo.y + polaroid.photo.height).toBe(polaroid.captionRect!.y)
  })

  it('cover 확대·초점과 스티커 이름을 안전하게 계산한다', () => {
    const plan = planPhotoInset(DEFAULT_INSET)
    const placed = insetPhotoPlacement(1200, 600, { zoom: 150, focusX: 0, focusY: 100 }, plan)
    expect(placed.x).toBe(plan.photo.x)
    expect(placed.y + placed.height).toBeCloseTo(plan.photo.y + plan.photo.height, 4)
    expect(insetName('외관.jpg', 'circle')).toBe('외관_원형')
    expect(insetName('매장.png', 'polaroid')).toBe('매장_폴라로이드')
    expect(insetName('카페.heic', 'rounded')).toBe('카페_액자')
    expect(insetName('가'.repeat(60) + '.jpg', 'polaroid').length).toBeLessThanOrEqual(50)
  })

  it('drawPhotoInset은 원형·폴라로이드 경로와 하단 문구를 그린다', () => {
    const calls: string[] = []
    const ctx = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      ellipse: vi.fn(() => calls.push('ellipse')),
      roundRect: vi.fn(() => calls.push('roundRect')),
      rect: vi.fn(() => calls.push('rect')),
      fill: vi.fn(() => calls.push('fill')),
      clip: vi.fn(() => calls.push('clip')),
      stroke: vi.fn(() => calls.push('stroke')),
      drawImage: vi.fn(() => calls.push('drawImage')),
      measureText: vi.fn(() => ({ width: 200 })),
      fillText: vi.fn(() => calls.push('fillText')),
      fillStyle: '', strokeStyle: '', lineWidth: 0, font: '', textAlign: '', textBaseline: '',
      shadowColor: '', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
      imageSmoothingEnabled: false, imageSmoothingQuality: 'low'
    } as unknown as CanvasRenderingContext2D
    const photo = { width: 800, height: 600 } as ImageBitmap

    drawPhotoInset(ctx, photo, { ...DEFAULT_INSET, shape: 'circle' })
    expect(calls).toEqual(['ellipse', 'fill', 'ellipse', 'clip', 'drawImage'])

    calls.length = 0
    const polaroid: PhotoInsetOptions = { ...DEFAULT_INSET, shape: 'polaroid', caption: 'B1 캡슐팡' }
    drawPhotoInset(ctx, photo, polaroid)
    expect(calls).toEqual(['roundRect', 'fill', 'roundRect', 'clip', 'drawImage', 'roundRect', 'stroke', 'fillText'])
  })
})
