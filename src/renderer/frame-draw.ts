import type { PhotoExif } from '../shared/model'
import { formatExifLines, frameLayout, isNoFrame, type FrameLayout, type PhotoFrame } from '../shared/frame'

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
type RoundedPathContext = {
  beginPath(): void
  closePath(): void
  rect(x: number, y: number, w: number, h: number): void
  moveTo(x: number, y: number): void
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void
}

const FRAME_FONT = "system-ui, -apple-system, 'Segoe UI', 'Malgun Gothic', sans-serif"

export function isDarkColor(hex: string): boolean {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return 0.299 * r + 0.587 * g + 0.114 * b < 140
}

export function roundedRectPath(ctx: RoundedPathContext, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  if (radius <= 0) {
    ctx.rect(x, y, w, h)
  } else {
    ctx.moveTo(x + radius, y)
    ctx.arcTo(x + w, y, x + w, y + h, radius)
    ctx.arcTo(x + w, y + h, x, y + h, radius)
    ctx.arcTo(x, y + h, x, y, radius)
    ctx.arcTo(x, y, x + w, y, radius)
  }
  ctx.closePath()
}

/**
 * Draws the frame background and (for `shadow` style) the soft drop shadow behind the photo area.
 * Shared by both export (`drawFramedCanvas`) and live preview (`EditorCanvas`).
 */
export function drawFrameBackdrop(ctx: Context2D, layout: FrameLayout, frame: PhotoFrame, radius = frame.radius): void {
  ctx.save()
  ctx.fillStyle = frame.color
  ctx.fillRect(0, 0, layout.width, layout.height)

  if (frame.style === 'shadow') {
    const short = Math.min(layout.photoWidth, layout.photoHeight)
    const matrix = ctx.getTransform()
    const scale = Math.hypot(matrix.a, matrix.b) || 1
    const blur = Math.max(8, Math.min(layout.bottom * 1.1, Math.round(short * 0.045)))
    const offsetY = Math.max(3, Math.min(layout.bottom * 0.4, Math.round(short * 0.015)))

    ctx.save()
    ctx.shadowColor = isDarkColor(frame.color) ? 'rgba(0, 0, 0, 0.42)' : 'rgba(0, 0, 0, 0.18)'
    ctx.shadowBlur = blur * scale
    ctx.shadowOffsetX = 0
    ctx.shadowOffsetY = offsetY * scale
    ctx.fillStyle = frame.color
    roundedRectPath(ctx, layout.photoX, layout.photoY, layout.photoWidth, layout.photoHeight, radius)
    ctx.fill()
    ctx.restore()
  }

  ctx.restore()
}

/**
 * Draws Polaroid caption or EXIF shooting information inside the bottom margin.
 * Shared by both export (`drawFramedCanvas`) and live preview (`EditorCanvas`).
 */
export function drawFrameText(ctx: Context2D, layout: FrameLayout, frame: PhotoFrame, exif?: PhotoExif): void {
  if (frame.style !== 'polaroid' && frame.style !== 'exif') return
  const areaY = layout.photoY + layout.photoHeight
  const areaH = layout.bottom
  if (areaH < 8 || layout.photoWidth < 8) return

  const dark = isDarkColor(frame.color)
  const primaryColor = dark ? '#f4f4f5' : '#1f2937'
  const secondaryColor = dark ? '#a1a1aa' : '#6b7280'
  const centerX = layout.photoX + layout.photoWidth / 2
  const maxWidth = Math.max(16, layout.photoWidth * 0.94)

  ctx.save()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  if (frame.style === 'polaroid') {
    const caption = frame.caption.trim()
    if (caption) {
      const fontSize = Math.max(10, Math.min(Math.round(areaH * 0.34), Math.round(layout.photoWidth * 0.06)))
      ctx.font = `500 ${fontSize}px ${FRAME_FONT}`
      ctx.fillStyle = primaryColor
      ctx.fillText(caption, centerX, areaY + areaH / 2, maxWidth)
    }
    ctx.restore()
    return
  }

  const { primary, secondary } = formatExifLines(exif, frame)
  if (!primary && !secondary) {
    ctx.restore()
    return
  }

  if (primary && secondary) {
    const primarySize = Math.max(10, Math.min(Math.round(areaH * 0.28), Math.round(layout.photoWidth * 0.045)))
    const secondarySize = Math.max(9, Math.min(Math.round(areaH * 0.20), Math.round(primarySize * 0.74)))
    const gap = Math.max(3, Math.round(primarySize * 0.32))
    const totalH = primarySize + gap + secondarySize
    const topY = areaY + (areaH - totalH) / 2

    ctx.font = `600 ${primarySize}px ${FRAME_FONT}`
    ctx.fillStyle = primaryColor
    ctx.fillText(primary, centerX, topY + primarySize / 2, maxWidth)

    ctx.font = `400 ${secondarySize}px ${FRAME_FONT}`
    ctx.fillStyle = secondaryColor
    ctx.fillText(secondary, centerX, topY + primarySize + gap + secondarySize / 2, maxWidth)
  } else {
    const isPrimary = Boolean(primary)
    const text = primary || secondary
    const fontSize = Math.max(10, Math.min(Math.round(areaH * (isPrimary ? 0.30 : 0.24)), Math.round(layout.photoWidth * 0.045)))
    ctx.font = `${isPrimary ? 600 : 400} ${fontSize}px ${FRAME_FONT}`
    ctx.fillStyle = isPrimary ? primaryColor : secondaryColor
    ctx.fillText(text, centerX, areaY + areaH / 2, maxWidth)
  }

  ctx.restore()
}

/**
 * Renders the photo canvas inside the configured frame and returns a new OffscreenCanvas.
 * The caller owns the returned canvas and should reset its dimensions when done.
 */
export function drawFramedCanvas(photoCanvas: OffscreenCanvas | HTMLCanvasElement, frame?: PhotoFrame, exif?: PhotoExif): OffscreenCanvas {
  const layout = frameLayout(photoCanvas.width, photoCanvas.height, frame)
  const out = new OffscreenCanvas(layout.width, layout.height)
  const ctx = out.getContext('2d')
  if (!ctx) throw new Error('프레임 합성용 Canvas를 만들 수 없습니다.')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'

  if (isNoFrame(frame)) {
    ctx.drawImage(photoCanvas, 0, 0)
    return out
  }

  const active = frame!
  const effectiveRadius = active.radius * (layout.photoWidth / photoCanvas.width)
  drawFrameBackdrop(ctx, layout, active, effectiveRadius)

  ctx.save()
  if (effectiveRadius > 0) {
    roundedRectPath(ctx, layout.photoX, layout.photoY, layout.photoWidth, layout.photoHeight, effectiveRadius)
    ctx.clip()
  }
  ctx.drawImage(photoCanvas, 0, 0, photoCanvas.width, photoCanvas.height, layout.photoX, layout.photoY, layout.photoWidth, layout.photoHeight)
  ctx.restore()

  drawFrameText(ctx, layout, active, exif)
  return out
}
