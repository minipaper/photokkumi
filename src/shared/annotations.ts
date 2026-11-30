import { validPlacement, type Placement } from './model'

export const MAX_ANNOTATIONS = 50
export const MIN_STROKE_WIDTH = 2
export const MAX_STROKE_WIDTH = 24
export const MIN_BADGE_NUMBER = 1
export const MAX_BADGE_NUMBER = 99
export const MIN_LOUPE_ZOOM = 1.5
export const MAX_LOUPE_ZOOM = 4

export type AnnotationKind = 'arrow' | 'callout' | 'badge' | 'loupe'
export type CalloutShape = 'rect' | 'ellipse'

export interface AnnotationColorPreset {
  color: string
  name: string
}

/** Blog explanation color presets (red, orange, yellow, green, blue, black, white). */
export const ANNOTATION_COLORS: readonly AnnotationColorPreset[] = [
  { color: '#ef4444', name: '빨강' },
  { color: '#f97316', name: '주황' },
  { color: '#eab308', name: '노랑' },
  { color: '#22c55e', name: '초록' },
  { color: '#3b82f6', name: '파랑' },
  { color: '#111827', name: '검정' },
  { color: '#ffffff', name: '흰색' }
]

export const DEFAULT_ANNOTATION_COLOR = '#ef4444'

export interface ArrowAnnotation {
  kind: 'arrow'
  id: string
  x1: number
  y1: number
  x2: number
  y2: number
  color: string
  strokeWidth: number
}

export interface CalloutAnnotation {
  kind: 'callout'
  id: string
  shape: CalloutShape
  x: number
  y: number
  width: number
  height: number
  rotation: number
  color: string
  strokeWidth: number
}

export interface BadgeAnnotation {
  kind: 'badge'
  id: string
  x: number
  y: number
  radius: number
  number: number
  color: string
}

export interface LoupeAnnotation {
  kind: 'loupe'
  id: string
  sourceX: number
  sourceY: number
  sourceRadius: number
  x: number
  y: number
  radius: number
  zoom: number
  color: string
  strokeWidth: number
}

export type AnnotationItem = ArrowAnnotation | CalloutAnnotation | BadgeAnnotation | LoupeAnnotation

export interface AnnotationDefaults {
  tool: AnnotationKind
  calloutShape: CalloutShape
  color: string
  strokeWidth: number
  badgeRadius: number
  loupeZoom: number
  loupeRadius: number
}

export const DEFAULT_ANNOTATION_SETTINGS: AnnotationDefaults = {
  tool: 'arrow',
  calloutShape: 'rect',
  color: DEFAULT_ANNOTATION_COLOR,
  strokeWidth: 6,
  badgeRadius: 24,
  loupeZoom: 2,
  loupeRadius: 72
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i
const validCoord = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 65536
const validRadius = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 16384
export const validAnnotationColor = (value: unknown): value is string =>
  typeof value === 'string' && HEX_COLOR.test(value)
export const validStrokeWidth = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= MIN_STROKE_WIDTH && value <= MAX_STROKE_WIDTH
export const validBadgeNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= MIN_BADGE_NUMBER && value <= MAX_BADGE_NUMBER
export const validLoupeZoom = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= MIN_LOUPE_ZOOM && value <= MAX_LOUPE_ZOOM

export function validAnnotation(value: unknown): value is AnnotationItem {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  if (typeof item.id !== 'string' || !item.id.length || !validAnnotationColor(item.color)) return false
  switch (item.kind) {
    case 'arrow':
      return validCoord(item.x1) && validCoord(item.y1) && validCoord(item.x2) && validCoord(item.y2)
        && validStrokeWidth(item.strokeWidth)
        && Math.hypot(item.x2 - item.x1, item.y2 - item.y1) >= 1
    case 'callout':
      return (item.shape === 'rect' || item.shape === 'ellipse')
        && validStrokeWidth(item.strokeWidth)
        && validPlacement({
          x: item.x as number,
          y: item.y as number,
          width: item.width as number,
          height: item.height as number,
          rotation: item.rotation as number
        })
    case 'badge':
      return validCoord(item.x) && validCoord(item.y) && validRadius(item.radius) && validBadgeNumber(item.number)
    case 'loupe':
      return validCoord(item.sourceX) && validCoord(item.sourceY) && validRadius(item.sourceRadius)
        && validCoord(item.x) && validCoord(item.y) && validRadius(item.radius)
        && validLoupeZoom(item.zoom) && validStrokeWidth(item.strokeWidth)
    default:
      return false
  }
}

export function validAnnotationDefaults(value: unknown): value is AnnotationDefaults {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return (item.tool === 'arrow' || item.tool === 'callout' || item.tool === 'badge' || item.tool === 'loupe')
    && (item.calloutShape === 'rect' || item.calloutShape === 'ellipse')
    && validAnnotationColor(item.color)
    && validStrokeWidth(item.strokeWidth)
    && validRadius(item.badgeRadius)
    && validLoupeZoom(item.loupeZoom)
    && validRadius(item.loupeRadius)
}

/** Next sequential badge number (1~99) based on existing badges in the scene. */
export function nextBadgeNumber(annotations: readonly AnnotationItem[]): number {
  let max = 0
  for (const item of annotations) {
    if (item.kind === 'badge' && item.number > max) max = item.number
  }
  return Math.min(MAX_BADGE_NUMBER, max + 1)
}

const wrap = (degrees: number) => ((degrees + 180) % 360 + 360) % 360 - 180
const turnPoint = (x: number, y: number, frame: { width: number; height: number }, clockwise: boolean) => ({
  x: clockwise ? frame.height - y : y,
  y: clockwise ? x : frame.width - x
})

/** Transforms an annotation's photo-space coordinates along with a 90° photo turn. */
export function turnAnnotation(item: AnnotationItem, frame: { width: number; height: number }, clockwise: boolean): AnnotationItem {
  switch (item.kind) {
    case 'arrow': {
      const p1 = turnPoint(item.x1, item.y1, frame, clockwise)
      const p2 = turnPoint(item.x2, item.y2, frame, clockwise)
      return { ...item, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y }
    }
    case 'callout': {
      const center = turnPoint(item.x, item.y, frame, clockwise)
      return { ...item, x: center.x, y: center.y, rotation: wrap(item.rotation + (clockwise ? 90 : -90)) }
    }
    case 'badge': {
      const center = turnPoint(item.x, item.y, frame, clockwise)
      return { ...item, x: center.x, y: center.y }
    }
    case 'loupe': {
      const src = turnPoint(item.sourceX, item.sourceY, frame, clockwise)
      const dst = turnPoint(item.x, item.y, frame, clockwise)
      return { ...item, sourceX: src.x, sourceY: src.y, x: dst.x, y: dst.y }
    }
  }
}

const clampCoord = (value: number) => Math.max(-65536, Math.min(65536, value))

/** Shifts an annotation by (dx, dy) in photo pixels (clamped to valid coordinate bounds). */
export function moveAnnotation(item: AnnotationItem, dx: number, dy: number): AnnotationItem {
  switch (item.kind) {
    case 'arrow':
      return { ...item, x1: clampCoord(item.x1 + dx), y1: clampCoord(item.y1 + dy), x2: clampCoord(item.x2 + dx), y2: clampCoord(item.y2 + dy) }
    case 'callout':
      return { ...item, x: clampCoord(item.x + dx), y: clampCoord(item.y + dy) }
    case 'badge':
      return { ...item, x: clampCoord(item.x + dx), y: clampCoord(item.y + dy) }
    case 'loupe':
      return {
        ...item,
        sourceX: clampCoord(item.sourceX + dx),
        sourceY: clampCoord(item.sourceY + dy),
        x: clampCoord(item.x + dx),
        y: clampCoord(item.y + dy)
      }
  }
}

/** Creates an offset duplicate of an annotation with a new id. */
export function offsetAnnotation(item: AnnotationItem, id: string, dx = 20, dy = 20): AnnotationItem {
  return { ...moveAnnotation(item, dx, dy), id }
}

const KIND_ORDER: Record<AnnotationKind, number> = { loupe: 0, callout: 1, arrow: 2, badge: 3 }

/** Deterministic draw order: loupe → callout → arrow → badge (stable within each kind). */
export function sortedAnnotations(annotations: readonly AnnotationItem[]): AnnotationItem[] {
  return [...annotations].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind])
}

/** Bounding placement used for positioning the floating selection toolbar above/below an annotation. */
export function annotationBounds(item: AnnotationItem): Placement {
  switch (item.kind) {
    case 'arrow': {
      const minX = Math.min(item.x1, item.x2), maxX = Math.max(item.x1, item.x2)
      const minY = Math.min(item.y1, item.y2), maxY = Math.max(item.y1, item.y2)
      const pad = Math.max(12, item.strokeWidth * 2)
      return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, width: Math.max(pad, maxX - minX + pad), height: Math.max(pad, maxY - minY + pad), rotation: 0 }
    }
    case 'callout':
      return { x: item.x, y: item.y, width: item.width, height: item.height, rotation: item.rotation }
    case 'badge':
      return { x: item.x, y: item.y, width: item.radius * 2, height: item.radius * 2, rotation: 0 }
    case 'loupe':
      return { x: item.x, y: item.y, width: item.radius * 2, height: item.radius * 2, rotation: 0 }
  }
}
