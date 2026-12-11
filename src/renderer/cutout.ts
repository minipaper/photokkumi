import { buildCutout, cutoutCropRect, cutoutWorkSize, type CutoutBox } from '../shared/cutout'
import type { Rgba } from '../shared/picture-import'
import { runAiBackgroundMatte } from './ai-engine'

/** Source pixels of the crop (at work size) and the model's raw matte, kept so 가장자리 다듬기 never re-runs the model. */
export interface RawCutout { source: Rgba; alpha: Uint8ClampedArray }

function context(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width; canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('누끼 캔버스를 만들 수 없습니다.')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  return { canvas, ctx }
}

/**
 * Runs ORMBG on the target box (plus context) of `photo`, or the whole photo without a box.
 * The model always sees 1024×1024, so a smaller box gives it more pixels of the subject.
 */
export async function runCutoutMatte(photo: ImageBitmap, box: CutoutBox | null): Promise<RawCutout> {
  const rect = cutoutCropRect(box, photo.width, photo.height)
  const work = cutoutWorkSize(rect.width, rect.height)
  const { canvas, ctx } = context(work.width, work.height)
  try {
    ctx.drawImage(photo, rect.x, rect.y, rect.width, rect.height, 0, 0, work.width, work.height)
    const source: Rgba = { data: new Uint8ClampedArray(ctx.getImageData(0, 0, work.width, work.height).data), width: work.width, height: work.height }
    const { layer } = await runAiBackgroundMatte(canvas)
    try {
      ctx.clearRect(0, 0, work.width, work.height)
      ctx.drawImage(layer.bitmap, 0, 0, work.width, work.height)
      const pixels = ctx.getImageData(0, 0, work.width, work.height).data
      const alpha = new Uint8ClampedArray(work.width * work.height)
      for (let i = 0; i < alpha.length; i++) alpha[i] = pixels[i * 4 + 3]
      return { source, alpha }
    } finally { layer.bitmap.close() }
  } finally { canvas.width = 0; canvas.height = 0 }
}

/** The cut-out subject with the edge level applied and transparent margins trimmed; null when no subject was found. */
export function finishCutout(raw: RawCutout, level: number): Rgba | null {
  return buildCutout(raw.source, raw.alpha, level)
}

/** Draws a cutout into a canvas (used for the dialog preview). */
export function paintRgba(canvas: HTMLCanvasElement, image: Rgba) {
  canvas.width = image.width; canvas.height = image.height
  canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0)
}

export async function rgbaBitmap(image: Rgba, premultiplyAlpha: PremultiplyAlpha = 'none'): Promise<ImageBitmap> {
  return createImageBitmap(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), { premultiplyAlpha })
}

/** PNG bytes of a session cutout bitmap (for 라이브러리에 저장). */
export async function bitmapPng(bitmap: ImageBitmap): Promise<Uint8Array> {
  const { canvas, ctx } = context(bitmap.width, bitmap.height)
  try {
    ctx.drawImage(bitmap, 0, 0)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('PNG를 만들지 못했습니다.')
    return new Uint8Array(await blob.arrayBuffer())
  } finally { canvas.width = 0; canvas.height = 0 }
}
