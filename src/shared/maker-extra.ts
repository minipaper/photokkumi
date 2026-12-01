import { BUNDLED_FONTS, bundledFont } from './fonts'
import { validAssetId } from './library'

/**
 * Two more 스티커 만들기 kinds besides the text designs:
 * - 구분선 (divider): a row of small icons drawn in code, optionally around a center text (`♥♥ 오늘의 레시피 ♥♥`).
 * - 캐릭터 문구 (character caption): a sticker from the user's library on a square canvas with a caption over it.
 * State is kept apart from the text designs (`pk.makerExtra`), so old `pk.maker` data loads exactly as before.
 */
export type ExtraKind = 'divider'
export const EXTRA_LABELS: Record<ExtraKind, string> = { divider: '구분선' }
/** Library category for stickers added from each kind. */
export const EXTRA_CATEGORIES: Record<ExtraKind, string> = { divider: '구분선' }

const COLOR = /^#[0-9a-f]{6}$/i
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/
const isColor = (value: unknown): value is string => typeof value === 'string' && COLOR.test(value)
const inRange = (value: unknown, min: number, max: number, integer = true): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value))
/** Bundled fonts only (read from the list, so newly bundled fonts are accepted automatically). */
const isBundledFont = (value: unknown): value is string => typeof value === 'string' && !!bundledFont(value)
export const extraFonts = () => BUNDLED_FONTS

// ---------- 구분선 ----------
/** Icons, each with the colors it gets when picked (main fill, point fill). */
export const DIVIDER_ICONS = [
  { id: 'heart', name: '하트', color: '#f7a9b8', point: '#ffd6df' },
  { id: 'star', name: '별', color: '#ffe07d', point: '#fff3c4' },
  { id: 'daisy', name: '데이지', color: '#fffdf7', point: '#ffd966' },
  { id: 'blossom', name: '벚꽃', color: '#ffd2dc', point: '#f58fa8' },
  { id: 'tulip', name: '튤립', color: '#f598ae', point: '#a8d59d' },
  { id: 'leaf', name: '나뭇잎', color: '#b4d99e', point: '#8ebe74' },
  { id: 'sprout', name: '새싹', color: '#bce08a', point: '#8dba67' },
  { id: 'sparkle', name: '반짝', color: '#ffe792', point: '#fff7d6' },
  { id: 'clover', name: '클로버', color: '#9fd493', point: '#7dba72' },
  { id: 'ribbon', name: '리본', color: '#eb96a4', point: '#f7c6ce' },
  { id: 'cloud', name: '구름', color: '#dceeff', point: '#f2f8ff' },
  { id: 'sun', name: '해', color: '#ffd972', point: '#ffecad' },
  { id: 'moon', name: '달', color: '#ffe899', point: '#fff5cc' },
  { id: 'drop', name: '물방울', color: '#cbe7f8', point: '#e8f6ff' },
  { id: 'paw', name: '발바닥', color: '#f9d6dc', point: '#fff3e4' },
  { id: 'coffee', name: '커피', color: '#f5e6d3', point: '#b57b52' },
  { id: 'cake', name: '케이크', color: '#fff2cc', point: '#f78da7' },
  { id: 'cherry', name: '체리', color: '#f48090', point: '#a2d18e' },
  { id: 'strawberry', name: '딸기', color: '#f78da7', point: '#9fd493' },
  { id: 'donut', name: '도넛', color: '#f3c68f', point: '#f7a9b8' },
  { id: 'icecream', name: '아이스크림', color: '#ffd6e0', point: '#f0c48b' },
  { id: 'candy', name: '사탕', color: '#ffb8cc', point: '#ffe792' },
  { id: 'diamond', name: '다이아몬드', color: '#b8e4ff', point: '#e8f7ff' },
  { id: 'crown', name: '왕관', color: '#ffe07d', point: '#f7a9b8' },
  { id: 'butterfly', name: '나비', color: '#d8c2ff', point: '#ffe792' },
  { id: 'gift', name: '선물', color: '#ffd6df', point: '#f58fa8' },
  { id: 'bell', name: '종', color: '#ffe07d', point: '#f7b267' },
  { id: 'note', name: '음표', color: '#c9c2ff', point: '#ffe792' },
  { id: 'camera', name: '카메라', color: '#d6e4f0', point: '#92c5f0' },
  { id: 'plane', name: '비행기', color: '#cfe8ff', point: '#92c5f0' },
  { id: 'pin', name: '위치핀', color: '#f79489', point: '#fffdf7' },
  { id: 'book', name: '책', color: '#c4e0c8', point: '#fff9eb' },
  { id: 'envelope', name: '편지', color: '#fff7e8', point: '#f7a9b8' },
  { id: 'snowflake', name: '눈송이', color: '#d4efff', point: '#ffffff' },
  { id: 'maple', name: '단풍', color: '#f4a261', point: '#f7c588' },
  { id: 'rainbow', name: '무지개', color: '#f7a9b8', point: '#ffe07d' },
  { id: 'umbrella', name: '우산', color: '#a8d5f7', point: '#fff3c4' },
  { id: 'cat', name: '고양이', color: '#fff3e4', point: '#f7b2c4' },
  { id: 'bear', name: '곰돌이', color: '#e6be9a', point: '#fff2e2' },
  { id: 'smile', name: '스마일', color: '#ffe382', point: '#f7a9b8' },
  { id: 'pencil', name: '연필', color: '#ffe07d', point: '#f7a9b8' },
  { id: 'bulb', name: '전구', color: '#ffe792', point: '#d6e0ea' },
  { id: 'gradcap', name: '학사모', color: '#9bb6e0', point: '#ffe07d' },
  { id: 'memo', name: '메모장', color: '#fff9e6', point: '#a8d5f7' },
  { id: 'apple', name: '사과', color: '#f78c8c', point: '#9fd493' },
  { id: 'clock', name: '시계', color: '#cfe8ff', point: '#fffdf7' },
  { id: 'magnifier', name: '돋보기', color: '#b8e4ff', point: '#f0c48b' },
  { id: 'medal', name: '메달', color: '#ffe07d', point: '#f79489' },
  { id: 'backpack', name: '책가방', color: '#a8d5f7', point: '#fff3c4' },
  { id: 'check', name: '체크', color: '#a8e0b8', point: '#e8faed' }
] as const
export type DividerIcon = typeof DIVIDER_ICONS[number]['id']
export const dividerIconName = (id: string) => DIVIDER_ICONS.find(icon => icon.id === id)?.name
export interface DividerSpec {
  icon: DividerIcon
  /** Icons in the row (with text: half on each side, rounded down, at least one). */
  count: number
  /** Icon box in px, gap between icon boxes in px, PNG width in px. */
  size: number; gap: number; width: number
  /** Main fill, point (second fill: daisy center, leaves, ribbon knot…), outline. */
  color: string; point: string; outline: string
  /** Optional one-line center text. */
  text: string; font: string; textSize: number; textColor: string
}
export const DIVIDER_LIMITS = {
  count: [3, 9], size: [20, 80], gap: [0, 60], width: [320, 1600], textSize: [14, 72]
} as const
export const MAX_DIVIDER_TEXT = 24
export const DEFAULT_DIVIDER: DividerSpec = {
  icon: 'heart', count: 5, size: 46, gap: 18, width: 720, color: '#f7a9b8', point: '#ffd6df', outline: '#4a2e1b',
  text: '', font: 'gaegu', textSize: 40, textColor: '#4a2e1b'
}
export const dividerIcon = (id: string) => DIVIDER_ICONS.find(icon => icon.id === id)
/** Ready combinations for a quick pick (the rest of the spec is kept). */
export interface DividerPreset { id: string; name: string; patch: Pick<DividerSpec, 'icon' | 'color' | 'point' | 'count' | 'text'> }
const preset = (id: string, name: string, icon: DividerIcon, count: number, text = ''): DividerPreset => {
  const colors = dividerIcon(icon)!
  return { id, name, patch: { icon, color: colors.color, point: colors.point, count, text } }
}
export const DIVIDER_PRESETS: readonly DividerPreset[] = [
  preset('recipe', '하트 · 오늘의 레시피', 'heart', 4, '오늘의 레시피'),
  preset('blossom', '벚꽃 줄', 'blossom', 7),
  preset('diary', '새싹 · 오늘의 일기', 'sprout', 4, '오늘의 일기'),
  preset('tip', '별 · TIP', 'star', 6, 'TIP'),
  preset('travel', '구름 · 여행 기록', 'cloud', 4, '여행 기록'),
  preset('paw', '발바닥 줄', 'paw', 7),
  preset('honey', '클로버 · 꿀팁', 'clover', 4, '꿀팁'),
  preset('daisy', '데이지 줄', 'daisy', 5)
]
/** Quick center texts. */
export const DIVIDER_TEXTS: readonly string[] = ['오늘의 레시피', '오늘의 일기', '추천 메뉴', '꿀팁', '여행 기록', 'TIP', 'NOTICE', 'THE END']

const DIVIDER_CHECKS: { [K in keyof DividerSpec]: (value: unknown) => boolean } = {
  icon: value => typeof value === 'string' && !!dividerIconName(value),
  count: value => inRange(value, ...DIVIDER_LIMITS.count), size: value => inRange(value, ...DIVIDER_LIMITS.size),
  gap: value => inRange(value, ...DIVIDER_LIMITS.gap), width: value => inRange(value, ...DIVIDER_LIMITS.width),
  color: isColor, point: isColor, outline: isColor,
  text: value => typeof value === 'string' && value.length <= MAX_DIVIDER_TEXT && !value.includes('\n') && !CONTROL.test(value),
  font: isBundledFont, textSize: value => inRange(value, ...DIVIDER_LIMITS.textSize), textColor: isColor
}
function exactKeys(value: unknown, checks: Record<string, (value: unknown) => boolean>): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  return Object.keys(v).sort().join(',') === Object.keys(checks).sort().join(',') && Object.entries(checks).every(([key, check]) => check(v[key]))
}
export const validDivider = (value: unknown): value is DividerSpec => exactKeys(value, DIVIDER_CHECKS)
/** Old or partial data: every valid field is kept, the rest come from the defaults (never throws). */
function migrate<T extends object>(value: unknown, fallback: T, checks: { [K in keyof T]: (value: unknown) => boolean }): T {
  const result = { ...fallback }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result
  const v = value as Record<string, unknown>
  for (const key of Object.keys(checks) as (keyof T)[]) if (checks[key](v[key as string])) result[key] = v[key as string] as T[keyof T]
  return result
}
export const migrateDivider = (value: unknown): DividerSpec => migrate(value, DEFAULT_DIVIDER, DIVIDER_CHECKS)

export interface DividerLayout {
  width: number; height: number
  /** Factor applied to icon size, gap and text size so the row fits the width. */
  scale: number
  /** Icon box size after scaling, vertical center, icon centers (left to right). */
  size: number; cy: number; icons: number[]
  /** Center text box (x = left edge) and its font size, when there is text. */
  text: { x: number; width: number; size: number } | null
}
/** Space kept at both ends for outlines and the text's white edge. */
export const dividerMargin = (spec: Pick<DividerSpec, 'size'>) => Math.ceil(spec.size * 0.12) + 4
/**
 * Icon positions for a divider. `textWidth` is the measured width of the trimmed text at `spec.textSize`
 * (0 without text). With text the icons sit in two mirrored groups around it.
 * Too wide a row is scaled down as a whole (icons, gaps and text) to fit the PNG width.
 */
export function dividerLayout(spec: DividerSpec, textWidth: number): DividerLayout {
  const hasText = spec.text.trim().length > 0 && textWidth > 0
  const height = Math.ceil(Math.max(spec.size * 2, hasText ? spec.textSize * 1.7 : 0))
  const margin = dividerMargin(spec)
  const step = spec.size + spec.gap
  const perSide = Math.max(1, Math.floor(spec.count / 2))
  // Distance from the center to the nearest icon center, with text.
  const inner = textWidth / 2 + Math.max(spec.gap, spec.size * 0.4) + spec.size / 2
  const extent = hasText ? 2 * (inner + (perSide - 1) * step + spec.size / 2) : (spec.count - 1) * step + spec.size
  const scale = Math.min(1, (spec.width - margin * 2) / extent)
  const center = spec.width / 2, cy = height / 2
  const icons = hasText
    ? Array.from({ length: perSide }, (_, i) => (inner + (perSide - 1 - i) * step) * scale).map(offset => center - offset)
      .concat(Array.from({ length: perSide }, (_, i) => center + (inner + i * step) * scale))
    : Array.from({ length: spec.count }, (_, i) => center + (i - (spec.count - 1) / 2) * step * scale)
  return {
    width: spec.width, height, scale, size: spec.size * scale, cy, icons,
    text: hasText ? { x: center - textWidth * scale / 2, width: textWidth * scale, size: spec.textSize * scale } : null
  }
}
export function dividerName(spec: DividerSpec) {
  const text = spec.text.trim().replace(/\s+/g, ' ')
  return (text ? `구분선 ${text}` : `구분선 ${dividerIconName(spec.icon) ?? ''}`).trim().slice(0, 40)
}

// ---------- 캐릭터 문구 ----------
export const CAPTION_CANVASES = [400, 600, 800] as const
export const BUBBLE_STYLES = [
  { id: 'none', name: '없음' }, { id: 'pill', name: '둥근 뱃지' }, { id: 'cloud', name: '구름 말풍선' },
  { id: 'burst', name: '반짝 뾰족' }, { id: 'underline', name: '형광펜 밑줄' }
] as const
export type BubbleStyle = typeof BUBBLE_STYLES[number]['id']
export interface CaptionSpec {
  /** Library sticker id ('' = none picked yet). */
  asset: string
  canvas: number
  /** Character size as a fraction of the fit box (78 % of the canvas); offsets as a fraction of the canvas. */
  scale: number; offsetX: number; offsetY: number
  /** White die-cut border thickness in px at a 600 px canvas (0 = off). */
  border: number
  text: string; font: string
  /** Text size and outline width in px at a 600 px canvas. */
  textSize: number; textColor: string; outline: boolean; outlineWidth: number
  rotation: number
  /** Text center as a fraction of the canvas (0..1). */
  x: number; y: number
  bubble: BubbleStyle; bubbleColor: string
}
export const CAPTION_LIMITS = {
  scale: [0.3, 1.6], offset: [-0.5, 0.5], border: [0, 30], textSize: [16, 140], outlineWidth: [1, 30], rotation: [-20, 20]
} as const
export const MAX_CAPTION_LINES = 4, MAX_CAPTION_LINE = 20
export const DEFAULT_CAPTION: CaptionSpec = {
  asset: '', canvas: 600, scale: 0.88, offsetX: 0, offsetY: 0.08, border: 0,
  text: '맛있다!', font: 'gaegu', textSize: 64, textColor: '#4a2e1b', outline: true, outlineWidth: 10, rotation: 0,
  x: 0.5, y: 0.14, bubble: 'none', bubbleColor: '#ffe3e8'
}
/** Quick text positions (상단/하단/좌상단/우상단). */
export const CAPTION_SPOTS = [
  { id: 'top', name: '상단', x: 0.5, y: 0.14 }, { id: 'bottom', name: '하단', x: 0.5, y: 0.86 },
  { id: 'top-left', name: '좌상단', x: 0.27, y: 0.16 }, { id: 'top-right', name: '우상단', x: 0.73, y: 0.16 }
] as const
export const CAPTION_TEXTS: readonly string[] = ['맛있다!', '고마워요', '최고예요', '오늘도 화이팅', '추천해요', '대박!', '좋아요', '감사합니다']
export function validCaptionText(value: unknown): value is string {
  if (typeof value !== 'string' || CONTROL.test(value)) return false
  const lines = value.split('\n')
  return lines.length <= MAX_CAPTION_LINES && lines.every(line => line.length <= MAX_CAPTION_LINE)
}
const CAPTION_CHECKS: { [K in keyof CaptionSpec]: (value: unknown) => boolean } = {
  asset: value => value === '' || validAssetId(value),
  canvas: value => CAPTION_CANVASES.some(size => size === value),
  scale: value => inRange(value, ...CAPTION_LIMITS.scale, false),
  offsetX: value => inRange(value, ...CAPTION_LIMITS.offset, false), offsetY: value => inRange(value, ...CAPTION_LIMITS.offset, false),
  border: value => inRange(value, ...CAPTION_LIMITS.border),
  text: validCaptionText, font: isBundledFont, textSize: value => inRange(value, ...CAPTION_LIMITS.textSize), textColor: isColor,
  outline: value => typeof value === 'boolean', outlineWidth: value => inRange(value, ...CAPTION_LIMITS.outlineWidth),
  rotation: value => inRange(value, ...CAPTION_LIMITS.rotation),
  x: value => inRange(value, 0, 1, false), y: value => inRange(value, 0, 1, false),
  bubble: value => BUBBLE_STYLES.some(style => style.id === value), bubbleColor: isColor
}
export const validCaption = (value: unknown): value is CaptionSpec => exactKeys(value, CAPTION_CHECKS)
export const migrateCaption = (value: unknown): CaptionSpec => migrate(value, DEFAULT_CAPTION, CAPTION_CHECKS)
export const captionLines = (text: string) => text.split('\n').map(line => line.trim()).filter((line, index, lines) => line || (index > 0 && index < lines.length - 1))
export function captionName(spec: CaptionSpec, assetName = '') {
  const text = captionLines(spec.text).filter(Boolean).join(' ').replace(/\s+/g, ' ')
  return (text || assetName.trim() || '캐릭터 문구').slice(0, 40)
}

// ---------- remembered state ----------
export type MakerMode = 'sticker' | ExtraKind
export interface ExtraState { mode: MakerMode; divider: DividerSpec }
export const DEFAULT_EXTRA: ExtraState = { mode: 'sticker', divider: DEFAULT_DIVIDER }
/** Reads `pk.makerExtra`; legacy `mode: 'caption'` and missing/damaged parts fall back safely. */
export function parseExtraState(value: unknown): ExtraState {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  return {
    mode: v.mode === 'divider' ? 'divider' : 'sticker',
    divider: migrateDivider(v.divider)
  }
}
/** 내 스티커 entries of the divider kind (text designs stay `{ id, design, content, style }`; legacy caption entries are dropped). */
export type MyExtra = { id: string; divider: DividerSpec }
export function validMyExtra(value: unknown): value is MyExtra {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  if (typeof v.id !== 'string' || v.id.length < 1 || v.id.length > 64) return false
  const keys = Object.keys(v).sort().join(',')
  return keys === 'divider,id' && validDivider(v.divider)
}
