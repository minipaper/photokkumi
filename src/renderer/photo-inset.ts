import { insetPhotoPlacement, planPhotoInset, type PhotoInsetOptions } from '../shared/photo-inset'
import type { Rgba } from '../shared/picture-import'
import { ensureFont } from './text'

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

function clipPath(context: Context2D, shape: PhotoInsetOptions['shape'], x: number, y: number, w: number, h: number, radius: number) {
  context.beginPath()
  if (shape === 'circle') context.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2)
  else if (radius > 0) context.roundRect(x, y, w, h, radius)
  else context.rect(x, y, w, h)
}

/** Draws a framed inset photo (circle / rounded / polaroid) onto `context` at full plan resolution. */
export function drawPhotoInset(context: Context2D, photo: CanvasImageSource & { width: number; height: number }, options: PhotoInsetOptions) {
  const plan = planPhotoInset(options)
  context.clearRect(0, 0, plan.canvasWidth, plan.canvasHeight)

  // Outer frame + optional drop shadow.
  context.save()
  if (options.shadow) {
    context.shadowColor = 'rgba(0, 0, 0, 0.28)'
    context.shadowBlur = 22
    context.shadowOffsetX = 0
    context.shadowOffsetY = 10
  }
  clipPath(context, options.shape, plan.frame.x, plan.frame.y, plan.frame.width, plan.frame.height, plan.outerRadius)
  context.fillStyle = options.borderColor
  context.fill()
  context.restore()

  // Clipped photo area.
  context.save()
  clipPath(context, options.shape, plan.photo.x, plan.photo.y, plan.photo.width, plan.photo.height, plan.innerRadius)
  context.clip()
  const placed = insetPhotoPlacement(photo.width, photo.height, options, plan)
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  context.drawImage(photo, placed.x, placed.y, placed.width, placed.height)
  context.restore()

  // Subtle hairline around the polaroid photo window + optional centered caption on the bottom chin.
  if (options.shape === 'polaroid') {
    context.save()
    clipPath(context, 'polaroid', plan.photo.x, plan.photo.y, plan.photo.width, plan.photo.height, plan.innerRadius)
    context.strokeStyle = 'rgba(0, 0, 0, 0.08)'
    context.lineWidth = 2
    context.stroke()
    const caption = options.caption.trim()
    if (caption && plan.captionRect) {
      let fontSize = 42
      const maxW = plan.captionRect.width - 24
      context.font = `700 ${fontSize}px "pretendard", sans-serif`
      const measured = context.measureText(caption).width
      if (measured > maxW && measured > 0) {
        fontSize = Math.max(18, Math.floor(fontSize * maxW / measured))
        context.font = `700 ${fontSize}px "pretendard", sans-serif`
      }
      context.fillStyle = '#222222'
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillText(caption, plan.captionRect.x + plan.captionRect.width / 2, plan.captionRect.y + plan.captionRect.height / 2 + 2)
    }
    context.restore()
  }
}

/** Renders the framed inset photo into an RGBA buffer ready to register as a session-only thumbnail sticker. */
export async function renderPhotoInsetRgba(photo: ImageBitmap, options: PhotoInsetOptions): Promise<Rgba> {
  if (options.shape === 'polaroid' && options.caption.trim()) await ensureFont('pretendard', true)
  const plan = planPhotoInset(options)
  const canvas = new OffscreenCanvas(plan.canvasWidth, plan.canvasHeight)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('사진 액자 캔버스를 만들 수 없습니다.')
  drawPhotoInset(context, photo, options)
  const image = context.getImageData(0, 0, plan.canvasWidth, plan.canvasHeight)
  return { data: new Uint8ClampedArray(image.data), width: plan.canvasWidth, height: plan.canvasHeight }
}
