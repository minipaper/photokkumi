import type { AiModelId } from '../shared/ai-models'
import {
  DEFAULT_DEMOIRE_MAX_SIDE,
  DEFAULT_DEMOIRE_MODE,
  DemoireAccumulator,
  ESDNET_SINGLE_PASS_MAX_PIXELS,
  ESDNET_SIZE_MULTIPLE,
  ESDNET_TILE_OVERLAP,
  ESDNET_TILE_SIZE,
  LAMA_INPUT_SIZE,
  MAX_AI_LAYER_PIXELS,
  ORMBG_INPUT_SIZE,
  applyDemoireColorFix,
  applyDemoireResidual,
  blendDemoireRegion,
  buildFeatheredInpaintRgba,
  cropPaddedDemoireRgba,
  extractSubRgba,
  padRgbaForDemoire,
  planDemoireCoarseSize,
  planDemoireRegion,
  planDemoireTiles,
  planDemoireWorkSize,
  planInpaintPatch,
  type BrushStroke,
  type DemoireMode,
  type InpaintPatch,
  type PatchRect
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
  mode?: DemoireMode
  region?: PatchRect | null
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
}

function readCanvasRgba(
  source: CanvasImageSource & { width: number; height: number },
  targetWidth: number,
  targetHeight: number,
  crop?: PatchRect
): Uint8ClampedArray<ArrayBuffer> {
  const canvas = document.createElement('canvas')
  canvas.width = targetWidth
  canvas.height = targetHeight
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('모아레 처리 캔버스를 만들 수 없습니다.')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  if (crop) {
    ctx.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, targetWidth, targetHeight)
  } else {
    ctx.drawImage(source, 0, 0, source.width, source.height, 0, 0, targetWidth, targetHeight)
  }
  const data = new Uint8ClampedArray(ctx.getImageData(0, 0, targetWidth, targetHeight).data)
  canvas.width = 0
  canvas.height = 0
  return data
}

function downsampleRgba(
  rgba: Uint8ClampedArray<ArrayBuffer>,
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number
): Uint8ClampedArray<ArrayBuffer> {
  const srcCanvas = document.createElement('canvas')
  srcCanvas.width = srcWidth
  srcCanvas.height = srcHeight
  const srcCtx = srcCanvas.getContext('2d')
  if (!srcCtx) throw new Error('모아레 축소 캔버스를 만들 수 없습니다.')
  srcCtx.putImageData(new ImageData(rgba, srcWidth, srcHeight), 0, 0)

  const dstCanvas = document.createElement('canvas')
  dstCanvas.width = dstWidth
  dstCanvas.height = dstHeight
  const dstCtx = dstCanvas.getContext('2d', { willReadFrequently: true })
  if (!dstCtx) {
    srcCanvas.width = 0
    srcCanvas.height = 0
    throw new Error('모아레 축소 캔버스를 만들 수 없습니다.')
  }
  try {
    dstCtx.imageSmoothingEnabled = true
    dstCtx.imageSmoothingQuality = 'high'
    dstCtx.drawImage(srcCanvas, 0, 0, srcWidth, srcHeight, 0, 0, dstWidth, dstHeight)
    return new Uint8ClampedArray(dstCtx.getImageData(0, 0, dstWidth, dstHeight).data)
  } finally {
    srcCanvas.width = 0
    srcCanvas.height = 0
    dstCanvas.width = 0
    dstCanvas.height = 0
  }
}

function demoireGridTiles(width: number, height: number) {
  const useSinglePass = width * height <= ESDNET_SINGLE_PASS_MAX_PIXELS
  const singleSize = Math.ceil(Math.max(width, height) / ESDNET_SIZE_MULTIPLE) * ESDNET_SIZE_MULTIPLE
  const tiles = useSinglePass
    ? planDemoireTiles(width, height, singleSize, 0)
    : planDemoireTiles(width, height, ESDNET_TILE_SIZE, ESDNET_TILE_OVERLAP)
  return { tiles, overlap: useSinglePass ? 0 : ESDNET_TILE_OVERLAP }
}

async function runEsdnetGrid(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  signal: AbortSignal | undefined,
  onStep: () => void,
  colorFixPerTile = false
): Promise<Uint8ClampedArray<ArrayBuffer>> {
  const { tiles, overlap } = demoireGridTiles(width, height)
  if (!tiles.length) throw new Error('모아레 처리 타일을 계산할 수 없습니다.')
  const accumulator = new DemoireAccumulator(width, height, overlap)

  for (const tile of tiles) {
    if (signal?.aborted) throw new DemoireCancelledError()
    const rawRgba = tiles.length === 1 && tile.width === width && tile.height === height
      ? rgba
      : extractSubRgba(rgba, width, tile.x, tile.y, tile.width, tile.height)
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
    // Align each tile's low-frequency YCbCr exposure & tint before cosine blending so adjacent tiles
    // with different bright/dark content (e.g. monitor bezel vs white card) never produce seams.
    const tileOutput = colorFixPerTile && tiles.length > 1
      ? applyDemoireColorFix(rawRgba, cropped, tile.width, tile.height)
      : cropped
    accumulator.addTile(tile, tileOutput)
    onStep()
  }
  return accumulator.finish() as Uint8ClampedArray<ArrayBuffer>
}

/**
 * Runs 2-pass multi-scale native ESDNet on an RGBA buffer:
 * Pass 1 removes fine screen-door grids directly at 1:1 native pixel scale (preserving sharp text);
 * Pass 2 (when long side > 384px) applies a fast single-tile coarse residual pass to remove
 * medium/wide luminance waves, with YCbCr chroma-focused color preservation on both passes.
 */
async function runNativeTwoPassDemoire(
  origRgba: Uint8ClampedArray<ArrayBuffer>,
  width: number,
  height: number,
  signal: AbortSignal | undefined,
  onStep: () => void
): Promise<Uint8ClampedArray<ArrayBuffer>> {
  const pass1Out = await runEsdnetGrid(origRgba, width, height, signal, onStep, true)
  if (signal?.aborted) throw new DemoireCancelledError()
  const pass1Fix = applyDemoireColorFix(origRgba, pass1Out, width, height)

  const coarse = planDemoireCoarseSize(width, height)
  if (!coarse) return pass1Fix

  const inCoarse = downsampleRgba(pass1Fix, width, height, coarse.width, coarse.height)
  const outCoarse = await runEsdnetGrid(inCoarse, coarse.width, coarse.height, signal, onStep)
  if (signal?.aborted) throw new DemoireCancelledError()
  const fixCoarse = applyDemoireColorFix(inCoarse, outCoarse, coarse.width, coarse.height)
  return applyDemoireResidual(pass1Fix, width, height, inCoarse, fixCoarse, coarse.width, coarse.height)
}

/**
 * Runs local ESDNet moire removal:
 * - When `region` is provided: runs native 1:1 (+ coarse 2-pass) ONLY on the padded screen region
 *   and cosine-feathers it back into the untouched original photo.
 * - Full photo `detail` mode: runs native 1:1 tiling + coarse 2-pass residual on the whole photo.
 * - Full photo `standard` mode: fast 1024px single-pass + YCbCr color fix + residual upsampling.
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

  const { mode = DEFAULT_DEMOIRE_MODE, region = null, signal, onProgress } = options
  if (signal?.aborted) throw new DemoireCancelledError()

  const regionPlan = region ? planDemoireRegion(region, { width, height }) : null
  if (region && !regionPlan) throw new Error('선택한 화면 영역이 너무 작습니다. 더 넓게 드래그해 주세요.')

  const onAbort = () => { stopAiWorker() }
  signal?.addEventListener('abort', onAbort, { once: true })

  let completed = 0
  let totalSteps = 1
  const bump = () => {
    completed += 1
    onProgress?.(completed, totalSteps)
  }

  try {
    if (regionPlan) {
      const { padded, region: target } = regionPlan
      const pass1Count = demoireGridTiles(padded.width, padded.height).tiles.length
      const hasCoarse = !!planDemoireCoarseSize(padded.width, padded.height)
      totalSteps = pass1Count + (hasCoarse ? 1 : 0)
      onProgress?.(0, totalSteps)

      const origPadded = readCanvasRgba(source, padded.width, padded.height, padded)
      const processedPadded = await runNativeTwoPassDemoire(origPadded, padded.width, padded.height, signal, bump)
      if (signal?.aborted) throw new DemoireCancelledError()

      const blendedRegion = blendDemoireRegion(origPadded, processedPadded, regionPlan)
      const outCanvas = document.createElement('canvas')
      outCanvas.width = width
      outCanvas.height = height
      const outCtx = outCanvas.getContext('2d')
      if (!outCtx) {
        outCanvas.width = 0
        outCanvas.height = 0
        throw new Error('모아레 결과 캔버스를 만들 수 없습니다.')
      }
      try {
        outCtx.drawImage(source, 0, 0)
        outCtx.putImageData(new ImageData(blendedRegion, target.width, target.height), target.x, target.y)
        const bitmap = await createImageBitmap(outCanvas)
        return { layerId: crypto.randomUUID(), layer: { bitmap, width, height } }
      } finally {
        outCanvas.width = 0
        outCanvas.height = 0
      }
    }

    if (mode === 'detail') {
      const pass1Count = demoireGridTiles(width, height).tiles.length
      const hasCoarse = !!planDemoireCoarseSize(width, height)
      totalSteps = pass1Count + (hasCoarse ? 1 : 0)
      onProgress?.(0, totalSteps)

      const origRgba = readCanvasRgba(source, width, height)
      const finalRgba = await runNativeTwoPassDemoire(origRgba, width, height, signal, bump)
      if (signal?.aborted) throw new DemoireCancelledError()

      const bitmap = await createImageBitmap(new ImageData(finalRgba, width, height))
      return { layerId: crypto.randomUUID(), layer: { bitmap, width, height } }
    }

    // Fast standard mode (max 1024px single-pass + chroma-focused color fix + residual upsample)
    const work = planDemoireWorkSize(width, height, DEFAULT_DEMOIRE_MAX_SIDE)
    totalSteps = demoireGridTiles(work.width, work.height).tiles.length
    onProgress?.(0, totalSteps)

    const inLowRgba = readCanvasRgba(source, work.width, work.height)
    const outLowRgba = await runEsdnetGrid(inLowRgba, work.width, work.height, signal, bump)
    if (signal?.aborted) throw new DemoireCancelledError()

    const fixLowRgba = applyDemoireColorFix(inLowRgba, outLowRgba, work.width, work.height)
    const finalRgba = work.scaled
      ? applyDemoireResidual(readCanvasRgba(source, width, height), width, height, inLowRgba, fixLowRgba, work.width, work.height)
      : fixLowRgba

    const bitmap = await createImageBitmap(new ImageData(finalRgba, width, height))
    return { layerId: crypto.randomUUID(), layer: { bitmap, width, height } }
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}
