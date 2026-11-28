import { describe, it, expect } from 'vitest'
import { DEFAULT_OUTPUT } from '../src/shared/output'
import { trustedSender, validCopyImageRequest, validSaveRequest } from '../src/main/security'
import { inspectImage, MAX_OUTPUT_BYTES } from '../src/main/images'

describe('IPC 권한 경계', () => {
  it('현재 창의 정확한 main frame URL만 허용한다', () => {
    const url = 'app://bundle/index.html'
    expect(trustedSender(1, 1, true, url, url)).toBe(true)
    expect(trustedSender(2, 1, true, url, url)).toBe(false)
    expect(trustedSender(1, 1, false, url, url)).toBe(false)
    for (const other of ['https://example.com', 'app://bundle/other.html', url + '#x', 'file:///index.html']) {
      expect(trustedSender(1, 1, true, other, url)).toBe(false)
    }
  })
  it('경로·추가 필드·임의 객체·잘못된 타입을 거부한다', () => {
    const good = { photoId: '00000000-0000-0000-0000-000000000000', png: new Uint8Array([1]), output: DEFAULT_OUTPUT }
    expect(validSaveRequest(good)).toBe(true)
    for (const bad of [null, undefined, [], {}, { ...good, path: '/tmp/file' }, { ...good, photoId: '../photo' }, { ...good, png: [1] }, { ...good, png: 'image' }, { ...good, output: { ...DEFAULT_OUTPUT, landscapeSize: 0 } }, { ...good, output: null }]) {
      expect(validSaveRequest(bad)).toBe(false)
    }
  })
  it('클립보드 복사 요청은 비어 있지 않고 한도 이내인 Uint8Array PNG만 허용한다', () => {
    expect(validCopyImageRequest(new Uint8Array([137, 80, 78, 71]))).toBe(true)
    for (const bad of [null, undefined, '', 'png', 123, {}, [], [137, 80, 78, 71], new Uint8Array(0), new Uint8Array(MAX_OUTPUT_BYTES + 1)]) {
      expect(validCopyImageRequest(bad)).toBe(false)
    }
    expect(() => inspectImage(new TextEncoder().encode('<svg/>'), 'photo', true)).toThrow()
    expect(() => inspectImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'photo', true)).toThrow()
    expect(() => inspectImage(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]), 'photo', true)).toThrow()
  })
})
