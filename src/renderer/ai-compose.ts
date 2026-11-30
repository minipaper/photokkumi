import { isNeutral, type Adjustments } from '../shared/filters'
import type { BgRemoval, InpaintPatch } from '../shared/ai-edit'
import { releaseCanvas, renderAdjusted } from './filters'
import type { AiLayerEntry } from './ai-engine'

export function hasAiEdits(
  inpaintPatches: readonly InpaintPatch[] | undefined,
  bgRemoval: BgRemoval | undefined
): boolean {
  return !!inpaintPatches?.length || !!bgRemoval
}

function drawMatteMask(
  ctx: CanvasRenderingContext2D,
  matte: ImageBitmap,
  width: number,
  height: number,
  rotation: number
): void {
  const deg = ((rotation % 360) + 360) % 360
  ctx.save()
  ctx.globalCompositeOperation = 'destination-in'
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  if (deg === 0) {
    ctx.drawImage(matte, 0, 0, width, height)
  } else {
    ctx.translate(width / 2, height / 2)
    ctx.rotate((deg * Math.PI) / 180)
    const swapped = deg === 90 || deg === 270
    const drawW = swapped ? height : width
    const drawH = swapped ? width : height
    ctx.drawImage(matte, -drawW / 2, -drawH / 2, drawW, drawH)
  }
  ctx.restore()
}

/**
 * Renders the photo base layer with non-destructive AI Eraser patches, color adjustments,
 * and AI Background Removal (transparent / bokeh blur / solid color).
 * Returns null when neither adjustments nor AI edits are active (zero overhead fast path).
 */
export function renderPhotoBase(
  photo: ImageBitmap,
  adjust: Adjustments,
  inpaintPatches: readonly InpaintPatch[] | undefined,
  bgRemoval: BgRemoval | undefined,
  aiLayers: ReadonlyMap<string, AiLayerEntry>,
  maxSide?: number
): HTMLCanvasElement | null {
  const hasPatches = !!inpaintPatches?.length
  const hasBg = !!bgRemoval && aiLayers.has(bgRemoval.matteId)
  const neutral = isNeutral(adjust)
  if (!hasPatches && !hasBg && neutral) return null
  if (!hasPatches && !hasBg) return renderAdjusted(photo, adjust, maxSide)

  const scale = maxSide ? Math.min(1, maxSide / Math.max(photo.width, photo.height)) : 1
  const width = Math.max(1, Math.round(photo.width * scale))
  const height = Math.max(1, Math.round(photo.height * scale))

  const baseCanvas = document.createElement('canvas')
  baseCanvas.width = width
  baseCanvas.height = height
  const baseCtx = baseCanvas.getContext('2d')
  if (!baseCtx) return null
  baseCtx.imageSmoothingEnabled = true
  baseCtx.imageSmoothingQuality = 'high'
  baseCtx.drawImage(photo, 0, 0, width, height)

  if (hasPatches && inpaintPatches) {
    for (const patch of inpaintPatches) {
      const layer = aiLayers.get(patch.layerId)
      if (!layer) continue
      baseCtx.save()
      baseCtx.translate(patch.x * scale, patch.y * scale)
      if (patch.rotation) baseCtx.rotate((patch.rotation * Math.PI) / 180)
      baseCtx.drawImage(
        layer.bitmap,
        (-patch.width * scale) / 2,
        (-patch.height * scale) / 2,
        patch.width * scale,
        patch.height * scale
      )
      baseCtx.restore()
    }
  }

  let working = baseCanvas
  if (!neutral) {
    const adjusted = renderAdjusted(working, adjust)
    if (adjusted) {
      releaseCanvas(working)
      working = adjusted
    }
  }

  if (!hasBg || !bgRemoval) return working
  const matteEntry = aiLayers.get(bgRemoval.matteId)
  if (!matteEntry) return working

  // Build masked foreground (subject only).
  const fgCanvas = document.createElement('canvas')
  fgCanvas.width = width
  fgCanvas.height = height
  const fgCtx = fgCanvas.getContext('2d')
  if (!fgCtx) return working
  fgCtx.drawImage(working, 0, 0)
  drawMatteMask(fgCtx, matteEntry.bitmap, width, height, bgRemoval.rotation)

  if (bgRemoval.mode === 'transparent') {
    releaseCanvas(working)
    return fgCanvas
  }

  const outCanvas = document.createElement('canvas')
  outCanvas.width = width
  outCanvas.height = height
  const outCtx = outCanvas.getContext('2d')
  if (!outCtx) {
    releaseCanvas(fgCanvas)
    return working
  }

  if (bgRemoval.mode === 'solid') {
    outCtx.fillStyle = bgRemoval.color
    outCtx.fillRect(0, 0, width, height)
    outCtx.drawImage(fgCanvas, 0, 0)
  } else {
    // Bokeh blur: scale blur radius proportionally to canvas size and pad edges slightly to avoid transparent border bleed.
    const refEdge = Math.max(photo.width, photo.height)
    const blurPx = Math.max(1, (bgRemoval.blur * (Math.max(width, height) / Math.max(1, refEdge))) * (refEdge / 1200))
    outCtx.drawImage(working, 0, 0)
    outCtx.save()
    outCtx.filter = `blur(${blurPx.toFixed(1)}px)`
    const pad = Math.ceil(blurPx * 1.5)
    outCtx.drawImage(working, -pad, -pad, width + pad * 2, height + pad * 2)
    outCtx.restore()
    outCtx.drawImage(fgCanvas, 0, 0)
  }

  releaseCanvas(working)
  releaseCanvas(fgCanvas)
  return outCanvas
}

/** Convenience helper returning a full-res snapshot with current AI patches applied (used as input for subsequent AI passes). */
export function renderPhotoWithPatches(
  photo: ImageBitmap,
  inpaintPatches: readonly InpaintPatch[] | undefined,
  aiLayers: ReadonlyMap<string, AiLayerEntry>
): HTMLCanvasElement | null {
  if (!inpaintPatches?.length) return null
  const canvas = document.createElement('canvas')
  canvas.width = photo.width
  canvas.height = photo.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(photo, 0, 0)
  for (const patch of inpaintPatches) {
    const layer = aiLayers.get(patch.layerId)
    if (!layer) continue
    ctx.save()
    ctx.translate(patch.x, patch.y)
    if (patch.rotation) ctx.rotate((patch.rotation * Math.PI) / 180)
    ctx.drawImage(layer.bitmap, -patch.width / 2, -patch.height / 2, patch.width, patch.height)
    ctx.restore()
  }
  return canvas
}
