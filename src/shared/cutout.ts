import type { Placement } from './model'
import { trimTransparent, type Box, type Rgba } from './picture-import'

/**
 * 사진 누끼 넣기 (thumbnail): a photo's subject cut out with the local ORMBG matte and placed as a session-only sticker.
 * Pure parts: target box → crop rect, work size, matte refine, trim, placement and memory budget.
 */

/** Session cutout asset ids never collide with library sticker ids and are never sent to main. */
export const CUTOUT_ASSET_PREFIX = 'cutout-'
export const isCutoutAssetId = (id: string) => id.startsWith(CUTOUT_ASSET_PREFIX)
/** The output is 1080 px, so a cutout never needs a long side above 2048 px. */
export const CUTOUT_MAX_SIDE = 2048
/** Below the library's 4,000,000-pixel sticker limit so 라이브러리에 저장 always fits. */
export const CUTOUT_MAX_PIXELS = 3_800_000
/** All cutout bitmaps alive in the thumbnail session (present + undo/redo), in pixels. */
export const CUTOUT_SESSION_PIXELS = 24_000_000
/** Photos processed in one go (each keeps its source and raw matte in memory while the dialog is open). */
export const CUTOUT_BATCH_MAX = 8
/** Context kept around a target box, as a share of the box's longer side (the model sees a little surrounding). */
export const CUTOUT_CONTEXT_MARGIN = 0.08
/** Transparent padding kept after trimming, in cutout pixels. */
export const CUTOUT_TRIM_PADDING = 4
/** Smallest target box side, in photo pixels; smaller drags count as a click (no box). */
export const CUTOUT_MIN_BOX = 16
/** Native resolution of the ORMBG matte; edge refine radii are given in these pixels. */
export const CUTOUT_MATTE_SIDE = 1024
export const EDGE_RANGE = { min: 0, max: 3, default: 1 } as const
/** Default cutout size on the thumbnail: long side as a share of the canvas. */
export const CUTOUT_DEFAULT_SHARE = 0.4
export const CUTOUT_EMPTY_MESSAGE = '피사체를 찾지 못했습니다. 대상 영역을 다시 지정해 보세요.'

/** A target box in fractions (0~1) of the photo, so it can be drawn on the small list thumbnail. */
export interface CutoutBox { x: number; y: number; width: number; height: number }

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/** Box from two drag points (fractions); null when it is smaller than CUTOUT_MIN_BOX photo pixels on either side. */
export function boxFromDrag(a: { x: number; y: number }, b: { x: number; y: number }, photoWidth: number, photoHeight: number): CutoutBox | null {
  const x0 = clamp(Math.min(a.x, b.x), 0, 1), x1 = clamp(Math.max(a.x, b.x), 0, 1)
  const y0 = clamp(Math.min(a.y, b.y), 0, 1), y1 = clamp(Math.max(a.y, b.y), 0, 1)
  if ((x1 - x0) * photoWidth < CUTOUT_MIN_BOX || (y1 - y0) * photoHeight < CUTOUT_MIN_BOX) return null
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

/** Integer crop rect in photo pixels sent to the model: the box plus a context margin, clamped to the photo. No box = whole photo. */
export function cutoutCropRect(box: CutoutBox | null, width: number, height: number, margin = CUTOUT_CONTEXT_MARGIN): Box {
  if (!box) return { x: 0, y: 0, width, height }
  const bx = box.x * width, by = box.y * height, bw = box.width * width, bh = box.height * height
  const pad = Math.max(bw, bh) * margin
  const x0 = clamp(Math.floor(bx - pad), 0, width - 1), y0 = clamp(Math.floor(by - pad), 0, height - 1)
  const x1 = clamp(Math.ceil(bx + bw + pad), x0 + 1, width), y1 = clamp(Math.ceil(by + bh + pad), y0 + 1, height)
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

/** Scale (≤ 1) so the cutout's long side is ≤ maxSide and its area ≤ maxPixels. */
export function cutoutScale(width: number, height: number, maxSide = CUTOUT_MAX_SIDE, maxPixels = CUTOUT_MAX_PIXELS): number {
  if (width <= 0 || height <= 0) return 1
  return Math.min(1, maxSide / Math.max(width, height), Math.sqrt(maxPixels / (width * height)))
}
/** Whole-pixel size after cutoutScale, never above the limits. */
export function cutoutWorkSize(width: number, height: number, maxSide = CUTOUT_MAX_SIDE, maxPixels = CUTOUT_MAX_PIXELS) {
  const scale = cutoutScale(width, height, maxSide, maxPixels)
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) }
}

/** Grey-level erosion (square min filter, separable) of an alpha plane by `radius` px. */
export function erodeAlpha(alpha: Uint8ClampedArray, width: number, height: number, radius: number): Uint8ClampedArray {
  const r = Math.round(radius)
  if (r <= 0) return new Uint8ClampedArray(alpha)
  const row = new Uint8ClampedArray(alpha.length), out = new Uint8ClampedArray(alpha.length)
  for (let y = 0; y < height; y++) {
    const base = y * width
    for (let x = 0; x < width; x++) {
      let min = 255
      // Outside the plane counts as transparent so the cutout shrinks away from the image edge too.
      if (x - r < 0 || x + r >= width) min = 0
      else for (let k = x - r; k <= x + r && min; k++) { const v = alpha[base + k]; if (v < min) min = v }
      row[base + x] = min
    }
  }
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      let min = 255
      if (y - r < 0 || y + r >= height) min = 0
      else for (let k = y - r; k <= y + r && min; k++) { const v = row[k * width + x]; if (v < min) min = v }
      out[y * width + x] = min
    }
  }
  return out
}

/** Separable box blur of an alpha plane (edge pixels repeat), used to feather the eroded edge. */
export function featherAlpha(alpha: Uint8ClampedArray, width: number, height: number, radius: number): Uint8ClampedArray {
  const r = Math.round(radius)
  if (r <= 0) return new Uint8ClampedArray(alpha)
  const size = 2 * r + 1, row = new Float32Array(alpha.length), out = new Uint8ClampedArray(alpha.length)
  for (let y = 0; y < height; y++) {
    const base = y * width
    for (let x = 0; x < width; x++) {
      let sum = 0
      for (let k = -r; k <= r; k++) sum += alpha[base + clamp(x + k, 0, width - 1)]
      row[base + x] = sum / size
    }
  }
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      let sum = 0
      for (let k = -r; k <= r; k++) sum += row[clamp(y + k, 0, height - 1) * width + x]
      out[y * width + x] = Math.round(sum / size)
    }
  }
  return out
}

/** Radii for an edge level (0~3, in matte pixels) on a plane whose long side is `longSide` px. */
export function edgeRadii(level: number, longSide: number) {
  const step = clamp(Math.round(level), EDGE_RANGE.min, EDGE_RANGE.max)
  const unit = Math.max(1, longSide / CUTOUT_MATTE_SIDE)
  return { erode: Math.round(step * unit), feather: step ? Math.max(1, Math.round(unit)) : 0 }
}

/** 가장자리 다듬기: shrinks the matte by the level and softens the new edge to drop background-colour halo. */
export function refineMatte(alpha: Uint8ClampedArray, width: number, height: number, level: number): Uint8ClampedArray {
  const { erode, feather } = edgeRadii(level, Math.max(width, height))
  return featherAlpha(erodeAlpha(alpha, width, height, erode), width, height, feather)
}

/** Source pixels with the (refined) matte as alpha, trimmed to the visible part plus padding; null when nothing is left. */
export function buildCutout(source: Rgba, alpha: Uint8ClampedArray, level: number, padding = CUTOUT_TRIM_PADDING): Rgba | null {
  if (alpha.length !== source.width * source.height) throw new Error('누끼 마스크 크기가 사진과 다릅니다.')
  const refined = refineMatte(alpha, source.width, source.height, level)
  const data = new Uint8ClampedArray(source.data)
  for (let i = 0; i < refined.length; i++) data[i * 4 + 3] = Math.round(source.data[i * 4 + 3] * refined[i] / 255)
  return trimTransparent({ data, width: source.width, height: source.height }, padding)
}

/** Pixels held by session cutout bitmaps. */
export function cutoutPixels(assets: Iterable<{ id: string; width: number; height: number }>): number {
  let total = 0
  for (const item of assets) if (isCutoutAssetId(item.id)) total += item.width * item.height
  return total
}
/** True when `adding` cutouts fit next to the ones already alive. */
export function fitsCutoutBudget(assets: Iterable<{ id: string; width: number; height: number }>, adding: { width: number; height: number }[], budget = CUTOUT_SESSION_PIXELS): boolean {
  return cutoutPixels(assets) + adding.reduce((sum, item) => sum + item.width * item.height, 0) <= budget
}

/**
 * Where new cutouts go on a square canvas: long side = share of the canvas, centred and staggered diagonally
 * so several stay visible; `existing` (stickers already there) shifts the start like library stickers do.
 */
export function cutoutPlacements(sizes: { width: number; height: number }[], canvas: number, existing = 0, share = CUTOUT_DEFAULT_SHARE): Placement[] {
  const long = canvas * share, step = canvas * 0.06
  const first = -(sizes.length - 1) / 2 + (existing % 4) * 0.5
  return sizes.map((size, index) => {
    const scale = long / Math.max(size.width, size.height)
    const offset = clamp((first + index) * step, -canvas / 4, canvas / 4)
    return { x: canvas / 2 + offset, y: canvas / 2 + offset, width: size.width * scale, height: size.height * scale, rotation: 0 }
  })
}

/** Library name for a saved cutout: photo name without extension + "_누끼" (≤ 50 chars, no control characters). */
export function cutoutName(photoName: string): string {
  const stem = photoName.replace(/\.[^.]+$/, '').replace(/\p{Cc}/gu, '').trim() || '사진'
  return `${stem.slice(0, 46)}_누끼`
}

/**
 * Request IDs for async work: a result is used only while its ID is still current.
 * `cancel()` (cancel button, dialog close, tab change) makes every earlier ID stale.
 */
export class RequestGate {
  private current = 0
  start(): number { return ++this.current }
  isCurrent(id: number): boolean { return id === this.current }
  cancel(): void { this.current++ }
}
