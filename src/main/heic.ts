import { cpus } from 'node:os'
import { Worker } from 'node:worker_threads'

/**
 * HEIC (iPhone) photos: Chromium cannot decode HEVC images, so the main process decodes them with libheif (WASM, LGPL-3.0)
 * in worker threads and hands the editor an ordinary JPEG. See docs/heic.md.
 */
export interface DecodedHeic {
  width: number; height: number
  /** width × height × 4 bytes in the platform bitmap order nativeImage expects (BGRA, premultiplied alpha). */
  pixels: Uint8Array
  alpha: boolean
  /** Embedded ICC profile (iPhone: Display P3), carried into the JPEG so Chromium color-manages it like an iPhone JPG. */
  icc?: Uint8Array
}
export interface InspectedHeic {
  width: number; height: number
  alpha: boolean
  /** Embedded HEIF thumbnail in BGRA premultiplied order (already oriented), when present. */
  thumbnail?: { width: number; height: number; pixels: Uint8Array }
}
export const HEIC_EXTENSIONS = ['.heic', '.heif']
/** Decode limits before the full image is decoded (iPhone 48MP HEIF is 8064×6048). */
export const MAX_HEIC_PIXELS = 50_000_000
export const MAX_HEIC_SIDE = 16384
/** Full HEIC decodes above this size recycle their worker immediately to release large WASM heaps. */
const RECYCLE_DECODE_PIXELS = 12_000_000
const HEVC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx'])

/** An ISO-BMFF file whose ftyp box names an HEVC image brand (major or compatible). AVIF and others stay unsupported. */
export function isHeic(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false
  const text = (from: number) => String.fromCharCode(bytes[from], bytes[from + 1], bytes[from + 2], bytes[from + 3])
  if (text(4) !== 'ftyp') return false
  const size = Math.min(((bytes[0] << 24) >>> 0) + (bytes[1] << 16) + (bytes[2] << 8) + bytes[3], bytes.length, 256)
  if (HEVC_BRANDS.has(text(8))) return true
  for (let at = 16; at + 4 <= size; at += 4) if (HEVC_BRANDS.has(text(at))) return true
  return false
}

/** The largest size with the same shape inside the pixel and side limits (whole pixels, never enlarged). */
export function fitPixels(width: number, height: number, maxPixels: number, maxSide: number) {
  const scale = Math.min(1, Math.sqrt(maxPixels / (width * height)), maxSide / width, maxSide / height)
  if (scale === 1) return { width, height }
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) }
}

/** Inserts an ICC profile as APP2 ICC_PROFILE segments right after SOI/JFIF, as cameras do. */
export function withIccProfile(jpeg: Buffer, icc?: Uint8Array): Buffer {
  const chunk = 65519 // 65535 − 2 length bytes − 14 header bytes
  if (!icc?.length || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg
  const count = Math.ceil(icc.length / chunk)
  if (count > 255) return jpeg
  let at = 2
  if (jpeg[2] === 0xff && jpeg[3] === 0xe0) at = 4 + jpeg.readUInt16BE(4)
  const segments: Buffer[] = []
  for (let index = 0; index < count; index++) {
    const data = icc.subarray(index * chunk, (index + 1) * chunk)
    const header = Buffer.alloc(18)
    header.writeUInt16BE(0xffe2, 0); header.writeUInt16BE(data.length + 16, 2)
    header.write('ICC_PROFILE\0', 4, 'latin1'); header[16] = index + 1; header[17] = count
    segments.push(header, Buffer.from(data))
  }
  return Buffer.concat([jpeg.subarray(0, at), ...segments, jpeg.subarray(at)])
}

type HeicWorkerOp = 'decode' | 'inspect'
type HeicWorkerResponse =
  | { id: number; ok: true; value: DecodedHeic | InspectedHeic }
  | { id: number; ok: false; error: string }

interface PoolTask {
  op: HeicWorkerOp
  bytes: Uint8Array
  timeoutMs: number
  resolve: (value: DecodedHeic | InspectedHeic) => void
  reject: (error: Error) => void
}

interface PoolSlot {
  worker: Worker
  busy: boolean
  idleTimer?: ReturnType<typeof setTimeout>
  current?: {
    id: number
    op: HeicWorkerOp
    timer: ReturnType<typeof setTimeout>
    resolve: (value: DecodedHeic | InspectedHeic) => void
    reject: (error: Error) => void
  }
}

class WorkerLane {
  private slots = new Set<PoolSlot>()
  private queue: PoolTask[] = []
  private nextId = 1
  private closed = false

  constructor(private workerFile: string, private maxWorkers: number, private idleMs: number, private recycleLargeDecode: boolean) {}

  run<T extends DecodedHeic | InspectedHeic>(op: HeicWorkerOp, bytes: Uint8Array, timeoutMs: number): Promise<T> {
    if (this.closed) return Promise.reject(new Error('HEIC 변환기가 종료되었습니다.'))
    return new Promise<T>((resolve, reject) => {
      this.queue.push({ op, bytes, timeoutMs, resolve: resolve as (v: DecodedHeic | InspectedHeic) => void, reject })
      this.pump()
    })
  }

  async close(): Promise<void> {
    this.closed = true
    const queued = this.queue.splice(0)
    for (const task of queued) task.reject(new Error('HEIC 변환기가 종료되었습니다.'))
    const terminations: Promise<number>[] = []
    for (const slot of [...this.slots]) {
      terminations.push(this.destroySlot(slot, new Error('HEIC 변환기가 종료되었습니다.')))
    }
    await Promise.allSettled(terminations)
  }

  private pump() {
    while (this.queue.length > 0 && !this.closed) {
      let slot: PoolSlot | undefined
      for (const candidate of this.slots) {
        if (!candidate.busy) { slot = candidate; break }
      }
      if (!slot) {
        if (this.slots.size >= this.maxWorkers) return
        slot = this.spawnSlot()
      }
      const task = this.queue.shift()!
      this.dispatch(slot, task)
    }
  }

  private spawnSlot(): PoolSlot {
    const worker = new Worker(this.workerFile)
    const slot: PoolSlot = { worker, busy: false }
    this.slots.add(slot)
    worker.on('message', (message: HeicWorkerResponse) => {
      const current = slot.current
      if (!current || message.id !== current.id) return
      slot.current = undefined
      clearTimeout(current.timer)
      const shouldRecycle = this.recycleLargeDecode && current.op === 'decode' && message.ok
        && (message.value.width * message.value.height > RECYCLE_DECODE_PIXELS)
      if (shouldRecycle) {
        void this.destroySlot(slot)
      } else {
        slot.busy = false
        this.armIdle(slot)
      }
      if (message.ok) current.resolve(message.value)
      else current.reject(new Error(message.error))
      this.pump()
    })
    worker.on('error', () => {
      void this.destroySlot(slot, new Error('HEIC 사진을 읽지 못했습니다.'))
      this.pump()
    })
    worker.on('exit', () => {
      void this.destroySlot(slot, new Error('HEIC 사진을 읽지 못했습니다.'))
      this.pump()
    })
    return slot
  }

  private dispatch(slot: PoolSlot, task: PoolTask) {
    if (slot.idleTimer) { clearTimeout(slot.idleTimer); slot.idleTimer = undefined }
    slot.busy = true
    const id = this.nextId++
    const timer = setTimeout(() => {
      void this.destroySlot(slot, new Error('HEIC 사진 변환 시간이 너무 오래 걸립니다.'))
      this.pump()
    }, task.timeoutMs)
    slot.current = { id, op: task.op, timer, resolve: task.resolve, reject: task.reject }
    slot.worker.postMessage({ id, op: task.op, bytes: task.bytes })
  }

  private armIdle(slot: PoolSlot) {
    if (slot.idleTimer) clearTimeout(slot.idleTimer)
    slot.idleTimer = setTimeout(() => {
      if (!slot.busy) void this.destroySlot(slot)
    }, this.idleMs)
    slot.idleTimer.unref?.()
  }

  private destroySlot(slot: PoolSlot, error?: Error): Promise<number> {
    if (!this.slots.delete(slot)) return Promise.resolve(0)
    if (slot.idleTimer) { clearTimeout(slot.idleTimer); slot.idleTimer = undefined }
    const current = slot.current
    slot.current = undefined
    slot.busy = true
    if (current) {
      clearTimeout(current.timer)
      current.reject(error ?? new Error('HEIC 사진을 읽지 못했습니다.'))
    }
    return slot.worker.terminate().catch(() => 0)
  }
}

/**
 * Reusable HEIC worker pool with separate lanes for fast header/thumbnail inspection (parallel, low memory)
 * and full HEVC pixel decoding (bounded concurrency, recycles workers after >12MP decodes to release WASM memory).
 */
export class HeicWorkerPool {
  private inspectLane: WorkerLane
  private decodeLane: WorkerLane

  constructor(workerFile: string, options?: { maxInspectWorkers?: number; maxDecodeWorkers?: number; idleMs?: number }) {
    const cores = Math.max(1, cpus().length)
    const maxInspect = options?.maxInspectWorkers ?? Math.min(4, Math.max(2, Math.floor(cores / 2)))
    const maxDecode = options?.maxDecodeWorkers ?? Math.min(2, Math.max(1, Math.floor(cores / 4)))
    const idleMs = options?.idleMs ?? 15_000
    this.inspectLane = new WorkerLane(workerFile, maxInspect, idleMs, false)
    this.decodeLane = new WorkerLane(workerFile, maxDecode, Math.min(idleMs, 10_000), true)
  }

  inspect(bytes: Uint8Array, timeoutMs = 30_000): Promise<InspectedHeic> {
    return this.inspectLane.run<InspectedHeic>('inspect', bytes, timeoutMs)
  }

  decode(bytes: Uint8Array, timeoutMs = 120_000): Promise<DecodedHeic> {
    return this.decodeLane.run<DecodedHeic>('decode', bytes, timeoutMs)
  }

  async close(): Promise<void> {
    await Promise.all([this.inspectLane.close(), this.decodeLane.close()])
  }
}

/** Decodes in a fresh worker so a large decode never blocks the window and its WASM memory is released afterwards. */
export function decodeHeicInWorker(workerFile: string, bytes: Uint8Array, timeoutMs = 120_000): Promise<DecodedHeic> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerFile)
    let settled = false
    const finish = (error: Error | null, value?: DecodedHeic) => {
      if (settled) return
      settled = true; clearTimeout(timer); void worker.terminate()
      if (error) reject(error); else resolve(value!)
    }
    const timer = setTimeout(() => finish(new Error('HEIC 사진 변환 시간이 너무 오래 걸립니다.')), timeoutMs)
    worker.once('message', (message: { ok: true; value: DecodedHeic } | { ok: false; error: string }) => {
      if (message.ok) finish(null, message.value); else finish(new Error(message.error))
    })
    worker.once('error', () => finish(new Error('HEIC 사진을 읽지 못했습니다.')))
    worker.once('exit', () => finish(new Error('HEIC 사진을 읽지 못했습니다.')))
    worker.postMessage({ id: 1, op: 'decode', bytes })
  })
}
