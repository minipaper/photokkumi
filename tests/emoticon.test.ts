import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it } from 'vitest'
import { UserEmoticonStore } from '../src/main/emoticons'
import {
  DEFAULT_EMOTICON, DEFAULT_EMOTICON_OUTPUT_SIZE, EMOTICON_CHARACTERS, EMOTICON_OUTPUT_MAX, EMOTICON_OUTPUT_MIN,
  EMOTICON_OUTPUT_PRESETS, EMOTICON_THEMES, clampEmoticonOutputSize, emoticonName, migrateEmoticonSpec,
  migrateLegacyMakerCaption, parseEmoticonManifest, parseMyEmoticons, parseUserEmoticonManifest, presetAsset,
  resampleRgbaPremul, userAsset, validEmoticonOutputSize, validEmoticonSpec, validUserEmoticonAddRequest,
  validUserEmoticonMetadata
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
    const pngs = (await readdir(dir)).filter(name => name.endsWith('.png'))
    expect(manifest.items.length).toBe(pngs.length)
    expect(manifest.items.length).toBeGreaterThanOrEqual(100)
    const chars = new Set(manifest.items.map(item => item.character))
    for (const c of EMOTICON_CHARACTERS) expect(chars.has(c.id), c.id).toBe(true)
    const themes = new Set(manifest.items.map(item => item.theme))
    for (const t of EMOTICON_THEMES) expect(themes.has(t), t).toBe(true)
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

  it('새 캐릭터 ID(cat-lamb, cat-raccoon)를 허용하고 잘못된 schemaVersion·경로 탐색·중복 ID·모르는 캐릭터·주제를 거부한다', () => {
    const valid = {
      schemaVersion: 1,
      items: [
        { id: 'cat-hi', character: 'cat', theme: '범용', name: '고양이 인사', file: 'cat-hi.png', sourceFile: 'cat-hi.png' },
        { id: 'cat-lamb-hi', character: 'cat-lamb', theme: '육아', name: '엄마와 아들', file: 'cat-lamb-hi.png', sourceFile: 'cat-lamb-hi.png' },
        { id: 'cat-raccoon-hi', character: 'cat-raccoon', theme: '먹방', name: '엄마와 아빠', file: 'cat-raccoon-hi.png', sourceFile: 'cat-raccoon-hi.png' }
      ]
    }
    expect(parseEmoticonManifest(valid).items).toHaveLength(3)
    expect(() => parseEmoticonManifest({ ...valid, schemaVersion: 2 })).toThrow()
    expect(() => parseEmoticonManifest({ schemaVersion: 1, items: [{ ...valid.items[0], file: '../evil.png' }] })).toThrow()
    expect(() => parseEmoticonManifest({ schemaVersion: 1, items: [{ ...valid.items[0], sourceFile: '../evil.png' }] })).toThrow()
    expect(() => parseEmoticonManifest({ schemaVersion: 1, items: [{ ...valid.items[0], character: 'dog' }] })).toThrow()
    expect(() => parseEmoticonManifest({ schemaVersion: 1, items: [{ ...valid.items[0], theme: '없는주제' }] })).toThrow()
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
    const first = await store.importImages(
      [{ name: '빨강', bytes: red }, { name: '빨강 중복', bytes: red }, { name: '파랑', bytes: blue }],
      { character: 'cat-raccoon', theme: '먹방' }
    )
    expect(first.emoticons).toHaveLength(2)
    expect(first.importedIds[0]).toBe(first.importedIds[1])
    expect(first.emoticons.map(item => item.name)).toEqual(['빨강', '파랑'])
    expect(first.emoticons[0]).toMatchObject({ character: 'cat-raccoon', theme: '먹방' })

    // Manifest on disk has schemaVersion 2 and parses strictly.
    const rawManifest = JSON.parse(await readFile(join(root, 'emoticons.json'), 'utf8'))
    expect(rawManifest.schemaVersion).toBe(2)
    expect(parseUserEmoticonManifest(rawManifest).emoticons).toHaveLength(2)

    // Update name, character, theme and verify reload.
    const updated = await store.update(first.importedIds[0], { name: '빨강 수정', character: 'cat-lamb', theme: '공부' })
    expect(updated[0]).toMatchObject({ name: '빨강 수정', character: 'cat-lamb', theme: '공부' })
    await expect(store.update(UUID, { name: '없음', character: 'other', theme: '범용' })).rejects.toThrow()

    // Reload in a fresh store instance.
    const reloaded = new UserEmoticonStore(root, identity)
    await reloaded.load()
    expect(reloaded.list()).toEqual(updated)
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

  it('schemaVersion 1 manifest를 기타/범용 기본값으로 이관하고 손상된 v2 분류는 거부한다', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pk-emoticon-v1-'))
    dirs.push(root)
    const identity = (bytes: Uint8Array) => Buffer.from(bytes)
    const store = new UserEmoticonStore(root, identity)
    await store.load()
    const green = makePng(32, 32, [30, 180, 90])
    const added = await store.importImages([{ name: '예전캐릭터', bytes: green }])
    const item = added.emoticons[0]
    // Rewrite manifest on disk in v1 shape (without character/theme).
    const v1 = {
      schemaVersion: 1,
      emoticons: [{ id: item.id, name: item.name, hash: item.hash, width: item.width, height: item.height }]
    }
    await writeFile(join(root, 'emoticons.json'), JSON.stringify(v1), 'utf8')

    const migrated = new UserEmoticonStore(root, identity)
    await migrated.load()
    expect(migrated.list()).toEqual([{ ...item, character: 'other', theme: '범용' }])

    // Updating writes schemaVersion 2.
    await migrated.update(item.id, { name: '분류지정', character: 'cat', theme: '리뷰' })
    const onDisk = JSON.parse(await readFile(join(root, 'emoticons.json'), 'utf8'))
    expect(onDisk.schemaVersion).toBe(2)
    expect(onDisk.emoticons[0]).toMatchObject({ name: '분류지정', character: 'cat', theme: '리뷰' })

    // Corrupt v2 enum values must throw without touching existing file.
    const badV2 = JSON.stringify({ schemaVersion: 2, emoticons: [{ ...item, character: 'dog', theme: '범용' }] })
    await writeFile(join(root, 'emoticons.json'), badV2, 'utf8')
    const badStore = new UserEmoticonStore(root, identity)
    await expect(badStore.load()).rejects.toThrow()
    expect(await readFile(join(root, 'emoticons.json'), 'utf8')).toBe(badV2)
  })

  it('IPC 추가·편집 요청 검증은 유효한 PNG 배열과 허용된 캐릭터·주제 enum만 허용한다', () => {
    const png = new Uint8Array([137, 80, 78, 71])
    expect(validUserEmoticonAddRequest({ items: [{ name: '캐릭터', png }] })).toBe(true)
    expect(validUserEmoticonAddRequest({ items: [{ name: '캐릭터', png }], character: 'cat-raccoon', theme: '먹방' })).toBe(true)
    expect(validUserEmoticonAddRequest({ items: [{ name: '캐릭터', png }], character: 'other', theme: '범용' })).toBe(true)
    expect(validUserEmoticonAddRequest({ items: [{ name: '캐릭터', png }], character: 'dog' })).toBe(false)
    expect(validUserEmoticonAddRequest({ items: [{ name: '캐릭터', png }], theme: '임의주제' })).toBe(false)
    expect(validUserEmoticonAddRequest({ items: [] })).toBe(false)
    expect(validUserEmoticonAddRequest({ items: [{ name: '   ', png }] })).toBe(false)
    expect(validUserEmoticonAddRequest({ items: [{ name: 'a', png: [1, 2] }] })).toBe(false)
    expect(validUserEmoticonAddRequest({ items: [{ name: 'a', png }], extra: true })).toBe(false)

    expect(validUserEmoticonMetadata({ name: '내 캐릭터', character: 'cat-lamb', theme: '육아' })).toBe(true)
    expect(validUserEmoticonMetadata({ name: '기타 캐릭터', character: 'other', theme: '범용' })).toBe(true)
    expect(validUserEmoticonMetadata({ name: '   ', character: 'other', theme: '범용' })).toBe(false)
    expect(validUserEmoticonMetadata({ name: '이름', character: 'invalid', theme: '범용' })).toBe(false)
    expect(validUserEmoticonMetadata({ name: '이름', character: 'cat', theme: 'invalid' })).toBe(false)
    expect(validUserEmoticonMetadata({ name: '이름', character: 'cat', theme: '먹방', extra: 1 })).toBe(false)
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

describe('이모티콘 출력 크기 검증·클램핑 및 프리멀티플라이 알파 축소', () => {
  it('유효한 정수 범위(40~800)만 통과하고, 범위 밖·소수·비유한 값은 안전하게 클램핑한다', () => {
    expect(DEFAULT_EMOTICON_OUTPUT_SIZE).toBe(120)
    expect(EMOTICON_OUTPUT_PRESETS).toEqual([100, 120, 160, 240, 400, 600])
    expect(validEmoticonOutputSize(EMOTICON_OUTPUT_MIN)).toBe(true)
    expect(validEmoticonOutputSize(EMOTICON_OUTPUT_MAX)).toBe(true)
    expect(validEmoticonOutputSize(120)).toBe(true)
    expect(validEmoticonOutputSize(39)).toBe(false)
    expect(validEmoticonOutputSize(801)).toBe(false)
    expect(validEmoticonOutputSize(120.5)).toBe(false)
    expect(validEmoticonOutputSize(Number.NaN)).toBe(false)
    expect(validEmoticonOutputSize(Number.POSITIVE_INFINITY)).toBe(false)
    expect(validEmoticonOutputSize('120')).toBe(false)
    expect(validEmoticonOutputSize(null)).toBe(false)

    expect(clampEmoticonOutputSize(10)).toBe(40)
    expect(clampEmoticonOutputSize(0)).toBe(40)
    expect(clampEmoticonOutputSize(-100)).toBe(40)
    expect(clampEmoticonOutputSize(1200)).toBe(800)
    expect(clampEmoticonOutputSize(90.4)).toBe(90)
    expect(clampEmoticonOutputSize(90.6)).toBe(91)
    expect(clampEmoticonOutputSize(Number.NaN)).toBe(120)
    expect(clampEmoticonOutputSize(Number.POSITIVE_INFINITY, 240)).toBe(240)
  })

  it('600×600 투명 배경 + 흰 원판을 100×100으로 축소할 때 모서리 알파 0을 유지하고 반투명 경계에 어두운 테두리가 생기지 않는다', () => {
    const srcSize = 600
    const data = new Uint8ClampedArray(srcSize * srcSize * 4)
    const cx = srcSize / 2
    const cy = srcSize / 2
    const radius = 210
    for (let y = 0; y < srcSize; y++) {
      for (let x = 0; x < srcSize; x++) {
        const dx = x + 0.5 - cx
        const dy = y + 0.5 - cy
        if (dx * dx + dy * dy <= radius * radius) {
          const p = (y * srcSize + x) * 4
          data[p] = 255
          data[p + 1] = 255
          data[p + 2] = 255
          data[p + 3] = 255
        }
      }
    }

    const down = resampleRgbaPremul({ data, width: srcSize, height: srcSize }, 100, 100)
    expect(down.width).toBe(100)
    expect(down.height).toBe(100)

    const pixelAt = (x: number, y: number) => {
      const p = (y * down.width + x) * 4
      return [down.data[p], down.data[p + 1], down.data[p + 2], down.data[p + 3]]
    }
    // Transparent corners remain fully transparent.
    for (const [x, y] of [[0, 0], [99, 0], [0, 99], [99, 99]]) {
      expect(pixelAt(x, y)).toEqual([0, 0, 0, 0])
    }
    // Center stays solid white.
    expect(pixelAt(50, 50)).toEqual([255, 255, 255, 255])

    // Every semi-transparent edge pixel (0 < alpha < 255) must stay bright white (no dark premultiplied halo).
    let edgePixels = 0
    for (let i = 0; i < down.data.length; i += 4) {
      const a = down.data[i + 3]
      if (a > 0 && a < 255) {
        edgePixels++
        expect(down.data[i]).toBeGreaterThanOrEqual(250)
        expect(down.data[i + 1]).toBeGreaterThanOrEqual(250)
        expect(down.data[i + 2]).toBeGreaterThanOrEqual(250)
      }
    }
    expect(edgePixels).toBeGreaterThan(20)
  })
})
