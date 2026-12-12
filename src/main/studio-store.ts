import { createHash, randomUUID, type Hash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fs, { type FileHandle } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { STUDIO_FILES, type StudioDownloadProgress, type StudioFileSpec } from '../shared/ai-studio'
import { isAllowedModelUrl } from '../shared/ai-models'
import { readBounded } from './library'
import { extractZip } from './zip'

const MAX_REDIRECTS = 5
const PROGRESS_INTERVAL_MS = 100
const GIB = 1024 ** 3
export const ENGINE_LIMITS = { entries: 60, bytes: 300 * 1024 * 1024 } as const
const ENGINE_RELEASE_PREFIX = '/leejet/stable-diffusion.cpp/releases/download/master-1226-8dfbec8/'
const MARKER = 'engine.sha256'
export const ENGINE_BLOCKED = 'AI 실행 파일을 찾을 수 없거나 실행할 수 없습니다. Windows 보안이나 백신이 막았을 수 있습니다. 차단 기록에서 허용한 뒤, 파일이 지워졌다면 다시 내려받으세요.'

/** Same hosts as the other models, but on github.com only the pinned engine release. */
export function isAllowedStudioUrl(rawUrl: string, allowLoopback = false): boolean {
  let url: URL
  try { url = new URL(rawUrl) } catch { return false }
  if (url.hostname.toLowerCase() !== 'github.com') return isAllowedModelUrl(rawUrl, allowLoopback)
  return url.protocol === 'https:' && !url.port && !url.username && !url.password && url.pathname.startsWith(ENGINE_RELEASE_PREFIX)
}

/** Development and E2E only (PHOTOKKUMI_AI_STUDIO_MANIFEST); format in docs/ai-studio.md. */
export interface StudioManifest { files: readonly StudioFileSpec[]; engine: string; runner?: string }
const DEFAULT_MANIFEST: StudioManifest = { files: STUDIO_FILES, engine: 'sd-cli.exe' }
const safeRelative = (path: unknown): path is string => typeof path === 'string' && path.length <= 200 && path.split('/').every(part => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(part))
export function parseStudioManifest(value: unknown): StudioManifest {
  const invalid = () => new Error('AI 변환 테스트 manifest가 올바르지 않습니다.')
  const manifest = value as Partial<StudioManifest> | null
  if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.files) || !safeRelative(manifest.engine)) throw invalid()
  if (manifest.runner !== undefined && (typeof manifest.runner !== 'string' || !isAbsolute(manifest.runner))) throw invalid()
  const files = STUDIO_FILES.map(({ id }) => {
    const matches = (manifest.files as Partial<StudioFileSpec>[]).filter(item => item?.id === id), file = matches[0]
    if (matches.length !== 1 || typeof file.url !== 'string' || !Number.isSafeInteger(file.bytes) || file.bytes! < 1
      || typeof file.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(file.sha256) || !safeRelative(file.path)) throw invalid()
    return { id, url: file.url, bytes: file.bytes!, sha256: file.sha256.toLowerCase(), path: file.path }
  })
  if (manifest.files.length !== files.length || new Set(files.map(file => file.path)).size !== files.length) throw invalid()
  return { files, engine: manifest.engine, ...(manifest.runner ? { runner: manifest.runner } : {}) }
}

/** Windows security scanners briefly hold freshly written files, so a rename may need a few tries. */
export async function renameWithRetry(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try { await fs.rename(from, to); return }
    catch (error) {
      if (attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await delay(100 * 2 ** attempt)
    }
  }
}
const fileSize = async (path: string) => { try { const info = await fs.lstat(path); return info.isFile() ? info.size : 0 } catch { return 0 } }
/** A file system errno such as EACCES, unlike zlib (`Z_…`) or Node API (`ERR_…`) codes. */
const systemError = (error: unknown) => /^E[A-Z]+$/.test(String((error as NodeJS.ErrnoException)?.code))
const networkError = (cause: unknown) => new Error('다운로드 중 연결이 끊겼습니다. 네트워크를 확인하고 다시 누르면 이어받습니다.', { cause })
/** The bytes on disk can never become the wanted file. */
class DamagedFileError extends Error {}

/**
 * The engine and models of AI 변환 under `<userData>/ai-studio` (docs/ai-studio.md). Downloaded only on request,
 * in main only: allowlisted HTTPS hosts, exact sizes, SHA-256, then an atomic rename. Interrupted files resume.
 */
export class StudioStore {
  readonly root: string
  private manifest: StudioManifest
  private allowLoopback: boolean
  private freeBytes: (directory: string) => Promise<number>
  private controller: AbortController | null = null
  private removing = false

  constructor(userDataDir: string, options: { manifest?: StudioManifest; freeBytes?(directory: string): Promise<number> } = {}) {
    this.root = join(userDataDir, 'ai-studio')
    this.manifest = options.manifest ?? DEFAULT_MANIFEST
    this.allowLoopback = !!options.manifest
    this.freeBytes = options.freeBytes ?? (async directory => { const info = await fs.statfs(directory); return info.bavail * info.bsize })
  }
  get downloading() { return !!this.controller }
  get totalBytes() { return this.manifest.files.reduce((sum, file) => sum + file.bytes, 0) }
  /** Path of a model relative to `root`, as the engine arguments need it. */
  modelPath(id: 'diffusion' | 'llm' | 'vae') { return this.file(id).path }
  /** What to launch. Absolute, because Windows resolves a relative program name before it applies the working folder. */
  command(): { file: string; prefix: string[] } {
    const engine = join(this.root, 'engine', ...this.manifest.engine.split('/'))
    return this.manifest.runner ? { file: this.manifest.runner, prefix: [engine] } : { file: engine, prefix: [] }
  }
  private file(id: StudioFileSpec['id']) { return this.manifest.files.find(file => file.id === id)! }
  private path(file: StudioFileSpec) { return join(this.root, ...file.path.split('/')) }

  /** `missing`: unpacked once but the program is gone, which is what antivirus quarantine looks like. */
  private async engineState(): Promise<'ready' | 'missing' | 'none'> {
    const marker = await readBounded(join(this.root, 'engine', MARKER), 256).then(bytes => bytes.toString('utf8').trim(), () => '')
    if (marker !== this.file('engine').sha256.toLowerCase()) return 'none'
    return await fileSize(join(this.root, 'engine', ...this.manifest.engine.split('/'))) ? 'ready' : 'missing'
  }
  private async complete(file: StudioFileSpec) {
    return file.id === 'engine' ? await this.engineState() === 'ready' : await fileSize(this.path(file)) === file.bytes
  }
  async status(): Promise<{ installed: boolean; receivedBytes: number; totalBytes: number; downloading: boolean }> {
    let installed = true, receivedBytes = 0
    for (const file of this.manifest.files) {
      if (await this.complete(file)) { receivedBytes += file.bytes; continue }
      installed = false
      receivedBytes += await this.onDisk(file)
    }
    return { installed, receivedBytes, totalBytes: this.totalBytes, downloading: this.downloading }
  }
  /** Bytes of an unfinished file that need not be fetched again. */
  private async onDisk(file: StudioFileSpec) {
    if (await fileSize(this.path(file)) === file.bytes) return file.bytes
    const partial = await fileSize(this.path(file) + '.part')
    return partial <= file.bytes ? partial : 0
  }
  /** Throws a message for the user unless everything needed for a run is in place. */
  async ensureReady() {
    if (this.downloading || this.removing) throw new Error('AI 변환 파일을 준비하는 중입니다. 끝난 뒤 다시 시도하세요.')
    if (await this.engineState() === 'missing') throw new Error(ENGINE_BLOCKED)
    if (!(await this.status()).installed) throw new Error('AI 변환 파일을 먼저 내려받으세요.')
  }

  cancel() { this.controller?.abort() }

  async remove() {
    if (this.downloading || this.removing) throw new Error('AI 변환 파일을 내려받는 중에는 삭제할 수 없습니다. 먼저 취소하세요.')
    this.removing = true
    try {
      // The marker goes first, so a half-finished delete never counts as installed.
      await fs.rm(join(this.root, 'engine', MARKER), { force: true })
      for (const file of this.manifest.files) for (const path of [this.path(file), this.path(file) + '.part']) await fs.rm(path, { force: true, maxRetries: 3 })
      for (const name of ['engine', 'models']) await fs.rm(join(this.root, name), { recursive: true, force: true, maxRetries: 3 })
      await this.sweep()
    } catch (error) { throw new Error('AI 변환 파일을 모두 지우지 못했습니다. 잠시 뒤 다시 시도하세요.', { cause: error }) }
    finally { this.removing = false }
  }
  /** Folders left by an unpack that was cut off. */
  private async sweep() {
    for (const name of await fs.readdir(this.root).catch(() => [] as string[])) {
      if (name.startsWith('.engine-')) await fs.rm(join(this.root, name), { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
    }
  }

  async download(onProgress?: (progress: StudioDownloadProgress) => void): Promise<void> {
    if (this.downloading) throw new Error('이미 내려받고 있습니다.')
    if (this.removing) throw new Error('AI 변환 파일을 지우는 중입니다. 끝난 뒤 다시 시도하세요.')
    if (!this.manifest.files.every(file => isAllowedStudioUrl(file.url, this.allowLoopback))) throw new Error('허용되지 않은 다운로드 주소입니다.')
    const controller = this.controller = new AbortController(), { signal } = controller
    try {
      await fs.mkdir(this.root, { recursive: true })
      await this.sweep()
      const total = this.totalBytes, have = new Map<string, number>(), pending: StudioFileSpec[] = []
      for (const file of this.manifest.files) {
        const done = await this.complete(file)
        have.set(file.id, done ? file.bytes : await this.onDisk(file))
        if (!done) pending.push(file)
      }
      if (!pending.length) return
      let remaining = total - [...have.values()].reduce((sum, bytes) => sum + bytes, 0)
      if (pending.some(file => file.id === 'engine')) remaining += ENGINE_LIMITS.bytes
      const needed = remaining * 1.1 + GIB, free = await this.freeBytes(this.root)
      if (free < needed) throw new Error(`디스크 여유 공간이 부족합니다. ${(needed / GIB).toFixed(1)}GB가 필요하고 지금 ${(free / GIB).toFixed(1)}GB 남았습니다.`)

      let phase: StudioDownloadProgress['phase'] | null = null, reported = 0
      const report = (next: StudioDownloadProgress['phase'], force = false) => {
        const now = Date.now()
        if (!force && next === phase && now - reported < PROGRESS_INTERVAL_MS) return
        phase = next; reported = now
        onProgress?.({ received: [...have.values()].reduce((sum, bytes) => sum + bytes, 0), total, phase: next })
      }
      for (const file of pending) {
        await this.fetchFile(file, signal, (bytes, next) => { have.set(file.id, bytes); report(next) })
        if (file.id === 'engine') { report('unpacking'); await this.unpackEngine(signal) }
      }
      report('verifying', true)
    } catch (error) {
      if (signal.aborted) throw new Error('다운로드를 취소했습니다. 받은 만큼은 보관했다가 이어받습니다.', { cause: error })
      if ((error as NodeJS.ErrnoException)?.code === 'ENOSPC') throw new Error('디스크 여유 공간이 부족해 다운로드를 멈췄습니다. 공간을 비운 뒤 이어받으세요.', { cause: error })
      if (systemError(error)) throw new Error('AI 변환 파일을 저장하지 못했습니다. 보안 프로그램이나 폴더 권한을 확인하세요.', { cause: error })
      throw error instanceof Error ? error : new Error('다운로드에 실패했습니다.', { cause: error })
    } finally { this.controller = null }
  }

  /** Leaves the verified file at its final path. `.part` survives everything except proof that it is wrong. */
  private async fetchFile(file: StudioFileSpec, signal: AbortSignal, progress: (bytes: number, phase: 'downloading' | 'verifying') => void) {
    const target = this.path(file), partial = target + '.part'
    await fs.mkdir(dirname(target), { recursive: true })
    // A finished engine.zip whose unpack was interrupted goes through verification again.
    if (await fileSize(target) === file.bytes) await renameWithRetry(target, partial)
    let have = await fileSize(partial), hash: Hash = createHash('sha256')
    if (have > file.bytes) have = 0
    if (have) {
      let hashed = 0
      for await (const chunk of createReadStream(partial, { signal, end: have - 1, highWaterMark: 1 << 20 }) as AsyncIterable<Buffer>) { hash.update(chunk); hashed += chunk.length; progress(have, 'verifying') }
      if (hashed !== have) { have = 0; hash = createHash('sha256') }
    }
    let out: FileHandle = await fs.open(partial, have ? 'r+' : 'w', 0o600)
    try {
      const restart = async () => { await out.close(); out = await fs.open(partial, 'w', 0o600); have = 0; hash = createHash('sha256') }
      for (let restarted = false; have < file.bytes;) {
        progress(have, 'downloading')
        const response = await this.fetchAllowed(file.url, signal, have)
        const resumed = have > 0 && response.status === 206 && response.headers.get('content-range')?.trim().toLowerCase() === `bytes ${have}-${file.bytes - 1}/${file.bytes}`
        if (!resumed && have > 0 && (response.status === 206 || response.status === 416)) {
          await response.body?.cancel().catch(() => undefined)
          if (restarted) throw new Error('서버의 이어받기 응답이 올바르지 않습니다.')
          restarted = true
          await restart()
          continue
        }
        if (!resumed && response.status !== 200) {
          await response.body?.cancel().catch(() => undefined)
          throw new Error(`다운로드 서버 응답 오류 (HTTP ${response.status})`)
        }
        if (!resumed && have) await restart()
        const length = Number(response.headers.get('content-length') || 0)
        if (length > 0 && length !== file.bytes - have) { await response.body?.cancel().catch(() => undefined); throw new Error('받을 파일의 크기가 예상과 다릅니다. 다운로드를 중단했습니다.') }
        if (!response.body) throw networkError(null)
        const reader = response.body.getReader()
        try {
          while (true) {
            const { done, value } = await reader.read().catch(error => { throw networkError(error) })
            if (done) break
            if (have + value.byteLength > file.bytes) throw new DamagedFileError('받은 파일이 예상보다 커서 중단했습니다.')
            for (let offset = 0; offset < value.byteLength;) offset += (await out.write(value, offset, value.byteLength - offset, have + offset)).bytesWritten
            hash.update(value)
            have += value.byteLength
            progress(have, 'downloading')
          }
        } catch (error) { await reader.cancel().catch(() => undefined); throw error }
        if (have < file.bytes) throw networkError(null)
      }
      signal.throwIfAborted()
      progress(have, 'verifying')
      await out.sync()
      if (hash.digest('hex') !== file.sha256.toLowerCase()) throw new DamagedFileError('받은 파일의 무결성(SHA-256) 검증에 실패해 지웠습니다. 다시 내려받으세요.')
    } catch (error) {
      await out.close()
      if (error instanceof DamagedFileError) await fs.rm(partial, { force: true, maxRetries: 3 }).catch(() => undefined)
      throw error
    }
    await out.close()
    await renameWithRetry(partial, target)
  }

  private async fetchAllowed(initialUrl: string, signal: AbortSignal, from: number): Promise<Response> {
    let url = initialUrl
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isAllowedStudioUrl(url, this.allowLoopback)) throw new Error('허용되지 않은 리다이렉트 주소여서 다운로드를 차단했습니다.')
      const response = await fetch(url, { redirect: 'manual', signal, headers: { 'accept-encoding': 'identity', ...(from ? { range: `bytes=${from}-` } : {}) } })
        .catch(error => { throw networkError(error) })
      if (response.status < 300 || response.status >= 400) return response
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (!location || !URL.canParse(location, url)) throw new Error('잘못된 리다이렉트 응답입니다.')
      url = new URL(location, url).href
    }
    throw new Error('리다이렉트 횟수가 너무 많아 다운로드를 중단했습니다.')
  }

  private async unpackEngine(signal: AbortSignal) {
    const file = this.file('engine'), zip = this.path(file), directory = join(this.root, 'engine')
    const stage = join(this.root, `.engine-${randomUUID()}`), previous = join(this.root, `.engine-old-${randomUUID()}`)
    try {
      await fs.mkdir(stage, { mode: 0o700 })
      try {
        await extractZip(zip, stage, ENGINE_LIMITS, signal)
        if (!await fileSize(join(stage, ...this.manifest.engine.split('/')))) throw new Error('engine program is missing')
      } catch (error) {
        if (signal.aborted || systemError(error)) throw error
        await fs.rm(zip, { force: true })
        throw new Error('AI 실행 파일 묶음을 풀 수 없습니다. 안전하지 않거나 손상된 파일입니다.', { cause: error })
      }
      await fs.writeFile(join(stage, MARKER), file.sha256.toLowerCase(), { mode: 0o600, flush: true })
      const replaced = await renameWithRetry(directory, previous).then(() => true, error => { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error })
      try { await renameWithRetry(stage, directory) }
      catch (error) { if (replaced) await renameWithRetry(previous, directory); throw error }
      await fs.rm(zip, { force: true }).catch(() => undefined)
    } finally { await this.sweep() }
  }
}
