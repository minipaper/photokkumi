import { describe, it, expect } from 'vitest'
import { THUMB_TEMPLATES, arrangeTexts, templateColors, templateTexts } from '../src/shared/thumb-templates'
import { MAX_TEMPLATE_SLOTS, cutoutSlotPlaces, emptySlots, fitInSlot, fitStickersToSlots, orderSlotted, slotBounds, slotEffect, slotEffectFor, validSlotIndex, validTemplateSlot, type TemplateSlot } from '../src/shared/thumb-slots'
import { addInstance, applyLayout, commitScene, duplicateSelected, emptyHistory, fitSceneToSlots, orderSceneSlots, removeSelected, undoScene, updateSelected, type Scene } from '../src/shared/scene'
import { presetEffect } from '../src/shared/sticker-effects'
import { DEFAULT_BACKGROUND } from '../src/shared/shapes'
import type { StickerInstance } from '../src/shared/model'
import { filterTemplates } from '../src/renderer/ThumbPanel'

const slot = (extra: Partial<TemplateSlot> = {}): TemplateSlot => ({ x: 100, y: 100, w: 400, h: 600, ...extra })
const cut = (id: string, extra: Partial<StickerInstance> = {}): StickerInstance => ({ id, assetId: `cutout-${id}`, x: 500, y: 500, width: 200, height: 100, rotation: 0, zOrder: 0, ...extra })
const close = (value: number, expected: number) => expect(value).toBeCloseTo(expected, 6)

describe('누끼 자리 데이터', () => {
  it('자리 상자는 80px 이상, 회전 30° 이하, 알려진 효과·정렬, 회전까지 캔버스 안이어야 한다', () => {
    expect(validTemplateSlot(slot())).toBe(true)
    expect(validTemplateSlot(slot({ rot: -8, effect: 'ground', align: 'bottom', z: 2 }))).toBe(true)
    expect(validTemplateSlot(slot({ x: 0, y: 0, w: 1080, h: 1080 }))).toBe(true)
    for (const bad of [slot({ w: 79 }), slot({ h: 0 }), slot({ x: -1 }), slot({ y: 600 }), slot({ x: Number.NaN }), slot({ rot: 31 }),
      // Rotation pushes a corner of a canvas-filling box outside.
      slot({ x: 0, y: 0, w: 1080, h: 1080, rot: 5 }),
      slot({ effect: 'none' as never }), slot({ effect: 'glow' as never }), slot({ align: 'top' as never }), slot({ z: 1.5 }), slot({ z: MAX_TEMPLATE_SLOTS })]) expect(validTemplateSlot(bad)).toBe(false)
    const box = slotBounds(slot({ x: 0, y: 0, w: 100, h: 100, rot: 90 }))
    close(box.left, 0); close(box.right, 100)
    expect([undefined, 0, 5].every(validSlotIndex)).toBe(true)
    expect([-1, 6, 1.5, '1', null].some(validSlotIndex)).toBe(false)
  })

  it('누끼형 템플릿 8종은 주석 처리로 임시 숨김: 전체·사진형·카드뉴스 목록에 나오지 않는다', () => {
    const slotted = THUMB_TEMPLATES.filter(item => item.slots)
    expect(slotted).toEqual([])
    expect(filterTemplates('cutout')).toEqual([])
    expect(filterTemplates('all')).toHaveLength(34)
    expect(filterTemplates('photo').some(item => item.slots)).toBe(false)
    expect(filterTemplates('card').some(item => item.slots)).toBe(false)
    expect(filterTemplates('photo')).toHaveLength(24)
    expect(filterTemplates('card')).toHaveLength(10)
  })

  it('글자 영역은 누끼 자리와 겹치지 않는다(글자 폭은 한글 1em·기타 0.62em으로 넉넉히 어림)', () => {
    const glyph = (char: string) => /[ㄱ-힣★“”]/.test(char) ? 1 : char === ' ' ? 0.32 : 0.62
    for (const template of THUMB_TEMPLATES.filter(item => item.slots)) {
      const specs = templateTexts(template, templateColors(template, undefined), {}, () => 'x')
      const sized = specs.map(({ item, anchor }) => {
        const lines = item.text.split('\n')
        let width = Math.max(...lines.map(line => [...line].reduce((sum, char) => sum + glyph(char), 0))) * item.fontSize + (item.style.boxOpacity ? item.fontSize * 0.8 : 0)
        let height = lines.length * item.fontSize * 1.3 + (item.style.boxOpacity ? item.fontSize * 0.5 : 0)
        const ratio = Math.min(1, anchor.max / width, anchor.maxH ? anchor.maxH / height : 1)
        width *= ratio; height *= ratio
        return { anchor, width, height }
      })
      const centers = arrangeTexts(sized)
      sized.forEach(({ anchor, width, height }, index) => {
        const text = { left: centers[index].x - width / 2, right: centers[index].x + width / 2, top: centers[index].y - height / 2, bottom: centers[index].y + height / 2 }
        // Inside the canvas…
        expect(text.left, `${template.id}/${anchor.slot}`).toBeGreaterThanOrEqual(0)
        expect(text.right, `${template.id}/${anchor.slot}`).toBeLessThanOrEqual(1080)
        expect(text.top, `${template.id}/${anchor.slot}`).toBeGreaterThanOrEqual(0)
        expect(text.bottom, `${template.id}/${anchor.slot}`).toBeLessThanOrEqual(1080)
        // …and clear of every slot.
        for (const [number, box] of template.slots!.map(slotBounds).entries()) {
          const overlap = text.left < box.right && text.right > box.left && text.top < box.bottom && text.bottom > box.top
          expect(overlap, `${template.id}: ${anchor.slot} ↔ 자리 ${number + 1}`).toBe(false)
        }
      })
    }
  })
})

describe('자리에 맞추기', () => {
  it('비율을 지켜 상자 안에 넣고(contain) 가운데 또는 아래에 맞춘다', () => {
    // A 2:1 picture in a 400×600 box: width-limited, 400×200.
    expect(fitInSlot({ width: 200, height: 100 }, slot())).toEqual({ x: 300, y: 400, width: 400, height: 200, rotation: 0 })
    // Bottom-aligned: its bottom edge is the box's bottom (700).
    const bottom = fitInSlot({ width: 200, height: 100 }, slot({ align: 'bottom' }))
    expect(bottom.y + bottom.height / 2).toBe(700)
    // A tall picture is height-limited.
    expect(fitInSlot({ width: 100, height: 600 }, slot())).toMatchObject({ width: 100, height: 600 })
    // Rotated box: the bottom offset turns with it (box center (300, 400), offset 200 along the rotated down axis).
    const turned = fitInSlot({ width: 200, height: 100 }, slot({ align: 'bottom', rot: 90 }))
    close(turned.x, 100); close(turned.y, 400); expect(turned.rotation).toBe(90)
    const tilted = fitInSlot({ width: 1, height: 1 }, slot({ align: 'bottom', rot: -8 }))
    close(tilted.x, 300 + 100 * Math.sin(8 * Math.PI / 180)); close(tilted.y, 400 + 100 * Math.cos(8 * Math.PI / 180))
  })

  it('새 누끼는 빈 자리를 순서대로 채우고 자리 기본 효과를 받으며, 남는 누끼는 기존 방식(null)', () => {
    const slots = [slot({ effect: 'outline-shadow' }), slot({ x: 600, w: 300 }), slot({ x: 600, y: 750, w: 400, h: 300, effect: 'ground', align: 'bottom' })]
    const places = cutoutSlotPlaces([{ width: 100, height: 100 }, { width: 100, height: 200 }, { width: 50, height: 50 }], [{ slot: 1 }, {}], slots)
    expect(places.map(place => place?.slot ?? null)).toEqual([0, 2, null])
    expect(places[0]!.effect).toEqual(presetEffect('outline-shadow'))
    expect(places[1]!.effect).toEqual(presetEffect('ground'))
    expect(places[1]!.placement).toEqual(fitInSlot({ width: 100, height: 200 }, slots[2]))
    expect(cutoutSlotPlaces([{ width: 1, height: 1 }], [], undefined)).toEqual([null])
    expect(emptySlots([{ slot: 0 }, { slot: 2 }], slots)).toEqual([1])
  })

  it('기본 효과는 사용자가 바꾸지 않았을 때만 바뀐다', () => {
    const outline = slot({ effect: 'outline' }), ground = slot({ effect: 'ground' }), plain = slot()
    expect(slotEffectFor(undefined, undefined, ground)).toEqual(presetEffect('ground'))
    expect(slotEffectFor(presetEffect('outline'), outline, ground)).toEqual(presetEffect('ground'))
    // The user picked another look (or turned it off) in a slot: kept.
    expect(slotEffectFor(presetEffect('shadow'), outline, ground)).toEqual(presetEffect('shadow'))
    expect(slotEffectFor(undefined, outline, ground)).toBeUndefined()
    // A thicker outline is a user change too.
    const thick = { outline: { size: 9, color: '#ffffff' } }
    expect(slotEffectFor(thick, outline, plain)).toEqual(thick)
    // A slot without a default: no effect for an untouched sticker.
    expect(slotEffectFor(presetEffect('outline'), outline, plain)).toBeUndefined()
    expect(slotEffect(undefined)).toBeUndefined()
  })
})

describe('템플릿 바꾸기와 자리', () => {
  const two = [slot({ effect: 'outline' }), slot({ x: 600, w: 300 })]
  const three = [slot({ x: 20, y: 20, w: 300, h: 300, effect: 'ground', align: 'bottom' }), slot({ x: 380, y: 20, w: 300, h: 300 }), slot({ x: 740, y: 20, w: 300, h: 300, z: 0 })]
  const one = [slot({ x: 200, y: 600, w: 600, h: 400 })]

  it('2 → 3 → 1 → 0개 자리: 같은 번호로 옮기고, 자리가 없으면 그 자리에 남고 slot을 잃는다', () => {
    let stickers = fitStickersToSlots([cut('a', { zOrder: 0 }), cut('b', { zOrder: 1 })], undefined, two)
    expect(stickers.map(item => item.slot)).toEqual([0, 1])
    expect(stickers[0]).toMatchObject({ ...fitInSlot({ width: 2, height: 1 }, two[0]), effect: presetEffect('outline') })
    expect(stickers[1].effect).toBeUndefined()

    stickers = fitStickersToSlots(stickers, two, three)
    expect(stickers.find(item => item.id === 'a')).toMatchObject({ slot: 0, ...fitInSlot({ width: 2, height: 1 }, three[0]), effect: presetEffect('ground') })
    expect(stickers.find(item => item.id === 'b')).toMatchObject({ slot: 1, ...fitInSlot({ width: 2, height: 1 }, three[1]) })
    expect(emptySlots(stickers, three)).toEqual([2])

    // The user moves b by hand: it keeps its slot.
    stickers = stickers.map(item => item.id === 'b' ? { ...item, x: 900, y: 900 } : item)
    const moved = stickers.find(item => item.id === 'b')!
    stickers = fitStickersToSlots(stickers, three, one)
    expect(stickers.find(item => item.id === 'a')).toMatchObject({ slot: 0, ...fitInSlot({ width: 2, height: 1 }, one[0]) })
    // Leaving slot 0's ground default: dropped (one[0] has none).
    expect(stickers.find(item => item.id === 'a')!.effect).toBeUndefined()
    const left = stickers.find(item => item.id === 'b')!
    expect(left.slot).toBeUndefined()
    expect([left.x, left.y, left.width, left.height]).toEqual([moved.x, moved.y, moved.width, moved.height])

    stickers = fitStickersToSlots(stickers, one, undefined)
    expect(stickers.every(item => item.slot === undefined)).toBe(true)
    expect(stickers.find(item => item.id === 'a')).toMatchObject(fitInSlot({ width: 2, height: 1 }, one[0]))
  })

  it('자리 템플릿을 적용하면 자리 없는 누끼가 z 순서대로 빈 자리를 채우고, 라이브러리 스티커는 그대로', () => {
    const library: StickerInstance = { id: 'lib', assetId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', x: 50, y: 50, width: 80, height: 80, rotation: 0, zOrder: 0 }
    const custom = presetEffect('shadow')
    const stickers = fitStickersToSlots([library, cut('top', { zOrder: 2, effect: custom }), cut('bottom', { zOrder: 1 })], undefined, two)
    expect(stickers.find(item => item.id === 'lib')).toEqual(library)
    expect(stickers.find(item => item.id === 'bottom')).toMatchObject({ slot: 0, effect: presetEffect('outline') })
    // An effect the user chose before stays.
    expect(stickers.find(item => item.id === 'top')).toMatchObject({ slot: 1, effect: custom })
  })

  it('겹치는 자리는 z(없으면 번호) 순서로 뒤→앞에 쌓되 자리 없는 스티커의 순서는 그대로', () => {
    const slots = [slot({ z: 2 }), slot({ z: 0 }), slot({ z: 1 })]
    const order = orderSlotted([cut('s0', { slot: 0 }), cut('free'), cut('s1', { slot: 1 }), cut('s2', { slot: 2 })], slots).map(item => item.id)
    expect(order).toEqual(['s1', 'free', 's2', 's0'])
  })
})

describe('장면의 slot 필드', () => {
  const base = (): Scene => ({ ...emptyHistory().present, background: { ...DEFAULT_BACKGROUND } })
  it('검사: 잘못된 번호·같은 자리 두 개는 거부, 직접 옮겨도 유지, 복제본은 자리 없음', () => {
    expect(() => addInstance(base(), cut('a', { slot: 6 }))).toThrow()
    expect(() => addInstance(base(), cut('a', { slot: -1 }))).toThrow()
    const one = addInstance(base(), cut('a', { slot: 0 }))
    expect(() => addInstance(one, cut('b', { slot: 0 }))).toThrow()
    const moved = updateSelected(one, { x: 10, y: 20, width: 30, height: 15, rotation: 5 })
    expect(moved.stickers[0]).toMatchObject({ slot: 0, x: 10, y: 20 })
    const copied = duplicateSelected(moved, 'copy')
    expect(copied.stickers.find(item => item.id === 'copy')!.slot).toBeUndefined()
    expect(copied.stickers.find(item => item.id === 'a')!.slot).toBe(0)
    // Removing a slotted sticker frees its slot.
    expect(emptySlots(removeSelected(moved).stickers, [slot()])).toEqual([0])
  })

  it('템플릿 바꾸기(배치 + 자리 맞춤)는 실행 취소 한 단계이고, 되돌리면 자리·효과·위치가 돌아온다', () => {
    const trio: TemplateSlot[] = [
      { x: 330, y: 300, w: 420, h: 580, align: 'bottom', effect: 'outline-shadow', z: 2 },
      { x: 70, y: 400, w: 330, h: 460, rot: -8, align: 'bottom', effect: 'outline-shadow', z: 0 },
      { x: 680, y: 400, w: 330, h: 460, rot: 8, align: 'bottom', effect: 'outline-shadow', z: 1 }
    ]
    const vs: TemplateSlot[] = [
      { x: 50, y: 270, w: 410, h: 540, effect: 'outline-shadow' },
      { x: 620, y: 270, w: 410, h: 540, effect: 'outline-shadow' }
    ]
    let scene: Scene = { ...base(), template: 's-trio' }
    for (const [index, item] of [cut('a'), cut('b')].entries()) {
      const place = cutoutSlotPlaces([item], scene.stickers, trio)[0]!
      scene = addInstance(scene, { ...item, ...place.placement, slot: place.slot, effect: place.effect })
      expect(scene.stickers.at(-1)!.slot).toBe(index)
    }
    scene = orderSceneSlots(scene, trio)
    // Slot 1 (z 0) is drawn below slot 0 (z 2).
    expect(scene.stickers.map(item => item.slot)).toEqual([1, 0])
    expect(scene.stickers.map(item => item.zOrder)).toEqual([0, 1])
    let history = commitScene(emptyHistory(), scene)
    const before = history.present
    const switched = fitSceneToSlots(applyLayout(before, { background: { ...DEFAULT_BACKGROUND }, shapes: [], texts: [], template: 's-vs' }), trio, vs)
    history = commitScene(history, switched)
    expect(history.present.template).toBe('s-vs')
    expect(history.present.stickers.find(item => item.id === 'a')).toMatchObject({ slot: 0, ...fitInSlot({ width: 2, height: 1 }, vs[0]), effect: presetEffect('outline-shadow') })
    history = undoScene(history)
    expect(history.present).toBe(before)
    // Nothing slotted and no slots: the scene is unchanged.
    const plain = base()
    expect(fitSceneToSlots(plain, undefined, undefined)).toBe(plain)
  })
})
