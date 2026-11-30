import { validPlacement, validRegionColor, type Placement } from './model'

export const MAX_INPAINT_PATCHES = 30
export const LAMA_INPUT_SIZE = 512
export const ORMBG_INPUT_SIZE = 1024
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
