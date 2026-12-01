import { expect, it } from 'vitest'
import { BUNDLED_FONTS } from '../src/shared/fonts'
import {
  CAPTION_SPOTS, DEFAULT_CAPTION, DEFAULT_DIVIDER, DEFAULT_EXTRA, DIVIDER_ICONS, DIVIDER_PRESETS, EXTRA_CATEGORIES, captionLines, captionName,
  dividerLayout, dividerMargin, dividerName, migrateCaption, migrateDivider, parseExtraState, validCaption, validCaptionText, validDivider, validMyExtra,
  type DividerSpec
} from '../src/shared/maker-extra'
import { DEFAULT_MAKER, MAKER_CATEGORIES, validMakerLibraryRequest, validMakerRequest, validMyStickers } from '../src/shared/sticker-maker'
import { drawDivider, drawDividerIcon } from '../src/renderer/maker-extra-draw'
import type { Ctx } from '../src/renderer/sticker-draw'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
/** Canvas stand-in: text is one font size per character; every call is recorded with its numeric arguments. */
function mockContext() {
  const calls: { name: string; args: unknown[] }[] = []
  let font = '400 10px sans-serif'
  const size = () => Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 10)
  const target: Record<string, unknown> = { measureText: (text: string) => ({ width: [...text].length * size() }) }
  const context = new Proxy(target, {
    get: (object, key: string) => key in object ? object[key] : key === 'font' ? font : (...args: unknown[]) => { calls.push({ name: key, args }) },
    set: (object, key: string, value) => { if (key === 'font') font = value; else object[key] = value; return true }
  })
  return { context: context as unknown as Ctx, calls }
}
const divider = (patch: Partial<DividerSpec> = {}): DividerSpec => ({ ...DEFAULT_DIVIDER, ...patch })

it('구분선 기본값: 720×92, 아이콘 50종·프리셋은 유효한 사양, 모든 앱 글꼴을 받는다', () => {
  expect(validDivider(DEFAULT_DIVIDER)).toBe(true)
  expect(dividerLayout(DEFAULT_DIVIDER, 0)).toMatchObject({ width: 720, height: 92, scale: 1 })
  expect(DIVIDER_ICONS).toHaveLength(50)
  expect(new Set(DIVIDER_ICONS.map(icon => icon.id)).size).toBe(50)
  expect(new Set(DIVIDER_ICONS.map(icon => icon.name)).size).toBe(50)
  for (const icon of DIVIDER_ICONS) expect(validDivider(divider({ icon: icon.id, color: icon.color, point: icon.point })), icon.id).toBe(true)
  for (const preset of DIVIDER_PRESETS) expect(validDivider(divider(preset.patch)), preset.id).toBe(true)
  for (const font of BUNDLED_FONTS) {
    expect(validDivider(divider({ font: font.id })), font.id).toBe(true)
    expect(validCaption({ ...DEFAULT_CAPTION, font: font.id }), font.id).toBe(true)
  }
  expect(validDivider(divider({ font: 'system:Arial' }))).toBe(false)
  expect(validDivider(divider({ count: 2 }))).toBe(false)
  expect(validDivider(divider({ count: 10 }))).toBe(false)
  expect(validDivider(divider({ count: 4.5 }))).toBe(false)
  expect(validDivider(divider({ width: 5000 }))).toBe(false)
  expect(validDivider(divider({ icon: 'skull' as never }))).toBe(false)
  expect(validDivider(divider({ text: '줄\n바꿈' }))).toBe(false)
  expect(validDivider(divider({ color: 'red' }))).toBe(false)
  expect(validDivider({ ...DEFAULT_DIVIDER, extra: 1 })).toBe(false)
})

it('구분선 배치: 글자 없으면 가운데 기준 같은 간격, 글자 있으면 양쪽에 같은 수로 거울 대칭', () => {
  const plain = dividerLayout(divider({ count: 5 }), 0)
  expect(plain.icons).toHaveLength(5)
  expect(plain.icons[2]).toBeCloseTo(360)
  for (let i = 1; i < 5; i++) expect(plain.icons[i] - plain.icons[i - 1]).toBeCloseTo(46 + 18)
  expect(plain.text).toBeNull()
  // Text without its width measured (or blank text) is laid out like no text.
  expect(dividerLayout(divider({ text: '   ' }), 120).text).toBeNull()

  for (const [count, perSide] of [[3, 1], [4, 2], [5, 2], [9, 4]]) {
    const layout = dividerLayout(divider({ count, text: '오늘의 레시피' }), 200)
    expect(layout.icons, `count ${count}`).toHaveLength(perSide * 2)
    const left = layout.icons.slice(0, perSide), right = layout.icons.slice(perSide)
    left.forEach((x, i) => expect(360 - x).toBeCloseTo(right[perSide - 1 - i] - 360))
    // The nearest icons clear the text box; icons are in order left to right.
    expect(left[perSide - 1] + layout.size / 2).toBeLessThan(layout.text!.x)
    expect(right[0] - layout.size / 2).toBeGreaterThan(layout.text!.x + layout.text!.width)
    expect([...layout.icons].sort((a, b) => a - b)).toEqual(layout.icons)
    expect(layout.text).toMatchObject({ x: 360 - 100 * layout.scale, width: 200 * layout.scale, size: 40 * layout.scale })
    if (count === 9) expect(layout.scale).toBeLessThan(1); else expect(layout.scale, `count ${count}`).toBe(1)
  }
  // Larger text makes the strip taller than the icons need.
  expect(dividerLayout(divider({ text: 'TIP', textSize: 72 }), 100).height).toBe(Math.ceil(72 * 1.7))
})

it('구분선이 너비보다 길면 아이콘·간격·글자를 함께 줄여 여백 안에 맞춘다', () => {
  const spec = divider({ count: 9, size: 80, gap: 60, width: 320, text: '아주 긴 가운데 글자' })
  const layout = dividerLayout(spec, 400)
  expect(layout.scale).toBeLessThan(1)
  const margin = dividerMargin(spec)
  expect(layout.icons[0] - layout.size / 2).toBeGreaterThanOrEqual(margin - 1e-6)
  expect(layout.icons.at(-1)! + layout.size / 2).toBeLessThanOrEqual(320 - margin + 1e-6)
  expect(layout.text!.width).toBeCloseTo(400 * layout.scale)
  const row = dividerLayout(divider({ count: 9, size: 80, gap: 60, width: 320 }), 0)
  expect(row.icons[0] - row.size / 2).toBeCloseTo(dividerMargin(spec))
})

it('구분선 그리기: 모든 아이콘이 유한한 좌표로 그려지고 글자는 흰 테두리 위에 한 번', () => {
  for (const icon of DIVIDER_ICONS) {
    const { context, calls } = mockContext()
    drawDividerIcon(context, icon.id, 30, 30, 20, icon.color, icon.point, '#4a2e1b')
    expect(calls.some(call => call.name === 'fill' || call.name === 'stroke'), icon.id).toBe(true)
    for (const call of calls) for (const arg of call.args) if (typeof arg === 'number') expect(Number.isFinite(arg), `${icon.id} ${call.name}`).toBe(true)
  }
  const { context, calls } = mockContext()
  const layout = drawDivider(context, divider({ text: '오늘의 레시피', count: 5 }))
  expect(layout.icons).toHaveLength(4)
  expect(calls.filter(call => call.name === 'fillText').map(call => call.args[0])).toEqual(['오늘의 레시피'])
  expect(calls.filter(call => call.name === 'strokeText')).toHaveLength(1)
})

it('캐릭터 문구 사양 검증: 캔버스 400/600/800, 기울기 ±20°, 문구 4줄·한 줄 20자, 라이브러리 ID만', () => {
  expect(validCaption(DEFAULT_CAPTION)).toBe(true)
  expect(validCaption({ ...DEFAULT_CAPTION, asset: ID })).toBe(true)
  expect(validCaption({ ...DEFAULT_CAPTION, asset: '../a.png' })).toBe(false)
  expect(validCaption({ ...DEFAULT_CAPTION, canvas: 500 })).toBe(false)
  expect(validCaption({ ...DEFAULT_CAPTION, rotation: 21 })).toBe(false)
  expect(validCaption({ ...DEFAULT_CAPTION, rotation: -20 })).toBe(true)
  expect(validCaption({ ...DEFAULT_CAPTION, x: 1.2 })).toBe(false)
  expect(validCaption({ ...DEFAULT_CAPTION, bubble: 'heart' })).toBe(false)
  expect(validCaption({ ...DEFAULT_CAPTION, scale: Number.NaN })).toBe(false)
  expect(validCaptionText('한 줄\n두 줄\n세 줄\n네 줄')).toBe(true)
  expect(validCaptionText('1\n2\n3\n4\n5')).toBe(false)
  expect(validCaptionText('가'.repeat(21))).toBe(false)
  expect(validCaptionText('탭\t문자')).toBe(false)
  expect(captionLines('\n맛있다\n\n최고  \n')).toEqual(['맛있다', '', '최고'])
  expect(captionName({ ...DEFAULT_CAPTION, text: '고마워\n요' })).toBe('고마워 요')
  expect(captionName({ ...DEFAULT_CAPTION, text: '' }, '곰돌이')).toBe('곰돌이')
  expect(captionName({ ...DEFAULT_CAPTION, text: ' ' })).toBe('캐릭터 문구')
  expect(dividerName(divider({ text: ' 오늘의  레시피 ' }))).toBe('구분선 오늘의 레시피')
  expect(dividerName(divider({ icon: 'paw' }))).toBe('구분선 발바닥')
  for (const spot of CAPTION_SPOTS) expect(validCaption({ ...DEFAULT_CAPTION, x: spot.x, y: spot.y })).toBe(true)
})

it('저장된 상태 읽기: 예전 데이터·일부만 있는 데이터·망가진 값은 기본값으로 채우고 멈추지 않는다', () => {
  // Before this feature there was no pk.makerExtra at all.
  for (const value of [null, undefined, 3, 'x', [], {}]) expect(parseExtraState(value)).toEqual(DEFAULT_EXTRA)
  const saved = parseExtraState({ mode: 'divider', divider: { ...DEFAULT_DIVIDER, icon: 'paw', count: 99, text: '여행' } })
  expect(saved.mode).toBe('divider')
  expect(saved.divider).toEqual({ ...DEFAULT_DIVIDER, icon: 'paw', text: '여행' })
  expect(validDivider(saved.divider)).toBe(true)
  expect(parseExtraState({ mode: 'caption' }).mode).toBe('sticker')
  expect(parseExtraState({ mode: 'video' }).mode).toBe('sticker')
  // A font that is no longer bundled falls back to the default one.
  expect(migrateDivider({ font: 'gone-font' }).font).toBe(DEFAULT_DIVIDER.font)
  expect(migrateCaption({ font: 'system:Arial', outline: 'yes' })).toEqual(DEFAULT_CAPTION)
})

it('내 스티커: 예전 문구 스티커 항목은 그대로, 구분선은 { id, divider } (이전 caption 항목은 안전하게 제외)', () => {
  const old = { id: 'a1', design: DEFAULT_MAKER.design, content: DEFAULT_MAKER.contents.notice, style: DEFAULT_MAKER.style }
  expect(validMyStickers([old])).toBe(true)
  expect(validMyExtra(old)).toBe(false)
  expect(validMyExtra({ id: 'b', divider: DEFAULT_DIVIDER })).toBe(true)
  expect(validMyExtra({ id: 'c', caption: { ...DEFAULT_CAPTION, asset: ID } })).toBe(false)
  expect(validMyExtra({ id: 'd', divider: DEFAULT_DIVIDER, caption: DEFAULT_CAPTION })).toBe(false)
  expect(validMyExtra({ id: '', divider: DEFAULT_DIVIDER })).toBe(false)
  expect(validMyExtra({ id: 'e', divider: { ...DEFAULT_DIVIDER, count: 1 } })).toBe(false)
})

it('main 요청 검증: 구분선·이모티콘 분류는 받고 모르는 분류는 거부한다', () => {
  const png = new Uint8Array([137, 80, 78, 71])
  expect(Object.values(EXTRA_CATEGORIES)).toEqual(['구분선'])
  expect(MAKER_CATEGORIES).toEqual(['공정위', '소제목', '마무리', '구분선', '이모티콘'])
  for (const category of MAKER_CATEGORIES) expect(validMakerRequest({ items: [{ name: '구분선 하트', png }], category }), category).toBe(true)
  expect(validMakerRequest({ items: [{ name: 'a', png }], category: '기타' })).toBe(false)
  expect(validMakerRequest({ items: [{ name: 'a', png }], category: 7 })).toBe(false)
  // 그림 가져오기 uses maker:library with user-chosen / new / empty categories (library category rules: ≤40 chars, no control chars).
  expect(validMakerLibraryRequest({ items: [{ name: '토끼_1', png }], category: '' })).toBe(true)
  expect(validMakerLibraryRequest({ items: [{ name: '토끼_1', png }], category: '캐릭터' })).toBe(true)
  expect(validMakerLibraryRequest({ items: [{ name: '토끼_1', png }], category: '가'.repeat(41) })).toBe(false)
  expect(validMakerLibraryRequest({ items: [{ name: '토끼_1', png }], category: 'a\u0000' })).toBe(false)
  expect(validMakerLibraryRequest({ items: [{ name: '토끼_1', png }], category: 7 })).toBe(false)
})
