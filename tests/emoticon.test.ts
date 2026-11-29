import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it } from 'vitest'
import { UserEmoticonStore } from '../src/main/emoticons'
import {
  DEFAULT_EMOTICON, emoticonName, migrateEmoticonSpec, migrateLegacyMakerCaption, parseEmoticonManifest, parseMyEmoticons,
  parseUserEmoticonManifest, presetAsset, userAsset, validEmoticonSpec, validUserEmoticonAddRequest
} from '../src/shared/emoticon'
import { DEFAULT_CAPTION, DEFAULT_DIVIDER, parseExtraState, validMyExtra } from '../src/shared/maker-extra'

const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e'

function makePng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const png = new PNG({ width, height })
  for (let i = 0; i < width * height; i++) {
    png.data[i * 4] = rgb[0]
    png.data[i * 4 + 1] = rgb[1]
    png.data[i * 4 + 2] = rgb[2]
    png.data[i * 4 + 3] = 255
  }
  return PNG.sync.write(png)
}

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('이모티콘 프리셋 manifest 검증', () => {
  it('번들된 manifest.json과 모든 PNG 파일이 스키마와 크기 제한을 만족한다', async () => {
    const dir = resolve(process.cwd(), 'src/renderer/public/emoticons')
    const raw = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
    const manifest = parseEmoticonManifest(raw)
    expect(manifest.schemaVersion).toBe(1)
    expect(manifest.items.length).toBeGreaterThanOrEqual(70)
    expect(manifest.items.some(item => item.sourceFile.includes('sample_emoticon'))).toBe(false)
    for (const item of manifest.items) {
      const bytes = await readFile(join(dir, item.file))
      const decoded = PNG.sync.read(bytes)
      expect(Math.max(decoded.width, decoded.height), item.file).toBeLessThanOrEqual(512)
      const alphaAt = (x: number, y: number) => decoded.data[(y * decoded.width + x) * 4 + 3]
      for (const [x, y] of [[0, 0], [decoded.width - 1, 0], [0, decoded.height - 1], [decoded.width - 1, decoded.height - 1]]) {
        expect(alphaAt(x, y), `${item.file} corner (${x},${y})`).toBe(0)
      }
      let transparent = 0
      const total = decoded.width * decoded.height
      for (let i = 3; i < decoded.data.length; i += 4) if (decoded.data[i] === 0) transparent++
      expect(transparent / total, `${item.file} transparent ratio`).toBeGreaterThan(0.08)
    }
  })

  it('잘못된 schemaVersion·경로 탐색·중복 ID·모르는 캐릭터를 거부한다', () => {
    const valid = {
      schemaVersion: 1,
      items: [{ id: 'cat-hi', character: 'cat', theme: '범용', name: '고양이 인사', file: 'cat-hi.png', sourceFile: 'cat-hi.png' }]
    }
    expect(parseEmoticonManifest(valid).items).toHaveLength(1)
    expect(() => parseEmoticonManifest({ ...valid, schemaVersion: 2 })).toThrow()
    expect(() => parseEmoticonManifest({ schemaVersion: 1, items: [{ ...valid.items[0], file: '../evil.png' }] })).toThrow()
    expect(() => parseEmoticonManifest({ schemaVersion: 1, items: [{ ...valid.items[0], sourceFile: '../evil.png' }] })).toThrow()
    expect(() => parseEmoticonManifest({ schemaVersion: 1, items: [{ ...valid.items[0], character: 'dog' }] })).toThrow()
    expect(() => parseEmoticonManifest({ schemaVersion: 1, items: [valid.items[0], valid.items[0]] })).toThrow()
  })
})

describe('내 캐릭터 저장소 (UserEmoticonStore)', () => {
  it('추가·재시작 유지·해시 중복 제거·읽기·삭제를 수행하고 손상된 manifest는 기존 파일을 보존한다', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pk-emoticon-'))
    dirs.push(root)
    const identity = (bytes: Uint8Array) => Buffer.from(bytes)
    const store = new UserEmoticonStore(root, identity)
    await store.load()
    expect(store.list()).toEqual([])

    const red = makePng(64, 64, [220, 40, 40])
    const blue = makePng(64, 64, [40, 80, 220])
    const first = await store.importImages([{ name: '빨강', bytes: red }, { name: '빨강 중복', bytes: red }, { name: '파랑', bytes: blue }])
    expect(first.emoticons).toHaveLength(2)
    expect(first.importedIds[0]).toBe(first.importedIds[1])
    expect(first.emoticons.map(item => item.name)).toEqual(['빨강', '파랑'])

    // Manifest on disk has schemaVersion 1 and parses strictly.
    const rawManifest = JSON.parse(await readFile(join(root, 'emoticons.json'), 'utf8'))
    expect(parseUserEmoticonManifest(rawManifest).emoticons).toHaveLength(2)

    // Reload in a fresh store instance.
    const reloaded = new UserEmoticonStore(root, identity)
    await reloaded.load()
    expect(reloaded.list()).toEqual(first.emoticons)
    expect(Buffer.compare(await reloaded.read(first.importedIds[0]), red)).toBe(0)
    await expect(reloaded.read(UUID)).rejects.toThrow()
    await expect(reloaded.read('../../etc/passwd')).rejects.toThrow()

    // Delete one item and verify reload.
    const afterDelete = await reloaded.remove(first.importedIds[0])
    expect(afterDelete).toHaveLength(1)
    expect(afterDelete[0].name).toBe('파랑')

    // Corrupt manifest must fail load, keep the corrupt file untouched, and refuse writes.
    const corruptContent = '{"schemaVersion": 999, "broken": true}'
    await writeFile(join(root, 'emoticons.json'), corruptContent, 'utf8')
    const broken = new UserEmoticonStore(root, identity)
    await expect(broken.load()).rejects.toThrow()
    expect(() => broken.list()).toThrow()
    await expect(broken.importImages([{ name: '새거', bytes: red }])).rejects.toThrow()
    expect(await readFile(join(root, 'emoticons.json'), 'utf8')).toBe(corruptContent)
  })

  it('IPC 추가 요청 검증은 유효한 PNG 배열만 허용한다', () => {
    const png = new Uint8Array([137, 80, 78, 71])
    expect(validUserEmoticonAddRequest({ items: [{ name: '캐릭터', png }] })).toBe(true)
    expect(validUserEmoticonAddRequest({ items: [] })).toBe(false)
    expect(validUserEmoticonAddRequest({ items: [{ name: '   ', png }] })).toBe(false)
    expect(validUserEmoticonAddRequest({ items: [{ name: 'a', png: [1, 2] }] })).toBe(false)
    expect(validUserEmoticonAddRequest({ items: [{ name: 'a', png }], extra: true })).toBe(false)
  })
})

describe('상태 이관 (스티커 만들기 → 이모티콘 만들기)', () => {
  it('예전 pk.makerExtra의 caption 설정을 이모티콘 모드로 안전하게 이관하고 사진 라이브러리 UUID는 비운다', () => {
    const legacyExtra = {
      mode: 'caption',
      divider: { ...DEFAULT_DIVIDER, icon: 'star', text: '꿀팁' },
      caption: { ...DEFAULT_CAPTION, asset: UUID, text: '고마워요', bubble: 'pill', border: 12, rotation: -5 }
    }
    // StickerMaker safely drops mode='caption' back to 'sticker' and keeps divider.
    const parsedExtra = parseExtraState(legacyExtra)
    expect(parsedExtra.mode).toBe('sticker')
    expect(parsedExtra.divider.icon).toBe('star')
    expect(parsedExtra.divider.text).toBe('꿀팁')
    // Legacy caption entries in pk.makerMine are ignored without throwing.
    expect(validMyExtra({ id: 'old-cap', caption: DEFAULT_CAPTION })).toBe(false)
    expect(validMyExtra({ id: 'div-1', divider: DEFAULT_DIVIDER })).toBe(true)

    // EmoticonMaker migrates caption styling/text while resetting photo-library UUID asset to ''.
    const migrated = migrateLegacyMakerCaption(legacyExtra)
    expect(migrated).not.toBeNull()
    expect(migrated!.asset).toBe('')
    expect(migrated!.text).toBe('고마워요')
    expect(migrated!.bubble).toBe('pill')
    expect(migrated!.border).toBe(12)
    expect(migrated!.rotation).toBe(-5)
    expect(validEmoticonSpec(migrated)).toBe(true)

    // Valid preset/user asset identifiers are preserved; path traversal is reset.
    expect(migrateEmoticonSpec({ ...DEFAULT_EMOTICON, asset: presetAsset('cat-gen-heart') }).asset).toBe('preset:cat-gen-heart')
    expect(migrateEmoticonSpec({ ...DEFAULT_EMOTICON, asset: userAsset(UUID) }).asset).toBe(`user:${UUID}`)
    expect(migrateEmoticonSpec({ ...DEFAULT_EMOTICON, asset: 'preset:../evil' }).asset).toBe('')
    expect(emoticonName({ ...DEFAULT_EMOTICON, text: '' }, '엄마 하트')).toBe('엄마 하트')
    expect(emoticonName({ ...DEFAULT_EMOTICON, text: ' ' })).toBe('이모티콘')

    const mine = parseMyEmoticons([
      { id: 'ok', spec: { ...DEFAULT_EMOTICON, asset: presetAsset('cat-gen-heart'), text: '최고!' } },
      { id: 'bad', spec: { canvas: 999 } }
    ])
    expect(mine).toHaveLength(1)
    expect(mine[0].id).toBe('ok')
  })
})
