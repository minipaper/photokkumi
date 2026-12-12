import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { STUDIO_SIZES, type StudioHardware, type StudioRunProgress, type StudioRunRequest, type StudioRunResult } from '../shared/ai-studio'
import { buildStudioPrompt } from '../shared/studio-prompts'
import { pngSize } from '../shared/video-overlay'
import { readBounded } from './library'
import { ENGINE_BLOCKED, type StudioStore } from './studio-store'

export const STUDIO_STEPS = 4
const RUN_TIMEOUT_MS = 20 * 60_000
const MAX_RESULT_BYTES = 40 * 1024 * 1024
const MAX_LOG_CHARS = 64 * 1024

/** Paths are relative to the ai-studio folder and ASCII, whatever the Windows user folder is called. */
export function studioArgs(request: StudioRunRequest, jobId: string, models: { diffusion: string; llm: string; vae: string }): string[] {
  const { width, height } = STUDIO_SIZES[request.ratio]
  return [
    '--diffusion-model', models.diffusion, '--llm', models.llm, '--vae', models.vae, '-r', `jobs/${jobId}/in.png`, '-p', buildStudioPrompt(request.job),
    '-W', String(width), '-H', String(height), '--steps', String(STUDIO_STEPS), '--cfg-scale', '1.0', '--seed', String(request.seed), '-o', `jobs/${jobId}/out.png`
  ]
}

const plain = (line: string) => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim() // eslint-disable-line no-control-regex
/**
 * Reads the engine's log as it arrives. Model loading draws the same kind of bar as sampling (`| 108/108 - 326.68MB/s`),
 * so steps count only after the "sampling started" line and only with a per-iteration speed.
 */
export class StudioLogReader {
  private rest: Record<string, string> = {}
  private text = ''
  private state: StudioRunProgress
  outOfMemory = false
  constructor(private steps: number, private onProgress: (progress: StudioRunProgress) => void) { this.state = { phase: 'loading', step: 0, steps } }
  /** stdout and stderr keep separate unfinished lines. */
  feed(source: 'stdout' | 'stderr', chunk: string) {
    const lines = ((this.rest[source] ?? '') + chunk).split(/[\r\n]+/)
    this.rest[source] = lines.pop()!.slice(-4096)
    for (const line of lines) this.line(plain(line))
    // A bar is ended by the next one, so look at the unfinished line too.
    this.step(plain(this.rest[source]))
  }
  private line(line: string) {
    if (!line) return
    if (/out ?of ?(device|host|video)? ?memory|bad_alloc|(failed|unable) to (re)?allocate|\balloc\w* .*\bfailed|not enough (memory|vram)/i.test(line) && !/^\[V\] (parse|split prompt) /.test(line)) this.outOfMemory = true
    if (/\bsampling started\b/.test(line)) this.move('drawing', 0)
    else if (this.state.phase === 'drawing' && /\bsample completed\b/.test(line)) this.move('finishing', this.steps)
    if (this.step(line) || /^\|.*\|/.test(line)) return
    this.text = (this.text + line + '\n').slice(-MAX_LOG_CHARS)
  }
  private step(line: string): boolean {
    const match = /\|\s*(\d+)\/(\d+)\s*-\s*[\d.]+\s*(?:s\/it|it\/s)$/.exec(line)
    if (!match || Number(match[2]) !== this.steps || this.state.phase === 'loading') return false
    const step = Math.min(this.steps, Number(match[1]))
    if (step > this.state.step) this.move(step === this.steps ? 'finishing' : 'drawing', step)
    return true
  }
  private move(phase: StudioRunProgress['phase'], step: number) {
    if (phase === this.state.phase && step === this.state.step) return
    this.state = { phase, step, steps: this.steps }
    this.onProgress(this.state)
  }
  /** The engine's own last words: its last error line if any, without level tag and source position. */
  lastLine(): string {
    const lines = [...this.text.split('\n'), ...Object.values(this.rest).map(plain)].filter(Boolean)
    const line = lines.filter(item => item.startsWith('[E]')).at(-1) ?? lines.filter(item => !item.startsWith('[V]')).at(-1) ?? ''
    return line.replace(/^\[[A-Z?]\]\s*/, '').replace(/\s*--- \S+:\d+$/, '').slice(0, 160)
  }
}

function runError(log: StudioLogReader, code: number | null): Error {
  if (log.outOfMemory) return new Error('그래픽카드나 PC 메모리가 부족해 그림을 만들지 못했습니다. 다른 프로그램을 닫고 다시 시도하세요.')
  const status = (code ?? 0) >>> 0
  // NTSTATUS: access denied / a required DLL is missing.
  if (status === 0xc0000022) return new Error(ENGINE_BLOCKED)
  if (status === 0xc0000135) return new Error('AI 실행에 필요한 Windows 구성 요소가 없습니다. 그래픽 드라이버와 Microsoft Visual C++ 재배포 패키지를 설치한 뒤 다시 시도하세요.')
  return new Error(['그림을 만들지 못했습니다.', log.lastLine()].filter(Boolean).join(' '))
}
const launchError = (error: unknown) => ['ENOENT', 'EACCES', 'EPERM', 'UNKNOWN'].includes((error as NodeJS.ErrnoException)?.code ?? '')
  ? new Error(ENGINE_BLOCKED, { cause: error }) : new Error('AI 실행 파일을 시작하지 못했습니다.', { cause: error })

/**
 * Runs the local image engine, one picture at a time (docs/ai-studio.md). `decode` must really decode the PNG and
 * return clean bytes, which also drops the prompt the engine writes into its file.
 */
export class StudioEngine {
  private job: { child?: ChildProcess; cancelled?: boolean } | null = null
  private jobs: string
  private cleaned: Promise<void> | null = null
  constructor(private store: StudioStore, private decode: (png: Uint8Array) => Buffer, private timeoutMs = RUN_TIMEOUT_MS) { this.jobs = join(store.root, 'jobs') }
  get running() { return !!this.job }
  /** Removes job folders a crash left behind; every run waits for it. */
  cleanup(): Promise<void> {
    return this.cleaned ??= fs.rm(this.jobs, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
  }
  cancel() {
    if (!this.job) return
    this.job.cancelled = true
    this.job.child?.kill('SIGKILL')
  }
  /** App exit: no time to wait for the child, and what cannot be removed now goes at the next start. */
  dispose() {
    this.cancel()
    try { rmSync(this.jobs, { recursive: true, force: true }) } catch { /* next start */ }
  }

  async run(request: StudioRunRequest, onProgress: (progress: StudioRunProgress) => void = () => undefined): Promise<StudioRunResult> {
    if (this.job) throw new Error('이미 그림을 만들고 있습니다. 끝난 뒤 다시 시도하세요.')
    const job: { child?: ChildProcess; cancelled?: boolean } = this.job = {}
    const id = randomUUID(), folder = join(this.jobs, id), started = Date.now()
    try {
      await this.cleanup()
      await this.store.ensureReady()
      await fs.mkdir(folder, { recursive: true, mode: 0o700 })
      await fs.writeFile(join(folder, 'in.png'), new Uint8Array(request.png), { flag: 'wx', mode: 0o600 })
      onProgress({ phase: 'loading', step: 0, steps: STUDIO_STEPS })
      const log = new StudioLogReader(STUDIO_STEPS, onProgress)
      const code = await this.launch(job, studioArgs(request, id, { diffusion: this.store.modelPath('diffusion'), llm: this.store.modelPath('llm'), vae: this.store.modelPath('vae') }), log)
      if (job.cancelled) throw new Error('cancelled')
      if (code !== 0) throw runError(log, code)
      const png = await this.result(join(folder, 'out.png'), STUDIO_SIZES[request.ratio], log)
      if (job.cancelled) throw new Error('cancelled')
      return { png, seed: request.seed, elapsedMs: Date.now() - started }
    } catch (error) {
      if (job.cancelled) throw new Error('그림 만들기를 취소했습니다.', { cause: error })
      if (/^E[A-Z]+$/.test(String((error as NodeJS.ErrnoException)?.code))) throw new Error('작업 파일을 만들지 못했습니다. 디스크 여유 공간을 확인하세요.', { cause: error })
      throw error
    } finally {
      await fs.rm(folder, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined)
      this.job = null
    }
  }

  private launch(job: { child?: ChildProcess; cancelled?: boolean }, args: string[], log: StudioLogReader): Promise<number | null> {
    return new Promise((resolve, reject) => {
      if (job.cancelled) { reject(new Error('cancelled')); return }
      const { file, prefix } = this.store.command()
      let child: ReturnType<typeof start>, timedOut = false
      const start = () => spawn(file, [...prefix, ...args], { cwd: this.store.root, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      // Windows reports some refusals by throwing instead of through the error event.
      try { child = job.child = start() } catch (error) { reject(launchError(error)); return }
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, this.timeoutMs)
      for (const source of ['stdout', 'stderr'] as const) child[source].setEncoding('utf8').on('data', (chunk: string) => log.feed(source, chunk))
      child.on('error', error => { clearTimeout(timer); reject(launchError(error)) })
      child.on('close', code => {
        clearTimeout(timer)
        if (timedOut) reject(new Error('그림을 만드는 데 너무 오래 걸려 중단했습니다. 이 PC에서는 사용하기 어려울 수 있습니다.'))
        else resolve(code ?? -1)
      })
    })
  }

  private async result(path: string, expected: { width: number; height: number }, log: StudioLogReader): Promise<Uint8Array> {
    const same = (bytes: Uint8Array) => { const size = pngSize(bytes); return !!size && size.width === expected.width && size.height === expected.height }
    let bytes: Buffer
    try { bytes = await readBounded(path, MAX_RESULT_BYTES) } catch { throw runError(log, 0) }
    if (!same(bytes)) throw new Error('만든 그림의 형식이나 크기가 예상과 다릅니다. 다시 시도하세요.')
    let clean: Buffer
    try { clean = this.decode(bytes) } catch (error) { throw new Error('만든 그림을 읽을 수 없습니다. 다시 시도하세요.', { cause: error }) }
    if (!same(clean)) throw new Error('만든 그림의 형식이나 크기가 예상과 다릅니다. 다시 시도하세요.')
    return new Uint8Array(clean)
  }
}

/** A hint only: without a discrete-class GPU vendor or with under 16 GB RAM (firmware keeps some), pictures may take many minutes. */
export async function studioHardware(totalMemory: number, gpuInfo: () => Promise<unknown>, timeoutMs = 5000): Promise<StudioHardware> {
  if (totalMemory < 15.5 * 1024 ** 3) return 'slow'
  let timer: NodeJS.Timeout | undefined
  try {
    const info = await Promise.race([gpuInfo(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs) })]) as { gpuDevice?: { vendorId?: number }[] } | null
    if (!Array.isArray(info?.gpuDevice)) return 'unknown'
    return info.gpuDevice.some(device => device?.vendorId === 0x10de || device?.vendorId === 0x1002) ? 'good' : 'slow'
  } catch { return 'unknown' }
  finally { clearTimeout(timer) }
}
