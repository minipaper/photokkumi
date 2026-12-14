import { coverPlacement } from './shapes'

/**
 * 원형·둥근 사각·폴라로이드 서브 사진 넣기 (thumbnail):
 * crops any photo into a framed inset with border & optional shadow/caption, then inserts it as a session-only sticker.
 */
export type InsetShape = 'circle' | 'rounded' | 'polaroid'
export const INSET_SHAPES: readonly InsetShape[] = ['circle', 'rounded', 'polaroid']
export const INSET_SHAPE_LABELS: Record<InsetShape, string> = {
  circle: '원형',
  rounded: '둥근 사각',
  polaroid: '폴라로이드'
}
export const INSET_BASE_SIZE = 640
export const INSET_POLAROID_HEIGHT = 760
export const MAX_INSET_CAPTION = 24

export interface PhotoInsetOptions {
  shape: InsetShape
  /** Cover zoom in % (100 = fill frame, up to 300). */
  zoom: number
  /** Horizontal focus 0~100 %. */
  focusX: number
  /** Vertical focus 0~100 %. */
  focusY: number
  borderColor: string
  /** Border width in base pixels (0~40). */
  borderWidth: number
  shadow: boolean
  /** Optional short caption shown on the polaroid bottom chin (≤ 24 chars). */
  caption: string
}

export const DEFAULT_INSET: PhotoInsetOptions = {
  shape: 'circle',
  zoom: 100,
  focusX: 50,
  focusY: 50,
  borderColor: '#ffffff',
  borderWidth: 18,
  shadow: true,
  caption: ''
}

const COLOR = /^#[0-9a-f]{6}$/i
const intIn = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max

export function validPhotoInset(value: unknown): value is PhotoInsetOptions {
  const v = value as Record<string, unknown> | null
  return !!v && typeof v === 'object'
    && INSET_SHAPES.includes(v.shape as InsetShape)
    && intIn(v.zoom, 100, 300) && intIn(v.focusX, 0, 100) && intIn(v.focusY, 0, 100)
    && typeof v.borderColor === 'string' && COLOR.test(v.borderColor)
    && intIn(v.borderWidth, 0, 40) && typeof v.shadow === 'boolean'
    && typeof v.caption === 'string' && v.caption.length <= MAX_INSET_CAPTION
}

export interface InsetRect { x: number; y: number; width: number; height: number }
export interface PhotoInsetPlan {
  canvasWidth: number
  canvasHeight: number
  pad: number
  frame: InsetRect
  photo: InsetRect
  /** Corner radius of outer frame (0 for circle, which uses ellipse). */
  outerRadius: number
  /** Corner radius of inner photo clip (0 for circle & polaroid). */
  innerRadius: number
  /** Bottom chin box for polaroid caption, or null for circle/rounded. */
  captionRect: InsetRect | null
}

/** Deterministic pixel geometry for a framed inset photo (leaves room around the frame for drop shadow). */
export function planPhotoInset(options: PhotoInsetOptions): PhotoInsetPlan {
  const pad = options.shadow ? 36 : 4
  const bw = Math.max(0, Math.min(40, Math.round(options.borderWidth)))
  if (options.shape === 'polaroid') {
    const fw = INSET_BASE_SIZE, fh = INSET_POLAROID_HEIGHT
    const side = Math.max(24, bw + 10)
    const bottom = 144
    const photo: InsetRect = { x: pad + side, y: pad + side, width: fw - side * 2, height: fh - side - bottom }
    return {
      canvasWidth: fw + pad * 2,
      canvasHeight: fh + pad * 2,
      pad,
      frame: { x: pad, y: pad, width: fw, height: fh },
      photo,
      outerRadius: 12,
      innerRadius: 4,
      captionRect: { x: pad + side, y: photo.y + photo.height, width: photo.width, height: bottom }
    }
  }
  const size = INSET_BASE_SIZE
  const frame: InsetRect = { x: pad, y: pad, width: size, height: size }
  const photo: InsetRect = { x: pad + bw, y: pad + bw, width: size - bw * 2, height: size - bw * 2 }
  const outerRadius = options.shape === 'rounded' ? 68 : 0
  const innerRadius = options.shape === 'rounded' ? Math.max(12, outerRadius - bw) : 0
  return {
    canvasWidth: size + pad * 2,
    canvasHeight: size + pad * 2,
    pad,
    frame,
    photo,
    outerRadius,
    innerRadius,
    captionRect: null
  }
}

/** Cover-crop rectangle of the source photo inside `plan.photo` (in canvas coordinates). */
export function insetPhotoPlacement(photoWidth: number, photoHeight: number, options: Pick<PhotoInsetOptions, 'zoom' | 'focusX' | 'focusY'>, plan: PhotoInsetPlan) {
  const placed = coverPlacement(photoWidth, photoHeight, options, plan.photo.width, plan.photo.height)
  return { x: plan.photo.x + placed.x, y: plan.photo.y + placed.y, width: placed.width, height: placed.height }
}

/** Friendly sticker name when saved to library (≤ 50 chars, no control characters). */
export function insetName(photoName: string, shape: InsetShape): string {
  const suffix = shape === 'circle' ? '_원형' : shape === 'polaroid' ? '_폴라로이드' : '_액자'
  const stem = photoName.replace(/\.[^.]+$/, '').replace(/\p{Cc}/gu, '').trim() || '사진'
  return `${stem.slice(0, 50 - suffix.length)}${suffix}`
}
