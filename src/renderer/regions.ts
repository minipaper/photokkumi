import { isColorRegionStyle, regionColor, type BlurRegion, type RegionShape } from '../shared/model'
import { regionBounds, regionPatch, sourceRect, type Rect } from '../shared/effects'
import type { PhotoSource } from './filters'
export interface RegionPatch { canvas: HTMLCanvasElement; bounds: Rect }
/** Builds the blur/mosaic pixels for one region from the original photo (logical photo pixels). */
export function buildRegionPatch(photo: PhotoSource, region: BlurRegion): RegionPatch | null {
  if (isColorRegionStyle(region.style)) return null
  const bounds = regionBounds(region, photo.width, photo.height)
  if (!bounds) return null
  const source = sourceRect(region, bounds, photo.width, photo.height)
  const reader = document.createElement('canvas')
  reader.width = source.width; reader.height = source.height
  const readContext = reader.getContext('2d', { willReadFrequently: true })
  if (!readContext) throw new Error('블러용 Canvas를 만들 수 없습니다.')
  readContext.drawImage(photo, source.x, source.y, source.width, source.height, 0, 0, source.width, source.height)
  const pixels = readContext.getImageData(0, 0, source.width, source.height)
  reader.width = 0; reader.height = 0
  const patch = regionPatch(region, { data: pixels.data, width: source.width, height: source.height }, source, bounds)
  const canvas = document.createElement('canvas')
  canvas.width = bounds.width; canvas.height = bounds.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('블러용 Canvas를 만들 수 없습니다.')
  context.putImageData(new ImageData(new Uint8ClampedArray(patch.data), patch.width, patch.height), 0, 0)
  return { canvas, bounds }
}
type PathContext = { ellipse: CanvasRenderingContext2D['ellipse']; beginPath(): void; closePath(): void; moveTo(x: number, y: number): void; lineTo(x: number, y: number): void }
/** Adds the region's rotated ellipse or rectangle to the current path (photo coordinates). */
export function regionPath(context: PathContext, region: BlurRegion) {
  const angle = region.rotation * Math.PI / 180
  context.beginPath()
  if (region.shape === 'rect') {
    const cos = Math.cos(angle), sin = Math.sin(angle), a = region.width / 2, b = region.height / 2
    const corners = [[-a, -b], [a, -b], [a, b], [-a, b]].map(([dx, dy]) => [region.x + dx * cos - dy * sin, region.y + dx * sin + dy * cos])
    context.moveTo(corners[0][0], corners[0][1])
    for (const [x, y] of corners.slice(1)) context.lineTo(x, y)
  } else context.ellipse(region.x, region.y, region.width / 2, region.height / 2, angle, 0, Math.PI * 2)
  context.closePath()
}
// Fixed deterministic torn-edge offsets (0 = outer box edge, 1 = deepest inward notch) so preview and export match pixel-for-pixel.
const RIGHT_TEAR = [0.05, 0.72, 0.18, 0.92, 0.25, 0.65, 0.1, 0.85, 0.3, 0.95, 0.15, 0.75, 0.08, 0.82, 0.22, 0.68, 0.12] as const
const LEFT_TEAR = [0.14, 0.8, 0.22, 0.64, 0.08, 0.9, 0.28, 0.7, 0.12, 0.86, 0.2, 0.94, 0.16, 0.74, 0.26, 0.66, 0.06] as const
const FIBER_LINES = [0.16, 0.34, 0.52, 0.71, 0.87] as const
function parseHexRgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]
}
/** Masking-tape contour in local coordinates centered at (0, 0), strictly inside [-width/2, width/2] × [-height/2, height/2]. */
function tapeLocalPath(context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, width: number, height: number, shape: RegionShape) {
  const hw = width / 2, hh = height / 2
  context.beginPath()
  if (shape === 'ellipse') {
    context.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2)
    context.closePath()
    return
  }
  const tear = Math.min(width * 0.06, Math.max(2, height * 0.12), 12)
  const steps = RIGHT_TEAR.length - 1
  context.moveTo(-hw + LEFT_TEAR[0] * tear, -hh)
  for (let i = 0; i <= steps; i++) context.lineTo(hw - RIGHT_TEAR[i] * tear, -hh + (i / steps) * height)
  for (let i = steps; i >= 0; i--) context.lineTo(-hw + LEFT_TEAR[i] * tear, -hh + (i / steps) * height)
  context.closePath()
}
/**
 * Draws a 'solid' or 'tape' region in logical photo coordinates.
 * Both are 100% opaque inside their silhouette so sensitive text underneath never shows through.
 */
export function drawColorRegion(context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, region: BlurRegion) {
  const color = regionColor(region)
  if (region.style === 'solid') {
    context.save()
    context.globalAlpha = 1
    regionPath(context, region)
    context.fillStyle = color
    context.fill()
    context.restore()
    return
  }
  if (region.style !== 'tape') return
  const shape: RegionShape = region.shape ?? 'ellipse'
  const w = region.width, h = region.height, hw = w / 2, hh = h / 2
  const [r, g, b] = parseHexRgb(color)
  const light = 0.299 * r + 0.587 * g + 0.114 * b >= 128
  context.save()
  context.globalAlpha = 1
  context.translate(region.x, region.y)
  context.rotate(region.rotation * Math.PI / 180)
  // 1. Fully opaque base fill guarantees 0% bleed-through of underlying photo pixels.
  tapeLocalPath(context, w, h, shape)
  context.fillStyle = color
  context.fill()
  // 2. Subtle deterministic paper grain & diagonal washi highlight, strictly clipped inside the tape.
  context.clip()
  context.fillStyle = light ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.08)'
  const bandW = Math.max(4, w * 0.12), skew = h * 0.45
  for (const frac of [0.22, 0.68]) {
    const x0 = -hw + w * frac
    context.beginPath()
    context.moveTo(x0, -hh); context.lineTo(x0 + bandW, -hh)
    context.lineTo(x0 + bandW - skew, hh); context.lineTo(x0 - skew, hh)
    context.closePath()
    context.fill()
  }
  const fiberWidth = Math.max(0.75, Math.min(2, h * 0.015))
  context.strokeStyle = light ? 'rgba(0, 0, 0, 0.035)' : 'rgba(255, 255, 255, 0.05)'
  context.lineWidth = fiberWidth
  for (const frac of FIBER_LINES) {
    const y = -hh + h * frac
    context.beginPath(); context.moveTo(-hw, y); context.lineTo(hw, y); context.stroke()
  }
  const edgeWidth = Math.max(1, Math.min(3, h * 0.03))
  context.strokeStyle = light ? 'rgba(255, 255, 255, 0.32)' : 'rgba(255, 255, 255, 0.12)'
  context.lineWidth = edgeWidth
  context.beginPath(); context.moveTo(-hw, -hh + edgeWidth / 2); context.lineTo(hw, -hh + edgeWidth / 2); context.stroke()
  context.strokeStyle = light ? 'rgba(0, 0, 0, 0.08)' : 'rgba(0, 0, 0, 0.22)'
  context.beginPath(); context.moveTo(-hw, hh - edgeWidth / 2); context.lineTo(hw, hh - edgeWidth / 2); context.stroke()
  // Soft inner contour keeps light/white tape legible against white receipts while staying inside the clip.
  tapeLocalPath(context, w, h, shape)
  context.strokeStyle = light ? 'rgba(0, 0, 0, 0.07)' : 'rgba(255, 255, 255, 0.09)'
  context.lineWidth = Math.max(1, Math.min(2, Math.min(w, h) * 0.02))
  context.stroke()
  context.restore()
}
export const regionKey = (region: BlurRegion) => [region.x, region.y, region.width, region.height, region.rotation, region.style, region.strength, region.shape ?? 'ellipse', region.color ?? ''].join(':')
