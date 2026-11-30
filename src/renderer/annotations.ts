import { sortedAnnotations, type AnnotationItem } from '../shared/annotations'

type CanvasContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

function isLightHex(hex: string): boolean {
  const r = parseInt(hex.slice(1, 3), 16) / 255
  const g = parseInt(hex.slice(3, 5), 16) / 255
  const b = parseInt(hex.slice(5, 7), 16) / 255
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.82
}

const haloColor = (color: string) => isLightHex(color) ? 'rgba(17, 24, 39, 0.55)' : 'rgba(255, 255, 255, 0.88)'

function traceRoundedRect(ctx: CanvasContext, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

function drawArrow(ctx: CanvasContext, item: Extract<AnnotationItem, { kind: 'arrow' }>): void {
  const dx = item.x2 - item.x1
  const dy = item.y2 - item.y1
  const len = Math.hypot(dx, dy)
  if (len < 0.5) return
  const angle = Math.atan2(dy, dx)
  const headLen = Math.min(len * 0.75, Math.max(14, item.strokeWidth * 3.2))
  const headHalf = headLen * 0.55
  const shaftEnd = Math.max(0, len - headLen * 0.75)
  const halo = haloColor(item.color)

  const traceHead = () => {
    ctx.beginPath()
    ctx.moveTo(len, 0)
    ctx.lineTo(len - headLen, -headHalf)
    ctx.lineTo(len - headLen * 0.82, 0)
    ctx.lineTo(len - headLen, headHalf)
    ctx.closePath()
  }

  ctx.save()
  ctx.translate(item.x1, item.y1)
  ctx.rotate(angle)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  // Thin contrast halo for readability on busy photos.
  if (shaftEnd > 0) {
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(shaftEnd, 0)
    ctx.strokeStyle = halo
    ctx.lineWidth = item.strokeWidth + 3
    ctx.stroke()
  }
  traceHead()
  ctx.strokeStyle = halo
  ctx.lineWidth = 3
  ctx.stroke()

  // Main arrow shaft and head.
  if (shaftEnd > 0) {
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(shaftEnd, 0)
    ctx.strokeStyle = item.color
    ctx.lineWidth = item.strokeWidth
    ctx.stroke()
  }
  traceHead()
  ctx.fillStyle = item.color
  ctx.fill()
  ctx.restore()
}

function drawCallout(ctx: CanvasContext, item: Extract<AnnotationItem, { kind: 'callout' }>): void {
  const halo = haloColor(item.color)
  const trace = () => {
    if (item.shape === 'rect') {
      traceRoundedRect(ctx, -item.width / 2, -item.height / 2, item.width, item.height, Math.min(6, item.width / 6, item.height / 6))
    } else {
      ctx.beginPath()
      ctx.ellipse(0, 0, item.width / 2, item.height / 2, 0, 0, Math.PI * 2)
    }
  }

  ctx.save()
  ctx.translate(item.x, item.y)
  ctx.rotate(item.rotation * Math.PI / 180)
  ctx.lineJoin = 'round'

  trace()
  ctx.strokeStyle = halo
  ctx.lineWidth = item.strokeWidth + 2.5
  ctx.stroke()

  trace()
  ctx.strokeStyle = item.color
  ctx.lineWidth = item.strokeWidth
  ctx.stroke()
  ctx.restore()
}

function drawBadge(ctx: CanvasContext, item: Extract<AnnotationItem, { kind: 'badge' }>): void {
  const light = isLightHex(item.color)
  const ink = light ? '#111827' : '#ffffff'
  const ringWidth = Math.max(2, item.radius * 0.14)
  const text = String(item.number)
  const fontSize = text.length > 1 ? item.radius * 1.02 : item.radius * 1.24

  ctx.save()
  ctx.beginPath()
  ctx.arc(item.x, item.y, item.radius, 0, Math.PI * 2)
  ctx.fillStyle = item.color
  ctx.fill()
  ctx.strokeStyle = ink
  ctx.lineWidth = ringWidth
  ctx.stroke()

  ctx.fillStyle = ink
  ctx.font = `800 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, item.x, item.y + fontSize * 0.04)
  ctx.restore()
}

function drawLoupe(
  ctx: CanvasContext,
  item: Extract<AnnotationItem, { kind: 'loupe' }>,
  sourceCanvas?: CanvasImageSource,
  sourceSize?: { width: number; height: number }
): void {
  const halo = haloColor(item.color)
  const dx = item.x - item.sourceX
  const dy = item.y - item.sourceY
  const dist = Math.hypot(dx, dy)
  const thinStroke = Math.max(2, item.strokeWidth * 0.72)

  ctx.save()
  ctx.lineCap = 'round'

  // 1. Connecting line between the two circle edges when they do not overlap.
  if (dist > item.sourceRadius + item.radius) {
    const ux = dx / dist
    const uy = dy / dist
    const sx = item.sourceX + ux * item.sourceRadius
    const sy = item.sourceY + uy * item.sourceRadius
    const ex = item.x - ux * item.radius
    const ey = item.y - uy * item.radius

    ctx.beginPath()
    ctx.moveTo(sx, sy)
    ctx.lineTo(ex, ey)
    ctx.strokeStyle = halo
    ctx.lineWidth = thinStroke + 2.5
    ctx.stroke()

    ctx.beginPath()
    ctx.moveTo(sx, sy)
    ctx.lineTo(ex, ey)
    ctx.strokeStyle = item.color
    ctx.lineWidth = thinStroke
    ctx.stroke()
  }

  // 2. Source region ring on the photo.
  ctx.beginPath()
  ctx.arc(item.sourceX, item.sourceY, item.sourceRadius, 0, Math.PI * 2)
  ctx.strokeStyle = halo
  ctx.lineWidth = thinStroke + 2.5
  ctx.stroke()

  ctx.beginPath()
  ctx.arc(item.sourceX, item.sourceY, item.sourceRadius, 0, Math.PI * 2)
  ctx.strokeStyle = item.color
  ctx.lineWidth = thinStroke
  ctx.stroke()

  // 3. Magnified circle content clipped to (x, y, radius).
  ctx.save()
  ctx.beginPath()
  ctx.arc(item.x, item.y, item.radius, 0, Math.PI * 2)
  ctx.clip()
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(item.x - item.radius, item.y - item.radius, item.radius * 2, item.radius * 2)
  if (sourceCanvas) {
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.translate(item.x, item.y)
    ctx.scale(item.zoom, item.zoom)
    ctx.translate(-item.sourceX, -item.sourceY)
    if (sourceSize) ctx.drawImage(sourceCanvas, 0, 0, sourceSize.width, sourceSize.height)
    else ctx.drawImage(sourceCanvas, 0, 0)
  }
  ctx.restore()

  // 4. Target circle border.
  ctx.beginPath()
  ctx.arc(item.x, item.y, item.radius, 0, Math.PI * 2)
  ctx.strokeStyle = halo
  ctx.lineWidth = item.strokeWidth + 3
  ctx.stroke()

  ctx.beginPath()
  ctx.arc(item.x, item.y, item.radius, 0, Math.PI * 2)
  ctx.strokeStyle = item.color
  ctx.lineWidth = item.strokeWidth
  ctx.stroke()

  ctx.restore()
}

/**
 * Draws a single annotation in logical photo coordinates.
 * Both EditorCanvas (preview) and export.ts (final save) call this function for 100% pixel parity.
 */
export function drawAnnotation(
  ctx: CanvasContext,
  item: AnnotationItem,
  sourceCanvas?: CanvasImageSource,
  sourceSize?: { width: number; height: number }
): void {
  switch (item.kind) {
    case 'arrow':
      drawArrow(ctx, item)
      return
    case 'callout':
      drawCallout(ctx, item)
      return
    case 'badge':
      drawBadge(ctx, item)
      return
    case 'loupe':
      drawLoupe(ctx, item, sourceCanvas, sourceSize)
      return
  }
}

/** Draws all annotations in deterministic order: loupe → callout → arrow → badge. */
export function drawAnnotations(
  ctx: CanvasContext,
  annotations: readonly AnnotationItem[],
  sourceCanvas?: CanvasImageSource,
  sourceSize?: { width: number; height: number }
): void {
  for (const item of sortedAnnotations(annotations)) {
    drawAnnotation(ctx, item, sourceCanvas, sourceSize)
  }
}
