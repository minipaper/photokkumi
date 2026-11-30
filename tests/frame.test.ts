import { describe, it, expect } from 'vitest'
import {
  DEFAULT_FRAME,
  FRAME_COLORS,
  FRAME_STYLES,
  defaultRadiusForStyle,
  formatExifLines,
  frameLayout,
  isNoFrame,
  sameFrame,
  validPhotoFrame,
  type PhotoFrame
} from '../src/shared/frame'
import { commitScene, emptyHistory, redoScene, setFrame, undoScene } from '../src/shared/scene'
import { DEFAULT_OUTPUT } from '../src/shared/output'
import { validSaveRequest } from '../src/main/security'

describe('프레임 유효성 및 비교', () => {
  it('5종 스타일과 기본값을 검증한다', () => {
    expect(FRAME_STYLES).toEqual(['none', 'minimal', 'polaroid', 'shadow', 'exif'])
    expect(FRAME_COLORS).toHaveLength(5)
    expect(isNoFrame(undefined)).toBe(true)
    expect(isNoFrame(DEFAULT_FRAME)).toBe(true)
    expect(defaultRadiusForStyle('shadow')).toBe(16)
    expect(defaultRadiusForStyle('minimal')).toBe(0)
    expect(defaultRadiusForStyle('polaroid')).toBe(0)
    expect(defaultRadiusForStyle('exif')).toBe(0)

    for (const style of FRAME_STYLES) {
      const candidate: PhotoFrame = { ...DEFAULT_FRAME, style, radius: defaultRadiusForStyle(style) }
      expect(validPhotoFrame(candidate)).toBe(true)
    }
  })

  it('잘못된 프레임 값을 거부한다', () => {
    const base: PhotoFrame = { ...DEFAULT_FRAME, style: 'minimal' }
    for (const bad of [
      null,
      undefined,
      [],
      {},
      { ...base, style: 'fancy' },
      { ...base, color: '#fff' },
      { ...base, color: 'white' },
      { ...base, thickness: 1 },
      { ...base, thickness: 16 },
      { ...base, thickness: 5.5 },
      { ...base, radius: -1 },
      { ...base, radius: 41 },
      { ...base, radius: 12.5 },
      { ...base, caption: 'a'.repeat(81) },
      { ...base, caption: '첫째 줄\n둘째 줄' },
      { ...base, showDate: 'true' },
      { ...base, showCamera: 1 },
      { ...base, showExposure: null },
      { ...base, extra: true }
    ]) {
      expect(validPhotoFrame(bad)).toBe(false)
    }
  })

  it('sameFrame은 none끼리 같고 색 대소문자를 무시한다', () => {
    expect(sameFrame(undefined, DEFAULT_FRAME)).toBe(true)
    expect(sameFrame({ ...DEFAULT_FRAME, style: 'none', color: '#18181b' }, DEFAULT_FRAME)).toBe(true)
    const a: PhotoFrame = { ...DEFAULT_FRAME, style: 'minimal', color: '#F8F5F0' }
    const b: PhotoFrame = { ...DEFAULT_FRAME, style: 'minimal', color: '#f8f5f0' }
    expect(sameFrame(a, b)).toBe(true)
    expect(sameFrame(a, { ...b, thickness: 8 })).toBe(false)
    expect(sameFrame(a, undefined)).toBe(false)
  })
})

describe('frameLayout 출력 크기 계산', () => {
  it('프레임이 없거나 none이면 원본 크기와 0 여백을 반환한다', () => {
    expect(frameLayout(1200, 800)).toEqual({
      width: 1200, height: 800, photoX: 0, photoY: 0, photoWidth: 1200, photoHeight: 800, top: 0, right: 0, bottom: 0, left: 0
    })
    expect(frameLayout(1200, 800, DEFAULT_FRAME)).toEqual({
      width: 1200, height: 800, photoX: 0, photoY: 0, photoWidth: 1200, photoHeight: 800, top: 0, right: 0, bottom: 0, left: 0
    })
  })

  it('minimal/shadow는 짧은 변 비율의 균일 여백을 계산한다', () => {
    const minimal = frameLayout(1000, 800, { ...DEFAULT_FRAME, style: 'minimal', thickness: 6 })
    // pad = round(800 * 0.06) = 48
    expect(minimal).toEqual({
      width: 1096, height: 896, photoX: 48, photoY: 48, photoWidth: 1000, photoHeight: 800, top: 48, right: 48, bottom: 48, left: 48
    })
    const shadow = frameLayout(1000, 800, { ...DEFAULT_FRAME, style: 'shadow', thickness: 6, radius: 16 })
    expect(shadow).toEqual(minimal)
  })

  it('polaroid는 하단 여백을 pad * 3.2로 계산한다', () => {
    const layout = frameLayout(1000, 800, { ...DEFAULT_FRAME, style: 'polaroid', thickness: 5 })
    // pad = 40, bottom = round(40 * 3.2) = 128
    expect(layout).toEqual({
      width: 1080, height: 968, photoX: 40, photoY: 40, photoWidth: 1000, photoHeight: 800, top: 40, right: 40, bottom: 128, left: 40
    })
  })

  it('exif는 하단 여백에 max(pad * 2.4, short * 0.12)를 보장한다', () => {
    // thickness 2% on 1000x800 -> pad = 16, pad*2.4 = 38, short*0.12 = 96 -> bottom = 96
    const thin = frameLayout(1000, 800, { ...DEFAULT_FRAME, style: 'exif', thickness: 2 })
    expect(thin.bottom).toBe(96)
    expect(thin.height).toBe(800 + 16 + 96)

    // thickness 10% on 1000x800 -> pad = 80, pad*2.4 = 192 > 96 -> bottom = 192
    const thick = frameLayout(1000, 800, { ...DEFAULT_FRAME, style: 'exif', thickness: 10 })
    expect(thick.bottom).toBe(192)
    expect(thick.height).toBe(800 + 80 + 192)
  })

  it('작은 사진도 최소 8px 여백을 확보한다', () => {
    const tiny = frameLayout(80, 60, { ...DEFAULT_FRAME, style: 'minimal', thickness: 2 })
    expect(tiny.left).toBe(8)
    expect(tiny.width).toBe(96)
    expect(tiny.height).toBe(76)
  })

  it('한 변 8192px 또는 총 1,600만 화소를 넘으면 전체를 비례 축소한다', () => {
    // 4000x4000 = 16,000,000 px -> adding frame exceeds 16MP
    const sq = frameLayout(4000, 4000, { ...DEFAULT_FRAME, style: 'polaroid', thickness: 10 })
    expect(sq.width).toBeLessThanOrEqual(8192)
    expect(sq.height).toBeLessThanOrEqual(8192)
    expect(sq.width * sq.height).toBeLessThanOrEqual(16_000_000)
    expect(sq.width).toBe(sq.left + sq.photoWidth + sq.right)
    expect(sq.height).toBe(sq.top + sq.photoHeight + sq.bottom)
    expect(sq.photoX).toBe(sq.left)
    expect(sq.photoY).toBe(sq.top)
    expect(sq.bottom).toBeGreaterThan(sq.top * 3)

    // 8192x1000 -> adding frame exceeds 8192 edge
    const wide = frameLayout(8192, 1000, { ...DEFAULT_FRAME, style: 'minimal', thickness: 15 })
    expect(wide.width).toBeLessThanOrEqual(8192)
    expect(wide.height).toBeLessThanOrEqual(8192)
    expect(wide.width * wide.height).toBeLessThanOrEqual(16_000_000)
    expect(wide.width).toBe(wide.left + wide.photoWidth + wide.right)
    expect(wide.height).toBe(wide.top + wide.photoHeight + wide.bottom)
  })
})

describe('formatExifLines EXIF 텍스트 조합', () => {
  const sampleExif = {
    takenAtText: '2026.11.29 14:30',
    make: 'Apple',
    model: 'iPhone 15 Pro',
    focalLength: '24mm',
    fNumber: 'f/1.8',
    exposureTime: '1/250s',
    iso: 100
  }

  it('제조사와 모델명을 조합하고 노출·날짜를 정리한다', () => {
    expect(formatExifLines(sampleExif)).toEqual({
      primary: 'Apple iPhone 15 Pro',
      secondary: '2026.11.29 14:30 · 24mm f/1.8 1/250s ISO 100'
    })
  })

  it('모델명이 이미 제조사로 시작하면 중복 제조사명을 제거한다', () => {
    expect(formatExifLines({ make: 'Canon', model: 'Canon EOS R6' }).primary).toBe('Canon EOS R6')
    expect(formatExifLines({ make: 'SONY', model: 'Sony ILCE-7M4' }).primary).toBe('Sony ILCE-7M4')
    expect(formatExifLines({ make: 'NIKON CORPORATION', model: 'NIKON Z 6' }).primary).toBe('NIKON Z 6')
  })

  it('캡션과 체크박스 옵션(날짜·카메라·노출)을 반영한다', () => {
    const withCaption = formatExifLines(sampleExif, { ...DEFAULT_FRAME, style: 'exif', caption: '제주 애월' })
    expect(withCaption).toEqual({
      primary: '제주 애월',
      secondary: 'Apple iPhone 15 Pro · 2026.11.29 14:30 · 24mm f/1.8 1/250s ISO 100'
    })

    const dateOnly = formatExifLines(sampleExif, {
      ...DEFAULT_FRAME, style: 'exif', showCamera: false, showExposure: false, showDate: true
    })
    expect(dateOnly).toEqual({ primary: '', secondary: '2026.11.29 14:30' })
  })

  it('EXIF가 없는 사진은 누락을 안전하게 처리한다', () => {
    expect(formatExifLines(undefined)).toEqual({ primary: '', secondary: '' })
    expect(formatExifLines(undefined, { ...DEFAULT_FRAME, style: 'exif', caption: '메모만 표시' })).toEqual({
      primary: '메모만 표시',
      secondary: ''
    })
  })
})

describe('Scene setFrame 및 undo/redo · SaveRequest 검증', () => {
  it('setFrame은 undo/redo를 지원하고 none이면 frame을 제거한다', () => {
    let history = emptyHistory()
    const cream: PhotoFrame = { ...DEFAULT_FRAME, style: 'exif', color: '#F8F5F0', caption: '기록' }
    history = commitScene(history, setFrame(history.present, cream))
    expect(history.present.frame).toEqual({ ...cream, color: '#f8f5f0' })

    const cleared = setFrame(history.present, DEFAULT_FRAME)
    expect(cleared.frame).toBeUndefined()
    history = commitScene(history, cleared)
    expect(history.present.frame).toBeUndefined()

    history = undoScene(history)
    expect(history.present.frame?.style).toBe('exif')
    history = undoScene(history)
    expect(history.present.frame).toBeUndefined()
    history = redoScene(history)
    expect(history.present.frame?.color).toBe('#f8f5f0')

    expect(() => setFrame(history.present, { ...cream, thickness: 99 })).toThrow()
  })

  it('validSaveRequest는 유효한 frame을 허용하고 잘못된 frame을 거부한다', () => {
    const base = {
      photoId: '00000000-0000-0000-0000-000000000000',
      png: new Uint8Array([137, 80, 78, 71]),
      output: DEFAULT_OUTPUT
    }
    expect(validSaveRequest(base)).toBe(true)
    expect(validSaveRequest({ ...base, frame: { ...DEFAULT_FRAME, style: 'polaroid', caption: '안녕' } })).toBe(true)
    expect(validSaveRequest({ ...base, frame: undefined })).toBe(false)
    expect(validSaveRequest({ ...base, frame: null })).toBe(false)
    expect(validSaveRequest({ ...base, frame: { ...DEFAULT_FRAME, style: 'invalid' } })).toBe(false)
    expect(validSaveRequest({ ...base, frame: { ...DEFAULT_FRAME, thickness: 20 } })).toBe(false)
    expect(validSaveRequest({ ...base, frame: { ...DEFAULT_FRAME, color: 'not-hex' } })).toBe(false)
  })
})
