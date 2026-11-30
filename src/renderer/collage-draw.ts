import { centeredBaseline, coverSource, DEFAULT_VIEW, type CellView, type CollageCell, type CollagePlan, type CompareLabelConfig, type Point, type Rect, type Size } from '../shared/collage'
import { fontFamilyList } from '../shared/fonts'
import { stopmotionSchedule, WIPE_FRAME_COUNT, wipeFps, wipeProgress, type PhotoGifDelay, type WipeSpeed } from '../shared/photo-gif'
import { encodePng } from './export'
/** A photo for a cell: `width`/`height` are the edited photo's real size; `bitmap` may be a smaller preview copy of it. */
export interface CollageSource extends Size { bitmap: ImageBitmap }
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

/** Corner radius that fits a polygon corner: the arc's tangent points stay within half of each neighbouring edge. */
function cornerRadius(prev: Point, point: Point, next: Point, radius: number) {
  const ax = prev.x - point.x, ay = prev.y - point.y, bx = next.x - point.x, by = next.y - point.y
  const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by)
  if (la < 1e-6 || lb < 1e-6) return 0
  const angle = Math.acos(Math.min(1, Math.max(-1, (ax * bx + ay * by) / (la * lb))))
  return Math.max(0, Math.min(radius, Math.tan(angle / 2) * Math.min(la, lb) / 2))
}
/** A convex polygon cell, its corners rounded by up to `radius` (sharp corners get less so the arc fits). */
export function polygonPath(context: Context, points: readonly Point[], radius: number) {
  context.beginPath()
  const n = points.length
  if (radius <= 0) {
    points.forEach((point, index) => { if (index) context.lineTo(point.x, point.y); else context.moveTo(point.x, point.y) })
  } else {
    const last = points[n - 1], first = points[0]
    context.moveTo((last.x + first.x) / 2, (last.y + first.y) / 2)
    points.forEach((point, index) => {
      const next = points[(index + 1) % n]
      context.arcTo(point.x, point.y, next.x, next.y, cornerRadius(points[(index + n - 1) % n], point, next, radius))
    })
  }
  context.closePath()
}
export function cellPath(context: Context, cell: Rect, radius: number, shape?: readonly Point[]) {
  if (shape) { polygonPath(context, shape, radius); return }
  context.beginPath()
  if (radius > 0) context.roundRect(cell.x, cell.y, cell.width, cell.height, Math.min(radius, cell.width / 2, cell.height / 2))
  else context.rect(cell.x, cell.y, cell.width, cell.height)
}
/** Draws the photo into its cell, covering it; the preview and the saved file both use this in output pixels. */
export function drawCell(context: Context, cell: Rect, source: CollageSource, view: CellView, radius: number, shape?: readonly Point[]) {
  const part = coverSource(source, cell, view)
  const sx = source.bitmap.width / source.width, sy = source.bitmap.height / source.height
  context.save()
  cellPath(context, cell, radius, shape); context.clip()
  context.drawImage(source.bitmap, part.x * sx, part.y * sy, part.width * sx, part.height * sy, cell.x, cell.y, cell.width, cell.height)
  context.restore()
}

/** `#rrggbb` at `alpha` as an rgba() string. */
function withAlpha(hex: string, alpha: number) {
  const value = Number.parseInt(hex.slice(1), 16)
  return `rgba(${value >> 16 & 255}, ${value >> 8 & 255}, ${value & 255}, ${alpha})`
}
interface Ink { ascent: number; descent: number }
const inkCache = new Map<string, Ink>()
/**
 * Height of the drawn glyphs above/below the alphabetic baseline, read from the pixels of a scratch rendering (edge rows
 * weighted by their coverage). measureText().actualBoundingBox* is the fallback: in Chromium it was up to 2 px off for
 * Noto Sans KR/Serif KR at 36 px, enough to show in a pill. Cached per font+text once the font is loaded.
 */
function inkExtent(font: string, fontSize: number, text: string, metrics: TextMetrics): Ink {
  const key = `${font}\n${text}`
  const hit = inkCache.get(key)
  if (hit) return hit
  const fallback = { ascent: metrics.actualBoundingBoxAscent, descent: metrics.actualBoundingBoxDescent }
  const width = Math.ceil(metrics.width + fontSize * 2), height = Math.ceil(fontSize * 3), baseline = Math.round(fontSize * 2)
  const scratch = new OffscreenCanvas(Math.max(1, width), Math.max(1, height))
  const context = scratch.getContext('2d', { willReadFrequently: true })
  if (!context) return fallback
  context.font = font
  context.textBaseline = 'alphabetic'
  context.fillStyle = '#000'
  context.fillText(text, fontSize, baseline)
  const data = context.getImageData(0, 0, scratch.width, scratch.height).data
  const columns = scratch.width
  scratch.width = 0; scratch.height = 0
  const rowAlpha = (y: number) => { let max = 0; for (let x = 0; x < columns; x++) max = Math.max(max, data[(y * columns + x) * 4 + 3]); return max }
  let top = -1, bottom = -1
  for (let y = 0; y < height; y++) if (rowAlpha(y) > 0) { if (top < 0) top = y; bottom = y }
  if (top < 0) return fallback
  const ink = { ascent: baseline - (top + 1 - rowAlpha(top) / 255), descent: bottom + rowAlpha(bottom) / 255 - baseline }
  const ready = typeof document === 'undefined' || document.fonts.check(font, text)
  if (ready) {
    if (inkCache.size > 200) inkCache.clear()
    inkCache.set(key, ink)
  }
  return ink
}
/**
 * One BEFORE/AFTER pill. The text is centered on its drawn ink box rather than textBaseline 'middle', which centers the
 * font's em box and leaves Hangul visibly high when the metrics differ (Malgun Gothic fallback on Windows, Noto Sans KR…).
 */
function drawLabelPill(context: Context, rawText: string, anchorX: number, y: number, alignRight: boolean, maxWidth: number, fontSize: number, decor: CompareLabelConfig) {
  const text = rawText.trim()
  if (!text || maxWidth <= 8) return
  context.save()
  const font = `700 ${fontSize}px ${fontFamilyList(decor.font)}`
  context.font = font
  context.textAlign = 'center'
  context.textBaseline = 'alphabetic'
  const padX = Math.round(fontSize * 0.65)
  const pillH = Math.round(fontSize * 1.55)
  const metrics = context.measureText(text)
  const textW = Math.ceil(metrics.width)
  const pillW = Math.min(maxWidth, textW + padX * 2)
  const x = alignRight ? anchorX - pillW : anchorX
  const radius = pillH / 2
  context.beginPath()
  context.roundRect(x, y, pillW, pillH, radius)
  context.fillStyle = withAlpha(decor.background, 0.78)
  context.fill()
  context.strokeStyle = 'rgba(255, 255, 255, 0.28)'
  context.lineWidth = Math.max(1, Math.round(fontSize * 0.06))
  context.stroke()
  context.save()
  context.beginPath()
  context.roundRect(x + 2, y, Math.max(1, pillW - 4), pillH, radius)
  context.clip()
  context.fillStyle = decor.color
  const ink = inkExtent(font, fontSize, text, metrics)
  context.fillText(text, x + pillW / 2, centeredBaseline(y, pillH, ink.ascent, ink.descent))
  context.restore()
  context.restore()
}

/**
 * Draws the Before & After divider line, center comparison arrow badge, and optional BEFORE/AFTER label pills.
 * Used in output coordinates by both the preview canvas and final export/clipboard so pixels match 100%.
 */
export function drawBeforeAfterOverlay(context: Context, plan: CollagePlan, decor: CompareLabelConfig) {
  if (plan.cells.length < 2) return
  const left = plan.cells[0], right = plan.cells[1]
  const midX = (left.x + left.width + right.x) / 2
  const top = left.y, bottom = left.y + left.height
  const centerY = (top + bottom) / 2
  const cellMin = Math.min(left.width, left.height)

  context.save()
  // Crisp vertical divider (dark outer halo + white center line so it stands out over both dark and bright photos).
  context.lineCap = 'butt'
  context.beginPath()
  context.moveTo(midX, top)
  context.lineTo(midX, bottom)
  context.strokeStyle = 'rgba(17, 24, 39, 0.45)'
  context.lineWidth = Math.max(4, Math.round(plan.width * 0.006))
  context.stroke()
  context.beginPath()
  context.moveTo(midX, top)
  context.lineTo(midX, bottom)
  context.strokeStyle = '#ffffff'
  context.lineWidth = Math.max(2, Math.round(plan.width * 0.003))
  context.stroke()

  // Center circular arrow badge (→).
  const r = Math.max(16, Math.round(cellMin * 0.052))
  context.beginPath()
  context.arc(midX, centerY, r, 0, Math.PI * 2)
  context.fillStyle = 'rgba(17, 24, 39, 0.84)'
  context.fill()
  context.strokeStyle = '#ffffff'
  context.lineWidth = Math.max(2, Math.round(r * 0.1))
  context.stroke()

  const shaft = r * 0.38, head = r * 0.28
  context.beginPath()
  context.moveTo(midX - shaft, centerY)
  context.lineTo(midX + shaft, centerY)
  context.moveTo(midX + shaft - head, centerY - head)
  context.lineTo(midX + shaft, centerY)
  context.lineTo(midX + shaft - head, centerY + head)
  context.strokeStyle = '#ffffff'
  context.lineWidth = Math.max(2, Math.round(r * 0.12))
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.stroke()
  context.restore()

  if (decor.showLabels) {
    const pad = Math.max(10, Math.round(cellMin * 0.036))
    const fontSize = Math.max(14, Math.round(cellMin * 0.044))
    drawLabelPill(context, decor.beforeLabel, left.x + pad, left.y + pad, false, left.width - pad * 2, fontSize, decor)
    drawLabelPill(context, decor.afterLabel, right.x + right.width - pad, right.y + pad, true, right.width - pad * 2, fontSize, decor)
  }
}

/**
 * The collage at full output size from full-size edited photos, loaded one at a time (each is closed right after drawing)
 * so at most one big photo and the output canvas are in memory. Returns PNG bytes; main re-encodes to the chosen format.
 */
export async function renderCollage(
  plan: CollagePlan,
  background: string,
  cells: readonly CollageCell[],
  load: (photoId: string) => Promise<CollageSource>,
  compareDecor?: CompareLabelConfig
): Promise<Uint8Array> {
  if (cells.length !== plan.cells.length || cells.some(cell => !cell.photoId)) throw new Error('빈 칸에 사진을 넣은 뒤 저장하세요.')
  const canvas = new OffscreenCanvas(plan.width, plan.height)
  try {
    const context = canvas.getContext('2d')
    if (!context) throw new Error('합성용 Canvas를 만들 수 없습니다.')
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.fillStyle = background
    context.fillRect(0, 0, plan.width, plan.height)
    for (const [index, cell] of cells.entries()) {
      const source = await load(cell.photoId!)
      try { drawCell(context, plan.cells[index], source, cell.view, plan.radius, plan.shapes?.[index]) } finally { source.bitmap.close() }
    }
    if (compareDecor) drawBeforeAfterOverlay(context, plan, compareDecor)
    return await encodePng(canvas.transferToImageBitmap())
  } finally { canvas.width = 0; canvas.height = 0 }
}

/** Draws a single photo covering the whole GIF frame (centered, no letterbox bars). */
export function drawCoverFrame(context: Context, size: Size, source: CollageSource) {
  const part = coverSource(source, size, DEFAULT_VIEW)
  const sx = source.bitmap.width / source.width, sy = source.bitmap.height / source.height
  context.drawImage(source.bitmap, part.x * sx, part.y * sy, part.width * sx, part.height * sy, 0, 0, size.width, size.height)
}

/**
 * Draws one frame of a Before & After wipe GIF at divider position `progress` in [0, 1].
 * Left of `splitX` shows `before`, right shows `after`, with a vertical divider, slider handle, and optional labels.
 */
export function drawWipeFrame(context: Context, size: Size, before: CollageSource, after: CollageSource, progress: number, decor: CompareLabelConfig) {
  const clamped = Math.min(1, Math.max(0, progress))
  const splitX = Math.round(size.width * clamped)
  context.fillStyle = '#000000'
  context.fillRect(0, 0, size.width, size.height)
  drawCoverFrame(context, size, after)
  if (splitX > 0) {
    context.save()
    context.beginPath()
    context.rect(0, 0, splitX, size.height)
    context.clip()
    drawCoverFrame(context, size, before)
    context.restore()
  }

  // Vertical wipe divider + handle circle (◀ ▶).
  const minSide = Math.min(size.width, size.height)
  const centerY = size.height / 2
  context.save()
  context.beginPath()
  context.moveTo(splitX, 0)
  context.lineTo(splitX, size.height)
  context.strokeStyle = 'rgba(17, 24, 39, 0.48)'
  context.lineWidth = Math.max(4, Math.round(size.width * 0.007))
  context.stroke()
  context.beginPath()
  context.moveTo(splitX, 0)
  context.lineTo(splitX, size.height)
  context.strokeStyle = '#ffffff'
  context.lineWidth = Math.max(2, Math.round(size.width * 0.0035))
  context.stroke()

  const r = Math.max(12, Math.round(minSide * 0.044))
  context.beginPath()
  context.arc(splitX, centerY, r, 0, Math.PI * 2)
  context.fillStyle = 'rgba(17, 24, 39, 0.82)'
  context.fill()
  context.strokeStyle = '#ffffff'
  context.lineWidth = Math.max(1.5, Math.round(r * 0.1))
  context.stroke()

  const gap = r * 0.2, wing = r * 0.28
  context.beginPath()
  // Left chevron ◀
  context.moveTo(splitX - gap, centerY - wing)
  context.lineTo(splitX - gap - wing, centerY)
  context.lineTo(splitX - gap, centerY + wing)
  // Right chevron ▶
  context.moveTo(splitX + gap, centerY - wing)
  context.lineTo(splitX + gap + wing, centerY)
  context.lineTo(splitX + gap, centerY + wing)
  context.strokeStyle = '#ffffff'
  context.lineWidth = Math.max(1.5, Math.round(r * 0.12))
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.stroke()
  context.restore()

  if (decor.showLabels) {
    const pad = Math.max(10, Math.round(minSide * 0.036))
    const fontSize = Math.max(13, Math.round(minSide * 0.044))
    drawLabelPill(context, decor.beforeLabel, pad, pad, false, size.width / 2 - pad * 1.5, fontSize, decor)
    drawLabelPill(context, decor.afterLabel, size.width - pad, pad, true, size.width / 2 - pad * 1.5, fontSize, decor)
  }
}

async function canvasToPng(canvas: OffscreenCanvas): Promise<Uint8Array> {
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
}

/** Renders stopmotion GIF PNG frames one full-size photo at a time (closing each bitmap right after drawing). */
export async function renderStopmotionFrames(
  size: Size,
  photoIds: readonly string[],
  delayMs: PhotoGifDelay,
  load: (photoId: string) => Promise<CollageSource>
): Promise<{ fps: number; frames: Uint8Array[] }> {
  if (photoIds.length < 2) throw new Error('스톱모션 GIF는 사진 2장 이상이 필요합니다.')
  const { fps, repeat } = stopmotionSchedule(delayMs)
  const canvas = new OffscreenCanvas(size.width, size.height)
  const frames: Uint8Array[] = []
  try {
    const context = canvas.getContext('2d')
    if (!context) throw new Error('GIF 프레임용 Canvas를 만들 수 없습니다.')
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    for (const id of photoIds) {
      const source = await load(id)
      try {
        context.fillStyle = '#000000'
        context.fillRect(0, 0, size.width, size.height)
        drawCoverFrame(context, size, source)
      } finally { source.bitmap.close() }
      const png = await canvasToPng(canvas)
      for (let r = 0; r < repeat; r++) frames.push(png)
    }
    return { fps, frames }
  } finally { canvas.width = 0; canvas.height = 0 }
}

/**
 * Renders a 24-frame Before & After wipe loop; scales each source once to output size so full bitmaps close immediately.
 * `speed` only sets the frame rate (the frame count never changes). The label font must be loaded first (ensureFont).
 */
export async function renderWipeFrames(
  size: Size,
  beforeId: string,
  afterId: string,
  decor: CompareLabelConfig,
  load: (photoId: string) => Promise<CollageSource>,
  speed: WipeSpeed = 'normal'
): Promise<{ fps: number; frames: Uint8Array[] }> {
  const bake = async (id: string): Promise<CollageSource> => {
    const source = await load(id)
    const tmp = new OffscreenCanvas(size.width, size.height)
    try {
      const ctx = tmp.getContext('2d')
      if (!ctx) throw new Error('GIF 프레임용 Canvas를 만들 수 없습니다.')
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.fillStyle = '#000000'
      ctx.fillRect(0, 0, size.width, size.height)
      drawCoverFrame(ctx, size, source)
      return { bitmap: tmp.transferToImageBitmap(), width: size.width, height: size.height }
    } finally {
      source.bitmap.close()
      tmp.width = 0; tmp.height = 0
    }
  }
  const before = await bake(beforeId)
  let after: CollageSource | null = null
  const canvas = new OffscreenCanvas(size.width, size.height)
  try {
    after = await bake(afterId)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('GIF 프레임용 Canvas를 만들 수 없습니다.')
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    const frames: Uint8Array[] = []
    for (let i = 0; i < WIPE_FRAME_COUNT; i++) {
      drawWipeFrame(context, size, before, after, wipeProgress(i, WIPE_FRAME_COUNT), decor)
      frames.push(await canvasToPng(canvas))
    }
    return { fps: wipeFps(speed), frames }
  } finally {
    before.bitmap.close()
    after?.bitmap.close()
    canvas.width = 0; canvas.height = 0
  }
}
