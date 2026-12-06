import { applyAdjustments, isNeutral, type Adjustments } from '../shared/filters'

export type PhotoSource = ImageBitmap | HTMLCanvasElement

let worker: Worker | null = null
let workerIdleTimer: number | null = null
let nextRequestId = 1
const pending = new Map<number, { resolve(buffer: ArrayBuffer): void; reject(reason: unknown): void }>()

function clearWorker() {
  if (workerIdleTimer !== null) { window.clearTimeout(workerIdleTimer); workerIdleTimer = null }
  if (worker) { worker.terminate(); worker = null }
  for (const item of pending.values()) item.reject(new Error('filter worker reset'))
  pending.clear()
}

function scheduleIdleCleanup() {
  if (workerIdleTimer !== null) window.clearTimeout(workerIdleTimer)
  workerIdleTimer = window.setTimeout(() => {
    if (pending.size === 0) clearWorker()
  }, 60_000)
}

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null
  if (!worker) {
    try {
      worker = new Worker(new URL('./filter-worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (event: MessageEvent<{ id: number; buffer?: ArrayBuffer; error?: boolean }>) => {
        const entry = pending.get(event.data.id)
        if (!entry) return
        pending.delete(event.data.id)
        if (event.data.buffer && !event.data.error) entry.resolve(event.data.buffer)
        else entry.reject(new Error('filter worker failed'))
        if (pending.size === 0) scheduleIdleCleanup()
      }
      worker.onerror = () => clearWorker()
    } catch {
      return null
    }
  }
  if (workerIdleTimer !== null) { window.clearTimeout(workerIdleTimer); workerIdleTimer = null }
  return worker
}

/** Runs `applyAdjustments` off the main thread using a Transferable buffer; falls back synchronously if Worker is unavailable. */
export async function applyAdjustmentsAsync(data: Uint8ClampedArray<ArrayBuffer>, adjust: Adjustments): Promise<Uint8ClampedArray<ArrayBuffer>> {
  if (isNeutral(adjust)) return data
  const active = getWorker()
  if (!active) {
    applyAdjustments(data, adjust)
    return data
  }
  const id = nextRequestId++
  // Copy only when data is a slice of a larger ArrayBuffer; normal ImageData.data owns its full buffer (zero-copy transfer).
  const owned = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
    ? data.buffer
    : data.slice().buffer
  try {
    const result = await new Promise<ArrayBuffer>((resolve, reject) => {
      pending.set(id, { resolve, reject })
      active.postMessage({ id, buffer: owned, adjust }, [owned])
    })
    return new Uint8ClampedArray(result)
  } catch {
    // Buffer may have been detached if transfer succeeded before error; caller handles fallback.
    throw new Error('워커 보정 처리에 실패했습니다.')
  }
}

/**
 * Draws the photo with adjustments applied synchronously. `maxSide` produces a reduced copy for fast live preview;
 * without it the result is full resolution (logical photo pixels) for export and region patches.
 * Returns null for neutral adjustments so callers keep using the original bitmap untouched.
 */
export function renderAdjusted(photo: PhotoSource, adjust: Adjustments, maxSide?: number): HTMLCanvasElement | null {
  if (isNeutral(adjust)) return null
  const factor = maxSide ? Math.min(1, maxSide / Math.max(photo.width, photo.height)) : 1
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(photo.width * factor)); canvas.height = Math.max(1, Math.round(photo.height * factor))
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('보정용 Canvas를 만들 수 없습니다.')
  context.imageSmoothingQuality = 'high'
  context.drawImage(photo, 0, 0, canvas.width, canvas.height)
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
  applyAdjustments(pixels.data, adjust)
  context.putImageData(pixels, 0, 0)
  return canvas
}

/**
 * Offloads the per-pixel adjustment loop to a Web Worker so full-resolution (up to 16MP) preview recalculations
 * never freeze the UI thread. Automatically falls back to synchronous rendering on worker failure.
 */
export async function renderAdjustedAsync(
  photo: PhotoSource,
  adjust: Adjustments,
  maxSide?: number,
  signal?: { aborted: boolean }
): Promise<HTMLCanvasElement | null> {
  if (isNeutral(adjust)) return null
  const factor = maxSide ? Math.min(1, maxSide / Math.max(photo.width, photo.height)) : 1
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(photo.width * factor))
  canvas.height = Math.max(1, Math.round(photo.height * factor))
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('보정용 Canvas를 만들 수 없습니다.')
  context.imageSmoothingQuality = 'high'
  context.drawImage(photo, 0, 0, canvas.width, canvas.height)
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
  try {
    const out = await applyAdjustmentsAsync(pixels.data, adjust)
    if (signal?.aborted) { releaseCanvas(canvas); return null }
    context.putImageData(new ImageData(out, canvas.width, canvas.height), 0, 0)
    return canvas
  } catch {
    releaseCanvas(canvas)
    if (signal?.aborted) return null
    return renderAdjusted(photo, adjust, maxSide)
  }
}

export function releaseCanvas(canvas: HTMLCanvasElement | null | undefined) { if (canvas) { canvas.width = 0; canvas.height = 0 } }
