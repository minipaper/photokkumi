import type { PhotoExif } from './model'

export type FrameStyle = 'none' | 'minimal' | 'polaroid' | 'shadow' | 'exif'

export interface PhotoFrame {
  style: FrameStyle
  color: string
  thickness: number
  radius: number
  caption: string
  showDate: boolean
  showCamera: boolean
  showExposure: boolean
}

export interface FrameColorPreset {
  color: string
  name: string
}

export interface FrameLayout {
  width: number
  height: number
  photoX: number
  photoY: number
  photoWidth: number
  photoHeight: number
  top: number
  right: number
  bottom: number
  left: number
}

export const FRAME_STYLES: readonly FrameStyle[] = ['none', 'minimal', 'polaroid', 'shadow', 'exif']

export const FRAME_STYLE_LABELS: Record<FrameStyle, string> = {
  none: '없음',
  minimal: '미니멀',
  polaroid: '폴라로이드',
  shadow: '그림자',
  exif: 'EXIF'
}

export const FRAME_COLORS: readonly FrameColorPreset[] = [
  { color: '#ffffff', name: '흰색' },
  { color: '#f8f5f0', name: '크림' },
  { color: '#f3f4f6', name: '연회색' },
  { color: '#18181b', name: '블랙' },
  { color: '#fef3c7', name: '버터' }
]

export const FRAME_MIN_THICKNESS = 2
export const FRAME_MAX_THICKNESS = 15
export const FRAME_MIN_RADIUS = 0
export const FRAME_MAX_RADIUS = 40
export const FRAME_MAX_CAPTION = 80

const MAX_OUTPUT_EDGE = 8192
const MAX_OUTPUT_PIXELS = 16_000_000
const HEX_COLOR = /^#[0-9a-f]{6}$/i

export const DEFAULT_FRAME: PhotoFrame = {
  style: 'none',
  color: '#ffffff',
  thickness: 6,
  radius: 0,
  caption: '',
  showDate: true,
  showCamera: true,
  showExposure: true
}

export function defaultRadiusForStyle(style: FrameStyle): number {
  return style === 'shadow' ? 16 : 0
}

export function isNoFrame(frame?: PhotoFrame | null): boolean {
  return !frame || frame.style === 'none'
}

export function validPhotoFrame(value: unknown): value is PhotoFrame {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  if (Object.keys(item).length !== 8) return false
  return FRAME_STYLES.includes(item.style as FrameStyle)
    && typeof item.color === 'string' && HEX_COLOR.test(item.color)
    && typeof item.thickness === 'number' && Number.isInteger(item.thickness)
    && item.thickness >= FRAME_MIN_THICKNESS && item.thickness <= FRAME_MAX_THICKNESS
    && typeof item.radius === 'number' && Number.isInteger(item.radius)
    && item.radius >= FRAME_MIN_RADIUS && item.radius <= FRAME_MAX_RADIUS
    && typeof item.caption === 'string' && item.caption.length <= FRAME_MAX_CAPTION && !/[\r\n]/.test(item.caption)
    && typeof item.showDate === 'boolean'
    && typeof item.showCamera === 'boolean'
    && typeof item.showExposure === 'boolean'
}

export function sameFrame(a?: PhotoFrame, b?: PhotoFrame): boolean {
  if (isNoFrame(a) && isNoFrame(b)) return true
  if (!a || !b || isNoFrame(a) || isNoFrame(b)) return false
  return a.style === b.style
    && a.color.toLowerCase() === b.color.toLowerCase()
    && a.thickness === b.thickness
    && a.radius === b.radius
    && a.caption === b.caption
    && a.showDate === b.showDate
    && a.showCamera === b.showCamera
    && a.showExposure === b.showExposure
}

/**
 * Computes the framed canvas size and photo placement in integer pixels.
 * Guarantees the resulting canvas stays within the app output limits (<= 8192 px per side, <= 16,000,000 pixels).
 */
export function frameLayout(photoWidth: number, photoHeight: number, frame?: PhotoFrame): FrameLayout {
  if (!Number.isInteger(photoWidth) || !Number.isInteger(photoHeight) || photoWidth <= 0 || photoHeight <= 0) {
    throw new Error('사진 크기를 확인하세요.')
  }
  if (frame !== undefined && !validPhotoFrame(frame)) {
    throw new Error('프레임 설정을 확인하세요.')
  }
  if (isNoFrame(frame)) {
    return {
      width: photoWidth,
      height: photoHeight,
      photoX: 0,
      photoY: 0,
      photoWidth,
      photoHeight,
      top: 0,
      right: 0,
      bottom: 0,
      left: 0
    }
  }
  const active = frame!
  const shortEdge = Math.min(photoWidth, photoHeight)
  const pad = Math.max(8, Math.round(shortEdge * active.thickness / 100))
  const top = pad
  const left = pad
  const right = pad
  const bottom = active.style === 'polaroid'
    ? Math.round(pad * 3.2)
    : active.style === 'exif'
      ? Math.max(Math.round(pad * 2.4), Math.round(shortEdge * 0.12))
      : pad

  const rawWidth = photoWidth + left + right
  const rawHeight = photoHeight + top + bottom
  if (rawWidth <= MAX_OUTPUT_EDGE && rawHeight <= MAX_OUTPUT_EDGE && rawWidth * rawHeight <= MAX_OUTPUT_PIXELS) {
    return {
      width: rawWidth,
      height: rawHeight,
      photoX: left,
      photoY: top,
      photoWidth,
      photoHeight,
      top,
      right,
      bottom,
      left
    }
  }

  const edgeScale = Math.min(MAX_OUTPUT_EDGE / rawWidth, MAX_OUTPUT_EDGE / rawHeight)
  const pixelScale = Math.sqrt(MAX_OUTPUT_PIXELS / (rawWidth * rawHeight))
  const scale = Math.min(1, edgeScale, pixelScale)

  const scaledLeft = Math.floor(left * scale)
  const scaledRight = Math.floor(right * scale)
  const scaledTop = Math.floor(top * scale)
  const scaledBottom = Math.floor(bottom * scale)
  const scaledPhotoWidth = Math.max(1, Math.floor(photoWidth * scale))
  const scaledPhotoHeight = Math.max(1, Math.floor(photoHeight * scale))

  return {
    width: scaledLeft + scaledPhotoWidth + scaledRight,
    height: scaledTop + scaledPhotoHeight + scaledBottom,
    photoX: scaledLeft,
    photoY: scaledTop,
    photoWidth: scaledPhotoWidth,
    photoHeight: scaledPhotoHeight,
    top: scaledTop,
    right: scaledRight,
    bottom: scaledBottom,
    left: scaledLeft
  }
}

function formatCameraName(exif?: PhotoExif): string {
  const make = exif?.make?.trim() ?? ''
  const model = exif?.model?.trim() ?? ''
  if (make && model) {
    const makeLower = make.toLowerCase()
    const modelLower = model.toLowerCase()
    const firstWord = makeLower.split(/\s+/)[0]
    if (
      modelLower.startsWith(makeLower)
      || (firstWord.length >= 2 && (modelLower === firstWord || modelLower.startsWith(`${firstWord} `) || modelLower.startsWith(`${firstWord}-`)))
    ) {
      return model
    }
    return `${make} ${model}`
  }
  return model || make || exif?.lens?.trim() || ''
}

function formatExposureSummary(exif?: PhotoExif): string {
  if (!exif) return ''
  const parts = [
    exif.focalLength?.trim() ?? '',
    exif.fNumber?.trim() ?? '',
    exif.exposureTime?.trim() ?? '',
    typeof exif.iso === 'number' && Number.isFinite(exif.iso) && exif.iso > 0 ? `ISO ${Math.round(exif.iso)}` : ''
  ].filter(Boolean)
  return parts.join(' ')
}

/**
 * Combines EXIF metadata and optional user caption into primary and secondary footer lines.
 */
export function formatExifLines(exif?: PhotoExif, frame: PhotoFrame = DEFAULT_FRAME): { primary: string; secondary: string } {
  const caption = frame.caption.trim()
  const cameraName = frame.showCamera ? formatCameraName(exif) : ''
  const takenAtText = frame.showDate ? (exif?.takenAtText?.trim() ?? '') : ''
  const exposureSummary = frame.showExposure ? formatExposureSummary(exif) : ''

  const primary = caption || cameraName
  const secondaryParts = caption
    ? [cameraName, takenAtText, exposureSummary]
    : [takenAtText, exposureSummary]
  const secondary = secondaryParts.filter(Boolean).join(' · ')
  return { primary, secondary }
}
