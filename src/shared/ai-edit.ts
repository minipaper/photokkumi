import { validPlacement, validRegionColor, type Placement } from './model'

export const MAX_INPAINT_PATCHES = 30
export const LAMA_INPUT_SIZE = 512
export const ORMBG_INPUT_SIZE = 1024
export const ESDNET_TILE_SIZE = 768
export const ESDNET_TILE_OVERLAP = 128
export const ESDNET_SIZE_MULTIPLE = 32
export const ESDNET_SINGLE_PASS_MAX_PIXELS = 1024 * 1024
export const DEFAULT_DEMOIRE_MAX_SIDE = 1024
export const DEMOIRE_COARSE_MIN_SIDE = 384
export const DEMOIRE_MODES = ['standard', 'detail'] as const
export type DemoireMode = (typeof DEMOIRE_MODES)[number]
export const DEFAULT_DEMOIRE_MODE: DemoireMode = 'standard'
export const MAX_AI_LAYER_PIXELS = 48_000_000

export interface InpaintPatch extends Placement {
  id: string
  layerId: string
}

export type BgRemovalMode = 'transparent' | 'blur' | 'solid'

export const BG_REMOVAL_MODES: readonly BgRemovalMode[] = ['transparent', 'blur', 'solid']

export const BG_REMOVAL_MODE_LABELS: Record<BgRemovalMode, string> = {
  transparent: '투명 배경',
  blur: '배경 흐리게',
  solid: '단색 배경'
}

export interface BgColorPreset {
  color: string
  name: string
}

export const BG_COLOR_PRESETS: readonly BgColorPreset[] = [
  { color: '#ffffff', name: '흰색' },
  { color: '#f8f5f0', name: '크림' },
  { color: '#e0f2fe', name: '연하늘' },
  { color: '#fce7f3', name: '연분홍' },
  { color: '#dcfce7', name: '민트' },
  { color: '#1f2937', name: '검정' }
]

export const DEFAULT_BG_BLUR = 18
export const DEFAULT_BG_COLOR = '#ffffff'

export interface BgRemoval {
  matteId: string
  mode: BgRemovalMode
  /** Gaussian-like blur strength (4..40) when mode === 'blur'. */
  blur: number
  /** Hex background fill color when mode === 'solid'. */
  color: string
  /** Quarter-turn rotation degrees (0 | 90 | 180 | 270) applied to align matte with turned photo. */
  rotation: number
}

export interface DemoireEdit {
  layerId: string
  /** Quarter-turn rotation degrees (0 | 90 | 180 | 270) applied to align demoired photo with turned photo. */
  rotation: number
}

export interface DemoireTile {
  x: number
  y: number
  width: number
  height: number
  paddedWidth: number
  paddedHeight: number
  padLeft: number
  padTop: number
  hasTop: boolean
  hasBottom: boolean
  hasLeft: boolean
  hasRight: boolean
}

export interface BrushPoint {
  x: number
  y: number
}

export interface BrushStroke {
  points: BrushPoint[]
  radius: number
}

export interface PatchRect {
  x: number
  y: number
  width: number
  height: number
}

export function validInpaintPatch(value: unknown): value is InpaintPatch {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 64
    && typeof item.layerId === 'string' && item.layerId.length > 0 && item.layerId.length <= 64
    && validPlacement(item as unknown as Placement)
}

export function validBgRemoval(value: unknown): value is BgRemoval {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return typeof item.matteId === 'string' && item.matteId.length > 0 && item.matteId.length <= 64
    && BG_REMOVAL_MODES.includes(item.mode as BgRemovalMode)
    && typeof item.blur === 'number' && Number.isInteger(item.blur) && item.blur >= 2 && item.blur <= 60
    && validRegionColor(item.color)
    && typeof item.rotation === 'number' && Number.isInteger(item.rotation) && ((item.rotation % 90) === 0)
}

export function validDemoireEdit(value: unknown): value is DemoireEdit {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return typeof item.layerId === 'string' && item.layerId.length > 0 && item.layerId.length <= 64
    && typeof item.rotation === 'number' && Number.isInteger(item.rotation) && ((item.rotation % 90) === 0)
}

/**
 * Computes a context-padded crop rectangle around brushed strokes for 512×512 LaMa inference.
 * Keeps full original quality outside the patch and provides rich surrounding context.
 */
export function planInpaintPatch(
  strokes: readonly BrushStroke[],
  imageSize: { width: number; height: number },
  targetSize = LAMA_INPUT_SIZE
): PatchRect | null {
  if (!strokes.length || imageSize.width <= 0 || imageSize.height <= 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (const stroke of strokes) {
    if (!stroke.points.length) continue
    const pad = Math.max(4, stroke.radius) + 8
    for (const pt of stroke.points) {
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue
      if (pt.x - pad < minX) minX = pt.x - pad
      if (pt.y - pad < minY) minY = pt.y - pad
      if (pt.x + pad > maxX) maxX = pt.x + pad
      if (pt.y + pad > maxY) maxY = pt.y + pad
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return null

  const maskW = Math.max(1, maxX - minX)
  const maskH = Math.max(1, maxY - minY)
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2

  // Give LaMa generous surrounding context (at least 512px when the photo permits, or 1.8× mask span).
  const desiredSide = Math.max(targetSize, Math.ceil(Math.max(maskW, maskH) * 1.8))
  const width = Math.min(imageSize.width, Math.max(Math.ceil(maskW + 48), desiredSide))
  const height = Math.min(imageSize.height, Math.max(Math.ceil(maskH + 48), desiredSide))

  const x = Math.max(0, Math.min(imageSize.width - width, Math.round(cx - width / 2)))
  const y = Math.max(0, Math.min(imageSize.height - height, Math.round(cy - height / 2)))
  return { x, y, width, height }
}

/**
 * Separable box blur (2 passes ≈ Gaussian) on a single-channel 0..255 mask for seamless patch feathering.
 */
export function featherMaskAlpha(source: Uint8ClampedArray, width: number, height: number, radius: number): Uint8ClampedArray {
  const r = Math.max(0, Math.min(32, Math.round(radius)))
  if (r === 0 || width <= 0 || height <= 0) return new Uint8ClampedArray(source)
  let current = new Uint8ClampedArray(source)
  const temp = new Uint8ClampedArray(width * height)
  const next = new Uint8ClampedArray(width * height)
  const windowSize = r * 2 + 1

  for (let pass = 0; pass < 2; pass++) {
    // Horizontal pass
    for (let y = 0; y < height; y++) {
      const row = y * width
      let sum = 0
      for (let k = -r; k <= r; k++) {
        sum += current[row + Math.max(0, Math.min(width - 1, k))]
      }
      for (let x = 0; x < width; x++) {
        temp[row + x] = Math.round(sum / windowSize)
        const outX = Math.max(0, x - r)
        const inX = Math.min(width - 1, x + r + 1)
        sum += current[row + inX] - current[row + outX]
      }
    }
    // Vertical pass
    for (let x = 0; x < width; x++) {
      let sum = 0
      for (let k = -r; k <= r; k++) {
        sum += temp[Math.max(0, Math.min(height - 1, k)) * width + x]
      }
      for (let y = 0; y < height; y++) {
        next[y * width + x] = Math.round(sum / windowSize)
        const outY = Math.max(0, y - r)
        const inY = Math.min(height - 1, y + r + 1)
        sum += temp[inY * width + x] - temp[outY * width + x]
      }
    }
    current = new Uint8ClampedArray(next)
  }
  return current
}

/**
 * Combines LaMa RGB output (RGBA buffer) with a feathered brush alpha mask so pixels outside
 * the brushed region remain completely transparent (preserving original photo pixels untouched).
 */
export function buildFeatheredInpaintRgba(
  inpaintedRgba: Uint8ClampedArray,
  binaryMaskAlpha: Uint8ClampedArray,
  width: number,
  height: number,
  featherPx = 6
): Uint8ClampedArray {
  const feathered = featherMaskAlpha(binaryMaskAlpha, width, height, featherPx)
  const out = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const o = i * 4
    // Keep full opacity inside the painted core, smooth transition on the outside border.
    const alpha = Math.max(binaryMaskAlpha[i], feathered[i])
    out[o] = inpaintedRgba[o]
    out[o + 1] = inpaintedRgba[o + 1]
    out[o + 2] = inpaintedRgba[o + 2]
    out[o + 3] = alpha
  }
  return out
}

function tileAxisStarts(total: number, tileSize: number, overlap: number): number[] {
  if (total <= tileSize) return [0]
  const step = Math.max(1, tileSize - overlap)
  const starts: number[] = []
  for (let pos = 0; pos + tileSize < total; pos += step) {
    starts.push(pos)
  }
  const last = Math.max(0, total - tileSize)
  if (!starts.length || starts[starts.length - 1] !== last) starts.push(last)
  return starts
}

/**
 * Splits an image into overlapping tiles for ESDNet inference, padding each tile
 * to a multiple of 32 (required by ESDNet's 3-level encoder + 0.25x SAM interpolation).
 */
export function planDemoireTiles(
  width: number,
  height: number,
  tileSize = ESDNET_TILE_SIZE,
  overlap = ESDNET_TILE_OVERLAP,
  multiple = ESDNET_SIZE_MULTIPLE
): DemoireTile[] {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return []
  const safeTile = Math.max(multiple, Math.floor(tileSize / multiple) * multiple)
  const safeOverlap = Math.max(0, Math.min(safeTile - multiple, Math.floor(overlap)))
  const xs = tileAxisStarts(width, safeTile, safeOverlap)
  const ys = tileAxisStarts(height, safeTile, safeOverlap)
  const tiles: DemoireTile[] = []

  for (let yi = 0; yi < ys.length; yi++) {
    const y = ys[yi]
    const h = Math.min(safeTile, height - y)
    const paddedHeight = Math.ceil(h / multiple) * multiple
    const padTop = Math.floor((paddedHeight - h) / 2)
    for (let xi = 0; xi < xs.length; xi++) {
      const x = xs[xi]
      const w = Math.min(safeTile, width - x)
      const paddedWidth = Math.ceil(w / multiple) * multiple
      const padLeft = Math.floor((paddedWidth - w) / 2)
      tiles.push({
        x,
        y,
        width: w,
        height: h,
        paddedWidth,
        paddedHeight,
        padLeft,
        padTop,
        hasTop: yi > 0,
        hasBottom: yi < ys.length - 1,
        hasLeft: xi > 0,
        hasRight: xi < xs.length - 1
      })
    }
  }
  return tiles
}

/** Edge-replicates a tile's RGBA buffer to match `paddedWidth × paddedHeight`. */
export function padRgbaForDemoire(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  tile: Pick<DemoireTile, 'paddedWidth' | 'paddedHeight' | 'padLeft' | 'padTop'>
): Uint8ClampedArray<ArrayBuffer> {
  if (width === tile.paddedWidth && height === tile.paddedHeight && tile.padLeft === 0 && tile.padTop === 0) {
    return new Uint8ClampedArray(rgba)
  }
  const out = new Uint8ClampedArray(tile.paddedWidth * tile.paddedHeight * 4)
  for (let dy = 0; dy < tile.paddedHeight; dy++) {
    const sy = Math.max(0, Math.min(height - 1, dy - tile.padTop))
    const srcRow = sy * width
    const dstRow = dy * tile.paddedWidth
    for (let dx = 0; dx < tile.paddedWidth; dx++) {
      const sx = Math.max(0, Math.min(width - 1, dx - tile.padLeft))
      const si = (srcRow + sx) * 4
      const di = (dstRow + dx) * 4
      out[di] = rgba[si]
      out[di + 1] = rgba[si + 1]
      out[di + 2] = rgba[si + 2]
      out[di + 3] = 255
    }
  }
  return out
}

/** Removes symmetric padding added by `padRgbaForDemoire` after inference. */
export function cropPaddedDemoireRgba(
  paddedRgba: Uint8ClampedArray,
  tile: Pick<DemoireTile, 'width' | 'height' | 'paddedWidth' | 'padLeft' | 'padTop'>
): Uint8ClampedArray {
  if (tile.width === tile.paddedWidth && tile.padLeft === 0 && tile.padTop === 0) {
    return paddedRgba.subarray(0, tile.width * tile.height * 4)
  }
  const out = new Uint8ClampedArray(tile.width * tile.height * 4)
  for (let y = 0; y < tile.height; y++) {
    const srcOffset = ((y + tile.padTop) * tile.paddedWidth + tile.padLeft) * 4
    const dstOffset = y * tile.width * 4
    out.set(paddedRgba.subarray(srcOffset, srcOffset + tile.width * 4), dstOffset)
  }
  return out
}

function buildCosineWeights(length: number, overlap: number, fadeStart: boolean, fadeEnd: boolean): Float32Array {
  const weights = new Float32Array(length)
  weights.fill(1)
  const rampLen = Math.min(overlap, Math.floor(length / 2))
  if (rampLen <= 0) return weights
  for (let i = 0; i < rampLen; i++) {
    const t = (i + 1) / (rampLen + 1)
    const w = 0.5 * (1 - Math.cos(Math.PI * t))
    if (fadeStart) weights[i] = w
    if (fadeEnd) weights[length - 1 - i] = Math.min(weights[length - 1 - i], w)
  }
  return weights
}

/**
 * Streaming cosine-feathered tile accumulator so only one tile's RGBA buffer is
 * held at a time while reconstructing a full-resolution demoired photo.
 */
export class DemoireAccumulator {
  private readonly r: Float32Array
  private readonly g: Float32Array
  private readonly b: Float32Array
  private readonly w: Float32Array

  constructor(
    readonly width: number,
    readonly height: number,
    readonly overlap = ESDNET_TILE_OVERLAP
  ) {
    const pixels = width * height
    this.r = new Float32Array(pixels)
    this.g = new Float32Array(pixels)
    this.b = new Float32Array(pixels)
    this.w = new Float32Array(pixels)
  }

  addTile(tile: DemoireTile, rgba: Uint8ClampedArray): void {
    const wx = buildCosineWeights(tile.width, this.overlap, tile.hasLeft, tile.hasRight)
    const wy = buildCosineWeights(tile.height, this.overlap, tile.hasTop, tile.hasBottom)
    for (let ty = 0; ty < tile.height; ty++) {
      const yWeight = wy[ty]
      const dstRow = (tile.y + ty) * this.width + tile.x
      const srcRow = ty * tile.width
      for (let tx = 0; tx < tile.width; tx++) {
        const weight = yWeight * wx[tx]
        const si = (srcRow + tx) * 4
        const di = dstRow + tx
        this.r[di] += rgba[si] * weight
        this.g[di] += rgba[si + 1] * weight
        this.b[di] += rgba[si + 2] * weight
        this.w[di] += weight
      }
    }
  }

  finish(): Uint8ClampedArray {
    const pixels = this.width * this.height
    const out = new Uint8ClampedArray(pixels * 4)
    for (let i = 0; i < pixels; i++) {
      const inv = this.w[i] > 1e-6 ? 1 / this.w[i] : 0
      const o = i * 4
      out[o] = Math.max(0, Math.min(255, Math.round(this.r[i] * inv)))
      out[o + 1] = Math.max(0, Math.min(255, Math.round(this.g[i] * inv)))
      out[o + 2] = Math.max(0, Math.min(255, Math.round(this.b[i] * inv)))
      out[o + 3] = 255
    }
    return out
  }
}

export function blendDemoireTiles(
  width: number,
  height: number,
  tiles: readonly { tile: DemoireTile; rgba: Uint8ClampedArray }[],
  overlap = ESDNET_TILE_OVERLAP
): Uint8ClampedArray {
  const acc = new DemoireAccumulator(width, height, overlap)
  for (const item of tiles) acc.addTile(item.tile, item.rgba)
  return acc.finish()
}

export interface DemoireWorkSize {
  width: number
  height: number
  scaled: boolean
}

export interface DemoireRegionPlan {
  region: PatchRect
  padded: PatchRect
  featherPx: number
  fadeLeft: boolean
  fadeRight: boolean
  fadeTop: boolean
  fadeBottom: boolean
}

/**
 * Computes the working inference resolution for ESDNet by capping the long side
 * (default 1024px) and rounding scaled dimensions to multiples of 32 so wide-period
 * screen moire fits inside ESDNet's receptive field in a single pass.
 */
export function planDemoireWorkSize(
  width: number,
  height: number,
  maxLongSide = DEFAULT_DEMOIRE_MAX_SIDE,
  multiple = ESDNET_SIZE_MULTIPLE
): DemoireWorkSize {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return { width: 0, height: 0, scaled: false }
  }
  const longSide = Math.max(width, height)
  if (longSide <= maxLongSide) return { width, height, scaled: false }
  const scale = maxLongSide / longSide
  const ww = Math.max(multiple, Math.round((width * scale) / multiple) * multiple)
  const wh = Math.max(multiple, Math.round((height * scale) / multiple) * multiple)
  return { width: Math.min(width, ww), height: Math.min(height, wh), scaled: true }
}

/**
 * Computes the coarse Pass-2 resolution for 2-pass multi-scale demoire:
 * halves the long side (capped at 1024px) so medium/wide luminance waves fit inside
 * ESDNet's receptive field in a single fast tile after Pass 1 removes fine screen-door grids.
 * Returns null when the input is already compact (long side <= 384px).
 */
export function planDemoireCoarseSize(
  width: number,
  height: number,
  maxLongSide = DEFAULT_DEMOIRE_MAX_SIDE,
  multiple = ESDNET_SIZE_MULTIPLE
): DemoireWorkSize | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return null
  const longSide = Math.max(width, height)
  if (longSide <= DEMOIRE_COARSE_MIN_SIDE) return null
  const targetLong = Math.min(maxLongSide, Math.max(multiple * 4, Math.round(longSide * 0.5)))
  const work = planDemoireWorkSize(width, height, targetLong, multiple)
  if (!work.scaled || work.width <= 0 || work.height <= 0) return null
  if (work.width === width && work.height === height) return null
  return work
}

/**
 * Normalizes a user-selected screen rectangle to integer photo bounds, expands it with
 * surrounding context padding for clean ESDNet inference, and computes inward feather ramps
 * along interior borders (edges touching the photo boundary stay unfeathered).
 */
export function planDemoireRegion(
  rect: PatchRect,
  imageSize: { width: number; height: number }
): DemoireRegionPlan | null {
  const { width: photoW, height: photoH } = imageSize
  if (!Number.isInteger(photoW) || !Number.isInteger(photoH) || photoW <= 0 || photoH <= 0) return null
  if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return null

  const x0 = Math.max(0, Math.min(photoW, Math.round(rect.x)))
  const y0 = Math.max(0, Math.min(photoH, Math.round(rect.y)))
  const x1 = Math.max(0, Math.min(photoW, Math.round(rect.x + rect.width)))
  const y1 = Math.max(0, Math.min(photoH, Math.round(rect.y + rect.height)))
  const rw = x1 - x0
  const rh = y1 - y0
  if (rw < 16 || rh < 16) return null

  const shortSide = Math.min(rw, rh)
  const pad = Math.min(32, Math.max(8, Math.round(shortSide * 0.04)))
  const px0 = Math.max(0, x0 - pad)
  const py0 = Math.max(0, y0 - pad)
  const px1 = Math.min(photoW, x1 + pad)
  const py1 = Math.min(photoH, y1 + pad)

  const featherPx = Math.min(24, Math.max(4, Math.floor(shortSide * 0.04)), Math.floor(shortSide / 3))
  return {
    region: { x: x0, y: y0, width: rw, height: rh },
    padded: { x: px0, y: py0, width: px1 - px0, height: py1 - py0 },
    featherPx,
    fadeLeft: x0 > 0,
    fadeRight: x1 < photoW,
    fadeTop: y0 > 0,
    fadeBottom: y1 < photoH
  }
}

/** Extracts a rectangular sub-buffer from an RGBA image without touching the DOM canvas. */
export function extractSubRgba(
  rgba: Uint8ClampedArray,
  fullWidth: number,
  x: number,
  y: number,
  width: number,
  height: number
): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(width * height * 4)
  const rowBytes = width * 4
  for (let row = 0; row < height; row++) {
    const srcOffset = ((y + row) * fullWidth + x) * 4
    out.set(rgba.subarray(srcOffset, srcOffset + rowBytes), row * rowBytes)
  }
  return out
}

/**
 * Cosine-feathers a demoired padded crop back into the original pixels over `plan.region`,
 * returning an exact `region.width × region.height` RGBA buffer so pixels outside `plan.region`
 * remain 100% untouched.
 */
export function blendDemoireRegion(
  origPaddedRgba: Uint8ClampedArray,
  processedPaddedRgba: Uint8ClampedArray,
  plan: DemoireRegionPlan
): Uint8ClampedArray<ArrayBuffer> {
  const { region, padded, featherPx, fadeLeft, fadeRight, fadeTop, fadeBottom } = plan
  const wx = buildCosineWeights(region.width, featherPx, fadeLeft, fadeRight)
  const wy = buildCosineWeights(region.height, featherPx, fadeTop, fadeBottom)
  const offsetX = region.x - padded.x
  const offsetY = region.y - padded.y
  const out = new Uint8ClampedArray(region.width * region.height * 4)

  for (let ry = 0; ry < region.height; ry++) {
    const yWeight = wy[ry]
    const srcRow = (offsetY + ry) * padded.width + offsetX
    const dstRow = ry * region.width
    for (let rx = 0; rx < region.width; rx++) {
      const w = yWeight * wx[rx]
      const inv = 1 - w
      const si = (srcRow + rx) * 4
      const di = (dstRow + rx) * 4
      out[di] = Math.max(0, Math.min(255, Math.round(origPaddedRgba[si] * inv + processedPaddedRgba[si] * w)))
      out[di + 1] = Math.max(0, Math.min(255, Math.round(origPaddedRgba[si + 1] * inv + processedPaddedRgba[si + 1] * w)))
      out[di + 2] = Math.max(0, Math.min(255, Math.round(origPaddedRgba[si + 2] * inv + processedPaddedRgba[si + 2] * w)))
      out[di + 3] = origPaddedRgba[si + 3]
    }
  }
  return out
}

/** 3-pass separable box blur approximating a Gaussian blur on a single float channel. */
function blurChannelFloat(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const r = Math.max(1, Math.min(512, Math.round(radius)))
  const len = width * height
  let current = new Float32Array(src)
  const temp = new Float32Array(len)
  const next = new Float32Array(len)
  const win = r * 2 + 1

  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < height; y++) {
      const row = y * width
      let sum = 0
      for (let k = -r; k <= r; k++) {
        sum += current[row + Math.max(0, Math.min(width - 1, k))]
      }
      for (let x = 0; x < width; x++) {
        temp[row + x] = sum / win
        const outX = Math.max(0, x - r)
        const inX = Math.min(width - 1, x + r + 1)
        sum += current[row + inX] - current[row + outX]
      }
    }
    for (let x = 0; x < width; x++) {
      let sum = 0
      for (let k = -r; k <= r; k++) {
        sum += temp[Math.max(0, Math.min(height - 1, k)) * width + x]
      }
      for (let y = 0; y < height; y++) {
        next[y * width + x] = sum / win
        const outY = Math.max(0, y - r)
        const inY = Math.min(height - 1, y + r + 1)
        sum += temp[inY * width + x] - temp[outY * width + x]
      }
    }
    current = new Float32Array(next)
  }
  return current
}

/**
 * Fast low-frequency 3-pass box blur: when radius is wide (>= 48px), averages into an integer
 * stride grid so effective blur radius stays ~24..48px, blurs on the compact grid, and bilinearly
 * upsamples back to full size. Keeps multi-megapixel native passes fast with negligible error.
 */
function blurLowFreqDelta(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const r = Math.max(1, Math.min(Math.max(width, height), Math.round(radius)))
  const stride = r >= 48 && Math.min(width, height) >= 96 ? Math.min(16, Math.floor(r / 24)) : 1
  if (stride <= 1) return blurChannelFloat(src, width, height, r)

  const sw = Math.max(1, Math.ceil(width / stride))
  const sh = Math.max(1, Math.ceil(height / stride))
  const small = new Float32Array(sw * sh)
  for (let sy = 0; sy < sh; sy++) {
    const y0 = sy * stride
    const y1 = Math.min(height, y0 + stride)
    for (let sx = 0; sx < sw; sx++) {
      const x0 = sx * stride
      const x1 = Math.min(width, x0 + stride)
      let sum = 0
      for (let y = y0; y < y1; y++) {
        const row = y * width
        for (let x = x0; x < x1; x++) sum += src[row + x]
      }
      small[sy * sw + sx] = sum / ((y1 - y0) * (x1 - x0))
    }
  }

  const blurred = blurChannelFloat(small, sw, sh, Math.max(1, Math.round(r / stride)))
  const out = new Float32Array(width * height)
  const maxSx = sw - 1
  const maxSy = sh - 1
  const scaleX = sw / width
  const scaleY = sh / height

  for (let y = 0; y < height; y++) {
    const sy = Math.max(0, Math.min(maxSy, (y + 0.5) * scaleY - 0.5))
    const y0 = Math.floor(sy)
    const y1 = Math.min(maxSy, y0 + 1)
    const fy = sy - y0
    const r0 = y0 * sw
    const r1 = y1 * sw
    const dstRow = y * width
    for (let x = 0; x < width; x++) {
      const sx = Math.max(0, Math.min(maxSx, (x + 0.5) * scaleX - 0.5))
      const x0 = Math.floor(sx)
      const x1 = Math.min(maxSx, x0 + 1)
      const fx = sx - x0
      out[dstRow + x] =
        blurred[r0 + x0] * (1 - fx) * (1 - fy) +
        blurred[r0 + x1] * fx * (1 - fy) +
        blurred[r1 + x0] * (1 - fx) * fy +
        blurred[r1 + x1] * fx * fy
    }
  }
  return out
}

/**
 * Chroma-focused low-frequency YCbCr color preservation for ESDNet output:
 * - Matches broad Cb/Cr tint shifts (default r = 6% of long side) to eliminate blue->purple drift.
 * - Matches only ultra-low-frequency Y exposure shifts (default r = 12% of long side) so ESDNet's
 *   removal of medium-period gray luminance moire waves is NOT pulled back to the original.
 */
export function applyDemoireColorFix(
  inputRgba: Uint8ClampedArray,
  outputRgba: Uint8ClampedArray,
  width: number,
  height: number,
  chromaRadius = Math.max(8, Math.round(Math.max(width, height) * 0.06)),
  lumaRadius = Math.max(16, Math.round(Math.max(width, height) * 0.12))
): Uint8ClampedArray<ArrayBuffer> {
  const pixels = width * height
  if (pixels <= 0) return new Uint8ClampedArray(0)

  const dY = new Float32Array(pixels)
  const dCb = new Float32Array(pixels)
  const dCr = new Float32Array(pixels)

  for (let i = 0; i < pixels; i++) {
    const o = i * 4
    const ri = inputRgba[o] / 255
    const gi = inputRgba[o + 1] / 255
    const bi = inputRgba[o + 2] / 255
    const ro = outputRgba[o] / 255
    const go = outputRgba[o + 1] / 255
    const bo = outputRgba[o + 2] / 255

    const dr = ri - ro
    const dg = gi - go
    const db = bi - bo
    dY[i] = 0.299 * dr + 0.587 * dg + 0.114 * db
    dCb[i] = -0.168736 * dr - 0.331264 * dg + 0.5 * db
    dCr[i] = 0.5 * dr - 0.418688 * dg - 0.081312 * db
  }

  const bY = blurLowFreqDelta(dY, width, height, Math.max(1, Math.round(lumaRadius)))
  const bCb = blurLowFreqDelta(dCb, width, height, Math.max(1, Math.round(chromaRadius)))
  const bCr = blurLowFreqDelta(dCr, width, height, Math.max(1, Math.round(chromaRadius)))

  const out = new Uint8ClampedArray(pixels * 4)
  for (let i = 0; i < pixels; i++) {
    const o = i * 4
    const ro = outputRgba[o] / 255
    const go = outputRgba[o + 1] / 255
    const bo = outputRgba[o + 2] / 255

    const y = 0.299 * ro + 0.587 * go + 0.114 * bo + bY[i]
    const cb = -0.168736 * ro - 0.331264 * go + 0.5 * bo + bCb[i]
    const cr = 0.5 * ro - 0.418688 * go - 0.081312 * bo + bCr[i]

    const r = y + 1.402 * cr
    const g = y - 0.344136 * cb - 0.714136 * cr
    const b = y + 1.772 * cb

    out[o] = Math.max(0, Math.min(255, Math.round(r * 255)))
    out[o + 1] = Math.max(0, Math.min(255, Math.round(g * 255)))
    out[o + 2] = Math.max(0, Math.min(255, Math.round(b * 255)))
    out[o + 3] = inputRgba[o + 3]
  }
  return out
}

/**
 * Restores full-resolution output by bilinearly upsampling the signed low-res residual
 * (fixLow - inLow) and adding it onto the full-res original photo.
 * Preserves sharp original text strokes while applying the demoired moire removal.
 */
export function applyDemoireResidual(
  origRgba: Uint8ClampedArray,
  origWidth: number,
  origHeight: number,
  inLowRgba: Uint8ClampedArray,
  fixLowRgba: Uint8ClampedArray,
  lowWidth: number,
  lowHeight: number
): Uint8ClampedArray<ArrayBuffer> {
  if (origWidth === lowWidth && origHeight === lowHeight) {
    return new Uint8ClampedArray(fixLowRgba)
  }
  const lowPixels = lowWidth * lowHeight
  const resR = new Float32Array(lowPixels)
  const resG = new Float32Array(lowPixels)
  const resB = new Float32Array(lowPixels)
  for (let i = 0; i < lowPixels; i++) {
    const o = i * 4
    resR[i] = fixLowRgba[o] - inLowRgba[o]
    resG[i] = fixLowRgba[o + 1] - inLowRgba[o + 1]
    resB[i] = fixLowRgba[o + 2] - inLowRgba[o + 2]
  }

  const out = new Uint8ClampedArray(origWidth * origHeight * 4)
  const scaleX = lowWidth / origWidth
  const scaleY = lowHeight / origHeight
  const maxLx = lowWidth - 1
  const maxLy = lowHeight - 1

  for (let y = 0; y < origHeight; y++) {
    const sy = Math.max(0, Math.min(maxLy, (y + 0.5) * scaleY - 0.5))
    const y0 = Math.floor(sy)
    const y1 = Math.min(maxLy, y0 + 1)
    const fy = sy - y0
    const row0 = y0 * lowWidth
    const row1 = y1 * lowWidth
    const dstRow = y * origWidth

    for (let x = 0; x < origWidth; x++) {
      const sx = Math.max(0, Math.min(maxLx, (x + 0.5) * scaleX - 0.5))
      const x0 = Math.floor(sx)
      const x1 = Math.min(maxLx, x0 + 1)
      const fx = sx - x0

      const i00 = row0 + x0
      const i10 = row0 + x1
      const i01 = row1 + x0
      const i11 = row1 + x1
      const w00 = (1 - fx) * (1 - fy)
      const w10 = fx * (1 - fy)
      const w01 = (1 - fx) * fy
      const w11 = fx * fy

      const dr = resR[i00] * w00 + resR[i10] * w10 + resR[i01] * w01 + resR[i11] * w11
      const dg = resG[i00] * w00 + resG[i10] * w10 + resG[i01] * w01 + resG[i11] * w11
      const db = resB[i00] * w00 + resB[i10] * w10 + resB[i01] * w01 + resB[i11] * w11

      const o = (dstRow + x) * 4
      out[o] = Math.max(0, Math.min(255, Math.round(origRgba[o] + dr)))
      out[o + 1] = Math.max(0, Math.min(255, Math.round(origRgba[o + 1] + dg)))
      out[o + 2] = Math.max(0, Math.min(255, Math.round(origRgba[o + 2] + db)))
      out[o + 3] = origRgba[o + 3]
    }
  }
  return out
}
