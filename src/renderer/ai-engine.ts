import type { AiModelId } from '../shared/ai-models'
import {
  DEFAULT_DEMOIRE_MAX_SIDE,
  DemoireAccumulator,
  ESDNET_SINGLE_PASS_MAX_PIXELS,
  ESDNET_TILE_OVERLAP,
  ESDNET_TILE_SIZE,
  LAMA_INPUT_SIZE,
  MAX_AI_LAYER_PIXELS,
  ORMBG_INPUT_SIZE,
  applyDemoireColorFix,
  applyDemoireResidual,
  buildFeatheredInpaintRgba,
  cropPaddedDemoireRgba,
  padRgbaForDemoire,
  planDemoireTiles,
  planDemoireWorkSize,
  planInpaintPatch,
  type BrushStroke,
  type DemoireMaxSide,
  type InpaintPatch
} from '../shared/ai-edit'

type WorkerReply =
  | { id: number; ok: true; kind: 'inpaint'; rgba: ArrayBuffer }
  | { id: number; ok: true; kind: 'matte'; alpha: ArrayBuffer }
  | { id: number; ok: true; kind: 'demoire'; rgba: ArrayBuffer }
  | { id: number; ok: true; kind: 'reset' }
  | { id: number; ok: false; error: string }

export interface AiLayerEntry {
  bitmap: ImageBitmap
  width: number
  height: number
}

let worker: Worker | null = null
let idleTimer = 0
let nextId = 1
const pending = new Map<number, { resolve(reply: WorkerReply): void; reject(error: Error): void }>()

const IDLE_SHUTDOWN_MS = 90_000

export function stopAiWorker(): void {
  window.clearTimeout(idleTimer)
  worker?.terminate()
  worker = null
  for (const job of pending.values()) job.reject(new Error('AI 작업이 중단되었습니다.'))
  pending.clear()
}

export async function resetAiModelSession(modelId?: AiModelId): Promise<void> {
  if (!worker) return
  try {
    await callWorker({ kind: 'reset', modelId })
  } catch {
    stopAiWorker()
  }
}

function ensureWorker(): Worker {
  if (worker) return worker
  const created = new Worker(new URL('./ai-worker.ts', import.meta.url), { type: 'module' })
  created.onmessage = (event: MessageEvent<WorkerReply>) => {
    const job = pending.get(event.data.id)
    if (!job) return
    pending.delete(event.data.id)
    if (event.data.ok) job.resolve(event.data)
    else job.reject(new Error(event.data.error || 'AI 처리에 실패했습니다.'))
  }
  created.onerror = () => stopAiWorker()
  worker = created
  return created
}

function callWorker(
  payload:
    | { kind: 'inpaint'; image: ArrayBuffer; mask: ArrayBuffer; size: number }
    | { kind: 'matte'; image: ArrayBuffer; size: number }
    | { kind: 'demoire'; image: ArrayBuffer; width: number; height: number }
    | { kind: 'reset'; modelId?: AiModelId },
  transfer: Transferable[] = []
): Promise<WorkerReply> {
  window.clearTimeout(idleTimer)
  const active = ensureWorker()
  const id = nextId++
  return new Promise<WorkerReply>((resolve, reject) => {
    pending.set(id, { resolve, reject })
    active.postMessage({ ...payload, id }, transfer)
  }).finally(() => {
    idleTimer = window.setTimeout(stopAiWorker, IDLE_SHUTDOWN_MS)
  })
}

function drawBrushMask(
  strokes: readonly BrushStroke[],
  patch: { x: number; y: number; width: number; height: number },
  size: number
): Uint8ClampedArray {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('마스크 캔버스를 만들 수 없습니다.')
  ctx.clearRect(0, 0, size, size)
  const sx = size / patch.width
  const sy = size / patch.height
  const scaleAvg = (sx + sy) / 2

  ctx.strokeStyle = '#ffffff'
  ctx.fillStyle = '#ffffff'
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  for (const stroke of strokes) {
    if (!stroke.points.length) continue
    // Slight dilation (+3px in 512 space) covers fringe around brushed object edges.
    const r = Math.max(2, stroke.radius * scaleAvg + 3)
    if (stroke.points.length === 1) {
      ctx.beginPath()
      ctx.arc((stroke.points[0].x - patch.x) * sx, (stroke.points[0].y - patch.y) * sy, r, 0, Math.PI * 2)
      ctx.fill()
      continue
    }
    ctx.lineWidth = r * 2
    ctx.beginPath()
    ctx.moveTo((stroke.points[0].x - patch.x) * sx, (stroke.points[0].y - patch.y) * sy)
    for (let i = 1; i < stroke.points.length; i++) {
      ctx.lineTo((stroke.points[i].x - patch.x) * sx, (stroke.points[i].y - patch.y) * sy)
    }
    ctx.stroke()
  }

  const pixels = ctx.getImageData(0, 0, size, size).data
  const alpha = new Uint8ClampedArray(size * size)
  for (let i = 0; i < alpha.length; i++) {
    alpha[i] = pixels[i * 4 + 3] > 24 ? 255 : 0
  }
  canvas.width = 0
  canvas.height = 0
  return alpha
}

/**
 * Runs local LaMa object removal on a context-padded 512×512 patch around the brushed area.
 * Returns a non-destructive feathered ImageBitmap patch that preserves untouched pixels outside the brush.
 */
export async function runAiInpaint(
  source: CanvasImageSource & { width: number; height: number },
  strokes: readonly BrushStroke[]
): Promise<{ patch: InpaintPatch; layer: AiLayerEntry }> {
  const rect = planInpaintPatch(strokes, { width: source.width, height: source.height }, LAMA_INPUT_SIZE)
  if (!rect) throw new Error('지울 영역을 브러시로 먼저 칠해 주세요.')

  const size = LAMA_INPUT_SIZE
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('AI 지우개 캔버스를 만들 수 없습니다.')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, rect.x, rect.y, rect.width, rect.height, 0, 0, size, size)
  const imagePixels = new Uint8ClampedArray(ctx.getImageData(0, 0, size, size).data)
  canvas.width = 0
  canvas.height = 0

  const maskAlpha = drawBrushMask(strokes, rect, size)
  const maskCopy = new Uint8ClampedArray(maskAlpha)
  const reply = await callWorker(
    { kind: 'inpaint', image: imagePixels.buffer, mask: maskCopy.buffer, size },
    [imagePixels.buffer, maskCopy.buffer]
  )
  if (!reply.ok || reply.kind !== 'inpaint') throw new Error('AI 지우개 처리에 실패했습니다.')

  const feathered = buildFeatheredInpaintRgba(new Uint8ClampedArray(reply.rgba), maskAlpha, size, size, 6)
  const bitmap = await createImageBitmap(new ImageData(new Uint8ClampedArray(feathered), size, size))
  const layerId = crypto.randomUUID()
  const patch: InpaintPatch = {
    id: crypto.randomUUID(),
    layerId,
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
    width: rect.width,
    height: rect.height,
    rotation: 0
  }
  return { patch, layer: { bitmap, width: size, height: size } }
}

/**
 * Runs local ORMBG background removal at 1024×1024 and returns an alpha matte ImageBitmap
 * (matching the source aspect ratio, capped at 1024px long side) ready for non-destructive compositing.
 */
export async function runAiBackgroundMatte(
  source: CanvasImageSource & { width: number; height: number }
): Promise<{ matteId: string; layer: AiLayerEntry }> {
  const size = ORMBG_INPUT_SIZE
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('AI 배경 제거 캔버스를 만들 수 없습니다.')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, source.width, source.height, 0, 0, size, size)
  const imagePixels = new Uint8ClampedArray(ctx.getImageData(0, 0, size, size).data)
  canvas.width = 0
  canvas.height = 0

  const reply = await callWorker(
    { kind: 'matte', image: imagePixels.buffer, size },
    [imagePixels.buffer]
  )
  if (!reply.ok || reply.kind !== 'matte') throw new Error('AI 배경 제거에 실패했습니다.')

  const alpha = new Uint8ClampedArray(reply.alpha)
  const matteRgba = new Uint8ClampedArray(size * size * 4)
  for (let i = 0; i < alpha.length; i++) {
    const o = i * 4
    matteRgba[o] = 255
    matteRgba[o + 1] = 255
    matteRgba[o + 2] = 255
    matteRgba[o + 3] = alpha[i]
  }
  const rawMatte = await createImageBitmap(new ImageData(matteRgba, size, size))
  // Preserve source aspect ratio while keeping memory small (≤1024px long side).
  const scale = Math.min(1, size / Math.max(source.width, source.height))
  const outW = Math.max(1, Math.round(source.width * scale))
  const outH = Math.max(1, Math.round(source.height * scale))
  try {
    const matte = await createImageBitmap(rawMatte, { resizeWidth: outW, resizeHeight: outH, resizeQuality: 'high' })
    return { matteId: crypto.randomUUID(), layer: { bitmap: matte, width: outW, height: outH } }
  } finally {
    rawMatte.close()
  }
}

/**
 * Produces a transparent cutout ImageBitmap from a source photo and its ORMBG alpha matte.
 * Used by PictureImport to extract real-world subjects directly into stickers / 내 캐릭터.
 */
export async function applyMatteToBitmap(source: ImageBitmap, matte: ImageBitmap): Promise<ImageBitmap> {
  const canvas = new OffscreenCanvas(source.width, source.height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('배경 제거 결과를 합성할 수 없습니다.')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(matte, 0, 0, source.width, source.height)
  const result = canvas.transferToImageBitmap()
  canvas.width = 0
  canvas.height = 0
  return result
}

export class DemoireCancelledError extends Error {
  constructor() {
    super('모아레 지우기를 취소했습니다.')
    this.name = 'DemoireCancelledError'
  }
}

export interface RunDemoireOptions {
  maxLongSide?: DemoireMaxSide
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
}

function readCanvasRgba(
  source: CanvasImageSource & { width: number; height: number },
  targetWidth: number,
  targetHeight: number
): Uint8ClampedArray {
  const canvas = document.createElement('canvas')
  canvas.width = targetWidth
  canvas.height = targetHeight
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('모아레 처리 캔버스를 만들 수 없습니다.')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, source.width, source.height, 0, 0, targetWidth, targetHeight)
  const data = new Uint8ClampedArray(ctx.getImageData(0, 0, targetWidth, targetHeight).data)
  canvas.width = 0
  canvas.height = 0
  return data
}

/**
 * Runs local ESDNet moire removal at working resolution (default max 1024px long side),
 * applies low-frequency color preservation, and restores full original resolution via
 * bilinear residual upsampling (keeping original sharp text strokes untouched).
 */
export async function runAiDemoire(
  source: CanvasImageSource & { width: number; height: number },
  options: RunDemoireOptions = {}
): Promise<{ layerId: string; layer: AiLayerEntry }> {
  const { width, height } = source
  if (width <= 0 || height <= 0) throw new Error('유효하지 않은 사진 크기입니다.')
  if (width * height > MAX_AI_LAYER_PIXELS) {
    throw new Error('사진 해상도가 너무 커서 모아레 지우기 메모리 한도를 초과합니다.')
  }

  const { maxLongSide = DEFAULT_DEMOIRE_MAX_SIDE, signal, onProgress } = options
  if (signal?.aborted) throw new DemoireCancelledError()

  const work = planDemoireWorkSize(width, height, maxLongSide)
  const useSinglePass = work.width * work.height <= ESDNET_SINGLE_PASS_MAX_PIXELS
  const tiles = useSinglePass
    ? planDemoireTiles(work.width, work.height, Math.max(work.width, work.height), 0)
    : planDemoireTiles(work.width, work.height, ESDNET_TILE_SIZE, ESDNET_TILE_OVERLAP)
  if (!tiles.length) throw new Error('모아레 처리 타일을 계산할 수 없습니다.')

  const onAbort = () => { stopAiWorker() }
  signal?.addEventListener('abort', onAbort, { once: true })

  const workCanvas = document.createElement('canvas')
  workCanvas.width = work.width
  workCanvas.height = work.height
  const workCtx = workCanvas.getContext('2d', { willReadFrequently: true })
  if (!workCtx) {
    signal?.removeEventListener('abort', onAbort)
    throw new Error('모아레 처리 캔버스를 만들 수 없습니다.')
  }
  workCtx.imageSmoothingEnabled = true
  workCtx.imageSmoothingQuality = 'high'
  workCtx.drawImage(source, 0, 0, width, height, 0, 0, work.width, work.height)
  const inLowRgba = new Uint8ClampedArray(workCtx.getImageData(0, 0, work.width, work.height).data)

  const accumulator = new DemoireAccumulator(work.width, work.height, useSinglePass ? 0 : ESDNET_TILE_OVERLAP)
  onProgress?.(0, tiles.length)

  try {
    for (let i = 0; i < tiles.length; i++) {
      if (signal?.aborted) throw new DemoireCancelledError()
      const tile = tiles[i]
      const rawRgba = workCtx.getImageData(tile.x, tile.y, tile.width, tile.height).data
      const padded = padRgbaForDemoire(rawRgba, tile.width, tile.height, tile)
      let reply: WorkerReply
      try {
        reply = await callWorker(
          { kind: 'demoire', image: padded.buffer, width: tile.paddedWidth, height: tile.paddedHeight },
          [padded.buffer]
        )
      } catch (error) {
        if (signal?.aborted) throw new DemoireCancelledError()
        throw error
      }
      if (signal?.aborted) throw new DemoireCancelledError()
      if (!reply.ok || reply.kind !== 'demoire') throw new Error('모아레 지우기에 실패했습니다.')
      const cropped = cropPaddedDemoireRgba(new Uint8ClampedArray(reply.rgba), tile)
      accumulator.addTile(tile, cropped)
      onProgress?.(i + 1, tiles.length)
    }
  } finally {
    signal?.removeEventListener('abort', onAbort)
    workCanvas.width = 0
    workCanvas.height = 0
  }

  if (signal?.aborted) throw new DemoireCancelledError()
  const outLowRgba = accumulator.finish()
  const fixLowRgba = applyDemoireColorFix(inLowRgba, outLowRgba, work.width, work.height)

  const finalRgba = work.scaled
    ? applyDemoireResidual(readCanvasRgba(source, width, height), width, height, inLowRgba, fixLowRgba, work.width, work.height)
    : fixLowRgba

  const bitmap = await createImageBitmap(new ImageData(finalRgba, width, height))
  return { layerId: crypto.randomUUID(), layer: { bitmap, width, height } }
}
