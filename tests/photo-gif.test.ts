import { describe, it, expect } from 'vitest'
import {
  DEFAULT_PHOTO_GIF, PHOTO_GIF_ASPECTS, PHOTO_GIF_DELAYS, PHOTO_GIF_MAX_FPS, PHOTO_GIF_MAX_FRAME_BYTES,
  PHOTO_GIF_MAX_FRAMES, PHOTO_GIF_MAX_PHOTOS, PHOTO_GIF_MAX_TOTAL_BYTES, PHOTO_GIF_MIN_FPS, PHOTO_GIF_WIDTHS,
  WIPE_FRAME_COUNT, WIPE_SPEEDS, photoGifArgs, photoGifSize, stopmotionSchedule, validPhotoGifOptions, validPhotoGifRequest, wipeFps, wipeProgress,
  withGifDefaults
} from '../src/shared/photo-gif'

const validId = '11111111-2222-4333-8444-555555555555'
const sampleFrame = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

describe('움짤 GIF 크기·타이밍·와이프 계산', () => {
  it('너비·비율별 출력 크기 계산', () => {
    expect(photoGifSize(600, '1:1')).toEqual({ width: 600, height: 600 })
    expect(photoGifSize(600, '4:3')).toEqual({ width: 600, height: 450 })
    expect(photoGifSize(600, '3:4')).toEqual({ width: 600, height: 800 })
    expect(photoGifSize(600, '16:9')).toEqual({ width: 600, height: 338 })
    expect(photoGifSize(480, '4:3')).toEqual({ width: 480, height: 360 })
    for (const width of PHOTO_GIF_WIDTHS) for (const aspect of PHOTO_GIF_ASPECTS) {
      const size = photoGifSize(width, aspect)
      expect(size.width).toBe(width)
      expect(Number.isInteger(size.height) && size.height > 0).toBe(true)
    }
  })

  it('스톱모션 간격별 FPS와 반복 횟수가 한도 안에 있다', () => {
    for (const delayMs of PHOTO_GIF_DELAYS) {
      const { fps, repeat } = stopmotionSchedule(delayMs)
      expect(fps).toBeGreaterThanOrEqual(PHOTO_GIF_MIN_FPS)
      expect(fps).toBeLessThanOrEqual(PHOTO_GIF_MAX_FPS)
      expect(repeat).toBeGreaterThanOrEqual(1)
      expect(repeat * PHOTO_GIF_MAX_PHOTOS).toBeLessThanOrEqual(PHOTO_GIF_MAX_FRAMES)
      // Effective duration per photo matches delayMs closely.
      expect((repeat / fps) * 1000).toBeCloseTo(delayMs, 0)
    }
    expect(stopmotionSchedule(500)).toEqual({ fps: 2, repeat: 1 })
    expect(stopmotionSchedule(1000)).toEqual({ fps: 1, repeat: 1 })
    expect(stopmotionSchedule(1500)).toEqual({ fps: 2, repeat: 3 })
  })

  it('비포/애프터 와이프 진행률은 첫/중간 프레임 0.5이고 [0.08, 0.92] 안에서 매끄럽게 순환한다', () => {
    expect(wipeProgress(0, WIPE_FRAME_COUNT)).toBe(0.5)
    expect(wipeProgress(WIPE_FRAME_COUNT / 2, WIPE_FRAME_COUNT)).toBe(0.5)
    expect(wipeProgress(WIPE_FRAME_COUNT / 4, WIPE_FRAME_COUNT)).toBeCloseTo(0.92, 3)
    expect(wipeProgress((WIPE_FRAME_COUNT * 3) / 4, WIPE_FRAME_COUNT)).toBeCloseTo(0.08, 3)
    expect(wipeProgress(WIPE_FRAME_COUNT, WIPE_FRAME_COUNT)).toBe(wipeProgress(0, WIPE_FRAME_COUNT))
    for (let i = 0; i < WIPE_FRAME_COUNT; i++) {
      const p = wipeProgress(i, WIPE_FRAME_COUNT)
      expect(p).toBeGreaterThanOrEqual(0.08)
      expect(p).toBeLessThanOrEqual(0.92)
    }
  })

  it('ffmpeg 고정 인자 배열 생성', () => {
    const args = photoGifArgs('/tmp/dir/frame_%04d.png', '/tmp/dir/out.gif', 12)
    expect(args).toEqual([
      '-hide_banner', '-nostdin', '-y',
      '-framerate', '12',
      '-i', '/tmp/dir/frame_%04d.png',
      '-filter_complex', '[0:v]split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3',
      '-loop', '0',
      '/tmp/dir/out.gif'
    ])
  })
})

describe('움짤 GIF 설정·IPC 요청 검증', () => {
  it('PhotoGifOptions 검증', () => {
    expect(validPhotoGifOptions(DEFAULT_PHOTO_GIF)).toBe(true)
    expect(validPhotoGifOptions({ ...DEFAULT_PHOTO_GIF, mode: 'wipe', width: 800, aspect: '1:1', delayMs: 1500, showLabels: false, beforeLabel: '전', afterLabel: '후' })).toBe(true)
    expect(validPhotoGifOptions({ ...DEFAULT_PHOTO_GIF, mode: 'video' })).toBe(false)
    expect(validPhotoGifOptions({ ...DEFAULT_PHOTO_GIF, delayMs: 250 })).toBe(false)
    expect(validPhotoGifOptions({ ...DEFAULT_PHOTO_GIF, width: 1080 })).toBe(false)
    expect(validPhotoGifOptions({ ...DEFAULT_PHOTO_GIF, aspect: '21:9' })).toBe(false)
    expect(validPhotoGifOptions({ ...DEFAULT_PHOTO_GIF, beforeLabel: 'x'.repeat(21) })).toBe(false)
    expect(validPhotoGifOptions({ ...DEFAULT_PHOTO_GIF, extra: true })).toBe(false)
    // Speed and label look
    expect(validPhotoGifOptions({ ...DEFAULT_PHOTO_GIF, wipeSpeed: 'fast', labelFont: 'dohyeon', labelColor: '#ffff00', labelBackground: '#000000' })).toBe(true)
    expect(validPhotoGifOptions({ ...DEFAULT_PHOTO_GIF, wipeSpeed: 'turbo' })).toBe(false)
    expect(validPhotoGifOptions({ ...DEFAULT_PHOTO_GIF, labelFont: 'system:Arial' })).toBe(false)
    expect(validPhotoGifOptions({ ...DEFAULT_PHOTO_GIF, labelFont: 'nope' })).toBe(false)
    expect(validPhotoGifOptions({ ...DEFAULT_PHOTO_GIF, labelColor: 'white' })).toBe(false)
    expect(validPhotoGifOptions({ ...DEFAULT_PHOTO_GIF, labelBackground: '#0000' })).toBe(false)
  })

  it('이전 버전에 저장된 설정(속도·라벨 모양 없음)도 그대로 읽고 기본값을 채운다', () => {
    const saved = { mode: 'wipe', delayMs: 800, width: 720, aspect: '1:1', showLabels: true, beforeLabel: '이전', afterLabel: '이후' }
    expect(validPhotoGifOptions(saved)).toBe(true)
    expect(withGifDefaults(saved as never)).toEqual({ ...DEFAULT_PHOTO_GIF, ...saved })
    expect(validPhotoGifOptions({ ...saved, afterLabel: undefined })).toBe(false)
  })

  it('막대 속도는 프레임 수를 바꾸지 않고 FPS만 바꿔 용량 한도 안에 머문다', () => {
    expect(WIPE_SPEEDS.map(item => item.id)).toEqual(['slow', 'normal', 'fast'])
    expect(wipeFps('normal')).toBe(12)
    const seconds = WIPE_SPEEDS.map(item => WIPE_FRAME_COUNT / item.fps)
    expect(seconds[0]).toBeGreaterThan(seconds[1])
    expect(seconds[1]).toBeGreaterThan(seconds[2])
    for (const item of WIPE_SPEEDS) {
      expect(item.fps).toBeGreaterThanOrEqual(PHOTO_GIF_MIN_FPS)
      expect(item.fps).toBeLessThanOrEqual(PHOTO_GIF_MAX_FPS)
      // GIF frame delays are whole 1/100 s steps; browsers slow down delays under 2/100 s.
      expect(100 / item.fps).toBeGreaterThanOrEqual(2)
      expect(validPhotoGifRequest({ firstPhotoId: validId, mode: 'wipe', fps: item.fps, frames: Array.from({ length: WIPE_FRAME_COUNT }, () => sampleFrame) })).toBe(true)
    }
  })

  it('validPhotoGifRequest: 정상 요청 허용, 범위 초과·악성 입력 거부', () => {
    const validStopmotion = { firstPhotoId: validId, mode: 'stopmotion' as const, fps: 2, frames: [sampleFrame, sampleFrame, sampleFrame] }
    const validWipe = { firstPhotoId: validId, mode: 'wipe' as const, fps: 12, frames: Array.from({ length: WIPE_FRAME_COUNT }, () => sampleFrame) }
    expect(validPhotoGifRequest(validStopmotion)).toBe(true)
    expect(validPhotoGifRequest(validWipe)).toBe(true)

    // Frame count limits (2..40)
    expect(validPhotoGifRequest({ ...validStopmotion, frames: [sampleFrame] })).toBe(false)
    expect(validPhotoGifRequest({ ...validStopmotion, frames: [] })).toBe(false)
    expect(validPhotoGifRequest({ ...validStopmotion, frames: Array.from({ length: PHOTO_GIF_MAX_FRAMES + 1 }, () => sampleFrame) })).toBe(false)

    // Frame content and byte limits (per-frame & 80 MiB total)
    expect(validPhotoGifRequest({ ...validStopmotion, frames: [new Uint8Array(0), sampleFrame] })).toBe(false)
    expect(validPhotoGifRequest({ ...validStopmotion, frames: [[1, 2, 3], sampleFrame] })).toBe(false)
    expect(validPhotoGifRequest({ ...validStopmotion, frames: [new Uint8Array(PHOTO_GIF_MAX_FRAME_BYTES + 1), sampleFrame] })).toBe(false)
    const bigFrame = new Uint8Array(15 * 1024 * 1024)
    expect(validPhotoGifRequest({ ...validStopmotion, frames: Array.from({ length: 5 }, () => bigFrame) })).toBe(true) // 75 MiB <= 80 MiB
    expect(validPhotoGifRequest({ ...validStopmotion, frames: Array.from({ length: 6 }, () => bigFrame) })).toBe(false) // 90 MiB > 80 MiB
    expect(PHOTO_GIF_MAX_TOTAL_BYTES).toBe(80 * 1024 * 1024)

    // FPS bounds (1..20 finite)
    expect(validPhotoGifRequest({ ...validStopmotion, fps: 0.5 })).toBe(false)
    expect(validPhotoGifRequest({ ...validStopmotion, fps: 0 })).toBe(false)
    expect(validPhotoGifRequest({ ...validStopmotion, fps: 20.1 })).toBe(false)
    expect(validPhotoGifRequest({ ...validStopmotion, fps: Number.NaN })).toBe(false)
    expect(validPhotoGifRequest({ ...validStopmotion, fps: Number.POSITIVE_INFINITY })).toBe(false)
    expect(validPhotoGifRequest({ ...validStopmotion, fps: '2' })).toBe(false)

    // Asset ID & mode & extra/missing keys
    expect(validPhotoGifRequest({ ...validStopmotion, firstPhotoId: '11111111-2222-3333-4444-555555555555' })).toBe(false)
    expect(validPhotoGifRequest({ ...validStopmotion, firstPhotoId: '../../etc/passwd'.padEnd(36, 'x') })).toBe(false)
    expect(validPhotoGifRequest({ ...validStopmotion, firstPhotoId: 'not-a-uuid' })).toBe(false)
    expect(validPhotoGifRequest({ ...validStopmotion, mode: 'slide' })).toBe(false)
    expect(validPhotoGifRequest({ ...validStopmotion, path: '/tmp/evil.gif' })).toBe(false)
    expect(validPhotoGifRequest({ firstPhotoId: validId, mode: 'stopmotion', fps: 2 })).toBe(false)
    expect(validPhotoGifRequest(null)).toBe(false)
    expect(validPhotoGifRequest([])).toBe(false)
  })
})
