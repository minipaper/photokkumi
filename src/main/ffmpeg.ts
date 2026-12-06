import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import { basename, extname, isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readBounded } from './library'
import { MAX_FILE_BYTES } from './images'
import {
  VIDEO_EXTENSIONS, croppedWidth, extractFrameArgs, gifArgs, gifCapAttempts, parseProgress,
  type GifAdjusted, type GifCapAttempt, type GifOptions, type ToolStatus, type VideoCrop, type VideoRef, type VideoSource
} from '../shared/gif'
import type { VideoColor } from '../shared/hdr'
import type { OverlayFiles } from '../shared/video-overlay'
import { speedOutputDuration } from '../shared/video-speed'

/**
 * ffmpeg is NOT bundled. The user installs it; we only find and launch it as a separate process,
 * without a shell and with fixed argument arrays (see docs/gif.md).
 */
export interface RunResult { stdout: Buffer; stderr: string; code: number | null }
export function runTool(path: string, args: string[], options: { timeoutMs: number; maxStdout: number; onStdout?(chunk: Buffer): void; signal?: { child?: ChildProcess } }): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(path, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    if (options.signal) options.signal.child = child
    const chunks: Buffer[] = []; let size = 0, stderr = '', settled = false
    const finish = (error: Error | null, result?: RunResult) => {
      if (settled) return
      settled = true; clearTimeout(timer)
      if (error) { child.kill('SIGKILL'); reject(error) } else resolve(result!)
    }
    const timer = setTimeout(() => finish(new Error('ffmpeg 작업 시간이 너무 오래 걸려 중단했습니다.')), options.timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => {
      options.onStdout?.(chunk)
      size += chunk.length
      if (size > options.maxStdout) finish(new Error('ffmpeg 출력이 너무 큽니다.'))
      else if (!options.onStdout) chunks.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => { if (stderr.length < 65536) stderr += chunk.toString('utf8') })
    child.on('error', error => finish(error))
    child.on('close', (code, signal) => {
      if (signal && !settled) finish(new Error('ffmpeg 작업이 취소되었습니다.'))
      else finish(null, { stdout: Buffer.concat(chunks), stderr, code })
    })
  })
}

export async function verifyFfmpeg(path: string): Promise<string> {
  let result: RunResult
  try { result = await runTool(path, ['-hide_banner', '-version'], { timeoutMs: 8000, maxStdout: 1 << 20 }) }
  catch { throw new Error('선택한 파일은 ffmpeg가 아닙니다.') }
  const first = result.stdout.toString('utf8').split(/\r?\n/)[0] ?? ''
  if (result.code !== 0 || !first.startsWith('ffmpeg version')) throw new Error('선택한 파일은 ffmpeg가 아닙니다.')
  return first.slice(0, 120)
}

/** Well-known install locations. GUI apps often miss shell PATH updates (winget, Homebrew), so check them directly. */
export async function candidatePaths(env: NodeJS.ProcessEnv = process.env, platform = process.platform): Promise<string[]> {
  const list = ['ffmpeg']
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA, programs = [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean) as string[]
    if (local) {
      list.push(join(local, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'))
      const packages = join(local, 'Microsoft', 'WinGet', 'Packages')
      for (const entry of await fs.readdir(packages).catch(() => [] as string[])) {
        if (!/ffmpeg/i.test(entry)) continue
        for (const inner of await fs.readdir(join(packages, entry)).catch(() => [] as string[])) list.push(join(packages, entry, inner, 'bin', 'ffmpeg.exe'))
      }
    }
    for (const root of programs) list.push(join(root, 'ffmpeg', 'bin', 'ffmpeg.exe'))
    list.push('C:\\ffmpeg\\bin\\ffmpeg.exe')
    if (env.ChocolateyInstall) list.push(join(env.ChocolateyInstall, 'bin', 'ffmpeg.exe'))
    if (env.USERPROFILE) list.push(join(env.USERPROFILE, 'scoop', 'shims', 'ffmpeg.exe'))
  } else list.push('/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg')
  return list
}

export class ToolStore {
  private path: string
  private resolved: { path: string; version: string } | null = null
  constructor(private directory: string, private candidates: () => Promise<string[]> = () => candidatePaths()) { this.path = join(directory, 'tools.json') }
  private async saved(): Promise<string | null> {
    try {
      const value = JSON.parse((await readBounded(this.path, 8192)).toString('utf8')) as Record<string, unknown>
      return value.schemaVersion === 1 && typeof value.ffmpegPath === 'string' && isAbsolute(value.ffmpegPath) ? value.ffmpegPath : null
    } catch { return null }
  }
  private async save(path: string) {
    await fs.mkdir(this.directory, { recursive: true })
    const temporary = join(this.directory, `.tools-${randomUUID()}.tmp`)
    try { await fs.writeFile(temporary, JSON.stringify({ schemaVersion: 1, ffmpegPath: path }), { flag: 'wx', mode: 0o600 }); await fs.rename(temporary, this.path) }
    catch (error) { await fs.unlink(temporary).catch(() => undefined); throw error }
  }
  status(): ToolStatus { return { found: !!this.resolved, path: this.resolved?.path ?? null, version: this.resolved?.version ?? null } }
  /** Uses the saved path first, then well-known locations; caches the first verified one. */
  async locate(): Promise<ToolStatus> {
    this.resolved = null
    const saved = await this.saved()
    for (const path of [...(saved ? [saved] : []), ...await this.candidates()]) {
      try { this.resolved = { path, version: await verifyFfmpeg(path) }; break } catch { /* try next */ }
    }
    return this.status()
  }
  async choose(path: string): Promise<ToolStatus> {
    const real = await fs.realpath(path)
    if (!(await fs.stat(real)).isFile()) throw new Error('ffmpeg 실행 파일을 선택하세요.')
    const version = await verifyFfmpeg(real)
    await this.save(real)
    this.resolved = { path: real, version }
    return this.status()
  }
  require(): string {
    if (!this.resolved) throw new Error('ffmpeg를 찾을 수 없습니다. 동영상 화면의 안내에 따라 설치하거나 위치를 지정하세요.')
    return this.resolved.path
  }
}

export const MAX_VIDEO_BYTES = 4 * 1024 ** 3
export class VideoStore {
  private records = new Map<string, { ref: VideoRef; path: string; width?: number; height?: number; duration?: number; hasAudio?: boolean; color?: VideoColor }>()
  /** Registers a user-chosen video; only regular files with a known extension and bounded size. */
  async add(input: string): Promise<VideoRef> {
    if (!isAbsolute(input) || !VIDEO_EXTENSIONS.includes(extname(input).toLowerCase())) throw new Error('MOV·MP4 동영상만 열 수 있습니다.')
    const info = await fs.lstat(input)
    if (!info.isFile()) throw new Error('동영상 파일을 확인할 수 없습니다.')
    if (info.size > MAX_VIDEO_BYTES) throw new Error('동영상은 4GB 이하만 열 수 있습니다.')
    const path = await fs.realpath(input)
    const existing = [...this.records.values()].find(item => item.path === path)
    if (existing) return existing.ref
    if (this.records.size >= 20) this.records.delete(this.records.keys().next().value!)
    const ref = { id: randomUUID(), name: basename(path) }
    this.records.set(ref.id, { ref, path })
    return ref
  }
  get(id: string) {
    const record = this.records.get(id)
    if (!record) throw new Error('허용되지 않은 동영상입니다.')
    return record
  }
  get size() { return this.records.size }
  clear() { this.records.clear() }
}

export const MAX_GIF_BYTES = 200 * 1024 * 1024
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
export interface GifEncodeResult { bytes: Buffer; adjusted?: GifAdjusted }
/**
 * Encodes a GIF with optional target size fitting. The first attempt uses the user's chosen width/fps/256 colors;
 * if `maxSizeMB` (or `limitBytes`) is exceeded, progressively steps down colors, fps and width, returning the first
 * result within limit or the smallest valid result if all attempts exceed it.
 */
export async function encodeGifWithCap(
  ffmpeg: string,
  input: string,
  options: GifOptions,
  source: VideoSource,
  params: {
    tempDir: string
    overlays?: OverlayFiles
    prepareArgs?: (args: string[], attemptIndex: number) => Promise<string[]>
    limitBytes?: number
    onProgress?: (ratio: number) => void
    signal?: { child?: ChildProcess; temporary?: string; cancelled?: boolean }
  }
): Promise<GifEncodeResult> {
  const startWidth = Math.min(options.width, croppedWidth(options.crop, source.width))
  const effectiveCap = options.maxSizeMB ?? (params.limitBytes !== undefined && Number.isFinite(params.limitBytes) ? 5 : undefined)
  const attempts = gifCapAttempts(startWidth, options.fps, effectiveCap)
  const limitBytes = params.limitBytes ?? (options.maxSizeMB ? options.maxSizeMB * 1024 * 1024 : Infinity)
  const length = Math.max(0.1, speedOutputDuration(options.start, options.end, options.speed, options.speedSegments))
  let best: { bytes: Buffer; attempt: GifCapAttempt; index: number } | null = null

  for (let index = 0; index < attempts.length; index++) {
    if (params.signal?.cancelled) throw new Error('ffmpeg 작업이 취소되었습니다.')
    const attempt = attempts[index]
    const temporary = join(params.tempDir, `photokkumi-${randomUUID()}.gif`)
    if (params.signal) params.signal.temporary = temporary
    try {
      const rawArgs = gifArgs(input, temporary, { ...options, width: attempt.width, fps: attempt.fps }, source, params.overlays, attempt.maxColors)
      const args = params.prepareArgs ? await params.prepareArgs(rawArgs, index) : rawArgs
      const result = await runTool(ffmpeg, args, {
        timeoutMs: 600_000, maxStdout: 16 << 20, signal: params.signal,
        onStdout: chunk => {
          const time = parseProgress(chunk.toString('utf8'))
          if (time !== null) params.onProgress?.(Math.min(1, time / length))
        }
      })
      if (params.signal?.cancelled) throw new Error('ffmpeg 작업이 취소되었습니다.')
      if (result.code !== 0) throw new Error('GIF를 만들지 못했습니다. ' + (result.stderr.split(/\r?\n/).filter(Boolean).at(-1)?.slice(0, 160) ?? ''))
      const bytes = await readBounded(temporary, MAX_GIF_BYTES)
      if (bytes.subarray(0, 6).toString('latin1') !== 'GIF89a') throw new Error('GIF 파일을 확인할 수 없습니다.')
      if (!best || bytes.length < best.bytes.length) best = { bytes, attempt, index }
      if (bytes.length <= limitBytes) break
    } finally {
      await fs.unlink(temporary).catch(() => undefined)
    }
  }
  if (!best) throw new Error('GIF를 만들지 못했습니다.')
  const capped = Number.isFinite(limitBytes)
  const withinLimit = best.bytes.length <= limitBytes
  const adjusted: GifAdjusted | undefined = capped && (best.index > 0 || !withinLimit)
    ? { width: best.attempt.width, fps: best.attempt.fps, maxColors: best.attempt.maxColors, bytes: best.bytes.length, withinLimit }
    : undefined
  return adjusted ? { bytes: best.bytes, adjusted } : { bytes: best.bytes }
}

/** Extracts a single PNG frame at `timeSec` via pipe without modifying the source video. */
export async function extractVideoFrameBytes(
  ffmpeg: string,
  input: string,
  timeSec: number,
  source: VideoSource,
  crop?: VideoCrop,
  options?: { maxBytes?: number; signal?: { child?: ChildProcess; cancelled?: boolean } }
): Promise<Buffer> {
  const maxStdout = options?.maxBytes ?? MAX_FILE_BYTES
  const tryAt = (at: number) => runTool(ffmpeg, extractFrameArgs(input, at, source, crop), {
    timeoutMs: 30_000, maxStdout, signal: options?.signal
  })
  let result = await tryAt(timeSec)
  // Seeking to the exact end timestamp can yield 0 frames on some streams; nudge slightly earlier when that happens.
  if (result.code === 0 && result.stdout.length === 0 && timeSec > 0) {
    result = await tryAt(Math.max(0, timeSec - 0.1))
    if (result.code === 0 && result.stdout.length === 0 && timeSec > 0.5) result = await tryAt(Math.max(0, timeSec - 0.5))
  }
  if (result.code !== 0 || result.stdout.length < 8 || !result.stdout.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('동영상 장면을 추출하지 못했습니다. ' + (result.stderr.split(/\r?\n/).filter(Boolean).at(-1)?.slice(0, 160) ?? ''))
  }
  return result.stdout
}
