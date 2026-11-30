import { watermarkBox, watermarkStickerSize, type WatermarkSettings } from '../shared/watermark'
import { ensureFont, fontCss } from './text'

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

/** Loads the watermark's bundled font before measuring or painting so canvas never falls back to another face. */
export async function ensureWatermarkFont(watermark?: WatermarkSettings): Promise<void> {
  if (!watermark?.enabled || watermark.kind !== 'text') return
  await ensureFont(watermark.fontId, false)
}

/**
 * Draws the enabled blog watermark in output/frame coordinates (0..width, 0..height).
 * Both EditorCanvas preview and export.ts composeBitmap call this same function so placement and appearance match.
 */
export function drawWatermark(
  ctx: Context2D,
  width: number,
  height: number,
  settings: WatermarkSettings,
  stickerBitmap?: ImageBitmap | null
): void {
  if (!settings.enabled || width <= 0 || height <= 0) return
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, width, height)
  ctx.clip()
  ctx.globalAlpha = Math.max(0.1, Math.min(1, settings.opacity / 100))

  if (settings.kind === 'sticker') {
    if (!stickerBitmap || stickerBitmap.width <= 0 || stickerBitmap.height <= 0) {
      ctx.restore()
      return
    }
    const size = watermarkStickerSize(width, height, settings, stickerBitmap.width, stickerBitmap.height)
    const box = watermarkBox(width, height, settings, size)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(stickerBitmap, box.x, box.y, box.width, box.height)
    ctx.restore()
    return
  }

  const text = settings.text.trim()
  if (!text) {
    ctx.restore()
    return
  }

  const REF = 100
  ctx.font = fontCss(settings.fontId, false, REF)
  const metrics = ctx.measureText(text)
  const refW = Math.max(1, metrics.width)
  const refAscent = metrics.actualBoundingBoxAscent || REF * 0.8
  const refDescent = metrics.actualBoundingBoxDescent || REF * 0.2
  const refH = Math.max(REF, refAscent + refDescent)

  const shortEdge = Math.min(width, height)
  const longEdge = Math.max(width, height)
  const margin = shortEdge * settings.margin / 100
  const availW = Math.max(1, width - margin * 2)
  const availH = Math.max(1, height - margin * 2)
  const targetW = Math.min(availW, longEdge * settings.scale / 100)
  const maxH = Math.min(availH, Math.max(8, targetW * 0.4))
  const ratio = Math.min(targetW / refW, maxH / refH)
  const fontSize = Math.max(6, REF * ratio)
  const boxW = Math.min(availW, refW * (fontSize / REF))
  const boxH = Math.min(availH, refH * (fontSize / REF))
  const box = watermarkBox(width, height, settings, { width: boxW, height: boxH })

  ctx.font = fontCss(settings.fontId, false, fontSize)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  ctx.miterLimit = 2

  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2

  if (settings.shadow) {
    // Shadow parameters ignore canvas transforms, so scale blur/offset by the current transform matrix.
    const matrix = ctx.getTransform()
    const scale = Math.hypot(matrix.a, matrix.b) || 1
    const offset = fontSize * 0.05
    ctx.shadowColor = 'rgba(0, 0, 0, 0.65)'
    ctx.shadowBlur = fontSize * 0.16 * scale
    ctx.shadowOffsetX = matrix.c * offset
    ctx.shadowOffsetY = matrix.d * offset
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)'
    ctx.lineWidth = Math.max(1, fontSize * 0.08)
    ctx.strokeText(text, cx, cy)
    ctx.shadowColor = 'transparent'
  }

  ctx.fillStyle = settings.color
  ctx.fillText(text, cx, cy)
  ctx.restore()
}
