import { describe, expect, it } from 'vitest'
import {
  ANNOTATION_COLORS,
  MAX_ANNOTATIONS,
  moveAnnotation,
  nextBadgeNumber,
  offsetAnnotation,
  sortedAnnotations,
  turnAnnotation,
  validAnnotation,
  type AnnotationItem,
  type ArrowAnnotation,
  type BadgeAnnotation,
  type CalloutAnnotation,
  type LoupeAnnotation
} from '../src/shared/annotations'
import {
  addAnnotation,
  addInstance,
  clearAnnotations,
  commitScene,
  duplicateSelected,
  emptyHistory,
  redoScene,
  removeSelected,
  undoScene,
  updateAnnotation,
  updateSelected,
  type Scene
} from '../src/shared/scene'
import { turnedSize, turnScene } from '../src/shared/turn'
import { NEUTRAL_ADJUSTMENTS } from '../src/shared/filters'

const arrow: ArrowAnnotation = { kind: 'arrow', id: 'a1', x1: 100, y1: 150, x2: 300, y2: 250, color: '#ef4444', strokeWidth: 6 }
const callout: CalloutAnnotation = { kind: 'callout', id: 'c1', shape: 'rect', x: 400, y: 300, width: 160, height: 100, rotation: 15, color: '#3b82f6', strokeWidth: 5 }
const badge: BadgeAnnotation = { kind: 'badge', id: 'b1', x: 200, y: 120, radius: 24, number: 1, color: '#22c55e' }
const loupe: LoupeAnnotation = { kind: 'loupe', id: 'l1', sourceX: 180, sourceY: 220, sourceRadius: 30, x: 420, y: 220, radius: 75, zoom: 2.5, color: '#f97316', strokeWidth: 4 }

describe('주석 데이터 모델 및 유효성 검증', () => {
  it('블로그용 기본 색상 프리셋 7종을 제공한다', () => {
    expect(ANNOTATION_COLORS).toHaveLength(7)
    expect(ANNOTATION_COLORS.map(item => item.color)).toEqual([
      '#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#111827', '#ffffff'
    ])
  })

  it('4종 주석의 유효한 값과 잘못된 값을 정확히 검증한다', () => {
    for (const item of [arrow, callout, badge, loupe]) {
      expect(validAnnotation(item)).toBe(true)
    }

    // 공통 오류
    expect(validAnnotation(null)).toBe(false)
    expect(validAnnotation({})).toBe(false)
    expect(validAnnotation({ ...arrow, id: '' })).toBe(false)
    expect(validAnnotation({ ...arrow, color: 'red' })).toBe(false)
    expect(validAnnotation({ ...arrow, color: '#12345' })).toBe(false)

    // arrow 오류
    expect(validAnnotation({ ...arrow, strokeWidth: 1 })).toBe(false)
    expect(validAnnotation({ ...arrow, strokeWidth: 25 })).toBe(false)
    expect(validAnnotation({ ...arrow, x1: 100, y1: 100, x2: 100, y2: 100 })).toBe(false)
    expect(validAnnotation({ ...arrow, x2: Number.NaN })).toBe(false)

    // callout 오류
    expect(validAnnotation({ ...callout, shape: 'triangle' })).toBe(false)
    expect(validAnnotation({ ...callout, width: 0 })).toBe(false)
    expect(validAnnotation({ ...callout, strokeWidth: 0 })).toBe(false)
    expect(validAnnotation({ ...callout, shape: 'ellipse' })).toBe(true)

    // badge 오류
    expect(validAnnotation({ ...badge, number: 0 })).toBe(false)
    expect(validAnnotation({ ...badge, number: 100 })).toBe(false)
    expect(validAnnotation({ ...badge, number: 1.5 })).toBe(false)
    expect(validAnnotation({ ...badge, radius: 0 })).toBe(false)

    // loupe 오류
    expect(validAnnotation({ ...loupe, zoom: 1.4 })).toBe(false)
    expect(validAnnotation({ ...loupe, zoom: 4.1 })).toBe(false)
    expect(validAnnotation({ ...loupe, sourceRadius: -10 })).toBe(false)
    expect(validAnnotation({ ...loupe, radius: 0 })).toBe(false)
    expect(validAnnotation({ ...loupe, strokeWidth: 30 })).toBe(false)
  })

  it('번호 배지 자동 증가가 현재 최대 번호 + 1을 반환하고 99에서 상한을 지킨다', () => {
    expect(nextBadgeNumber([])).toBe(1)
    expect(nextBadgeNumber([arrow, callout, loupe])).toBe(1)
    expect(nextBadgeNumber([badge])).toBe(2)
    expect(nextBadgeNumber([badge, { ...badge, id: 'b2', number: 2 }])).toBe(3)
    expect(nextBadgeNumber([badge, { ...badge, id: 'b5', number: 5 }])).toBe(6)
    expect(nextBadgeNumber([{ ...badge, id: 'b99', number: 99 }])).toBe(99)
  })

  it('주석 이동, 복제 오프셋, 그리기 순서 정렬을 수행한다', () => {
    expect(moveAnnotation(arrow, 10, -5)).toMatchObject({ x1: 110, y1: 145, x2: 310, y2: 245 })
    expect(moveAnnotation(callout, -10, 20)).toMatchObject({ x: 390, y: 320 })
    expect(moveAnnotation(badge, 1, 10)).toMatchObject({ x: 201, y: 130 })
    expect(moveAnnotation(loupe, 15, -10)).toMatchObject({ sourceX: 195, sourceY: 210, x: 435, y: 210 })

    expect(offsetAnnotation(arrow, 'a2')).toMatchObject({ id: 'a2', x1: 120, y1: 170, x2: 320, y2: 270 })
    expect(offsetAnnotation(loupe, 'l2', 30, 10)).toMatchObject({ id: 'l2', sourceX: 210, sourceY: 230, x: 450, y: 230 })

    const mixed: AnnotationItem[] = [badge, arrow, callout, loupe, { ...arrow, id: 'a2' }]
    expect(sortedAnnotations(mixed).map(item => item.id)).toEqual(['l1', 'c1', 'a1', 'a2', 'b1'])
  })
})

describe('주석 90° 회전 좌표 변환', () => {
  const frame = { width: 1200, height: 800 }

  it('4종 주석을 시계·반시계 90° 회전하면 사진 좌표와 함께 정확히 돈다', () => {
    const cwArrow = turnAnnotation(arrow, frame, true) as ArrowAnnotation
    expect(cwArrow).toMatchObject({ x1: 650, y1: 100, x2: 550, y2: 300 })

    const cwCallout = turnAnnotation(callout, frame, true) as CalloutAnnotation
    expect(cwCallout).toMatchObject({ x: 500, y: 400, rotation: 105 })

    const cwBadge = turnAnnotation(badge, frame, true) as BadgeAnnotation
    expect(cwBadge).toMatchObject({ x: 680, y: 200, number: 1 })

    const cwLoupe = turnAnnotation(loupe, frame, true) as LoupeAnnotation
    expect(cwLoupe).toMatchObject({ sourceX: 580, sourceY: 180, x: 580, y: 420, zoom: 2.5 })

    // 시계 후 반시계 회전하면 원래 좌표로 복귀
    const turnedFrame = turnedSize(frame, 1)
    for (const item of [arrow, callout, badge, loupe]) {
      const roundTrip = turnAnnotation(turnAnnotation(item, frame, true), turnedFrame, false)
      expect(roundTrip).toEqual(item)
    }

    // 4번 시계 회전하면 원래 좌표로 복귀
    for (const item of [arrow, callout, badge, loupe]) {
      let current: AnnotationItem = item
      let size = frame
      for (let i = 0; i < 4; i++) {
        current = turnAnnotation(current, size, true)
        size = turnedSize(size, 1)
      }
      expect(current).toEqual(item)
    }
  })

  it('turnScene이 annotations를 함께 회전시키고 미정의 시 하위 호환을 유지한다', () => {
    let scene = emptyHistory().present
    scene = addAnnotation(scene, arrow)
    scene = addAnnotation(scene, loupe)
    const turned = turnScene(scene, frame, true)
    expect(turned.annotations).toHaveLength(2)
    expect(turned.annotations![0]).toMatchObject({ x1: 650, y1: 100, x2: 550, y2: 300 })
    expect(turned.annotations![1]).toMatchObject({ sourceX: 580, sourceY: 180, x: 580, y: 420 })

    // annotations 필드가 없는 구 Scene도 그대로 동작
    const legacy: Scene = { stickers: [], regions: [], shapes: [], texts: [], adjust: { ...NEUTRAL_ADJUSTMENTS }, selectedId: null }
    const turnedLegacy = turnScene(legacy, frame, true)
    expect(turnedLegacy.annotations).toBeUndefined()
  })
})

describe('Scene 주석 추가·수정·복제·삭제·undo/redo', () => {
  it('추가·수정·강조 변환·복제·삭제·모두 지우기와 undo/redo를 처리한다', () => {
    let history = emptyHistory()
    history = commitScene(history, addAnnotation(history.present, { ...arrow, color: '#EF4444' }))
    expect(history.present.annotations).toHaveLength(1)
    expect(history.present.annotations![0].color).toBe('#ef4444')
    expect(history.present.selectedId).toBe('a1')

    history = commitScene(history, addAnnotation(history.present, callout))
    history = commitScene(history, updateSelected(history.present, { x: 450, y: 310, width: 200, height: 120, rotation: 30 }))
    expect(history.present.annotations![1]).toMatchObject({ id: 'c1', x: 450, y: 310, width: 200, height: 120, rotation: 30 })

    history = commitScene(history, updateAnnotation(history.present, { ...callout, color: '#22C55E', strokeWidth: 10 }))
    expect(history.present.annotations![1]).toMatchObject({ color: '#22c55e', strokeWidth: 10 })

    history = commitScene(history, duplicateSelected(history.present, 'c2'))
    expect(history.present.annotations).toHaveLength(3)
    expect(history.present.annotations![2]).toMatchObject({ id: 'c2', x: 420, y: 320 })
    expect(history.present.selectedId).toBe('c2')

    history = commitScene(history, removeSelected(history.present))
    expect(history.present.annotations!.map(item => item.id)).toEqual(['a1', 'c1'])
    expect(history.present.selectedId).toBe('c1')

    history = undoScene(history)
    expect(history.present.annotations!.map(item => item.id)).toEqual(['a1', 'c1', 'c2'])
    history = redoScene(history)
    expect(history.present.annotations!.map(item => item.id)).toEqual(['a1', 'c1'])

    history = commitScene(history, clearAnnotations(history.present))
    expect(history.present.annotations).toEqual([])
    expect(history.present.selectedId).toBeNull()
    history = undoScene(history)
    expect(history.present.annotations).toHaveLength(2)
  })

  it('다른 레이어와의 ID 중복 및 최대 50개 상한을 거부한다', () => {
    let scene = addInstance(emptyHistory().present, { id: 'dup', assetId: 's', x: 50, y: 50, width: 40, height: 40, rotation: 0, zOrder: 0 })
    expect(() => addAnnotation(scene, { ...badge, id: 'dup' })).toThrow()

    scene = emptyHistory().present
    for (let i = 0; i < MAX_ANNOTATIONS; i++) {
      scene = addAnnotation(scene, { ...badge, id: `b-${i}`, number: (i % 99) + 1 })
    }
    expect(scene.annotations).toHaveLength(MAX_ANNOTATIONS)
    expect(() => addAnnotation(scene, { ...badge, id: 'overflow' })).toThrow()
    expect(() => updateAnnotation(scene, { ...badge, id: 'b-0', number: 0 })).toThrow()
  })
})
