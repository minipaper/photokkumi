import { bundledFont, DEFAULT_FONT } from './fonts'
import { validAssetId } from './library'

export type WatermarkPosition = 'tl' | 'tc' | 'tr' | 'ml' | 'mc' | 'mr' | 'bl' | 'bc' | 'br'
export type WatermarkKind = 'text' | 'sticker'

export const WATERMARK_POSITIONS: readonly WatermarkPosition[] = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br']
export const WATERMARK_POSITION_LABELS: Record<WatermarkPosition, string> = {
  tl: '좌상', tc: '중상', tr: '우상',
  ml: '좌중', mc: '중앙', mr: '우중',
  bl: '좌하', bc: '중하', br: '우하'
}

export interface WatermarkColorPreset { color: string; name: string }
export const WATERMARK_COLORS: readonly WatermarkColorPreset[] = [
  { color: '#ffffff', name: '흰색' },
  { color: '#111827', name: '검정' },
  { color: '#fef08a', name: '노랑' },
  { color: '#e5e7eb', name: '회색' },
  { color: '#fbcfe8', name: '분홍' }
]

export interface WatermarkSettings {
  enabled: boolean
  kind: WatermarkKind
  text: string
  fontId: string
  color: string
  shadow: boolean
  stickerId: string | null
  position: WatermarkPosition
  margin: number
  scale: number
  opacity: number
}

export const DEFAULT_WATERMARK: WatermarkSettings = {
  enabled: false,
  kind: 'text',
  text: '@myblog',
  fontId: DEFAULT_FONT,
  color: '#ffffff',
  shadow: true,
  stickerId: null,
  position: 'br',
  margin: 4,
  scale: 18,
  opacity: 60
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i
const WATERMARK_KEYS = 'color,enabled,fontId,kind,margin,opacity,position,scale,shadow,stickerId,text'
const intInRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max

export function validWatermark(value: unknown): value is WatermarkSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  if (Object.keys(item).sort().join(',') !== WATERMARK_KEYS) return false
  if (typeof item.enabled !== 'boolean') return false
  if (item.kind !== 'text' && item.kind !== 'sticker') return false
  if (typeof item.text !== 'string' || item.text.length > 60 || [...item.text].some(ch => ch.charCodeAt(0) < 32)) return false
  if (typeof item.fontId !== 'string' || !bundledFont(item.fontId)) return false
  if (typeof item.color !== 'string' || !HEX_COLOR.test(item.color)) return false
  if (typeof item.shadow !== 'boolean') return false
  if (item.stickerId !== null && !validAssetId(item.stickerId)) return false
  if (!WATERMARK_POSITIONS.includes(item.position as WatermarkPosition)) return false
  return intInRange(item.margin, 1, 15) && intInRange(item.scale, 5, 40) && intInRange(item.opacity, 10, 100)
}

export interface WatermarkBox {
  x: number
  y: number
  width: number
  height: number
  margin: number
}

/** Scales a sticker (naturalWidth × naturalHeight) to the watermark's long-edge target while fitting inside the margin. */
export function watermarkStickerSize(
  width: number,
  height: number,
  settings: Pick<WatermarkSettings, 'margin' | 'scale'>,
  naturalWidth: number,
  naturalHeight: number
): { width: number; height: number } {
  const shortEdge = Math.min(width, height)
  const longEdge = Math.max(width, height)
  const margin = shortEdge * settings.margin / 100
  const availW = Math.max(1, width - margin * 2)
  const availH = Math.max(1, height - margin * 2)
  const target = longEdge * settings.scale / 100
  const maxNatural = Math.max(1, naturalWidth, naturalHeight)
  const factor = Math.min(target / maxNatural, availW / Math.max(1, naturalWidth), availH / Math.max(1, naturalHeight))
  return {
    width: Math.max(1, naturalWidth * factor),
    height: Math.max(1, naturalHeight * factor)
  }
}

/**
 * Computes the watermark box in output pixel coordinates (0..width, 0..height) for the 9-grid position.
 * Margin is % of the short edge; without an explicit content size, the box is a square sized by % of the long edge.
 */
export function watermarkBox(
  width: number,
  height: number,
  settings: Pick<WatermarkSettings, 'position' | 'margin' | 'scale'>,
  content?: { width: number; height: number }
): WatermarkBox {
  const shortEdge = Math.min(width, height)
  const longEdge = Math.max(width, height)
  const margin = shortEdge * settings.margin / 100
  const availW = Math.max(1, width - margin * 2)
  const availH = Math.max(1, height - margin * 2)
  const defaultSide = Math.min(availW, availH, longEdge * settings.scale / 100)
  const boxWidth = content ? Math.min(availW, Math.max(1, content.width)) : defaultSide
  const boxHeight = content ? Math.min(availH, Math.max(1, content.height)) : defaultSide
  const row = settings.position[0] as 't' | 'm' | 'b'
  const col = settings.position[1] as 'l' | 'c' | 'r'
  const x = col === 'l' ? margin : col === 'c' ? (width - boxWidth) / 2 : width - margin - boxWidth
  const y = row === 't' ? margin : row === 'm' ? (height - boxHeight) / 2 : height - margin - boxHeight
  return { x, y, width: boxWidth, height: boxHeight, margin }
}
