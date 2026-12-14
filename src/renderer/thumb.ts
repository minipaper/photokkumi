import { coverPlacement, cornerRadius, THUMB_SIZE, type ShapeItem, type ThumbBackground } from '../shared/shapes'
import { arrangeTexts, attachShapes, carryContents, templateBase, templateColors, templateTexts, type ThumbTemplate } from '../shared/thumb-templates'
import type { TextItem } from '../shared/text'
import { fitInSlot, type TemplateSlot } from '../shared/thumb-slots'
import { drawText, ensureTextFonts, withMeasuredSize } from './text'

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
const rgba = (hex: string, alpha: number) => `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${alpha})`
/** Draws one shape centered on the current origin (the caller translates/rotates). Preview and export share it. */
export function drawShape(context: Context2D, shape: ShapeItem) {
  const { width, height } = shape
  context.save()
  context.beginPath()
  if (shape.kind === 'ellipse') context.ellipse(0, 0, width / 2, height / 2, 0, 0, Math.PI * 2)
  else context.roundRect(-width / 2, -height / 2, width, height, cornerRadius(shape))
  if (shape.shadow) {
    // Like text shadows: canvas shadow values ignore the transform, so scale them by it.
    const matrix = context.getTransform(), scale = Math.hypot(matrix.a, matrix.b), size = Math.min(width, height)
    context.shadowColor = 'rgba(0, 0, 0, 0.28)'
    context.shadowBlur = Math.min(40, size * 0.06) * scale
    context.shadowOffsetX = matrix.c * Math.min(16, size * 0.02)
    context.shadowOffsetY = matrix.d * Math.min(16, size * 0.02)
  }
  if (shape.fillOpacity > 0) { context.fillStyle = rgba(shape.fill, shape.fillOpacity / 100); context.fill() }
  if (shape.strokeWidth > 0) {
    if (shape.fillOpacity > 0) context.shadowColor = 'transparent'
    context.strokeStyle = shape.stroke; context.lineWidth = shape.strokeWidth; context.stroke()
  }
  context.restore()
}
/** Background color, the photo cover-cropped into the canvas (square by default), then the dim layer. */
export function drawBackground(context: Context2D, background: ThumbBackground, photo: ImageBitmap | null, width = THUMB_SIZE, height = width) {
  context.fillStyle = background.color
  context.fillRect(0, 0, width, height)
  if (!photo || background.hidePhoto) return
  const place = coverPlacement(photo.width, photo.height, background, width, height)
  context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high'
  context.drawImage(photo, place.x, place.y, place.width, place.height)
  if (background.dim > 0) {
    const style = background.dimStyle ?? 'solid', alpha = background.dim / 100
    if (style === 'solid') context.fillStyle = `rgba(0, 0, 0, ${alpha})`
    else {
      const gradient = context.createLinearGradient(0, 0, 0, height)
      const clear = 'rgba(0, 0, 0, 0)', dark = `rgba(0, 0, 0, ${alpha})`
      // Stops in gradient space (0 = top, 1 = bottom): the dark edge reaches full strength at the photo edge.
      if (style === 'bottom') { gradient.addColorStop(0, clear); gradient.addColorStop(0.35, clear); gradient.addColorStop(1, dark) }
      else if (style === 'top') { gradient.addColorStop(0, dark); gradient.addColorStop(0.65, clear); gradient.addColorStop(1, clear) }
      else { gradient.addColorStop(0, dark); gradient.addColorStop(0.4, clear); gradient.addColorStop(0.6, clear); gradient.addColorStop(1, dark) }
      context.fillStyle = gradient
    }
    context.fillRect(0, 0, width, height)
  }
}
/** The background as a canvas-size bitmap (thumb-ratio.ts): the editor shows it as the "photo" and the export composes on top of it. */
export function renderBackground(background: ThumbBackground, photo: ImageBitmap | null, size: { width: number; height: number } = { width: THUMB_SIZE, height: THUMB_SIZE }): ImageBitmap {
  const canvas = new OffscreenCanvas(size.width, size.height)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('배경을 그릴 Canvas를 만들 수 없습니다.')
  drawBackground(context, background, photo, size.width, size.height)
  return canvas.transferToImageBitmap()
}
let placeholder: ImageBitmap | null = null
/** A made-up landscape that stands in for the photo in template previews until the user picks one. */
export function placeholderPhoto(): ImageBitmap {
  if (placeholder) return placeholder
  const size = 540, canvas = new OffscreenCanvas(size, size), context = canvas.getContext('2d')!
  const sky = context.createLinearGradient(0, 0, 0, size)
  sky.addColorStop(0, '#f3b27a'); sky.addColorStop(0.55, '#c98a9a'); sky.addColorStop(1, '#5c6f9e')
  context.fillStyle = sky; context.fillRect(0, 0, size, size)
  context.fillStyle = '#ffe6b0'; context.beginPath(); context.arc(380, 190, 60, 0, Math.PI * 2); context.fill()
  context.fillStyle = '#4b5b7c'; context.beginPath(); context.moveTo(0, 400); context.quadraticCurveTo(160, 300, 300, 380); context.quadraticCurveTo(430, 450, 540, 360); context.lineTo(540, 540); context.lineTo(0, 540); context.fill()
  context.fillStyle = '#34405a'; context.beginPath(); context.moveTo(0, 470); context.quadraticCurveTo(260, 400, 540, 480); context.lineTo(540, 540); context.lineTo(0, 540); context.fill()
  placeholder = canvas.transferToImageBitmap()
  return placeholder
}
export interface ThumbLayout { background: ThumbBackground; shapes: ShapeItem[]; texts: TextItem[]; template?: string }
/**
 * A template laid out with measured texts. Texts of the same slot keep the current content,
 * the photo choice and its crop stay, and the colors follow the chosen theme (or the template's own).
 */
export async function layoutTemplate(template: ThumbTemplate, theme: string | undefined, keep: Pick<ThumbBackground, 'photoId' | 'zoom' | 'focusX' | 'focusY'>, currentTexts: readonly TextItem[], newId: () => string = () => crypto.randomUUID()): Promise<ThumbLayout> {
  const colors = templateColors(template, theme)
  const base = templateBase(template, colors, keep, newId)
  const specs = templateTexts(template, colors, carryContents(currentTexts, template), newId)
  await ensureTextFonts(specs.map(spec => ({ style: spec.item.style }) as TextItem))
  // Text wider than its area (a long carried-over title) or taller than its `maxH` (more lines, next to 누끼 자리) shrinks to fit.
  const measured = specs.map(({ item, anchor }) => {
    const first = withMeasuredSize(item)
    const ratio = Math.min(1, anchor.max / first.width, anchor.maxH ? anchor.maxH / first.height : 1)
    if (ratio >= 1) return first
    return withMeasuredSize({ ...item, fontSize: Math.max(16, Math.floor(item.fontSize * ratio)) })
  })
  const centers = arrangeTexts(specs.map(({ anchor }, index) => ({ anchor, width: measured[index].width, height: measured[index].height })))
  const texts = measured.map((item, index) => ({ ...item, ...centers[index] }) as TextItem)
  const shapes = attachShapes(template, base.shapes, new Map(texts.map(item => [item.slot!, item])))
  return { background: base.background, shapes, texts, template: template.id }
}
const SAMPLE_LOOKS = [{ ratio: [3, 4], body: '#f2b84b', lid: '#8a5a2b' }, { ratio: [1, 1], body: '#6cc3a0', lid: '#2f6f5a' }, { ratio: [4, 5], body: '#e98a8a', lid: '#8c3b47' }]
/**
 * Simple drawn jars standing in for cutouts in 누끼 자리 (template list previews only): fitted like a real cutout,
 * with a rough version of the slot's default effect so the list shows what the template is for.
 */
export function drawSlotSamples(context: Context2D, slots: readonly TemplateSlot[]) {
  slots.forEach((slot, index) => {
    const look = SAMPLE_LOOKS[index % SAMPLE_LOOKS.length]
    const place = fitInSlot({ width: look.ratio[0], height: look.ratio[1] }, slot)
    const w = place.width * 0.8, h = place.height * 0.9, long = Math.max(w, h)
    context.save()
    context.translate(place.x, place.y); context.rotate(place.rotation * Math.PI / 180)
    const top = place.height / 2 - h
    if (slot.effect === 'ground') { context.fillStyle = 'rgba(0, 0, 0, 0.28)'; context.beginPath(); context.ellipse(0, place.height / 2, w * 0.48, w * 0.09, 0, 0, Math.PI * 2); context.fill() }
    const jar = () => { context.beginPath(); context.roundRect(-w / 2, top + h * 0.16, w, h * 0.84, w * 0.18); context.roundRect(-w * 0.34, top, w * 0.68, h * 0.2, w * 0.06) }
    if (slot.effect === 'shadow' || slot.effect === 'outline-shadow') { context.shadowColor = 'rgba(0, 0, 0, 0.35)'; context.shadowBlur = long * 0.04; context.shadowOffsetX = long * 0.015; context.shadowOffsetY = long * 0.03 }
    if (slot.effect === 'outline' || slot.effect === 'outline-shadow') { jar(); context.strokeStyle = '#ffffff'; context.lineWidth = long * 0.08; context.lineJoin = 'round'; context.stroke(); context.shadowColor = 'transparent' }
    jar(); context.fillStyle = look.body; context.fill()
    context.shadowColor = 'transparent'
    context.beginPath(); context.roundRect(-w * 0.34, top, w * 0.68, h * 0.2, w * 0.06); context.fillStyle = look.lid; context.fill()
    context.beginPath(); context.roundRect(-w * 0.3, top + h * 0.42, w * 0.6, h * 0.24, w * 0.05); context.fillStyle = 'rgba(255, 255, 255, 0.85)'; context.fill()
    context.restore()
  })
}
/**
 * Draws a laid-out thumbnail into a `size` px square (template list previews and "내 템플릿" pictures).
 * A non-square canvas (`canvas`, default 1080 square) is fitted and centered on a neutral letterbox.
 */
export function drawLayout(context: Context2D, layout: ThumbLayout, photo: ImageBitmap | null, size: number, canvas: { width: number; height: number } = { width: THUMB_SIZE, height: THUMB_SIZE }, samples?: readonly TemplateSlot[]) {
  const scale = size / Math.max(canvas.width, canvas.height)
  context.save()
  if (canvas.width !== canvas.height) { context.fillStyle = '#d5d9e0'; context.fillRect(0, 0, size, size) }
  context.translate((size - canvas.width * scale) / 2, (size - canvas.height * scale) / 2)
  context.scale(scale, scale)
  context.beginPath(); context.rect(0, 0, canvas.width, canvas.height); context.clip()
  drawBackground(context, layout.background, photo, canvas.width, canvas.height)
  const draw = (item: ShapeItem | TextItem) => {
    context.save()
    context.translate(item.x, item.y); context.rotate(item.rotation * Math.PI / 180)
    if ('kind' in item) drawShape(context, item); else drawText(context, item)
    context.restore()
  }
  // Same order as the editor: shapes → (cutouts) → texts.
  layout.shapes.forEach(draw)
  if (samples) drawSlotSamples(context, samples)
  layout.texts.forEach(draw)
  context.restore()
}
