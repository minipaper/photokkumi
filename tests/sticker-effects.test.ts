import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DROP, DEFAULT_GROUND, MAX_EFFECT_LOOKS, bakeGround, bakeOutline, bakeShadow, bakeStickerEffect, effectBaseSize, effectDrawSteps, effectPreset,
  groundEllipse, outlinePixels, presetEffect, sceneEffectKeys, stickerEffectKey, validStickerEffect, type StickerEffect
} from '../src/shared/sticker-effects'
import { addInstance, applyTheme, commitScene, duplicateSelected, emptyHistory, setStickerEffect, undoScene } from '../src/shared/scene'
import { PALETTES } from '../src/shared/shapes'
import type { Rgba } from '../src/shared/picture-import'

/** 200×100 transparent image with an opaque red 100×50 box in the middle (x 50–149, y 25–74). */
function box(): Rgba {
  const width = 200, height = 100, data = new Uint8ClampedArray(width * height * 4)
  for (let y = 25; y < 75; y++) for (let x = 50; x < 150; x++) data.set([255, 0, 0, 255], (y * width + x) * 4)
  return { data, width, height }
}
const at = (image: Rgba, x: number, y: number) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)]
const sticker = { id: 'a', assetId: 'asset', x: 500, y: 500, width: 200, height: 100, rotation: 0, zOrder: 0 }

describe('흰 테두리', () => {
  it('두께(긴 변의 %)만큼 실루엣 밖에 고른 색 고리를 만든다', () => {
    const layer = bakeOutline(box(), { size: 5, color: '#ffffff' })
    // 5% of the 200 px long side = 10 px; addBorder grows the canvas by thickness + 1 on each side.
    expect(layer.rect).toEqual({ x: -11, y: -11, width: 222, height: 122 })
    const ox = 11, oy = 11
    expect(at(layer.image, ox + 145, oy + 50)).toEqual([255, 255, 255, 255]) // inside the box: solid under the sticker
    expect(at(layer.image, ox + 155, oy + 50)).toEqual([255, 255, 255, 255]) // 5 px outside the right edge
    expect(at(layer.image, ox + 50, oy + 20)).toEqual([255, 255, 255, 255]) // 5 px above the top edge
    expect(at(layer.image, ox + 162, oy + 50)[3]).toBe(0) // 12 px outside: beyond the ring
    expect(at(layer.image, ox + 20, oy + 50)[3]).toBe(0) // far left
    const pink = bakeOutline(box(), { size: 5, color: '#ff6fa5' })
    expect(at(pink.image, ox + 155, oy + 50)).toEqual([255, 111, 165, 255])
  })
  it('크기는 긴 변 비율이라 스티커 크기와 함께 커진다', () => {
    expect(outlinePixels(4, 1000, 500)).toBe(40)
    expect(outlinePixels(4, 500, 1000)).toBe(40)
    expect(effectBaseSize(100, 50)).toEqual({ width: 384, height: 192 })
    expect(effectBaseSize(3000, 1500)).toEqual({ width: 1024, height: 512 })
    expect(effectBaseSize(500, 250)).toEqual({ width: 500, height: 250 })
    const baked = bakeStickerEffect(box(), { outline: { size: 5, color: '#ffffff' } })
    const small = effectDrawSteps(sticker, { outline: { size: 5, color: '#ffffff' } }, baked)[0]
    const big = effectDrawSteps({ ...sticker, width: 400, height: 200 }, { outline: { size: 5, color: '#ffffff' } }, baked)[0]
    expect(small).toMatchObject({ layer: 'outline', x: 500, y: 500, left: -111, top: -61, width: 222, height: 122 })
    expect(big).toMatchObject({ left: -222, top: -122, width: 444, height: 244 })
  })
})

describe('그림자', () => {
  it('드롭 그림자는 실루엣을 흐리게 칠하고 중심이 스티커와 같다', () => {
    const layer = bakeShadow(box(), { x: 0, y: 0, width: 200, height: 100 }, { blur: 4, opacity: 50, color: '#102030' }, { width: 200, height: 100 })
    const cx = (100 - layer.rect.x) / (layer.rect.width / layer.image.width), cy = (50 - layer.rect.y) / (layer.rect.height / layer.image.height)
    expect(layer.rect.x + layer.rect.width / 2).toBeCloseTo(100, 0)
    expect(layer.rect.y + layer.rect.height / 2).toBeCloseTo(50, 0)
    const middle = at(layer.image, Math.round(cx), Math.round(cy))
    expect(middle.slice(0, 3)).toEqual([16, 32, 48])
    expect(middle[3]).toBeGreaterThan(120) // about 50% of 255 under the box
    expect(middle[3]).toBeLessThanOrEqual(128)
    expect(at(layer.image, 0, 0)[3]).toBe(0)
  })
  it('그림자 방향은 화면 기준이라 스티커를 돌려도 그대로다', () => {
    const effect: StickerEffect = { shadow: { ...DEFAULT_DROP, distance: 10, angle: 90 } }
    const baked = bakeStickerEffect(box(), effect)
    for (const rotation of [0, 37, 90, 180]) {
      const [step] = effectDrawSteps({ ...sticker, rotation }, effect, baked)
      // 10% of the 200 px long side, straight down whatever the sticker's rotation; the silhouette itself turns.
      expect(step.layer).toBe('shadow')
      expect(step.x).toBeCloseTo(500, 6)
      expect(step.y).toBeCloseTo(520, 6)
      expect(step.rotation).toBe(rotation)
    }
    const right = effectDrawSteps({ ...sticker, rotation: 45 }, { shadow: { ...DEFAULT_DROP, distance: 10, angle: 0 } }, baked)[0]
    expect([right.x, right.y]).toEqual([520, 500])
    const diagonal = effectDrawSteps(sticker, { shadow: { ...DEFAULT_DROP, distance: 10, angle: 45 } }, baked)[0]
    expect(diagonal.x).toBeCloseTo(500 + 20 * Math.SQRT1_2, 6)
    expect(diagonal.y).toBeCloseTo(500 + 20 * Math.SQRT1_2, 6)
  })
  it('테두리와 그림자는 그림자 → 테두리 순서로 스티커 아래에 그린다', () => {
    const effect = presetEffect('outline-shadow')!
    expect(effectDrawSteps(sticker, effect, bakeStickerEffect(box(), effect)).map(step => step.layer)).toEqual(['shadow', 'outline'])
  })
  it('바닥 그림자는 보이는 부분의 아래쪽 가운데에 납작한 타원으로 놓인다', () => {
    const baked = bakeStickerEffect(box(), { shadow: { ...DEFAULT_GROUND } })
    expect(baked.opaque).toEqual({ x: 50, y: 25, width: 100, height: 50 })
    const flat = groundEllipse(sticker, baked, { distance: 0 })!
    // Box spans x 450–550 and ends at y 525 on the picture.
    expect(flat.x).toBeCloseTo(500, 6)
    expect(flat.rx).toBeCloseTo(47.5, 6)
    expect(flat.ry).toBeCloseTo(9.5, 6)
    expect(flat.y).toBeCloseTo(525 - 4.75, 6)
    // Turned 90°: the box's long side now stands upright, its bottom is at y 550 and it is 50 px wide.
    const turned = groundEllipse({ ...sticker, rotation: 90 }, baked, { distance: 0 })!
    expect(turned.x).toBeCloseTo(500, 6)
    expect(turned.rx).toBeCloseTo(23.75, 6)
    expect(turned.y).toBeCloseTo(550 - turned.ry / 2, 6)
    // Distance moves it further down (in % of the long side).
    expect(groundEllipse(sticker, baked, { distance: 10 })!.y).toBeCloseTo(flat.y + 20, 6)
    const [step] = effectDrawSteps(sticker, { shadow: { ...DEFAULT_GROUND } }, baked)
    expect(step).toMatchObject({ layer: 'ground', rotation: 0 })
    const ground = bakeGround({ blur: 8, opacity: 45, color: '#000000' })
    expect(at(ground, 128, 32)[3]).toBe(Math.round(255 * 0.45))
    expect(at(ground, 0, 0)[3]).toBe(0)
  })
})

describe('검증·장면', () => {
  it('효과 값은 범위 안의 정수와 #rrggbb 색만 받는다', () => {
    const good: StickerEffect = { outline: { size: 4, color: '#FFFFFF', themed: true }, shadow: { ...DEFAULT_DROP } }
    expect(validStickerEffect(good)).toBe(true)
    for (const bad of [
      {}, null, [], { outline: { size: 0, color: '#ffffff' } }, { outline: { size: 13, color: '#ffffff' } }, { outline: { size: 4.5, color: '#ffffff' } },
      { outline: { size: 4, color: 'white' } }, { outline: { size: 4, color: '#fff' } }, { outline: { size: 4, color: '#ffffff', extra: 1 } },
      { outline: { size: 4, color: '#ffffff', themed: 'yes' } }, { glow: true, outline: { size: 4, color: '#ffffff' } },
      { shadow: { ...DEFAULT_DROP, kind: 'inner' } }, { shadow: { ...DEFAULT_DROP, angle: 360 } }, { shadow: { ...DEFAULT_DROP, opacity: 0 } },
      { shadow: { ...DEFAULT_DROP, blur: 21 } }, { shadow: { ...DEFAULT_DROP, distance: -1 } }, { shadow: { ...DEFAULT_DROP, distance: Number.NaN } },
      { shadow: { kind: 'drop', blur: 3, distance: 3, angle: 60, opacity: 35 } }
    ]) expect(validStickerEffect(bad), JSON.stringify(bad)).toBe(false)
    expect(() => addInstance(emptyHistory().present, { ...sticker, effect: { outline: { size: 99, color: '#ffffff' } } })).toThrow()
    expect(() => setStickerEffect(addInstance(emptyHistory().present, sticker), { shadow: { ...DEFAULT_DROP, opacity: 500 } })).toThrow()
  })
  it('효과 바꾸기는 한 번의 실행 취소 단위이고 복제는 효과를 복사한다', () => {
    let history = commitScene(emptyHistory(), addInstance(emptyHistory().present, sticker))
    history = commitScene(history, setStickerEffect(history.present, presetEffect('outline-shadow')))
    expect(history.present.stickers[0].effect).toEqual({ outline: { size: 4, color: '#ffffff' }, shadow: DEFAULT_DROP })
    expect(effectPreset(history.present.stickers[0].effect)).toBe('outline-shadow')
    // The same effect again changes nothing (no extra undo step).
    expect(setStickerEffect(history.present, presetEffect('outline-shadow'))).toBe(history.present)
    history = commitScene(history, duplicateSelected(history.present, 'b'))
    expect(history.present.stickers[1].effect).toEqual(history.present.stickers[0].effect)
    expect(sceneEffectKeys(history.present)).toEqual([stickerEffectKey('asset', presetEffect('outline-shadow')!), stickerEffectKey('asset', presetEffect('outline-shadow')!)])
    history = commitScene(history, setStickerEffect(history.present, undefined))
    expect(history.present.stickers[1].effect).toBeUndefined()
    expect('effect' in history.present.stickers[1]).toBe(false)
    history = undoScene(history)
    expect(history.present.stickers[1].effect).toBeDefined()
    history = undoScene(undoScene(history))
    expect(history.present.stickers[0].effect).toBeUndefined()
  })
  it('거리·방향은 굽는 값이 아니라 캐시 키에 들어가지 않는다', () => {
    const one = stickerEffectKey('a', { shadow: { ...DEFAULT_DROP, distance: 3 } }), two = stickerEffectKey('a', { shadow: { ...DEFAULT_DROP, distance: 20, angle: 10 } })
    expect(one).toBe(two)
    expect(stickerEffectKey('a', { shadow: { ...DEFAULT_DROP, blur: 9 } })).not.toBe(one)
    expect(stickerEffectKey('b', { shadow: { ...DEFAULT_DROP } })).not.toBe(one)
  })
  it('테마색 테두리는 색 테마를 따르고, 직접 고른 색은 연결이 끊긴다', () => {
    const green = PALETTES.find(item => item.id === 'green')!, blue = PALETTES.find(item => item.id === 'blue')!
    let scene = addInstance(emptyHistory().present, sticker)
    scene = setStickerEffect(scene, { outline: { size: 4, color: green.accent, themed: true } })
    scene = applyTheme(scene, blue)
    expect(scene.stickers[0].effect?.outline).toEqual({ size: 4, color: blue.accent, themed: true })
    // Changing only the thickness keeps the link (same color, themed not given).
    scene = setStickerEffect(scene, { outline: { size: 6, color: blue.accent } })
    expect(scene.stickers[0].effect?.outline?.themed).toBe(true)
    // A picked color breaks it: the next theme leaves the outline alone.
    scene = setStickerEffect(scene, { outline: { size: 6, color: '#123456' } })
    expect(scene.stickers[0].effect?.outline).toEqual({ size: 6, color: '#123456' })
    expect(applyTheme(scene, green).stickers[0].effect?.outline?.color).toBe('#123456')
    // A white outline never follows the theme.
    const white = setStickerEffect(addInstance(emptyHistory().present, sticker), presetEffect('outline'))
    expect(applyTheme(white, green).stickers[0].effect?.outline?.color).toBe('#ffffff')
  })
  it(`서로 다른 효과 모양은 ${MAX_EFFECT_LOOKS}가지까지 (같은 스티커·같은 효과는 공유)`, () => {
    let scene = emptyHistory().present
    for (let i = 0; i < MAX_EFFECT_LOOKS; i++) scene = addInstance(scene, { ...sticker, id: `s${i}`, assetId: `asset${i}`, effect: presetEffect('outline') })
    scene = addInstance(scene, { ...sticker, id: 'copy', assetId: 'asset0', effect: presetEffect('outline') })
    expect(() => addInstance(scene, { ...sticker, id: 'more', assetId: 'new', effect: presetEffect('outline') })).toThrow(/20가지/)
    scene = addInstance(scene, { ...sticker, id: 'plain', assetId: 'new' })
    expect(() => setStickerEffect(scene, presetEffect('shadow'))).toThrow(/20가지/)
  })
})
