import { it, expect } from 'vitest'
import { createPhotoSession, editPhotoSession, savePhotoSession, discardPhotoSession, isPhotoSaved, reorderPhotos, sortPhotos } from '../src/shared/photo-session'
import { addInstance, commitScene } from '../src/shared/scene'
import type { PhotoInfo } from '../src/shared/model'

const photo = (id: string, name: string, takenAt?: number): PhotoInfo => ({
  id, name, width: 100, height: 80, mime: 'image/jpeg', thumbnail: 'data:image/png;base64,',
  ...(takenAt !== undefined ? { exif: { takenAt } } : {})
})

it('사진별 이력과 저장 기준을 분리하고 버리기는 마지막 저장 상태를 복원한다', () => {
  const first = createPhotoSession(), other = createPhotoSession()
  const history = commitScene(first.history, addInstance(first.history.present, { id: 'a', assetId: 's', x: 10, y: 20, width: 40, height: 20, rotation: 0, zOrder: 0 }))
  const edited = editPhotoSession(first, history)
  expect(edited.dirty).toBe(true)
  expect(other.history.present.stickers).toEqual([])
  expect(discardPhotoSession(edited).history.present.stickers).toEqual([])
  const saved = savePhotoSession(edited, 'png:orig', '/out')
  expect(saved.dirty).toBe(false)
  expect(saved.saved).toBe(true)
  expect(isPhotoSaved(saved, 'png:orig', '/out')).toBe(true)
  expect(isPhotoSaved(saved, 'jpg:orig', '/out')).toBe(false)
  expect(isPhotoSaved(saved, 'png:orig', '/other')).toBe(false)
  expect(isPhotoSaved(saved, 'png:orig', null)).toBe(false)
  const changed = editPhotoSession(saved, other.history)
  expect(changed.dirty).toBe(true)
  expect(isPhotoSaved(changed, 'png:orig', '/out')).toBe(false)
  expect(discardPhotoSession(changed).history.present.stickers).toHaveLength(1)
  expect(discardPhotoSession(changed).history.past).toEqual([])
})

it('reorderPhotos가 사진 순서를 불변으로 바꾸고 잘못된 ID는 그대로 유지한다', () => {
  const items = [photo('a', '1.jpg'), photo('b', '2.jpg'), photo('c', '3.jpg')]
  expect(reorderPhotos(items, 'a', 'c').map(item => item.id)).toEqual(['b', 'c', 'a'])
  expect(reorderPhotos(items, 'c', 'a').map(item => item.id)).toEqual(['c', 'a', 'b'])
  expect(reorderPhotos(items, 'b', 'b')).toBe(items)
  expect(reorderPhotos(items, 'missing', 'a')).toBe(items)
  expect(items.map(item => item.id)).toEqual(['a', 'b', 'c'])
})

it('sortPhotos가 이름순(숫자 자연 정렬)과 EXIF 촬영 시각순(미보유 항목 후순위)으로 정렬한다', () => {
  const items = [
    photo('p10', '사진10.jpg', 3000),
    photo('no2', '나.png'),
    photo('p2', '사진2.jpg', 1000),
    photo('no1', '가.png'),
    photo('p1', '사진1.jpg', 1000)
  ]
  expect(sortPhotos(items, 'name').map(item => item.id)).toEqual(['no1', 'no2', 'p1', 'p2', 'p10'])
  expect(sortPhotos(items, 'takenAt').map(item => item.id)).toEqual(['p1', 'p2', 'p10', 'no1', 'no2'])
  // 원본 배열 불변 확인
  expect(items.map(item => item.id)).toEqual(['p10', 'no2', 'p2', 'no1', 'p1'])
})
