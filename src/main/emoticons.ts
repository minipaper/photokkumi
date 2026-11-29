import fs from 'node:fs/promises'
import { constants } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  DEFAULT_USER_CHARACTER, DEFAULT_USER_THEME, MAX_USER_EMOTICONS, MAX_USER_EMOTICON_BYTES, MAX_USER_EMOTICON_MANIFEST_BYTES,
  parseUserEmoticonManifest, type EmoticonTheme, type UserEmoticon, type UserEmoticonCharacter, type UserEmoticonManifest,
  type UserEmoticonMetadata
} from '../shared/emoticon'
import { validAssetId } from '../shared/library'
import { inspectImage, MAX_FILE_BYTES } from './images'
import { readBounded } from './library'

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/**
 * Persistent store for the user's own emoticon characters ("내 캐릭터"),
 * kept under `userData/emoticons/<uuid>.png` + `userData/emoticons.json`.
 * Completely separate from `StickerLibrary` (`stickers/` + `library.json`).
 */
export class UserEmoticonStore {
  private manifest: UserEmoticonManifest = { schemaVersion: 2, emoticons: [] }
  private loaded = false

  constructor(private root: string, private normalize: (bytes: Uint8Array) => Uint8Array) {}

  private dir() {
    return join(this.root, 'emoticons')
  }

  private manifestPath() {
    return join(this.root, 'emoticons.json')
  }

  private file(id: string) {
    if (!validAssetId(id)) throw new Error('잘못된 캐릭터 ID입니다.')
    return join(this.dir(), `${id}.png`)
  }

  list(): UserEmoticon[] {
    if (!this.loaded) throw new Error('내 캐릭터 목록을 불러오지 못했습니다. 기존 데이터를 확인하세요.')
    return structuredClone(this.manifest.emoticons)
  }

  async load() {
    await fs.mkdir(this.dir(), { recursive: true })
    if ((await fs.lstat(this.dir())).isSymbolicLink()) throw new Error('내 캐릭터 폴더가 링크입니다.')
    let bytes: Buffer
    try {
      bytes = await readBounded(this.manifestPath(), MAX_USER_EMOTICON_MANIFEST_BYTES)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.loaded = true
      return
    }
    const manifest = parseUserEmoticonManifest(JSON.parse(bytes.toString('utf8')))
    let total = 0
    for (const item of manifest.emoticons) {
      const data = await readBounded(this.file(item.id), MAX_FILE_BYTES)
      const info = inspectImage(data, 'sticker')
      total += data.length
      if (hash(data) !== item.hash || info.width !== item.width || info.height !== item.height || total > MAX_USER_EMOTICON_BYTES) {
        throw new Error('내 캐릭터 파일이 손상되었습니다.')
      }
    }
    this.manifest = manifest
    this.loaded = true
  }

  async read(id: string): Promise<Buffer> {
    const item = this.list().find(entry => entry.id === id)
    if (!item) throw new Error('내 캐릭터를 찾을 수 없습니다.')
    const data = await readBounded(this.file(id), MAX_FILE_BYTES)
    if (hash(data) !== item.hash) throw new Error('내 캐릭터 파일이 변경되었습니다.')
    return data
  }

  private async commit(emoticons: UserEmoticon[]) {
    const manifest = parseUserEmoticonManifest({ schemaVersion: 2, emoticons })
    const bytes = JSON.stringify(manifest, null, 2)
    if (Buffer.byteLength(bytes) > MAX_USER_EMOTICON_MANIFEST_BYTES) throw new Error('내 캐릭터 메타데이터 크기 제한을 초과했습니다.')
    const temporary = join(this.root, `.emoticons-${randomUUID()}.tmp`)
    const handle = await fs.open(temporary, 'wx', 0o600)
    try {
      try {
        await handle.writeFile(bytes)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await fs.rename(temporary, this.manifestPath())
      this.manifest = manifest
    } finally {
      await fs.unlink(temporary).catch(() => undefined)
    }
  }

  private prepare(bytes: Uint8Array, name: string, character: UserEmoticonCharacter, theme: EmoticonTheme) {
    inspectImage(bytes, 'sticker')
    const normalized = Buffer.from(this.normalize(bytes))
    const info = inspectImage(normalized, 'sticker')
    return {
      bytes: normalized,
      asset: {
        id: randomUUID(),
        name: name.trim().slice(0, 80) || '캐릭터',
        hash: hash(normalized),
        width: info.width,
        height: info.height,
        character,
        theme
      }
    }
  }

  async importImages(
    items: { name: string; bytes: Uint8Array }[],
    meta?: { character?: UserEmoticonCharacter; theme?: EmoticonTheme }
  ) {
    const current = this.list()
    if (!items.length || items.length > MAX_USER_EMOTICONS) throw new Error('한 번에 1~100개까지 추가할 수 있습니다.')
    const character = meta?.character ?? DEFAULT_USER_CHARACTER
    const theme = meta?.theme ?? DEFAULT_USER_THEME
    const candidates = items.map(item => this.prepare(item.bytes, item.name, character, theme))
    const known = new Set(current.map(item => item.hash))
    const added = candidates.filter(item => {
      if (known.has(item.asset.hash)) return false
      known.add(item.asset.hash)
      return true
    })
    if (current.length + added.length > MAX_USER_EMOTICONS) throw new Error(`내 캐릭터는 최대 ${MAX_USER_EMOTICONS}개입니다.`)
    let total = added.reduce((sum, item) => sum + item.bytes.length, 0)
    for (const item of current) total += (await fs.stat(this.file(item.id))).size
    if (total > MAX_USER_EMOTICON_BYTES) throw new Error('내 캐릭터 저장 용량 제한(256 MiB)을 초과했습니다.')
    if (added.length) {
      const stage = await fs.mkdtemp(join(this.root, '.emoticons-import-'))
      const copied: string[] = []
      try {
        for (const item of added) {
          const staged = join(stage, `${item.asset.id}.png`)
          await fs.writeFile(staged, item.bytes, { flag: 'wx', mode: 0o600 })
          const target = this.file(item.asset.id)
          await fs.copyFile(staged, target, constants.COPYFILE_EXCL)
          copied.push(target)
          const handle = await fs.open(target, 'r+')
          try { await handle.sync() } finally { await handle.close() }
        }
        await this.commit([...current, ...added.map(item => item.asset)])
      } catch (error) {
        await Promise.all(copied.map(path => fs.unlink(path).catch(() => undefined)))
        throw error
      } finally {
        await fs.rm(stage, { recursive: true, force: true })
      }
    }
    const emoticons = this.list()
    return {
      emoticons,
      importedIds: candidates.map(item => emoticons.find(entry => entry.hash === item.asset.hash)!.id)
    }
  }

  async update(id: string, metadata: UserEmoticonMetadata) {
    const current = this.list()
    const index = current.findIndex(item => item.id === id)
    if (index < 0) throw new Error('내 캐릭터를 찾을 수 없습니다.')
    const next = [...current]
    next[index] = {
      ...next[index],
      name: metadata.name.trim().slice(0, 80) || next[index].name,
      character: metadata.character,
      theme: metadata.theme
    }
    await this.commit(next)
    return this.list()
  }

  async remove(id: string) {
    const current = this.list()
    if (!current.some(item => item.id === id)) throw new Error('내 캐릭터를 찾을 수 없습니다.')
    await this.commit(current.filter(item => item.id !== id))
    try {
      await fs.unlink(this.file(id))
    } catch (error) {
      try {
        await this.commit(current)
      } catch (rollback) {
        throw new AggregateError([error, rollback], '내 캐릭터 파일은 보존되었지만 목록 복구에 실패했습니다.', { cause: rollback })
      }
      throw new Error('내 캐릭터 파일을 삭제하지 못해 기존 항목을 유지했습니다.', { cause: error })
    }
    return this.list()
  }
}
