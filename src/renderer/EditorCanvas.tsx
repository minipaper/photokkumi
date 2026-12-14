import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Stage, Layer, Image as CanvasImage, Transformer, Group, Ellipse, Rect, Shape, Line, Circle, Text } from 'react-konva'
import type Konva from 'konva'
import { isColorRegionStyle, type BlurRegion, type PhotoExif, type Placement, type RegionShape } from '../shared/model'
import { buildRegionPatch, drawColorRegion, regionPath, regionKey, type RegionPatch } from './regions'
import { releaseCanvas } from './filters'
import { isNeutral } from '../shared/filters'
import type { BrushStroke, PatchRect } from '../shared/ai-edit'
import type { AiLayerEntry } from './ai-engine'
import { hasAiEdits, renderPhotoBase, renderPhotoBaseAsync } from './ai-compose'
import type { Scene } from '../shared/scene'
import { fitScale } from '../shared/model'
import type { TextItem } from '../shared/text'
import { drawText } from './text'
import { drawShape as paintShape } from './thumb'
import type { ShapeItem } from '../shared/shapes'
import { annotationBounds, nextBadgeNumber, sortedAnnotations, type AnnotationDefaults, type AnnotationItem, type AnnotationKind } from '../shared/annotations'
import { drawAnnotation } from './annotations'
import { cropArea, moveCrop, resizeCrop, roundCrop, type CropRect } from '../shared/crop'
import type { WatermarkSettings } from '../shared/watermark'
import { drawWatermark } from './watermark'
import { frameLayout, isNoFrame, type FrameLayout } from '../shared/frame'
import { computeSnap, type SnapGuide, type SnapItem } from '../shared/snap'
import { drawFrameBackdrop, drawFrameText, roundedRectPath } from './frame-draw'
import { useStickerEffects } from './sticker-effect-view'
// A bundled vector cursor keeps the rotation affordance crisp at high DPI.
const rotationCursor = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><g fill="none" stroke="white" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><path d="M24 11a10 10 0 1 0 1 9M24 4v8h-8"/></g><g fill="none" stroke="#262b36" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M24 11a10 10 0 1 0 1 9M24 4v8h-8"/></g></svg>')}") 16 16, crosshair`
interface Props {
  photo: { width: number; height: number; bitmap: ImageBitmap }
  assets: ReadonlyMap<string, { bitmap: ImageBitmap }>
  scene: Scene
  disabled: boolean
  onSelect(id: string | null): void
  onChange(id: string, value: Placement): void
  info?: ReactNode
  /** Region tool: dragging on empty photo (or the margin around it) draws a region, clicking a region selects it; stickers are locked. */
  drawMode?: boolean
  drawShape?: RegionShape
  onDraw?(value: Placement): void
  /** Annotation tool: when set, dragging/clicking empty photo creates arrows, callouts, numbered badges or loupes; stickers/texts are locked. */
  annotationTool?: AnnotationDefaults | null
  onAddAnnotation?(item: AnnotationItem): void
  onUpdateAnnotation?(item: AnnotationItem): void
  /** Buttons shown in a small bar floating above the selected item. */
  selectionTools?: ReactNode
  /** Saved part of the photo: the canvas shows only this area (items keep original coordinates). */
  crop?: CropRect
  /** Crop tool: the whole photo is shown with the crop box on top; items are locked. `done` marks the end of a drag (whole pixels). */
  cropEdit?: { rect: CropRect; ratio: number | null; onChange(rect: CropRect, done: boolean): void }
  /** Non-interactive watermark preview drawn in cropped frame coordinates, matching export output. */
  watermark?: WatermarkSettings
  watermarkBitmap?: ImageBitmap | null
  /** EXIF metadata of the current photo for live EXIF frame preview. */
  exif?: PhotoExif
  /** In-memory AI patches and background-removal mattes for the current photo. */
  aiLayers?: ReadonlyMap<string, AiLayerEntry>
  aiLayerVersion?: number
  /** AI Eraser brush mode: dragging on the photo paints a mask stroke; items are locked. */
  eraserMode?: boolean
  eraserRadius?: number
  eraserStrokes?: readonly BrushStroke[]
  onAddEraserStroke?(stroke: BrushStroke): void
  /** AI Demoire region selection mode: dragging draws a screen rectangle in photo coordinates; items are locked. */
  demoireRegionMode?: boolean
  demoireRegion?: PatchRect | null
  onDemoireRegionChange?(rect: PatchRect | null): void
  /** Empty 누끼 자리 of a thumbnail template (photo pixels): editor-only dashed boxes, never part of the scene or the saved image. */
  slotHints?: readonly SlotHint[]
  /** The label button of an empty slot was clicked (opens 사진 누끼 넣기). */
  onSlotClick?(index: number): void
  /** Enables the hold-to-compare original button and backslash key shortcut (photo edit mode). */
  allowCompare?: boolean
}
export interface SlotHint { index: number; x: number; y: number; w: number; h: number; rot?: number }
type Point = { x: number; y: number }
type Draft = { start: Point; end: Point; circle: boolean; client: Point; moved: boolean }
type RectDraft = { start: Point; end: Point; client: Point; moved: boolean }
type AnnotationDraft = { tool: AnnotationKind; start: Point; end: Point; circle: boolean; client: Point; moved: boolean }
function draftRectBounds(draft: Pick<RectDraft, 'start' | 'end'>): PatchRect {
  const x0 = Math.round(Math.min(draft.start.x, draft.end.x))
  const y0 = Math.round(Math.min(draft.start.y, draft.end.y))
  const x1 = Math.round(Math.max(draft.start.x, draft.end.x))
  const y1 = Math.round(Math.max(draft.start.y, draft.end.y))
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}
/** Points are already clamped to the photo, so a drag that starts or ends outside snaps to the photo edge. */
function draftPlacement(draft: Pick<Draft, 'start' | 'end' | 'circle'>): Placement {
  let width = Math.abs(draft.end.x - draft.start.x), height = Math.abs(draft.end.y - draft.start.y)
  if (draft.circle) width = height = Math.max(width, height)
  const x = draft.start.x + Math.sign(draft.end.x - draft.start.x || 1) * width / 2
  const y = draft.start.y + Math.sign(draft.end.y - draft.start.y || 1) * height / 2
  return { x, y, width: Math.max(4, width), height: Math.max(4, height), rotation: 0 }
}
function buildDraftAnnotation(
  draft: AnnotationDraft,
  defaults: AnnotationDefaults,
  existing: readonly AnnotationItem[],
  frame: CropRect,
  id: string
): AnnotationItem | null {
  switch (draft.tool) {
    case 'arrow':
      if (Math.hypot(draft.end.x - draft.start.x, draft.end.y - draft.start.y) < 4) return null
      return { kind: 'arrow', id, x1: draft.start.x, y1: draft.start.y, x2: draft.end.x, y2: draft.end.y, color: defaults.color, strokeWidth: defaults.strokeWidth }
    case 'callout': {
      const box = draftPlacement(draft)
      if (box.width < 4 || box.height < 4) return null
      return { kind: 'callout', id, shape: defaults.calloutShape, ...box, color: defaults.color, strokeWidth: defaults.strokeWidth }
    }
    case 'badge':
      return { kind: 'badge', id, x: draft.start.x, y: draft.start.y, radius: defaults.badgeRadius, number: nextBadgeNumber(existing), color: defaults.color }
    case 'loupe': {
      const radius = defaults.loupeRadius
      const zoom = defaults.loupeZoom
      const sourceRadius = Math.max(8, Math.round(radius / zoom))
      const dragged = Math.hypot(draft.end.x - draft.start.x, draft.end.y - draft.start.y) >= 12
      let x = draft.end.x, y = draft.end.y
      if (!dragged) {
        const gap = sourceRadius + radius + Math.max(16, Math.round(radius * 0.3))
        const rightX = draft.start.x + gap
        const leftX = draft.start.x - gap
        x = rightX + radius <= frame.x + frame.width ? rightX
          : leftX - radius >= frame.x ? leftX
          : Math.min(frame.x + frame.width - radius, Math.max(frame.x + radius, rightX))
        y = Math.min(frame.y + frame.height - radius, Math.max(frame.y + radius, draft.start.y))
      }
      return { kind: 'loupe', id, sourceX: draft.start.x, sourceY: draft.start.y, sourceRadius, x, y, radius, zoom, color: defaults.color, strokeWidth: defaults.strokeWidth }
    }
  }
}
export function EditorCanvas({ photo, assets, scene, disabled, onSelect, onChange, info, drawMode: drawRequested = false, drawShape = 'ellipse', onDraw, annotationTool = null, onAddAnnotation, onUpdateAnnotation, selectionTools, crop, cropEdit, watermark, watermarkBitmap, exif, aiLayers, aiLayerVersion = 0, eraserMode: eraserRequested = false, eraserRadius = 32, eraserStrokes = [], onAddEraserStroke, demoireRegionMode: demoireRegionRequested = false, demoireRegion = null, onDemoireRegionChange, slotHints, onSlotClick, allowCompare = false }: Props) {
  const drawMode = drawRequested && !cropEdit
  const eraserMode = eraserRequested && !drawMode && !cropEdit
  const demoireRegionMode = demoireRegionRequested && !drawMode && !eraserMode && !cropEdit
  const annotationMode = !!annotationTool && !drawMode && !eraserMode && !demoireRegionMode && !cropEdit
  const annotations = useMemo(() => scene.annotations ?? [], [scene.annotations])
  // The visible part of the photo, in photo pixels: the crop (or all of it while cropping).
  const frame = cropArea(cropEdit ? undefined : crop, photo)
  const frameKey = `${frame.x},${frame.y},${frame.width},${frame.height}`
  const activeFrame = !cropEdit && !isNoFrame(scene.frame) ? scene.frame : undefined
  const mat = useMemo<FrameLayout>(() => {
    if (!activeFrame) {
      return { width: frame.width, height: frame.height, photoX: 0, photoY: 0, photoWidth: frame.width, photoHeight: frame.height, top: 0, right: 0, bottom: 0, left: 0 }
    }
    const raw = frameLayout(frame.width, frame.height, activeFrame)
    const factor = frame.width / raw.photoWidth
    if (factor === 1) return raw
    return {
      width: raw.width * factor,
      height: raw.height * factor,
      photoX: raw.photoX * factor,
      photoY: raw.photoY * factor,
      photoWidth: frame.width,
      photoHeight: frame.height,
      top: raw.top * factor,
      right: raw.right * factor,
      bottom: raw.bottom * factor,
      left: raw.left * factor
    }
  }, [activeFrame, frame.width, frame.height])
  const matRef = useRef(mat)
  matRef.current = mat
  const area = useRef<HTMLDivElement>(null)
  const images = useRef(new Map<string, Konva.Node>())
  const stickerEffect = useStickerEffects(scene.stickers, assets, images)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [annotationDraft, setAnnotationDraft] = useState<AnnotationDraft | null>(null)
  const [annotationLive, setAnnotationLive] = useState<AnnotationItem | null>(null)
  const [eraserDraft, setEraserDraft] = useState<BrushStroke | null>(null)
  const [demoireDraft, setDemoireDraft] = useState<RectDraft | null>(null)
  const [moving, setMoving] = useState<string | null>(null)
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([])
  const [comparing, setComparing] = useState(false)
  const hasEdits = !isNeutral(scene.adjust) || hasAiEdits(scene.inpaintPatches, scene.bgRemoval, scene.demoire)
    || scene.regions.length > 0 || scene.stickers.length > 0 || scene.texts.length > 0
    || scene.shapes.length > 0 || annotations.length > 0 || !isNoFrame(scene.frame) || !!watermark?.enabled
  const showingOriginal = allowCompare && comparing && !cropEdit && hasEdits
  useEffect(() => {
    if (!allowCompare || disabled || cropEdit || !hasEdits) { setComparing(false); return }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Backslash' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return
      const target = event.target
      if (document.querySelector('dialog[open]')
        || (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, dialog, [role="textbox"]')))) return
      event.preventDefault()
      setComparing(true)
    }
    const stop = () => setComparing(false)
    const onKeyUp = (event: KeyboardEvent) => { if (event.code === 'Backslash') setComparing(false) }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', stop)
    return () => { window.removeEventListener('keydown', onKeyDown); window.removeEventListener('keyup', onKeyUp); window.removeEventListener('blur', stop) }
  }, [allowCompare, disabled, cropEdit, hasEdits])
  const snapPeers = useMemo<SnapItem[]>(() => [
    ...scene.stickers.map(item => ({ id: item.id, x: item.x, y: item.y, width: item.width, height: item.height, rotation: item.rotation })),
    ...scene.shapes.map(item => ({ id: item.id, x: item.x, y: item.y, width: item.width, height: item.height, rotation: item.rotation })),
    ...scene.texts.map(item => ({ id: item.id, x: item.x, y: item.y, width: item.width, height: item.height, rotation: item.rotation })),
    ...annotations.filter(item => item.kind === 'callout').map(item => ({ id: item.id, x: item.x, y: item.y, width: item.width, height: item.height, rotation: item.rotation }))
  ], [scene.stickers, scene.shapes, scene.texts, annotations])
  // Adjusted + AI-edited photo: reduced copy right away for live slider feedback, full resolution once input settles.
  const [adjusted, setAdjusted] = useState<{ canvas: HTMLCanvasElement; full: boolean } | null>(null)
  const adjustKey = JSON.stringify(scene.adjust)
  const aiKey = JSON.stringify({ d: scene.demoire ?? null, p: scene.inpaintPatches ?? null, b: scene.bgRemoval ?? null, v: aiLayerVersion })
  const aiLayersRef = useRef(aiLayers)
  aiLayersRef.current = aiLayers
  const emptyAiMap = useMemo(() => new Map<string, AiLayerEntry>(), [])
  useEffect(() => {
    const adjust = JSON.parse(adjustKey) as Scene['adjust']
    const layers = aiLayersRef.current ?? emptyAiMap
    const aiActive = hasAiEdits(scene.inpaintPatches, scene.bgRemoval, scene.demoire)
    if (isNeutral(adjust) && !aiActive) { setAdjusted(null); return }
    const quick = renderPhotoBase(photo.bitmap, adjust, scene.inpaintPatches, scene.bgRemoval, layers, 1200, scene.demoire)
    if (!quick) { setAdjusted(null); return }
    setAdjusted({ canvas: quick, full: quick.width === photo.width })
    if (quick.width === photo.width) return
    const signal = { aborted: false }
    const timer = window.setTimeout(() => {
      void renderPhotoBaseAsync(photo.bitmap, adjust, scene.inpaintPatches, scene.bgRemoval, aiLayersRef.current ?? emptyAiMap, undefined, scene.demoire, signal)
        .then(fullCanvas => {
          if (signal.aborted) { releaseCanvas(fullCanvas); return }
          if (fullCanvas) setAdjusted({ canvas: fullCanvas, full: true })
        })
        .catch(() => {
          if (signal.aborted) return
          const fullCanvas = renderPhotoBase(photo.bitmap, adjust, scene.inpaintPatches, scene.bgRemoval, aiLayersRef.current ?? emptyAiMap, undefined, scene.demoire)
          if (fullCanvas) setAdjusted({ canvas: fullCanvas, full: true })
        })
    }, 220)
    return () => { signal.aborted = true; window.clearTimeout(timer) }
  }, [adjustKey, aiKey, photo.bitmap, photo.width, emptyAiMap, scene.demoire, scene.inpaintPatches, scene.bgRemoval])
  const shown = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => { if (shown.current && shown.current !== adjusted?.canvas) releaseCanvas(shown.current); shown.current = adjusted?.canvas ?? null }, [adjusted])
  useEffect(() => () => releaseCanvas(shown.current), [])
  const hasBaseEffect = !isNeutral(scene.adjust) || hasAiEdits(scene.inpaintPatches, scene.bgRemoval, scene.demoire)
  const patchSource = adjusted?.full ? adjusted.canvas : !hasBaseEffect ? photo.bitmap : null
  const patchCache = useRef({ source: null as unknown, entries: new Map<string, { key: string; patch: RegionPatch | null }>() })
  const patches = useMemo(() => {
    const cache = patchCache.current.source === patchSource ? patchCache.current.entries : new Map<string, { key: string; patch: RegionPatch | null }>()
    // While the full-resolution adjusted photo is pending, keep the previous patches so hidden areas never flash.
    if (!patchSource) return patchCache.current.entries
    const next = new Map<string, { key: string; patch: RegionPatch | null }>()
    for (const region of scene.regions) {
      if (isColorRegionStyle(region.style)) continue
      const key = regionKey(region), cached = cache.get(region.id)
      next.set(region.id, cached && cached.key === key ? cached : { key, patch: buildRegionPatch(patchSource, region) })
    }
    for (const [id, entry] of patchCache.current.entries) if (next.get(id) !== entry && entry.patch) releaseCanvas(entry.patch.canvas)
    patchCache.current = { source: patchSource, entries: next }
    return next
  }, [scene.regions, patchSource])
  useEffect(() => () => { for (const entry of patchCache.current.entries.values()) releaseCanvas(entry.patch?.canvas) }, [])
  // Loupe magnifier source: adjusted photo + blur/mosaic/color regions (matches export.ts).
  const hasLoupe = annotations.some(item => item.kind === 'loupe') || (annotationMode && annotationTool?.tool === 'loupe')
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const loupeSource = useMemo<CanvasImageSource>(() => {
    const baseImage: CanvasImageSource = adjusted?.canvas ?? photo.bitmap
    if (!hasLoupe || scene.regions.length === 0) {
      releaseCanvas(loupeCanvasRef.current)
      loupeCanvasRef.current = null
      return baseImage
    }
    const canvas = document.createElement('canvas')
    canvas.width = photo.width
    canvas.height = photo.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return baseImage
    ctx.drawImage(baseImage, 0, 0, photo.width, photo.height)
    for (const region of scene.regions) {
      if (isColorRegionStyle(region.style)) { drawColorRegion(ctx, region); continue }
      const patch = patches.get(region.id)?.patch
      if (!patch) continue
      ctx.save()
      regionPath(ctx, region); ctx.clip()
      ctx.drawImage(patch.canvas, patch.bounds.x, patch.bounds.y)
      ctx.restore()
    }
    releaseCanvas(loupeCanvasRef.current)
    loupeCanvasRef.current = canvas
    return canvas
  }, [hasLoupe, adjusted, photo.bitmap, photo.width, photo.height, scene.regions, patches])
  useEffect(() => () => releaseCanvas(loupeCanvasRef.current), [])
  const stage = useRef<Konva.Stage>(null)
  const [zoom, setZoom] = useState<number | null>(null)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [panMode, setPanMode] = useState(false)
  const transformer = useRef<Konva.Transformer>(null)
  const [size, setSize] = useState({ width: 600, height: 480 })
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSize({ width: Math.max(1, entry.contentRect.width - 48), height: Math.max(1, entry.contentRect.height - 48) }))
    observer.observe(area.current!)
    return () => observer.disconnect()
  }, [])
  // Each tool edits its own layer: stickers normally, regions while the region tool is on, annotations while the annotation tool is on.
  const selectedRegion = scene.regions.some(item => item.id === scene.selectedId)
  const selectedShape = scene.shapes.some(item => item.id === scene.selectedId)
  const selectedAnnotation = annotations.find(item => item.id === scene.selectedId) ?? null
  const selectedCallout = selectedAnnotation?.kind === 'callout'
  const selectedOnLayer = !!scene.selectedId && !eraserMode && !demoireRegionMode && (
    drawMode ? selectedRegion
      : annotationMode ? !!selectedAnnotation
      : [...scene.stickers, ...scene.shapes, ...scene.texts, ...annotations].some(item => item.id === scene.selectedId)
  )
  useEffect(() => {
    const image = scene.selectedId ? images.current.get(scene.selectedId) : undefined
    transformer.current?.nodes(image && !panMode && !showingOriginal && selectedOnLayer ? [image] : [])
  }, [scene.selectedId, scene.stickers, scene.regions, scene.shapes, scene.texts, annotations, panMode, selectedOnLayer, showingOriginal])
  // A font that finishes loading after the first paint (e.g. an installed font) redraws the texts.
  useEffect(() => {
    const redraw = () => stage.current?.batchDraw()
    document.fonts.addEventListener('loadingdone', redraw)
    return () => document.fonts.removeEventListener('loadingdone', redraw)
  }, [])
  useEffect(() => { stage.current?.batchDraw() }, [activeFrame, exif, mat])
  /** Photo coordinates for a client point, clamped to the photo. Works outside the stage too. */
  const toPhoto = (clientX: number, clientY: number): Point | null => {
    const node = stage.current
    if (!node) return null
    const rect = node.container().getBoundingClientRect(), s = node.scaleX(), offset = matRef.current
    return {
      x: Math.min(frame.x + frame.width, Math.max(frame.x, frame.x + (clientX - rect.left - node.x()) / s - offset.photoX)),
      y: Math.min(frame.y + frame.height, Math.max(frame.y, frame.y + (clientY - rect.top - node.y()) / s - offset.photoY))
    }
  }
  const draftRef = useRef<Draft | null>(null)
  const startDraft = (event: MouseEvent) => {
    const point = toPhoto(event.clientX, event.clientY)
    if (!point) return
    const next = { start: point, end: point, circle: event.shiftKey, client: { x: event.clientX, y: event.clientY }, moved: false }
    draftRef.current = next; setDraft(next)
  }
  const drafting = !!draft
  useEffect(() => {
    if (!drafting) return
    const move = (event: MouseEvent) => {
      const current = draftRef.current, end = toPhoto(event.clientX, event.clientY)
      if (!current || !end) return
      const moved = current.moved || Math.hypot(event.clientX - current.client.x, event.clientY - current.client.y) > 4
      const next = { ...current, end, circle: event.shiftKey, moved }
      draftRef.current = next; setDraft(next)
    }
    const finish = (event: MouseEvent) => {
      const current = draftRef.current
      draftRef.current = null; setDraft(null)
      if (!current) return
      // A click without dragging just clears the selection; only a real drag creates a region.
      if (!current.moved) { onSelect(null); return }
      const value = draftPlacement({ ...current, circle: current.circle || event.shiftKey })
      if (value.width >= 4 && value.height >= 4) onDraw?.(value)
    }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', finish)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', finish) }
    // toPhoto reads the live stage node, so the listeners only need re-binding when a draft starts or ends.
  }, [drafting, onDraw, onSelect])
  useEffect(() => { if (!drawMode) { draftRef.current = null; setDraft(null) } }, [drawMode])
  const annotationDraftRef = useRef<AnnotationDraft | null>(null)
  const annotationContextRef = useRef({ tool: annotationTool, annotations, frame })
  annotationContextRef.current = { tool: annotationTool, annotations, frame }
  const startAnnotationDraft = (event: MouseEvent) => {
    const defaults = annotationContextRef.current.tool
    const point = toPhoto(event.clientX, event.clientY)
    if (!defaults || !point) return
    const next: AnnotationDraft = { tool: defaults.tool, start: point, end: point, circle: event.shiftKey, client: { x: event.clientX, y: event.clientY }, moved: false }
    annotationDraftRef.current = next; setAnnotationDraft(next)
  }
  const annotationDrafting = !!annotationDraft
  useEffect(() => {
    if (!annotationDrafting) return
    const move = (event: MouseEvent) => {
      const current = annotationDraftRef.current, end = toPhoto(event.clientX, event.clientY)
      if (!current || !end) return
      const moved = current.moved || Math.hypot(event.clientX - current.client.x, event.clientY - current.client.y) > 4
      const next: AnnotationDraft = { ...current, end, circle: event.shiftKey, moved }
      annotationDraftRef.current = next; setAnnotationDraft(next)
    }
    const finish = (event: MouseEvent) => {
      const current = annotationDraftRef.current
      annotationDraftRef.current = null; setAnnotationDraft(null)
      const ctx = annotationContextRef.current
      if (!current || !ctx.tool) return
      if ((current.tool === 'arrow' || current.tool === 'callout') && !current.moved) {
        onSelect(null)
        return
      }
      const created = buildDraftAnnotation(
        { ...current, circle: current.circle || event.shiftKey },
        ctx.tool,
        ctx.annotations,
        ctx.frame,
        crypto.randomUUID()
      )
      if (created) onAddAnnotation?.(created)
    }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', finish)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', finish) }
  }, [annotationDrafting, onAddAnnotation, onSelect])
  useEffect(() => { if (!annotationMode) { annotationDraftRef.current = null; setAnnotationDraft(null); setAnnotationLive(null) } }, [annotationMode])
  const eraserDraftRef = useRef<BrushStroke | null>(null)
  const eraserRadiusRef = useRef(eraserRadius)
  eraserRadiusRef.current = eraserRadius
  const startEraserDraft = (event: MouseEvent) => {
    const point = toPhoto(event.clientX, event.clientY)
    if (!point) return
    const next: BrushStroke = { points: [point], radius: eraserRadiusRef.current }
    eraserDraftRef.current = next
    setEraserDraft(next)
  }
  const eraserDrafting = !!eraserDraft
  useEffect(() => {
    if (!eraserDrafting) return
    const move = (event: MouseEvent) => {
      const current = eraserDraftRef.current, pt = toPhoto(event.clientX, event.clientY)
      if (!current || !pt) return
      const last = current.points[current.points.length - 1]
      if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < Math.max(2, current.radius * 0.15)) return
      const next: BrushStroke = { ...current, points: [...current.points, pt] }
      eraserDraftRef.current = next
      setEraserDraft(next)
    }
    const finish = () => {
      const current = eraserDraftRef.current
      eraserDraftRef.current = null
      setEraserDraft(null)
      if (current && current.points.length > 0) onAddEraserStroke?.(current)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', finish)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', finish) }
  }, [eraserDrafting, onAddEraserStroke])
  useEffect(() => { if (!eraserMode) { eraserDraftRef.current = null; setEraserDraft(null) } }, [eraserMode])
  const demoireDraftRef = useRef<RectDraft | null>(null)
  const startDemoireDraft = (event: MouseEvent) => {
    const point = toPhoto(event.clientX, event.clientY)
    if (!point) return
    const next: RectDraft = { start: point, end: point, client: { x: event.clientX, y: event.clientY }, moved: false }
    demoireDraftRef.current = next
    setDemoireDraft(next)
  }
  const demoireDrafting = !!demoireDraft
  useEffect(() => {
    if (!demoireDrafting) return
    const move = (event: MouseEvent) => {
      const current = demoireDraftRef.current, end = toPhoto(event.clientX, event.clientY)
      if (!current || !end) return
      const moved = current.moved || Math.hypot(event.clientX - current.client.x, event.clientY - current.client.y) > 4
      const next: RectDraft = { ...current, end, moved }
      demoireDraftRef.current = next
      setDemoireDraft(next)
    }
    const finish = () => {
      const current = demoireDraftRef.current
      demoireDraftRef.current = null
      setDemoireDraft(null)
      if (!current || !current.moved) return
      const rect = draftRectBounds(current)
      if (rect.width >= 16 && rect.height >= 16) onDemoireRegionChange?.(rect)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', finish)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', finish) }
  }, [demoireDrafting, onDemoireRegionChange])
  useEffect(() => { if (!demoireRegionMode) { demoireDraftRef.current = null; setDemoireDraft(null) } }, [demoireRegionMode])
  // Entering/leaving the crop tool or changing the crop shows the new area fitted.
  useEffect(() => { setZoom(null); setPan({ x: 0, y: 0 }) }, [frameKey])
  // The crop tool keeps a margin around the photo so handles on the photo's edge stay whole and easy to grab.
  const pad = cropEdit ? 14 : 0
  const room = { width: Math.max(1, size.width - 2 * pad), height: Math.max(1, size.height - 2 * pad) }
  const scale = zoom ?? fitScale(mat.width, mat.height, room.width, room.height)
  const viewport = { width: Math.min(mat.width * scale, room.width) + 2 * pad, height: Math.min(mat.height * scale, room.height) + 2 * pad }
  const constrain = (point: { x: number; y: number }, nextScale = scale) => ({
    x: Math.max(Math.min(0, Math.min(mat.width * nextScale, room.width) - mat.width * nextScale), Math.min(0, point.x)),
    y: Math.max(Math.min(0, Math.min(mat.height * nextScale, room.height) - mat.height * nextScale), Math.min(0, point.y))
  })
  const position = constrain(pan)
  function changeZoom(next: number, pointer?: { x: number; y: number }) {
    const nextScale = Math.max(0.01, Math.min(4, next))
    // Pointer positions include the crop tool's margin; pan is measured inside it.
    const inside = pointer && { x: pointer.x - pad, y: pointer.y - pad }
    const origin = inside ?? { x: viewport.width / 2 - pad, y: viewport.height / 2 - pad }
    const target = inside ?? { x: Math.min(mat.width * nextScale, room.width) / 2, y: Math.min(mat.height * nextScale, room.height) / 2 }
    setPan(constrain({ x: target.x - (origin.x - position.x) / scale * nextScale, y: target.y - (origin.y - position.y) / scale * nextScale }, nextScale))
    setZoom(nextScale)
  }
  // Floating bar: screen box of the selected item's rotated bounds, placed above it (or below near the top edge).
  const selectedBox: Placement | undefined =
    [...scene.stickers, ...scene.shapes, ...scene.texts, ...scene.regions].find(item => item.id === scene.selectedId)
    ?? (selectedAnnotation ? annotationBounds(annotationLive?.id === selectedAnnotation.id ? annotationLive : selectedAnnotation) : undefined)
  let toolbarAt: { left: number; top: number } | null = null
  if (selectedBox && selectedOnLayer && selectionTools && !moving && !draft && !annotationDraft && !annotationLive && !panMode && !disabled && !cropEdit && !showingOriginal) {
    const angle = selectedBox.rotation * Math.PI / 180, cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle))
    const halfH = (selectedBox.width * sin + selectedBox.height * cos) / 2
    const cx = (selectedBox.x - frame.x + mat.photoX) * scale + position.x, top = (selectedBox.y - halfH - frame.y + mat.photoY) * scale + position.y, bottom = (selectedBox.y + halfH - frame.y + mat.photoY) * scale + position.y
    // Below the box by default: the rotation handle owns the ~50px above it. Above (clear of that handle) only when there is no room below.
    const below = bottom + 14, above = top - 100
    const y = below + 36 <= viewport.height ? below : above >= 4 ? above : Math.max(4, viewport.height - 40)
    toolbarAt = { left: Math.max(90, Math.min(viewport.width - 90, cx)), top: y }
  }
  const deselect = (event: Konva.KonvaEventObject<Event>) => {
    if (!disabled && !panMode && !drawMode && !eraserMode && !demoireRegionMode && !annotationMode && !cropEdit && event.target === event.target.getStage()) onSelect(null)
  }
  const interactive = !disabled && !panMode && !drawMode && !eraserMode && !demoireRegionMode && !annotationMode && !cropEdit
  const regionsInteractive = !disabled && !panMode && drawMode
  const annotationsInteractive = !disabled && !panMode && !drawMode && !eraserMode && !demoireRegionMode && !cropEdit
  const hoverCursor = (cursor: string) => (event: Konva.KonvaEventObject<MouseEvent>) => { const container = event.target.getStage()?.container(); if (container) container.style.cursor = cursor }
  const applyDragSnap = (id: string, width: number, height: number, rotation: number, event: Konva.KonvaEventObject<DragEvent>) => {
    if (event.evt?.altKey) {
      setSnapGuides(current => current.length ? [] : current)
      return
    }
    const snapped = computeSnap({ id, x: event.target.x(), y: event.target.y(), width, height, rotation }, snapPeers, frame, 6 / scale)
    if (snapped.x !== event.target.x() || snapped.y !== event.target.y()) {
      event.target.position({ x: snapped.x, y: snapped.y })
    }
    setSnapGuides(snapped.guides)
  }
  const transformEnd = (id: string) => {
    const node = images.current.get(id)!
    const next = { x: node.x(), y: node.y(), width: node.width() * node.scaleX(), height: node.height() * node.scaleY(), rotation: node.rotation() }
    node.scale({ x: 1, y: 1 })
    setMoving(null)
    setSnapGuides([])
    onChange(id, next)
  }
  const regionNode = (region: BlurRegion) => {
    const common = {
      ref: (node: Konva.Shape | null) => { if (node) images.current.set(region.id, node); else images.current.delete(region.id) },
      name: 'blur-region', x: region.x, y: region.y, rotation: region.rotation,
      fill: moving === region.id ? 'rgba(91,69,201,0.25)' : 'transparent', stroke: '#ffffff', strokeWidth: 1.5, dash: [6, 4], strokeScaleEnabled: false,
      shadowColor: '#000', shadowBlur: 2, shadowOpacity: 0.6, shadowForStrokeEnabled: true,
      draggable: regionsInteractive, listening: regionsInteractive,
      onMouseEnter: hoverCursor('move'), onMouseLeave: hoverCursor(''),
      onMouseDown: () => onSelect(region.id), onTouchStart: () => onSelect(region.id),
      onDragStart: () => { onSelect(region.id); setMoving(region.id) }, onTransformStart: () => setMoving(region.id),
      onDragEnd: (event: Konva.KonvaEventObject<DragEvent>) => { setMoving(null); onChange(region.id, { ...region, x: event.target.x(), y: event.target.y() }) },
      onTransformEnd: () => transformEnd(region.id)
    }
    return region.shape === 'rect'
      ? <Rect key={region.id} {...common} width={region.width} height={region.height} offsetX={region.width / 2} offsetY={region.height / 2} />
      : <Ellipse key={region.id} {...common} radiusX={region.width / 2} radiusY={region.height / 2} />
  }
  const shapeNode = (item: ShapeItem) => <Shape key={item.id} name="shape-item"
    ref={node => { if (node) images.current.set(item.id, node); else images.current.delete(item.id) }}
    x={item.x} y={item.y} width={item.width} height={item.height} offsetX={item.width / 2} offsetY={item.height / 2} rotation={item.rotation}
    sceneFunc={(context, shape) => {
      const native = context._context
      native.save(); native.translate(shape.width() / 2, shape.height() / 2); paintShape(native, { ...item, width: shape.width(), height: shape.height() }); native.restore()
    }}
    hitFunc={(context, shape) => { context.beginPath(); context.rect(0, 0, shape.width(), shape.height()); context.closePath(); context.fillStrokeShape(shape) }}
    draggable={interactive} listening={interactive}
    onMouseEnter={hoverCursor('move')} onMouseLeave={hoverCursor('')}
    onMouseDown={() => onSelect(item.id)} onTouchStart={() => onSelect(item.id)}
    onDragStart={() => { onSelect(item.id); setMoving(item.id) }} onTransformStart={() => setMoving(item.id)}
    onDragMove={event => applyDragSnap(item.id, item.width, item.height, item.rotation, event)}
    onDragEnd={event => { setMoving(null); setSnapGuides([]); onChange(item.id, { ...item, x: event.target.x(), y: event.target.y() }) }}
    onTransformEnd={() => transformEnd(item.id)} />
  const textNode = (item: TextItem) => <Shape key={item.id} name="text-item"
    ref={node => { if (node) images.current.set(item.id, node); else images.current.delete(item.id) }}
    x={item.x} y={item.y} width={item.width} height={item.height} offsetX={item.width / 2} offsetY={item.height / 2} rotation={item.rotation}
    sceneFunc={(context, shape) => {
      const native = context._context
      native.save(); native.translate(shape.width() / 2, shape.height() / 2); drawText(native, item); native.restore()
    }}
    hitFunc={(context, shape) => { context.beginPath(); context.rect(0, 0, shape.width(), shape.height()); context.closePath(); context.fillStrokeShape(shape) }}
    draggable={interactive} listening={interactive}
    onMouseEnter={hoverCursor('move')} onMouseLeave={hoverCursor('')}
    onMouseDown={() => onSelect(item.id)} onTouchStart={() => onSelect(item.id)}
    onDragStart={() => { onSelect(item.id); setMoving(item.id) }} onTransformStart={() => setMoving(item.id)}
    onDragMove={event => applyDragSnap(item.id, item.width, item.height, item.rotation, event)}
    onDragEnd={event => { setMoving(null); setSnapGuides([]); onChange(item.id, { ...item, x: event.target.x(), y: event.target.y() }) }}
    onTransformEnd={() => transformEnd(item.id)} />
  const photoSize = { width: photo.width, height: photo.height }
  const orderedAnnotations = useMemo(() => sortedAnnotations(annotations), [annotations])
  const annotationNode = (rawItem: AnnotationItem) => {
    const item = annotationLive?.id === rawItem.id ? annotationLive : rawItem
    switch (item.kind) {
      case 'arrow':
        return <Shape key={item.id} name="annotation-arrow" x={0} y={0}
          sceneFunc={context => drawAnnotation(context._context, item)}
          hitFunc={(context, shape) => {
            context.beginPath()
            context.moveTo(item.x1, item.y1)
            context.lineTo(item.x2, item.y2)
            context.setAttr('lineWidth', Math.max(18 / scale, item.strokeWidth + 14))
            context.setAttr('lineCap', 'round')
            context.strokeShape(shape)
          }}
          stroke="black"
          draggable={annotationsInteractive} listening={annotationsInteractive}
          onMouseEnter={hoverCursor('move')} onMouseLeave={hoverCursor('')}
          onMouseDown={() => onSelect(item.id)} onTouchStart={() => onSelect(item.id)}
          onDragStart={() => { onSelect(item.id); setMoving(item.id) }}
          onDragEnd={event => {
            const dx = event.target.x(), dy = event.target.y()
            event.target.position({ x: 0, y: 0 })
            setMoving(null)
            if (dx !== 0 || dy !== 0) onUpdateAnnotation?.({ ...item, x1: item.x1 + dx, y1: item.y1 + dy, x2: item.x2 + dx, y2: item.y2 + dy })
          }} />
      case 'callout':
        return <Shape key={item.id} name="annotation-callout"
          ref={node => { if (node) images.current.set(item.id, node); else images.current.delete(item.id) }}
          x={item.x} y={item.y} width={item.width} height={item.height} offsetX={item.width / 2} offsetY={item.height / 2} rotation={item.rotation}
          sceneFunc={(context, shape) => {
            const native = context._context
            native.save()
            native.translate(shape.width() / 2, shape.height() / 2)
            drawAnnotation(native, { ...item, x: 0, y: 0, width: shape.width(), height: shape.height(), rotation: 0 })
            native.restore()
          }}
          hitFunc={(context, shape) => {
            context.beginPath()
            if (item.shape === 'ellipse') context.ellipse(shape.width() / 2, shape.height() / 2, shape.width() / 2, shape.height() / 2, 0, 0, Math.PI * 2)
            else context.rect(0, 0, shape.width(), shape.height())
            context.closePath()
            if (annotationMode || scene.selectedId === item.id) {
              context.fillStrokeShape(shape)
            } else {
              context.setAttr('lineWidth', Math.max(16 / scale, item.strokeWidth + 12))
              context.strokeShape(shape)
            }
          }}
          stroke="black"
          draggable={annotationsInteractive} listening={annotationsInteractive}
          onMouseEnter={hoverCursor('move')} onMouseLeave={hoverCursor('')}
          onMouseDown={() => onSelect(item.id)} onTouchStart={() => onSelect(item.id)}
          onDragStart={() => { onSelect(item.id); setMoving(item.id) }} onTransformStart={() => setMoving(item.id)}
          onDragMove={event => applyDragSnap(item.id, item.width, item.height, item.rotation, event)}
          onDragEnd={event => { setMoving(null); setSnapGuides([]); onChange(item.id, { x: event.target.x(), y: event.target.y(), width: item.width, height: item.height, rotation: item.rotation }) }}
          onTransformEnd={() => transformEnd(item.id)} />
      case 'badge':
        return <Shape key={item.id} name="annotation-badge" x={item.x} y={item.y}
          sceneFunc={context => drawAnnotation(context._context, { ...item, x: 0, y: 0 })}
          hitFunc={(context, shape) => {
            context.beginPath()
            context.arc(0, 0, Math.max(item.radius, 14 / scale), 0, Math.PI * 2)
            context.closePath()
            context.fillStrokeShape(shape)
          }}
          draggable={annotationsInteractive} listening={annotationsInteractive}
          onMouseEnter={hoverCursor('move')} onMouseLeave={hoverCursor('')}
          onMouseDown={() => onSelect(item.id)} onTouchStart={() => onSelect(item.id)}
          onDragStart={() => { onSelect(item.id); setMoving(item.id) }}
          onDragEnd={event => { setMoving(null); onUpdateAnnotation?.({ ...item, x: event.target.x(), y: event.target.y() }) }} />
      case 'loupe':
        return <Group key={item.id} name="annotation-loupe">
          <Shape listening={false} sceneFunc={context => drawAnnotation(context._context, item, loupeSource, photoSize)} />
          <Circle name="annotation-loupe-source" x={item.sourceX} y={item.sourceY} radius={Math.max(item.sourceRadius, 14 / scale)}
            fill="transparent" draggable={annotationsInteractive} listening={annotationsInteractive}
            onMouseEnter={hoverCursor('move')} onMouseLeave={hoverCursor('')}
            onMouseDown={() => onSelect(item.id)} onTouchStart={() => onSelect(item.id)}
            onDragStart={() => { onSelect(item.id); setMoving(item.id) }}
            onDragMove={event => setAnnotationLive({ ...item, sourceX: event.target.x(), sourceY: event.target.y() })}
            onDragEnd={event => {
              setMoving(null); setAnnotationLive(null)
              onUpdateAnnotation?.({ ...item, sourceX: event.target.x(), sourceY: event.target.y() })
            }} />
          <Circle name="annotation-loupe-target" x={item.x} y={item.y} radius={Math.max(item.radius, 14 / scale)}
            fill="transparent" draggable={annotationsInteractive} listening={annotationsInteractive}
            onMouseEnter={hoverCursor('move')} onMouseLeave={hoverCursor('')}
            onMouseDown={() => onSelect(item.id)} onTouchStart={() => onSelect(item.id)}
            onDragStart={() => { onSelect(item.id); setMoving(item.id) }}
            onDragMove={event => setAnnotationLive({ ...item, x: event.target.x(), y: event.target.y() })}
            onDragEnd={event => {
              setMoving(null); setAnnotationLive(null)
              onUpdateAnnotation?.({ ...item, x: event.target.x(), y: event.target.y() })
            }} />
        </Group>
    }
  }
  const annotationOverlay = () => {
    if (!selectedAnnotation || !selectedOnLayer || panMode || disabled || cropEdit) return null
    const item = annotationLive?.id === selectedAnnotation.id ? annotationLive : selectedAnnotation
    const handleRadius = 6 / scale
    const handleStroke = 2 / scale
    const dash = [5 / scale, 4 / scale]
    if (item.kind === 'arrow') {
      return <Group x={mat.photoX - frame.x} y={mat.photoY - frame.y}>
        {(['start', 'end'] as const).map(end => {
          const hx = end === 'start' ? item.x1 : item.x2
          const hy = end === 'start' ? item.y1 : item.y2
          return <Circle key={end} name={`annotation-arrow-${end}`} x={hx} y={hy} radius={handleRadius}
            fill="#ffffff" stroke="#5b45c9" strokeWidth={handleStroke}
            draggable={!disabled} listening={!disabled}
            onMouseEnter={hoverCursor('pointer')} onMouseLeave={hoverCursor('')}
            onDragStart={() => setMoving(item.id)}
            onDragMove={event => {
              const nx = event.target.x(), ny = event.target.y()
              setAnnotationLive(end === 'start' ? { ...item, x1: nx, y1: ny } : { ...item, x2: nx, y2: ny })
            }}
            onDragEnd={event => {
              const nx = event.target.x(), ny = event.target.y()
              setMoving(null); setAnnotationLive(null)
              const next = end === 'start' ? { ...item, x1: nx, y1: ny } : { ...item, x2: nx, y2: ny }
              if (Math.hypot(next.x2 - next.x1, next.y2 - next.y1) >= 2) onUpdateAnnotation?.(next)
            }} />
        })}
      </Group>
    }
    if (item.kind === 'badge') {
      return <Group x={mat.photoX - frame.x} y={mat.photoY - frame.y} listening={false}>
        <Circle x={item.x} y={item.y} radius={item.radius + 4 / scale} stroke="#5b45c9" strokeWidth={1.5 / scale} dash={dash} />
      </Group>
    }
    if (item.kind === 'loupe') {
      return <Group x={mat.photoX - frame.x} y={mat.photoY - frame.y} listening={false}>
        <Circle x={item.sourceX} y={item.sourceY} radius={item.sourceRadius + 4 / scale} stroke="#5b45c9" strokeWidth={1.5 / scale} dash={dash} />
        <Circle x={item.x} y={item.y} radius={item.radius + 4 / scale} stroke="#5b45c9" strokeWidth={1.5 / scale} dash={dash} />
      </Group>
    }
    return null
  }
  /** A dashed box with a small `＋ 누끼 자리 n` button; sizes are in screen px so it reads the same at any zoom. */
  const slotHint = (hint: SlotHint) => {
    // Narrow on screen (small window, overlapping slots): a shorter label so neighbouring labels do not touch.
    const compact = hint.w * scale < 150, unit = 1 / scale, pillW = (compact ? 84 : 118) * unit, pillH = 26 * unit, clickable = interactive && !!onSlotClick
    const box = { x: -hint.w / 2, y: -hint.h / 2, width: hint.w, height: hint.h, cornerRadius: 10 * unit, listening: false }
    return <Group key={`slot-${hint.index}`} name="slot-hint" x={mat.photoX - frame.x + hint.x + hint.w / 2} y={mat.photoY - frame.y + hint.y + hint.h / 2} rotation={hint.rot ?? 0}>
      <Rect {...box} fill="rgba(255,255,255,0.12)" stroke="rgba(20,24,32,0.55)" strokeWidth={3.5 * unit} />
      <Rect {...box} stroke="#ffffff" strokeWidth={1.6 * unit} dash={[8 * unit, 6 * unit]} />
      <Group x={-pillW / 2} y={-pillH / 2} listening={clickable} onClick={() => onSlotClick?.(hint.index)} onTap={() => onSlotClick?.(hint.index)}
        onMouseEnter={hoverCursor('pointer')} onMouseLeave={hoverCursor('')}>
        <Rect width={pillW} height={pillH} cornerRadius={pillH / 2} fill="rgba(30,34,44,0.82)" stroke="#ffffff" strokeWidth={unit} />
        <Text width={pillW} height={pillH} align="center" verticalAlign="middle" text={compact ? `＋ 자리 ${hint.index + 1}` : `＋ 누끼 자리 ${hint.index + 1}`} fontSize={12.5 * unit} fontStyle="bold" fill="#ffffff"
          fontFamily={getComputedStyle(document.body).fontFamily} listening={false} />
      </Group>
    </Group>
  }
  const cropTransformer = useRef<Konva.Transformer>(null)
  const cropBox = useRef<Konva.Rect>(null)
  const cropping = !!cropEdit
  useEffect(() => { cropTransformer.current?.nodes(cropping && cropBox.current && !panMode ? [cropBox.current] : []) }, [cropping, panMode])
  const readCropBox = (): CropRect | null => {
    const node = cropBox.current
    if (!node) return null
    const rect = { x: node.x(), y: node.y(), width: node.width() * node.scaleX(), height: node.height() * node.scaleY() }
    node.scale({ x: 1, y: 1 }); node.width(rect.width); node.height(rect.height)
    return rect
  }
  function cropOverlay(edit: NonNullable<Props['cropEdit']>) {
    const { x, y, width, height } = edit.rect, line = { stroke: '#ffffff', strokeWidth: 1, opacity: 0.55, strokeScaleEnabled: false, listening: false }
    const finish = () => { const rect = readCropBox(); if (rect) edit.onChange(roundCrop(rect, edit.ratio, photo), true) }
    return <Group>
      {/* Everything outside the crop is dimmed. */}
      <Shape listening={false} sceneFunc={context => {
        const native = context._context
        native.save(); native.beginPath(); native.rect(0, 0, photo.width, photo.height); native.rect(x, y, width, height)
        native.fillStyle = 'rgba(15, 18, 26, 0.6)'; native.fill('evenodd'); native.restore()
      }} />
      {[1, 2].map(i => <Line key={`v${i}`} points={[x + width * i / 3, y, x + width * i / 3, y + height]} {...line} />)}
      {[1, 2].map(i => <Line key={`h${i}`} points={[x, y + height * i / 3, x + width, y + height * i / 3]} {...line} />)}
      <Rect ref={cropBox} name="crop-box" x={x} y={y} width={width} height={height} fill="transparent" stroke="#ffffff" strokeWidth={1.5} strokeScaleEnabled={false}
        draggable={!disabled && !panMode} listening={!disabled && !panMode}
        onMouseEnter={hoverCursor('move')} onMouseLeave={hoverCursor('')}
        onDragMove={event => { const node = event.target, moved = moveCrop(edit.rect, node.x(), node.y(), photo); node.position({ x: moved.x, y: moved.y }); edit.onChange(moved, false) }}
        onDragEnd={finish} onTransform={() => { const rect = readCropBox(); if (rect) edit.onChange(rect, false) }} onTransformEnd={finish} />
    </Group>
  }
  return <section className="canvas-editor">
    <div ref={area} className="canvas-area" data-testid="canvas-area" tabIndex={0} aria-label="사진 편집 캔버스"
    style={{ cursor: (drawMode || annotationMode || eraserMode || demoireRegionMode) && !disabled ? 'crosshair' : undefined }}
    onMouseDownCapture={() => area.current?.focus({ preventScroll: true })}
    onMouseDown={event => {
      if (disabled || event.button !== 0 || event.target !== area.current) return
      if (drawMode) startDraft(event.nativeEvent)
      else if (eraserMode) startEraserDraft(event.nativeEvent)
      else if (demoireRegionMode) startDemoireDraft(event.nativeEvent)
      else if (annotationMode && (annotationTool?.tool === 'arrow' || annotationTool?.tool === 'callout')) startAnnotationDraft(event.nativeEvent)
    }}>
    <div className={`canvas-frame${cropEdit ? ' cropping' : ''}`} data-testid="canvas-frame" data-scale={scale} data-pan-x={position.x} data-pan-y={position.y} data-frame={frameKey} data-slot-hints={slotHints?.length ?? 0} data-comparing={showingOriginal ? '1' : '0'} data-demoire-region={demoireRegion ? `${demoireRegion.x},${demoireRegion.y},${demoireRegion.width},${demoireRegion.height}` : ''} style={{ cursor: panMode ? 'grab' : (drawMode || annotationMode || eraserMode || demoireRegionMode) ? 'crosshair' : undefined }}>
      {showingOriginal && <div className="compare-badge" data-testid="original-badge" aria-live="polite">원본</div>}
      {toolbarAt && <div className="selection-bar" role="toolbar" aria-label="선택 항목 도구" style={{ left: toolbarAt.left, top: toolbarAt.top }}
        onMouseDown={event => event.stopPropagation()}>{selectionTools}</div>}
      <Stage ref={stage} width={viewport.width} height={viewport.height} x={position.x + pad} y={position.y + pad} scaleX={scale} scaleY={scale}
        draggable={panMode && !disabled} dragBoundFunc={point => { const next = constrain({ x: point.x - pad, y: point.y - pad }); return { x: next.x + pad, y: next.y + pad } }}
        onDragEnd={event => { if (event.target === stage.current) setPan(constrain({ x: event.target.x() - pad, y: event.target.y() - pad })) }}
        onWheel={event => {
          if (disabled || (!event.evt.ctrlKey && !event.evt.metaKey)) return
          event.evt.preventDefault()
          changeZoom(scale * (event.evt.deltaY < 0 ? 1.1 : 1 / 1.1), stage.current?.getPointerPosition() ?? undefined)
        }} onMouseDown={event => {
          if (drawMode && !disabled && !panMode && event.evt.button === 0) { if (event.target === stage.current) startDraft(event.evt); return }
          if (eraserMode && !disabled && !panMode && event.evt.button === 0) { startEraserDraft(event.evt); return }
          if (demoireRegionMode && !disabled && !panMode && event.evt.button === 0) { startDemoireDraft(event.evt); return }
          if (annotationMode && !disabled && !panMode && event.evt.button === 0) { if (event.target === stage.current) startAnnotationDraft(event.evt); return }
          deselect(event)
        }}
        onTouchStart={deselect}>
        <Layer ref={layer => { layer?.getNativeCanvasElement().setAttribute('data-testid', 'photo-content') }}>
          {activeFrame && !showingOriginal && <Shape listening={false} sceneFunc={context => drawFrameBackdrop(context._context, mat, activeFrame, activeFrame.radius)} />}
          <Group x={mat.photoX - frame.x} y={mat.photoY - frame.y} clipFunc={context => roundedRectPath(context, frame.x, frame.y, frame.width, frame.height, activeFrame && !showingOriginal ? activeFrame.radius : 0)}>
            {!showingOriginal && scene.bgRemoval?.mode === 'transparent' && (
              <Shape listening={false} sceneFunc={context => {
                const ctx = context._context
                const step = Math.max(8, Math.round(14 / Math.max(0.1, scale)))
                ctx.fillStyle = '#ffffff'
                ctx.fillRect(0, 0, photo.width, photo.height)
                ctx.fillStyle = '#e5e7eb'
                for (let y = 0; y < photo.height; y += step) {
                  for (let x = ((Math.floor(y / step) % 2) * step); x < photo.width; x += step * 2) {
                    ctx.fillRect(x, y, step, step)
                  }
                }
              }} />
            )}
            <CanvasImage image={showingOriginal ? photo.bitmap : (adjusted?.canvas ?? photo.bitmap)} width={photo.width} height={photo.height} listening={false} />
            {!showingOriginal && scene.regions.map(region => {
              if (moving === region.id) return null
              if (isColorRegionStyle(region.style)) return <Shape key={region.id} listening={false} sceneFunc={context => drawColorRegion(context._context, region)} />
              const patch = patches.get(region.id)?.patch
              return patch ? <Group key={region.id} listening={false} clipFunc={context => regionPath(context, region)}>
                <CanvasImage image={patch.canvas} x={patch.bounds.x} y={patch.bounds.y} />
              </Group> : null
            })}
            {!showingOriginal && scene.regions.map(regionNode)}
            {!showingOriginal && scene.shapes.map(shapeNode)}
            {!showingOriginal && scene.stickers.map(placement => [placement.effect && <Shape key={`${placement.id}-effect`} listening={false} sceneFunc={context => stickerEffect(context._context, placement)} />,
              <CanvasImage key={placement.id}
              ref={node => { if (node) images.current.set(placement.id, node); else images.current.delete(placement.id) }}
              image={assets.get(placement.assetId)?.bitmap}
              x={placement.x} y={placement.y} width={placement.width} height={placement.height}
              offsetX={placement.width / 2} offsetY={placement.height / 2} rotation={placement.rotation}
              draggable={interactive} listening={interactive}
              onMouseDown={() => onSelect(placement.id)} onTouchStart={() => onSelect(placement.id)}
              onDragStart={() => { onSelect(placement.id); setMoving(placement.id) }} onTransformStart={() => setMoving(placement.id)}
              onDragMove={event => applyDragSnap(placement.id, placement.width, placement.height, placement.rotation, event)}
              onDragEnd={event => { setMoving(null); setSnapGuides([]); onChange(placement.id, { ...placement, x: event.target.x(), y: event.target.y() }) }}
              onTransformEnd={() => transformEnd(placement.id)} />])}
            {!showingOriginal && orderedAnnotations.map(annotationNode)}
            {!showingOriginal && scene.texts.map(textNode)}
            {!showingOriginal && draft?.moved && (() => {
              const value = draftPlacement(draft), look = { fill: 'rgba(91,69,201,0.2)', stroke: '#ffffff', strokeWidth: 1.5, dash: [6, 4], strokeScaleEnabled: false, listening: false }
              return drawShape === 'rect' ? <Rect x={value.x - value.width / 2} y={value.y - value.height / 2} width={value.width} height={value.height} {...look} />
                : <Ellipse x={value.x} y={value.y} radiusX={value.width / 2} radiusY={value.height / 2} {...look} />
            })()}
            {!showingOriginal && annotationDraft && annotationTool && annotationDraft.moved && (() => {
              const preview = buildDraftAnnotation(annotationDraft, annotationTool, annotations, frame, 'draft')
              return preview ? <Shape listening={false} opacity={0.85} sceneFunc={context => drawAnnotation(context._context, preview, loupeSource, photoSize)} /> : null
            })()}
            {!showingOriginal && (eraserStrokes.length > 0 || eraserDraft) && (
              <Shape listening={false} sceneFunc={context => {
                const ctx = context._context
                const all = eraserDraft ? [...eraserStrokes, eraserDraft] : eraserStrokes
                ctx.save()
                ctx.strokeStyle = 'rgba(239, 68, 68, 0.5)'
                ctx.fillStyle = 'rgba(239, 68, 68, 0.5)'
                ctx.lineCap = 'round'
                ctx.lineJoin = 'round'
                for (const stroke of all) {
                  if (!stroke.points.length) continue
                  if (stroke.points.length === 1) {
                    ctx.beginPath()
                    ctx.arc(stroke.points[0].x, stroke.points[0].y, stroke.radius, 0, Math.PI * 2)
                    ctx.fill()
                    continue
                  }
                  ctx.lineWidth = stroke.radius * 2
                  ctx.beginPath()
                  ctx.moveTo(stroke.points[0].x, stroke.points[0].y)
                  for (let i = 1; i < stroke.points.length; i++) ctx.lineTo(stroke.points[i].x, stroke.points[i].y)
                  ctx.stroke()
                }
                ctx.restore()
              }} />
            )}
          </Group>
          {!showingOriginal && watermark?.enabled && !cropEdit && <Shape name="watermark-preview" x={mat.photoX} y={mat.photoY} listening={false} sceneFunc={context => {
            const sticker = watermarkBitmap ?? (watermark.kind === 'sticker' && watermark.stickerId ? assets.get(watermark.stickerId)?.bitmap ?? null : null)
            drawWatermark(context._context, frame.width, frame.height, watermark, sticker)
          }} />}
          {!showingOriginal && activeFrame && (activeFrame.style === 'polaroid' || activeFrame.style === 'exif') && (
            <Shape listening={false} sceneFunc={context => drawFrameText(context._context, mat, activeFrame, exif)} />
          )}
        </Layer>
        <Layer ref={layer => { layer?.getNativeCanvasElement().setAttribute('data-testid', 'editor-overlay') }}>
          {!cropEdit && !showingOriginal && slotHints?.map(slotHint)}
          {!cropEdit && !showingOriginal && snapGuides.length > 0 && (
            <Group x={mat.photoX - frame.x} y={mat.photoY - frame.y} listening={false}>
              {snapGuides.map((guide, index) => (
                <Line
                  key={`${guide.orientation}-${guide.position}-${index}`}
                  name="snap-guide"
                  points={guide.orientation === 'vertical'
                    ? [guide.position, guide.start, guide.position, guide.end]
                    : [guide.start, guide.position, guide.end, guide.position]}
                  stroke={guide.center ? '#e11d74' : '#7c3aed'}
                  strokeWidth={1.2}
                  dash={guide.center ? undefined : [5, 4]}
                  strokeScaleEnabled={false}
                  listening={false}
                />
              ))}
            </Group>
          )}
          {cropEdit && cropOverlay(cropEdit)}
          {!cropEdit && !showingOriginal && (demoireDraft?.moved || demoireRegion) && (() => {
            const box = demoireDraft?.moved ? draftRectBounds(demoireDraft) : demoireRegion!
            return (
              <Group x={mat.photoX - frame.x} y={mat.photoY - frame.y} listening={false}>
                <Rect
                  name="demoire-region-outline"
                  x={box.x}
                  y={box.y}
                  width={box.width}
                  height={box.height}
                  fill={demoireDraft?.moved ? 'rgba(91, 69, 201, 0.14)' : 'transparent'}
                  stroke="rgba(15, 23, 42, 0.78)"
                  strokeWidth={3}
                  strokeScaleEnabled={false}
                />
                <Rect
                  name="demoire-region-dash"
                  x={box.x}
                  y={box.y}
                  width={box.width}
                  height={box.height}
                  stroke="#ffffff"
                  strokeWidth={1.6}
                  dash={[7, 5]}
                  strokeScaleEnabled={false}
                />
              </Group>
            )
          })()}
          {!showingOriginal && annotationOverlay()}
          <Transformer ref={transformer} enabledAnchors={selectedRegion || selectedShape || selectedCallout ? ['top-left', 'top-center', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right'] : ['top-left', 'top-right', 'bottom-left', 'bottom-right']}
            rotateAnchorCursor={rotationCursor}
            keepRatio={!selectedRegion && !selectedShape && !selectedCallout} flipEnabled={false} rotateEnabled={!disabled} resizeEnabled={!disabled}
            boundBoxFunc={(oldBox, newBox) => Math.abs(newBox.width) < 4 || Math.abs(newBox.height) < 4 || Math.abs(newBox.width) > 32768 * scale || Math.abs(newBox.height) > 32768 * scale ? oldBox : newBox} />
          {cropEdit && <Transformer ref={cropTransformer} rotateEnabled={false} flipEnabled={false} keepRatio={false} ignoreStroke resizeEnabled={!disabled}
            enabledAnchors={cropEdit.ratio ? ['top-left', 'top-right', 'bottom-left', 'bottom-right'] : ['top-left', 'top-center', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right']}
            anchorSize={12} anchorCornerRadius={2} anchorStroke="#5b45c9" anchorFill="#ffffff" borderStroke="#ffffff" borderStrokeWidth={1}
            boundBoxFunc={(oldBox, newBox) => {
              // Boxes are in screen pixels; the crop math works in photo pixels (the crop tool always shows the whole photo).
              const node = stage.current, anchor = cropTransformer.current?.getActiveAnchor()
              if (!node || !anchor) return oldBox
              const toPhotoBox = (box: typeof oldBox) => ({ x: (box.x - node.x()) / scale, y: (box.y - node.y()) / scale, width: box.width / scale, height: box.height / scale })
              const next = resizeCrop(toPhotoBox(oldBox), toPhotoBox(newBox), anchor, cropEdit.ratio, photo)
              return { ...newBox, x: next.x * scale + node.x(), y: next.y * scale + node.y(), width: next.width * scale, height: next.height * scale }
            }} />}
        </Layer>
      </Stage>
    </div>
  </div>
    <div className="view-tools" aria-label="보기 조작">
      <button className="icon" disabled={disabled} aria-label="화면 맞춤" title="화면 맞춤" onClick={() => { setZoom(null); setPan({ x: 0, y: 0 }); setPanMode(false) }}><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4"/></svg></button>
      <button disabled={disabled} onClick={() => changeZoom(scale / 1.25)} aria-label="축소">−</button>
      <span className="zoom" data-testid="zoom-level" title="Ctrl/Cmd+휠로 확대·축소">{Math.round(scale * 100)}%</span>
      <button disabled={disabled} onClick={() => changeZoom(scale * 1.25)} aria-label="확대">+</button>
      <button disabled={disabled} onClick={() => changeZoom(1)}>100%</button>
      <button className="icon" disabled={disabled} aria-label="화면 이동" title="화면 이동 — 켜면 드래그로 확대한 사진을 움직입니다" aria-pressed={panMode} onClick={() => setPanMode(!panMode)}><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M8 1.5v13M1.5 8h13M8 1.5 6 3.5M8 1.5l2 2M8 14.5l-2-2M8 14.5l2-2M1.5 8l2-2M1.5 8l2 2M14.5 8l-2-2M14.5 8l-2 2"/></svg></button>
      {allowCompare && (
        <button
          type="button"
          className="compare-btn"
          data-testid="compare-original"
          disabled={disabled || !!cropEdit || !hasEdits}
          aria-pressed={showingOriginal}
          title="누르고 있는 동안 원본 사진과 비교합니다 (단축키: \)"
          onPointerDown={e => { if (e.button === 0) { e.currentTarget.setPointerCapture?.(e.pointerId); setComparing(true) } }}
          onPointerUp={() => setComparing(false)}
          onPointerCancel={() => setComparing(false)}
          onLostPointerCapture={() => setComparing(false)}
          onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); setComparing(true) } }}
          onKeyUp={e => { if (e.key === ' ' || e.key === 'Enter') setComparing(false) }}
          onBlur={() => setComparing(false)}>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M8 2v12M5 4H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2M11 4h2a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2"/></svg>
          <span>원본 비교</span>
        </button>
      )}
      <span className="canvas-info">{info}</span>
    </div>
  </section>
}
