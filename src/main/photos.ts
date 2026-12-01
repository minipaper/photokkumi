import { createHash, randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { realpath, opendir, lstat, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import type { ImageAsset, PhotoInfo } from '../shared/model'
import { inspectImage, inspectPhotoInput, MAX_FILE_BYTES, MAX_PIXELS, MAX_SIDE } from './images'
import { readBounded } from './library'
import { fitPixels, HEIC_EXTENSIONS, isHeic } from './heic'
import { readExif } from './exif'

/** `converted`: working copy (HEIC or downscaled >16MP JPG/PNG); `pending`: deferred until read() or prefetch(); `owned`: generated image copy owned by the app cache. */
interface ManagedPhoto {
  info: PhotoInfo
  path: string
  hash: string
  converted?: string
  pending?: 'heic' | 'downscale'
  owned?: boolean
}
export type ConvertOutput = Buffer | { bytes: Buffer; downscaled?: boolean; thumbnail?: string }
export interface HeicInspectResult {
  width: number
  height: number
  alpha: boolean
  /** Pre-rendered data URL from an embedded HEIF thumbnail, when present. */
  thumbnail?: string
}
/** Turns HEIC bytes (or oversized >16MP JPG/PNG bytes) into ≤16MP JPG/PNG working copies; `directory` holds the cached copies. */
export interface HeicConverter {
  directory: string
  convert(bytes: Uint8Array): Promise<ConvertOutput>
  inspect?(bytes: Uint8Array): Promise<HeicInspectResult>
  downscale?(bytes: Uint8Array): Promise<Buffer> | Buffer
}

const IMPORT_CONCURRENCY = 4
const yieldTick = () => new Promise<void>(resolve => setImmediate(resolve))

export class PhotoStore {
  private records = new Map<string, ManagedPhoto>()
  private inflight = new Map<string, Promise<Buffer>>()
  private prefetchQueue: string[] = []
  private prefetchRunning = false
  /** Called after each file of a batch so a long conversion can show progress. */
  onProgress?: (done: number, total: number) => void
  constructor(private thumbnail: (bytes: Buffer) => string, private heic?: HeicConverter, private cacheDirectory?: string) {}
  list(): PhotoInfo[] { return [...this.records.values()].map(item => item.info) }
  get(id: string): ManagedPhoto {
    const photo = this.records.get(id)
    if (!photo) throw new Error('허용되지 않은 사진입니다.')
    return photo
  }
  clear() {
    this.prefetchQueue = []
    for (const record of this.records.values()) this.dropTemporary(record)
    this.records.clear()
  }
  remove(id: string): PhotoInfo[] {
    this.prefetchQueue = this.prefetchQueue.filter(queued => queued !== id)
    this.dropTemporary(this.get(id))
    this.records.delete(id)
    return this.list()
  }
  private dropTemporary(record: ManagedPhoto) {
    if (record.converted) try { rmSync(record.converted, { force: true }) } catch { /* ignore */ }
    if (record.owned) try { rmSync(record.path, { force: true }) } catch { /* ignore */ }
  }
  /** Validates and stores an in-memory generated image (e.g. extracted video frame) in the app cache as a 0600 file. */
  async addGenerated(name: string, bytes: Buffer): Promise<PhotoInfo[]> {
    if (this.records.size >= 100) throw new Error('사진은 최대 100장까지 열 수 있습니다.')
    const dimensions = inspectImage(bytes, 'photo')
    const thumbnail = this.thumbnail(bytes)
    const directory = this.heic?.directory ?? this.cacheDirectory ?? tmpdir()
    await mkdir(directory, { recursive: true })
    const id = randomUUID()
    const ext = dimensions.mime === 'image/png' ? '.png' : '.jpg'
    const filePath = join(directory, `generated-${id}${ext}`)
    await writeFile(filePath, bytes, { flag: 'wx', mode: 0o600 })
    // eslint-disable-next-line no-control-regex
    const cleanName = basename(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 120) || `frame${ext}`
    const info: PhotoInfo = { id, name: cleanName, ...dimensions, thumbnail }
    this.records.set(id, { info, path: filePath, hash: createHash('sha256').update(bytes).digest('hex'), owned: true })
    return this.list()
  }
  /** HEIC or >16MP JPG/PNG → ≤16MP JPG/PNG working copy in the cache folder; smaller JPG/PNG pass through untouched. */
  private async decodable(bytes: Buffer): Promise<{ bytes: Buffer; converted?: string; downscaled?: boolean; thumbnail?: string }> {
    if (isHeic(bytes)) {
      if (!this.heic) throw new Error('HEIC 사진을 열 수 없습니다.')
      const result = await this.heic.convert(bytes)
      const converted = Buffer.isBuffer(result) ? result : result.bytes
      const downscaled = Buffer.isBuffer(result) ? undefined : result.downscaled
      const thumbnail = Buffer.isBuffer(result) ? undefined : result.thumbnail
      await mkdir(this.heic.directory, { recursive: true })
      const path = join(this.heic.directory, `${randomUUID()}${converted[0] === 0x89 ? '.png' : '.jpg'}`)
      await writeFile(path, converted, { flag: 'wx' })
      return { bytes: converted, converted: path, ...(downscaled ? { downscaled: true } : {}), ...(thumbnail ? { thumbnail } : {}) }
    }
    const input = inspectPhotoInput(bytes)
    if (!input.needsResize) return { bytes }
    if (!this.heic?.downscale) throw new Error('큰 사진을 열 수 없습니다.')
    const converted = await this.heic.downscale(bytes)
    await mkdir(this.heic.directory, { recursive: true })
    const path = join(this.heic.directory, `${randomUUID()}${converted[0] === 0x89 ? '.png' : '.jpg'}`)
    await writeFile(path, converted, { flag: 'wx' })
    return { bytes: converted, converted: path, downscaled: true }
  }
  private async prepareFile(path: string, staged: string[]): Promise<ManagedPhoto> {
    let converted: string | undefined
    try {
      const bytes = await readBounded(path, MAX_FILE_BYTES)
      const hash = createHash('sha256').update(bytes).digest('hex')
      const exif = readExif(bytes)
      if (isHeic(bytes)) {
        if (!this.heic) throw new Error('HEIC 사진을 열 수 없습니다.')
        if (this.heic.inspect) {
          const inspected = await this.heic.inspect(bytes)
          if (inspected.thumbnail) {
            const fitted = fitPixels(inspected.width, inspected.height, MAX_PIXELS, MAX_SIDE)
            const downscaled = fitted.width !== inspected.width || fitted.height !== inspected.height
            const info: PhotoInfo = {
              id: randomUUID(),
              name: basename(path),
              width: fitted.width,
              height: fitted.height,
              mime: inspected.alpha ? 'image/png' : 'image/jpeg',
              thumbnail: inspected.thumbnail,
              ...(exif ? { exif } : {}),
              ...(downscaled ? { downscaled: true } : {})
            }
            return { info, path, hash, pending: 'heic' }
          }
        }
        const image = await this.decodable(bytes)
        if ((converted = image.converted)) staged.push(converted)
        const dimensions = inspectImage(image.bytes, 'photo')
        const thumbnail = image.thumbnail ?? this.thumbnail(image.bytes)
        const info: PhotoInfo = {
          id: randomUUID(),
          name: basename(path),
          ...dimensions,
          thumbnail,
          ...(exif ? { exif } : {}),
          ...(image.downscaled ? { downscaled: true } : {})
        }
        return { info, path, hash, converted }
      }
      const input = inspectPhotoInput(bytes)
      if (!input.needsResize) {
        const width = input.orientation >= 5 ? input.height : input.width
        const height = input.orientation >= 5 ? input.width : input.height
        const thumbnail = this.thumbnail(bytes)
        const info: PhotoInfo = {
          id: randomUUID(),
          name: basename(path),
          width,
          height,
          mime: input.mime,
          thumbnail,
          ...(exif ? { exif } : {})
        }
        return { info, path, hash }
      }
      if (!this.heic?.downscale) throw new Error('큰 사진을 열 수 없습니다.')
      // Defer 16MP downscale & disk write until the photo is opened (or prefetched), keeping import fast.
      const fitted = fitPixels(input.width, input.height, MAX_PIXELS, MAX_SIDE)
      const width = input.orientation >= 5 ? fitted.height : fitted.width
      const height = input.orientation >= 5 ? fitted.width : fitted.height
      const thumbnail = this.thumbnail(bytes)
      const info: PhotoInfo = {
        id: randomUUID(),
        name: basename(path),
        width,
        height,
        mime: input.mime,
        thumbnail,
        ...(exif ? { exif } : {}),
        downscaled: true
      }
      return { info, path, hash, pending: 'downscale' }
    } catch (error) {
      if (converted) {
        const at = staged.indexOf(converted)
        if (at !== -1) staged.splice(at, 1)
        void rm(converted, { force: true }).catch(() => undefined)
      }
      throw error
    }
  }
  async add(paths: string[], rejected?: string[], folderRoot?: string): Promise<PhotoInfo[]> {
    // Limit before I/O; stage every candidate before granting any new ID.
    if (paths.length > 100) throw new Error('사진은 최대 100장까지 열 수 있습니다.')
    const candidates = new Map([...this.records.values()].map(item => [item.path, item]))
    const seen = new Set(candidates.keys())
    const queue: Array<{ path: string; slot: number }> = []
    const rejectedBySlot = new Map<number, string>()
    let plannedCount = candidates.size
    for (const [slot, input] of paths.entries()) {
      let path: string
      try {
        path = await realpath(input)
        if (folderRoot && dirname(path) !== folderRoot) throw new Error('선택한 폴더 밖의 파일입니다.')
      } catch (error) {
        if (!rejected) throw error
        rejectedBySlot.set(slot, basename(input))
        continue
      }
      if (seen.has(path)) continue
      if (plannedCount >= 100) throw new Error('사진은 최대 100장까지 열 수 있습니다.')
      seen.add(path)
      plannedCount++
      queue.push({ path, slot })
    }

    const staged: string[] = []
    const results = new Array<ManagedPhoto | undefined>(queue.length)
    let cursor = 0
    let done = 0
    const total = queue.length
    let firstError: unknown = null

    const worker = async () => {
      while (!firstError) {
        const index = cursor++
        if (index >= queue.length) return
        const { path, slot } = queue[index]
        try {
          results[index] = await this.prepareFile(path, staged)
        } catch (error) {
          if (!rejected) {
            firstError = error
            return
          }
          rejectedBySlot.set(slot, basename(path))
        }
        done++
        if (done < total) this.onProgress?.(done, total)
        await yieldTick()
      }
    }

    try {
      const workerCount = Math.min(IMPORT_CONCURRENCY, Math.max(1, queue.length))
      await Promise.all(Array.from({ length: workerCount }, () => worker()))
      if (firstError) throw firstError
    } catch (error) {
      for (const path of staged) void rm(path, { force: true }).catch(() => undefined)
      throw error
    }

    if (rejected) {
      for (let slot = 0; slot < paths.length; slot++) {
        const name = rejectedBySlot.get(slot)
        if (name !== undefined) rejected.push(name)
      }
    }
    for (const record of results) {
      if (record) candidates.set(record.path, record)
    }
    this.records = new Map([...candidates.values()].map(item => [item.info.id, item]))
    return this.list()
  }
  async addFolder(directory: string): Promise<{ photos: PhotoInfo[]; rejected: string[] }> {
    const root = await realpath(directory)
    const rejected: string[] = []
    return { photos: await this.add(await folderImages(root), rejected, root), rejected }
  }
  /** Files and folders dropped from the OS file manager. Folders contribute their direct JPG/PNG/HEIC children only. */
  async addDropped(inputs: string[]): Promise<{ photos: PhotoInfo[]; rejected: string[] }> {
    if (!validDroppedPaths(inputs)) throw new Error('끌어 놓은 항목을 확인할 수 없습니다.')
    const files: string[] = [], rejected: string[] = []
    for (const input of inputs) {
      let info
      try { info = await lstat(input) } catch { rejected.push(basename(input)); continue }
      if (info.isSymbolicLink()) rejected.push(basename(input))
      else if (info.isDirectory()) files.push(...await folderImages(await realpath(input)))
      else if (info.isFile() && IMAGE_EXTENSIONS.includes(extname(input).toLowerCase())) files.push(input)
      else rejected.push(basename(input))
      if (files.length > 100) throw new Error('사진은 최대 100장까지 열 수 있습니다. 나누어 끌어 놓으세요.')
    }
    return { photos: await this.add(files, rejected), rejected }
  }
  private materialize(id: string, record: ManagedPhoto, originalBytes: Buffer): Promise<Buffer> {
    const existing = this.inflight.get(id)
    if (existing) return existing
    const task = (async () => {
      const produced = await this.decodable(originalBytes)
      const size = inspectImage(produced.bytes, 'photo')
      if (size.width !== record.info.width || size.height !== record.info.height) {
        if (produced.converted) void rm(produced.converted, { force: true }).catch(() => undefined)
        throw new Error('변환된 사진을 다시 읽지 못했습니다.')
      }
      // If the photo was removed or cleared while converting, clean up immediately instead of leaking cache files.
      if (this.records.get(id) !== record) {
        if (produced.converted) void rm(produced.converted, { force: true }).catch(() => undefined)
        throw new Error('허용되지 않은 사진입니다.')
      }
      record.converted = produced.converted
      record.pending = undefined
      record.info.mime = size.mime
      return produced.bytes
    })().finally(() => {
      if (this.inflight.get(id) === task) this.inflight.delete(id)
    })
    this.inflight.set(id, task)
    return task
  }
  /** Best-effort background conversion of upcoming photos so "저장하고 다음" switches instantly. */
  prefetch(ids: string[]) {
    const targets: string[] = []
    for (const id of ids.slice(0, 3)) {
      const record = this.records.get(id)
      if (!record || !record.pending || record.converted || this.inflight.has(id)) continue
      targets.push(id)
    }
    this.prefetchQueue = targets
    if (!this.prefetchRunning && this.prefetchQueue.length) void this.drainPrefetch()
  }
  private async drainPrefetch() {
    this.prefetchRunning = true
    try {
      while (this.prefetchQueue.length) {
        const id = this.prefetchQueue.shift()!
        const record = this.records.get(id)
        if (!record || !record.pending || record.converted || this.inflight.has(id)) continue
        try {
          const bytes = await readBounded(record.path, MAX_FILE_BYTES)
          if (this.records.get(id) !== record) continue
          if (createHash('sha256').update(bytes).digest('hex') !== record.hash) continue
          await this.materialize(id, record, bytes)
        } catch {
          // Prefetch is opportunistic; errors are surfaced cleanly when the user actually opens the photo.
        }
        await yieldTick()
      }
    } finally {
      this.prefetchRunning = false
    }
  }
  async read(id: string): Promise<ImageAsset> {
    const record = this.get(id)
    const bytes = await readBounded(record.path, MAX_FILE_BYTES)
    if (createHash('sha256').update(bytes).digest('hex') !== record.hash) throw new Error('사진 원본이 변경되었습니다. 앱을 다시 시작한 뒤 사진을 여세요.')
    if (!record.converted && !record.pending) {
      const { id: photoId, name, width, height, mime } = record.info
      return { id: photoId, name, width, height, mime, bytes }
    }
    let image: Buffer
    if (record.converted) {
      try {
        image = await readBounded(record.converted, MAX_FILE_BYTES)
      } catch {
        // The cached copy went missing (cleaned up outside the app): convert the verified original again.
        image = await this.materialize(id, record, bytes)
      }
    } else {
      image = await this.materialize(id, record, bytes)
    }
    const { id: photoId, name, width, height, mime } = record.info
    return { id: photoId, name, width, height, mime, bytes: image }
  }
}

const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', ...HEIC_EXTENSIONS]
export function validDroppedPaths(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 200
    && value.every(item => typeof item === 'string' && item.length > 0 && item.length < 4096 && !item.includes('\0') && isAbsolute(item))
}
async function folderImages(root: string): Promise<string[]> {
  const paths: string[] = []
  for await (const entry of await opendir(root)) {
    if (!entry.isFile() || !IMAGE_EXTENSIONS.includes(extname(entry.name).toLowerCase())) continue
    paths.push(join(root, entry.name))
    if (paths.length > 100) throw new Error('폴더에 사진이 100장보다 많습니다. 파일을 나누어 선택하세요.')
  }
  return paths.sort((a, b) => basename(a).localeCompare(basename(b), 'ko', { numeric: true }))
}
