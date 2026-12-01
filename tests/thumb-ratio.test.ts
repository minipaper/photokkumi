import { describe, it, expect } from 'vitest'
import { THUMB_RATIOS, thumbCanvasSize, validThumbOutputSize, validThumbRatio } from '../src/shared/thumb-ratio'
import { DEFAULT_BACKGROUND, coverPlacement, type ShapeItem } from '../src/shared/shapes'
import { addInstance, addShape, addText, applySavedLayout, commitScene, emptyHistory, setThumbRatio, undoScene, redoScene, type Scene } from '../src/shared/scene'
import { DEFAULT_TEXT_STYLE, type TextItem } from '../src/shared/text'
import type { StickerInstance } from '../src/shared/model'
import { validMyTemplates, type MyTemplate } from '../src/renderer/ThumbPanel'

const shape = (extra: Partial<ShapeItem> = {}): ShapeItem => ({ id: 's1', kind: 'rect', x: 540, y: 540, width: 400, height: 200, rotation: 0, fill: '#ff0000', fillOpacity: 100, stroke: '#000000', strokeWidth: 0, radius: 0, shadow: false, ...extra })
const text = (extra: Partial<TextItem> = {}): TextItem => ({ id: 't1', text: '제목', fontSize: 100, style: { ...DEFAULT_TEXT_STYLE }, x: 540, y: 300, width: 300, height: 130, rotation: 0, ...extra })
const sticker = (extra: Partial<StickerInstance> = {}): StickerInstance => ({ id: 'k1', assetId: 'a1', x: 900, y: 100, width: 200, height: 200, rotation: 30, zOrder: 0, ...extra })
function thumbScene(): Scene {
  let scene: Scene = { ...emptyHistory().present, background: { ...DEFAULT_BACKGROUND } }
  scene = addShape(scene, shape()); scene = addText(scene, text())
  return addInstance(scene, sticker({ effect: { outline: { size: 4, color: '#ffffff' } } }))
}

describe('썸네일 캔버스 비율 표', () => {
  it('네 가지 비율, 짧은 변 1080, 정수 크기', () => {
    expect(THUMB_RATIOS.map(item => [item.id, item.width, item.height])).toEqual([['1:1', 1080, 1080], ['4:3', 1440, 1080], ['16:9', 1920, 1080], ['4:5', 1080, 1350]])
    for (const item of THUMB_RATIOS) {
      expect(Math.min(item.width, item.height)).toBe(1080)
      expect(Number.isInteger(item.width) && Number.isInteger(item.height)).toBe(true)
      const [w, h] = item.id.split(':').map(Number)
      expect(item.width * h).toBe(item.height * w)
    }
    expect(thumbCanvasSize(undefined)).toEqual({ width: 1080, height: 1080 })
    expect(thumbCanvasSize('16:9')).toEqual({ width: 1920, height: 1080 })
    expect(() => thumbCanvasSize('3:2' as never)).toThrow()
  })
  it('비율 값 검증: 표에 있는 문자열만', () => {
    for (const good of ['1:1', '4:3', '16:9', '4:5']) expect(validThumbRatio(good)).toBe(true)
    for (const bad of ['3:2', '16:10', '', '1:1 ', null, undefined, 1, {}, ['1:1']]) expect(validThumbRatio(bad)).toBe(false)
  })
  it('main 저장 크기 검사: 정확히 네 크기만 받는다', () => {
    for (const [w, h] of [[1080, 1080], [1440, 1080], [1920, 1080], [1080, 1350]]) expect(validThumbOutputSize(w, h)).toBe(true)
    for (const [w, h] of [[1080, 1440], [1080, 1920], [1350, 1080], [1081, 1080], [1920, 1079], [10, 10], [2160, 2160], [0, 0], [NaN, 1080]]) expect(validThumbOutputSize(w, h)).toBe(false)
  })
})

describe('비율 바꾸기 (장면)', () => {
  it('모든 항목이 크기를 유지하고 캔버스 가운데 기준 위치를 유지한다', () => {
    const before = thumbScene()
    const wide = setThumbRatio(before, '16:9')
    expect(wide.ratio).toBe('16:9')
    // 1080 → 1920 wide: everything moves right by 420, nothing moves vertically.
    expect([wide.shapes[0].x, wide.shapes[0].y, wide.shapes[0].width, wide.shapes[0].height]).toEqual([960, 540, 400, 200])
    expect([wide.texts[0].x, wide.texts[0].y, wide.texts[0].fontSize, wide.texts[0].width]).toEqual([960, 300, 100, 300])
    expect([wide.stickers[0].x, wide.stickers[0].y, wide.stickers[0].width, wide.stickers[0].rotation]).toEqual([1320, 100, 200, 30])
    expect(wide.stickers[0].effect).toEqual(before.stickers[0].effect)
    expect(wide.background).toEqual(before.background)
    // Relative to the canvas center the offsets are the same.
    const center = (scene: Scene) => thumbCanvasSize(scene.ratio)
    for (const [a, b] of [[before.stickers[0], wide.stickers[0]], [before.texts[0], wide.texts[0]]] as const) {
      expect(b.x - center(wide).width / 2).toBe(a.x - center(before).width / 2)
      expect(b.y - center(wide).height / 2).toBe(a.y - center(before).height / 2)
    }
    // 16:9 → 4:5: x back by 420, y down by 135.
    const tall = setThumbRatio(wide, '4:5')
    expect([tall.stickers[0].x, tall.stickers[0].y]).toEqual([900, 235])
    // Back to 1:1 restores the original positions and drops the field (old scenes have none).
    const square = setThumbRatio(tall, '1:1')
    expect(square.ratio).toBeUndefined()
    expect(square.stickers).toEqual(before.stickers); expect(square.texts).toEqual(before.texts); expect(square.shapes).toEqual(before.shapes)
  })
  it('같은 비율은 같은 장면을 돌려주고, 모르는 비율은 거부한다', () => {
    const scene = thumbScene()
    expect(setThumbRatio(scene, '1:1')).toBe(scene)
    const wide = setThumbRatio(scene, '4:3')
    expect(setThumbRatio(wide, '4:3')).toBe(wide)
    expect(() => setThumbRatio(scene, '2:1' as never)).toThrow('썸네일 비율')
  })
  it('비율 바꾸기는 실행 취소 한 단계', () => {
    let history = { ...emptyHistory(), present: thumbScene() }
    history = commitScene(history, setThumbRatio(history.present, '16:9'))
    history = commitScene(history, setThumbRatio(history.present, '4:5'))
    expect(history.present.ratio).toBe('4:5')
    history = undoScene(history)
    expect(history.present.ratio).toBe('16:9')
    expect(history.present.stickers[0].x).toBe(1320)
    history = undoScene(history)
    expect(history.present.ratio).toBeUndefined()
    expect(history.present.stickers[0].x).toBe(900)
    expect(redoScene(history).present.ratio).toBe('16:9')
  })
})

describe('정사각형이 아닌 캔버스의 배경 사진 (cover)', () => {
  it('넓은 캔버스: 사진이 가로를 채우고 위치 값으로 세로 자르는 곳을 고른다', () => {
    // 1200×800 photo into 1920×1080: width limits (1.6), height 1280 > 1080.
    const center = coverPlacement(1200, 800, { zoom: 100, focusX: 50, focusY: 50 }, 1920, 1080)
    expect(center.scale).toBeCloseTo(1.6)
    expect([center.width, center.height, center.x, center.y]).toEqual([1920, 1280, 0, -100])
    expect(coverPlacement(1200, 800, { zoom: 100, focusX: 50, focusY: 0 }, 1920, 1080).y).toBeCloseTo(0)
    expect(coverPlacement(1200, 800, { zoom: 100, focusX: 50, focusY: 100 }, 1920, 1080).y).toBe(-200)
  })
  it('세로 캔버스: 높이를 채우고, 확대는 그 위에 곱해진다', () => {
    const tall = coverPlacement(1200, 800, { zoom: 100, focusX: 50, focusY: 50 }, 1080, 1350)
    expect(tall.height).toBeCloseTo(1350); expect(tall.width).toBeCloseTo(2025); expect(tall.x).toBeCloseTo(-472.5); expect(tall.y).toBeCloseTo(0)
    const zoomed = coverPlacement(1200, 800, { zoom: 200, focusX: 0, focusY: 100 }, 1080, 1350)
    expect(zoomed.height).toBeCloseTo(2700); expect(zoomed.x).toBeCloseTo(0); expect(zoomed.y).toBeCloseTo(1350 - 2700)
    // Square canvas: same result as before ratios (default height = width).
    expect(coverPlacement(1200, 800, { zoom: 100, focusX: 50, focusY: 50 })).toEqual(coverPlacement(1200, 800, { zoom: 100, focusX: 50, focusY: 50 }, 1080, 1080))
  })
})

describe('내 템플릿 비율', () => {
  const layoutOf = (scene: Scene) => ({ background: { ...scene.background!, photoId: null }, shapes: scene.shapes, texts: scene.texts })
  it('저장한 비율을 저장소 왕복 뒤 적용하면 그 비율이 되고 스티커는 가운데 기준으로 옮겨진다', () => {
    const made = setThumbRatio(thumbScene(), '16:9')
    const mine: MyTemplate = { id: 'm1', name: '내 템플릿 1', preview: 'data:image/jpeg;base64,AA==', layout: layoutOf(made), theme: 'green', ratio: '16:9' }
    const stored = JSON.parse(JSON.stringify([mine])) as unknown
    expect(validMyTemplates(stored)).toBe(true)
    const [loaded] = stored as MyTemplate[]
    // Applied on a 1:1 thumbnail with another sticker of its own.
    const target = addInstance({ ...emptyHistory().present, background: { ...DEFAULT_BACKGROUND } }, sticker({ id: 'k9', x: 100, y: 1000 }))
    const applied = applySavedLayout(target, { ...loaded.layout, shapes: loaded.layout.shapes.map(item => ({ ...item, id: `${item.id}-n` })), texts: loaded.layout.texts.map(item => ({ ...item, id: `${item.id}-n` })) }, loaded.ratio, loaded.theme)
    expect(applied.ratio).toBe('16:9'); expect(applied.theme).toBe('green')
    expect(applied.shapes[0].x).toBe(960); expect(applied.texts[0].x).toBe(960)
    expect([applied.stickers[0].x, applied.stickers[0].y]).toEqual([520, 1000])
  })
  it('비율이 없는 예전 항목은 1:1로 적용되고, 잘못된 비율은 거부한다', () => {
    const old = { id: 'm0', name: '내 템플릿 1', preview: 'data:image/jpeg;base64,AA==', layout: layoutOf(thumbScene()) }
    expect(validMyTemplates([old])).toBe(true)
    expect(validMyTemplates([{ ...old, ratio: '3:2' }])).toBe(false)
    expect(validMyTemplates([{ ...old, ratio: 16 / 9 }])).toBe(false)
    const tall = setThumbRatio(addInstance({ ...emptyHistory().present, background: { ...DEFAULT_BACKGROUND } }, sticker({ id: 'k9', x: 540, y: 675 })), '4:5')
    const applied = applySavedLayout(tall, { ...old.layout, shapes: [], texts: [] }, undefined, undefined)
    expect(applied.ratio).toBeUndefined()
    expect([applied.stickers[0].x, applied.stickers[0].y]).toEqual([540, 675])
  })
})
