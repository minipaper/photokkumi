import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_WATERMARK,
  WATERMARK_POSITIONS,
  validWatermark,
  watermarkBox,
  watermarkStickerSize,
  type WatermarkSettings
} from '../src/shared/watermark'
import { DEFAULT_OUTPUT, outputKey, validOutput, type OutputSettings } from '../src/shared/output'
import { OutputStore } from '../src/main/settings'
import { BUNDLED_FONTS } from '../src/shared/fonts'

const VALID_UUID = '0f8fad5b-d9cb-469f-a165-70867728950e'

describe('watermark validation', () => {
  it('기본값과 유효한 경계값을 허용한다', () => {
    expect(validWatermark(DEFAULT_WATERMARK)).toBe(true)
    for (const position of WATERMARK_POSITIONS) {
      expect(validWatermark({ ...DEFAULT_WATERMARK, position })).toBe(true)
    }
    expect(validWatermark({
      ...DEFAULT_WATERMARK,
      enabled: true,
      kind: 'sticker',
      stickerId: VALID_UUID,
      margin: 1,
      scale: 5,
      opacity: 10
    })).toBe(true)
    expect(validWatermark({
      ...DEFAULT_WATERMARK,
      enabled: true,
      kind: 'text',
      text: '',
      fontId: BUNDLED_FONTS.at(-1)!.id,
      color: '#AbCdEf',
      shadow: false,
      margin: 15,
      scale: 40,
      opacity: 100
    })).toBe(true)
    expect(validWatermark({ ...DEFAULT_WATERMARK, text: 'a'.repeat(60) })).toBe(true)
  })

  it('범위 밖·잘못된 형식·보안 위협 입력을 거부한다', () => {
    expect(validWatermark(null)).toBe(false)
    expect(validWatermark([])).toBe(false)
    expect(validWatermark({ ...DEFAULT_WATERMARK, extra: 1 })).toBe(false)
    const missingKey: Record<string, unknown> = { ...DEFAULT_WATERMARK }
    delete missingKey.opacity
    expect(validWatermark(missingKey)).toBe(false)

    const badCases: Partial<Record<keyof WatermarkSettings, unknown>>[] = [
      { enabled: 1 },
      { kind: 'image' },
      { text: 'a'.repeat(61) },
      { text: 'line1\nline2' },
      { text: 'bad\0char' },
      { fontId: 'unknown-font' },
      { fontId: 'system:Malgun Gothic' },
      { color: '#fff' },
      { color: 'white' },
      { color: '#12345g' },
      { shadow: 'true' },
      { stickerId: '../evil.png' },
      { stickerId: '00000000-0000-0000-0000-000000000000' },
      { position: 'center' },
      { margin: 0 },
      { margin: 16 },
      { margin: 4.5 },
      { scale: 4 },
      { scale: 41 },
      { scale: NaN },
      { opacity: 9 },
      { opacity: 101 },
      { opacity: 50.5 }
    ]
    for (const patch of badCases) {
      expect(validWatermark({ ...DEFAULT_WATERMARK, ...patch }), JSON.stringify(patch)).toBe(false)
    }
  })
})

describe('watermarkBox & watermarkStickerSize', () => {
  it('9분할 좌표를 짧은 변 기준 여백과 긴 변 기준 크기로 계산한다', () => {
    // 1000 × 800 → shortEdge = 800 (margin 5% = 40), longEdge = 1000 (scale 20% = 200)
    const base = { margin: 5, scale: 20 }
    const expected: Record<typeof WATERMARK_POSITIONS[number], { x: number; y: number }> = {
      tl: { x: 40, y: 40 },
      tc: { x: 400, y: 40 },
      tr: { x: 760, y: 40 },
      ml: { x: 40, y: 300 },
      mc: { x: 400, y: 300 },
      mr: { x: 760, y: 300 },
      bl: { x: 40, y: 560 },
      bc: { x: 400, y: 560 },
      br: { x: 760, y: 560 }
    }
    for (const position of WATERMARK_POSITIONS) {
      const box = watermarkBox(1000, 800, { ...base, position })
      expect(box).toEqual({ ...expected[position], width: 200, height: 200, margin: 40 })
    }
  })

  it('세로 사진과 명시적 콘텐츠 크기에 맞춰 여백·정렬을 계산한다', () => {
    // 600 × 1000 → shortEdge = 600 (margin 4% = 24), content 120 × 40
    const box = watermarkBox(600, 1000, { position: 'br', margin: 4, scale: 20 }, { width: 120, height: 40 })
    expect(box).toEqual({ x: 600 - 24 - 120, y: 1000 - 24 - 40, width: 120, height: 40, margin: 24 })

    const topCenter = watermarkBox(600, 1000, { position: 'tc', margin: 4, scale: 20 }, { width: 120, height: 40 })
    expect(topCenter).toEqual({ x: 240, y: 24, width: 120, height: 40, margin: 24 })
  })

  it('스티커 크기는 비율을 유지하면서 여백 안으로 제한한다', () => {
    // 1000 × 500, scale 20% → target = 200; wide sticker 400 × 200 → 200 × 100
    expect(watermarkStickerSize(1000, 500, { margin: 4, scale: 20 }, 400, 200)).toEqual({ width: 200, height: 100 })
    // Very narrow portrait 100 × 1000, margin 15% (15px each side → availW = 70), scale 40% (target 400) → clamped to availW 70
    expect(watermarkStickerSize(100, 1000, { margin: 15, scale: 40 }, 200, 200)).toEqual({ width: 70, height: 70 })
  })
})

describe('output integration & settings.json persistence', () => {
  it('validOutput과 outputKey가 워터마크 활성/변경 상태를 정확히 반영한다', () => {
    const disabled: OutputSettings = { ...DEFAULT_OUTPUT, watermark: { ...DEFAULT_WATERMARK, enabled: false } }
    const enabled: OutputSettings = { ...DEFAULT_OUTPUT, watermark: { ...DEFAULT_WATERMARK, enabled: true } }

    expect(validOutput(DEFAULT_OUTPUT)).toBe(true)
    expect(validOutput(disabled)).toBe(true)
    expect(validOutput(enabled)).toBe(true)
    expect(validOutput({ ...DEFAULT_OUTPUT, watermark: { ...DEFAULT_WATERMARK, opacity: 5 } })).toBe(false)
    expect(validOutput({ ...DEFAULT_OUTPUT, watermark: undefined })).toBe(false)

    // Disabled watermark matches omitted watermark so existing saved photos stay clean.
    expect(outputKey(DEFAULT_OUTPUT)).toBe(outputKey(disabled))
    expect(outputKey(DEFAULT_OUTPUT)).not.toBe(outputKey(enabled))

    // Changing any active watermark property invalidates outputKey.
    expect(outputKey(enabled)).not.toBe(outputKey({ ...enabled, watermark: { ...enabled.watermark!, text: '@other' } }))
    expect(outputKey(enabled)).not.toBe(outputKey({ ...enabled, watermark: { ...enabled.watermark!, position: 'tl' } }))
    expect(outputKey(enabled)).not.toBe(outputKey({ ...enabled, watermark: { ...enabled.watermark!, opacity: 80 } }))
    expect(outputKey(enabled)).not.toBe(outputKey({ ...enabled, watermark: { ...enabled.watermark!, margin: 8 } }))
    expect(outputKey(enabled)).not.toBe(outputKey({ ...enabled, watermark: { ...enabled.watermark!, scale: 25 } }))
    expect(outputKey(enabled)).not.toBe(outputKey({ ...enabled, watermark: { ...enabled.watermark!, color: '#111827' } }))
    expect(outputKey(enabled)).not.toBe(outputKey({ ...enabled, watermark: { ...enabled.watermark!, shadow: false } }))
    expect(outputKey(enabled)).not.toBe(outputKey({ ...enabled, watermark: { ...enabled.watermark!, fontId: 'jua' } }))
    expect(outputKey(enabled)).not.toBe(outputKey({ ...enabled, watermark: { ...enabled.watermark!, kind: 'sticker', stickerId: VALID_UUID } }))

    // Unused stickerId in text mode does not change outputKey.
    expect(outputKey(enabled)).toBe(outputKey({ ...enabled, watermark: { ...enabled.watermark!, stickerId: VALID_UUID } }))
  })

  it('기존 settings.json(워터마크 필드 없음)과 하위 호환되고 워터마크 설정을 저장·복원한다', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'photokkumi-wm-settings-'))
    try {
      // Legacy v3 settings.json without watermark
      await fs.writeFile(join(dir, 'settings.json'), JSON.stringify({ schemaVersion: 3, output: DEFAULT_OUTPUT }))
      const store = new OutputStore(dir)
      expect(await store.get()).toEqual(DEFAULT_OUTPUT)

      const withWatermark: OutputSettings = {
        ...DEFAULT_OUTPUT,
        format: 'jpg',
        watermark: {
          ...DEFAULT_WATERMARK,
          enabled: true,
          text: '@photo_diary',
          color: '#fef08a',
          position: 'bl',
          margin: 6,
          scale: 22,
          opacity: 75
        }
      }
      await store.set(withWatermark)
      expect(await new OutputStore(dir).get()).toEqual(withWatermark)

      // Invalid watermark is rejected and preserves the saved file.
      const before = await fs.readFile(join(dir, 'settings.json'))
      await expect(store.set({
        ...withWatermark,
        watermark: { ...withWatermark.watermark!, margin: 99 }
      })).rejects.toThrow()
      expect(await fs.readFile(join(dir, 'settings.json'))).toEqual(before)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
