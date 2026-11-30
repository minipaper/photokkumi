import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  AI_MODEL_IDS,
  AI_MODEL_SPECS,
  isAllowedModelUrl,
  validAiModelId,
  type AiModelId,
  type AiModelInfo,
  type AiModelProgress,
  type AiModelSpec
} from '../shared/ai-models'

export type AiModelSpecOverrides = Partial<Record<AiModelId, Partial<Pick<AiModelSpec, 'url' | 'bytes' | 'sha256'>>>>

const MAX_REDIRECTS = 5
const PROGRESS_INTERVAL_MS = 100

/**
 * Manages on-demand local ONNX models under `<userData>/models/`.
 * Downloads happen strictly in the main process with host allowlist validation,
 * exact byte-limit enforcement, streaming SHA-256 verification, and atomic rename.
 */
export class AiModelStore {
  private readonly dir: string
  private readonly specs: Record<AiModelId, AiModelSpec>
  private readonly allowLoopback: boolean
  private readonly active = new Map<AiModelId, AbortController>()

  constructor(userDataDir: string, options?: { overrides?: AiModelSpecOverrides; allowLoopback?: boolean }) {
    this.dir = join(userDataDir, 'models')
    this.allowLoopback = !!options?.allowLoopback
    this.specs = {
      lama: { ...AI_MODEL_SPECS.lama, ...(options?.overrides?.lama ?? {}) },
      ormbg: { ...AI_MODEL_SPECS.ormbg, ...(options?.overrides?.ormbg ?? {}) },
      esdnet: { ...AI_MODEL_SPECS.esdnet, ...(options?.overrides?.esdnet ?? {}) }
    }
  }

  spec(id: AiModelId): AiModelSpec {
    return this.specs[id]
  }

  filePath(id: AiModelId): string {
    if (!validAiModelId(id)) throw new Error('지원하지 않는 AI 모델입니다.')
    return join(this.dir, this.specs[id].filename)
  }

  async status(): Promise<AiModelInfo[]> {
    const results: AiModelInfo[] = []
    for (const id of AI_MODEL_IDS) {
      const spec = this.specs[id]
      let installed = false
      let installedBytes = 0
      try {
        const info = await stat(this.filePath(id))
        if (info.isFile() && info.size === spec.bytes) {
          installed = true
          installedBytes = info.size
        }
      } catch {
        // Not downloaded yet.
      }
      results.push({
        id,
        name: spec.name,
        featureLabel: spec.featureLabel,
        license: spec.license,
        bytes: spec.bytes,
        installed,
        installedBytes,
        downloading: this.active.has(id)
      })
    }
    return results
  }

  async readModelBytes(id: AiModelId): Promise<Uint8Array | null> {
    if (!validAiModelId(id)) return null
    const spec = this.specs[id]
    try {
      const target = this.filePath(id)
      const info = await stat(target)
      if (!info.isFile() || info.size !== spec.bytes) return null
      return new Uint8Array(await readFile(target))
    } catch {
      return null
    }
  }

  cancel(id: AiModelId): void {
    const controller = this.active.get(id)
    if (controller) controller.abort()
  }

  cancelAll(): void {
    for (const controller of this.active.values()) controller.abort()
    this.active.clear()
  }

  async remove(id: AiModelId): Promise<AiModelInfo[]> {
    if (!validAiModelId(id)) throw new Error('지원하지 않는 AI 모델입니다.')
    if (this.active.has(id)) throw new Error('모델 다운로드 중에는 삭제할 수 없습니다. 먼저 취소하세요.')
    try {
      await unlink(this.filePath(id))
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw new Error('모델 파일을 삭제하지 못했습니다.', { cause: error })
      }
    }
    return this.status()
  }

  async download(id: AiModelId, onProgress?: (progress: AiModelProgress) => void): Promise<AiModelInfo[]> {
    if (!validAiModelId(id)) throw new Error('지원하지 않는 AI 모델입니다.')
    if (this.active.has(id)) throw new Error('이미 이 모델을 다운로드하고 있습니다.')
    const spec = this.specs[id]
    if (!isAllowedModelUrl(spec.url, this.allowLoopback)) {
      throw new Error('허용되지 않은 모델 다운로드 주소입니다.')
    }

    await mkdir(this.dir, { recursive: true })
    const controller = new AbortController()
    this.active.set(id, controller)
    const tmpPath = join(this.dir, `.${id}-${randomUUID()}.tmp`)

    try {
      const response = await this.fetchAllowed(spec.url, controller.signal)
      const headerLength = Number(response.headers.get('content-length') || 0)
      if (headerLength > 0 && headerLength !== spec.bytes) {
        throw new Error('모델 파일 크기가 예상과 다릅니다. 다운로드를 중단했습니다.')
      }
      if (!response.body) throw new Error('모델 응답 스트림을 읽지 못했습니다.')

      const hash = createHash('sha256')
      const out = createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 })
      const reader = response.body.getReader()
      let received = 0
      let lastReport = 0

      onProgress?.({ id, received: 0, total: spec.bytes, ratio: 0, phase: 'downloading' })

      const writeChunk = (chunk: Uint8Array) => new Promise<void>((resolve, reject) => {
        if (out.write(chunk)) { resolve(); return }
        out.once('drain', resolve)
        out.once('error', reject)
      })

      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value || !value.byteLength) continue
          received += value.byteLength
          if (received > spec.bytes) {
            throw new Error('모델 파일이 허용된 크기를 초과해 중단했습니다.')
          }
          hash.update(value)
          await writeChunk(value)
          const now = Date.now()
          if (now - lastReport >= PROGRESS_INTERVAL_MS || received === spec.bytes) {
            lastReport = now
            onProgress?.({
              id,
              received,
              total: spec.bytes,
              ratio: Math.min(1, received / spec.bytes),
              phase: 'downloading'
            })
          }
        }
        await new Promise<void>((resolve, reject) => {
          out.once('error', reject)
          out.end(() => resolve())
        })
      } catch (error) {
        await reader.cancel().catch(() => undefined)
        if (!out.closed) {
          await new Promise<void>(resolve => {
            out.once('close', () => resolve())
            out.once('error', () => resolve())
            out.destroy()
          })
        }
        throw error
      }

      if (controller.signal.aborted) {
        throw new Error('모델 다운로드가 취소되었습니다.')
      }

      onProgress?.({ id, received, total: spec.bytes, ratio: 1, phase: 'verifying' })

      if (received !== spec.bytes) {
        throw new Error('모델 다운로드가 불완전합니다. 네트워크 상태를 확인한 뒤 다시 시도하세요.')
      }

      const digest = hash.digest('hex')
      if (digest !== spec.sha256.toLowerCase()) {
        throw new Error('모델 무결성(SHA-256) 검증에 실패했습니다. 기존 파일은 변경되지 않았습니다.')
      }

      await rename(tmpPath, this.filePath(id))
      return this.status()
    } catch (error) {
      await unlink(tmpPath).catch(() => undefined)
      if (controller.signal.aborted) {
        throw new Error('모델 다운로드가 취소되었습니다.', { cause: error })
      }
      if (error instanceof Error) throw error
      throw new Error('모델 다운로드에 실패했습니다.', { cause: error })
    } finally {
      this.active.delete(id)
    }
  }

  private async fetchAllowed(initialUrl: string, signal: AbortSignal): Promise<Response> {
    let currentUrl = initialUrl
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isAllowedModelUrl(currentUrl, this.allowLoopback)) {
        throw new Error('허용되지 않은 리다이렉트 주소여서 다운로드를 차단했습니다.')
      }
      const response = await fetch(currentUrl, { redirect: 'manual', signal })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        if (!location) throw new Error('잘못된 리다이렉트 응답입니다.')
        currentUrl = new URL(location, currentUrl).href
        continue
      }
      if (!response.ok) {
        throw new Error(`모델 서버 응답 오류 (HTTP ${response.status})`)
      }
      return response
    }
    throw new Error('리다이렉트 횟수가 너무 많아 다운로드를 중단했습니다.')
  }
}
