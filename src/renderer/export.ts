import { DEFAULT_OUTPUT, outputSize, type OutputSettings } from '../shared/output'
import { isColorRegionStyle, type BlurRegion, type PhotoExif, type StickerInstance } from '../shared/model'
import { buildRegionPatch, drawColorRegion, regionPath } from './regions'
import { renderAdjusted, releaseCanvas } from './filters'
import { NEUTRAL_ADJUSTMENTS, type Adjustments } from '../shared/filters'
import type { TextItem } from '../shared/text'
import { drawText, ensureTextFonts } from './text'
import { drawShape } from './thumb'
import type { ShapeItem } from '../shared/shapes'
import type { AnnotationItem } from '../shared/annotations'
import { drawAnnotations } from './annotations'
import { cropArea, type CropRect } from '../shared/crop'
import { drawWatermark, ensureWatermarkFont } from './watermark'
import { isNoFrame, type PhotoFrame } from '../shared/frame'
import { drawFramedCanvas } from './frame-draw'
import type { BgRemoval, DemoireEdit, InpaintPatch } from '../shared/ai-edit'
import type { AiLayerEntry } from './ai-engine'
import { renderPhotoBase } from './ai-compose'
import { drawStickerEffect, effectKeyOf, ensureStickerEffects } from './sticker-effect-cache'
/** PNG encoding runs in a worker: main-thread canvas encoding waits for idle time and stalled saves for seconds when the window was behind. */
export function encodePng(bitmap: ImageBitmap): Promise<Uint8Array> {
  const worker = new Worker(new URL('./encode-worker.ts', import.meta.url), { type: 'module' })
  return new Promise((resolve, reject) => {
    const fail = () => { worker.terminate(); reject(new Error('PNG 인코딩에 실패했습니다.')) }
    worker.onmessage = (event: MessageEvent<{ buffer?: ArrayBuffer }>) => { if (!event.data.buffer) { fail(); return } worker.terminate(); resolve(new Uint8Array(event.data.buffer)) }
    worker.onerror = fail
    worker.postMessage({ bitmap }, [bitmap])
  })
}
export async function composePng(...args: Parameters<typeof composeBitmap>): Promise<Uint8Array> {
  return encodePng(await composeBitmap(...args))
}
/** The saved picture as a bitmap (photo → AI demoire → AI patches → adjustments → AI bg removal → regions → shapes → stickers → annotations → texts → watermark → frame); the caller closes it. 사진 합치기 draws edited photos with it. */
export async function composeBitmap(photo: ImageBitmap, instances: StickerInstance[], assets: ReadonlyMap<string, { bitmap: ImageBitmap }>, output: OutputSettings = DEFAULT_OUTPUT, regions: BlurRegion[] = [], adjust: Adjustments = NEUTRAL_ADJUSTMENTS, texts: TextItem[] = [], shapes: ShapeItem[] = [], crop?: CropRect, annotations: AnnotationItem[] = [], frame?: PhotoFrame, exif?: PhotoExif, ai?: { demoire?: DemoireEdit; inpaintPatches?: InpaintPatch[]; bgRemoval?: BgRemoval; layers?: ReadonlyMap<string, AiLayerEntry> }): Promise<ImageBitmap> {
  // Fonts must be ready before drawing, or canvas silently falls back to another face.
  await Promise.all([ensureTextFonts(texts), ensureWatermarkFont(output.watermark)])
  const canvas = new OffscreenCanvas(1, 1)
  // Order: AI demoire → AI patches → adjustments → AI bg removal → blur/mosaic → shapes → stickers → annotations → texts → watermark.
  const adjusted = ai?.layers
    ? renderPhotoBase(photo, adjust, ai.inpaintPatches, ai.bgRemoval, ai.layers, undefined, ai.demoire)
    : renderAdjusted(photo, adjust)
  const base = adjusted ?? photo
  const needsLoupeSource = annotations.some(item => item.kind === 'loupe')
  let loupeCanvas: OffscreenCanvas | null = null
  // A crop saves only that part of the photo; everything is still placed in original coordinates.
  const area = cropArea(crop, photo)
  const size = outputSize(area.width, area.height, output)
  canvas.width = size.width
  canvas.height = size.height
  // Sticker outlines/shadows are the same baked layers the editor shows (sticker-effect-cache.ts).
  let effects: Awaited<ReturnType<typeof ensureStickerEffects>> | null = null
  try {
    effects = await ensureStickerEffects(instances, assets)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('합성용 Canvas를 만들 수 없습니다.')
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    if (output.format === 'jpg') { context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height) }
    context.save()
    context.scale(size.width / area.width, size.height / area.height)
    context.translate(-area.x, -area.y)

    const paintRegions = (target: OffscreenCanvasRenderingContext2D) => {
      for (const region of regions) {
        if (isColorRegionStyle(region.style)) { drawColorRegion(target, region); continue }
        const patch = buildRegionPatch(base, region)
        if (!patch) continue
        target.save()
        regionPath(target, region); target.clip()
        target.drawImage(patch.canvas, patch.bounds.x, patch.bounds.y)
        target.restore()
        patch.canvas.width = 0; patch.canvas.height = 0
      }
    }

    let loupeSource: CanvasImageSource = base
    if (needsLoupeSource && regions.length > 0) {
      loupeCanvas = new OffscreenCanvas(photo.width, photo.height)
      const loupeCtx = loupeCanvas.getContext('2d')
      if (!loupeCtx) throw new Error('돋보기 합성용 Canvas를 만들 수 없습니다.')
      loupeCtx.drawImage(base, 0, 0)
      paintRegions(loupeCtx)
      loupeSource = loupeCanvas
      context.drawImage(loupeCanvas, 0, 0)
    } else {
      context.drawImage(base, 0, 0)
      // Regions hide photo pixels only; stickers are always drawn above them.
      paintRegions(context)
    }
    for (const shape of shapes) {
      context.save()
      context.translate(shape.x, shape.y)
      context.rotate(shape.rotation * Math.PI / 180)
      drawShape(context, shape)
      context.restore()
    }
    for (const placement of [...instances].sort((a, b) => a.zOrder - b.zOrder)) {
      const sticker = assets.get(placement.assetId)?.bitmap
      if (!sticker) throw new Error('스티커 이미지가 없습니다.')
      const effect = placement.effect && effects.entries.get(effectKeyOf(placement)!)
      if (placement.effect && effect) drawStickerEffect(context, placement, placement.effect, effect)
      context.save()
      context.translate(placement.x, placement.y)
      context.rotate(placement.rotation * Math.PI / 180)
      context.drawImage(sticker, -placement.width / 2, -placement.height / 2, placement.width, placement.height)
      context.restore()
    }
    if (annotations.length > 0) {
      drawAnnotations(context, annotations, loupeSource, { width: photo.width, height: photo.height })
    }
    for (const text of texts) {
      context.save()
      context.translate(text.x, text.y)
      context.rotate(text.rotation * Math.PI / 180)
      drawText(context, text)
      context.restore()
    }
    context.restore()
    if (output.watermark?.enabled) {
      const wmSticker = output.watermark.kind === 'sticker' && output.watermark.stickerId
        ? assets.get(output.watermark.stickerId)?.bitmap ?? null
        : null
      drawWatermark(context, canvas.width, canvas.height, output.watermark, wmSticker)
    }
    if (!isNoFrame(frame)) {
      const framed = drawFramedCanvas(canvas, frame, exif)
      try {
        return framed.transferToImageBitmap()
      } finally {
        framed.width = 0
        framed.height = 0
      }
    }
    return canvas.transferToImageBitmap()
  } finally {
    effects?.release()
    canvas.width = 0; canvas.height = 0
    if (loupeCanvas) { loupeCanvas.width = 0; loupeCanvas.height = 0 }
    releaseCanvas(adjusted)
  }
}
