import type { FontRef } from './fonts'

export type BadgeTemplate = 'stamp' | 'shield' | 'ribbon' | 'minimal'

export type BadgeConfig = {
  template: BadgeTemplate
  title: string
  subtitle: string
  date: string
  font: FontRef
  color: string
  x: number
  y: number
  scale: number
}

export type Size = { width: number; height: number }
export type BadgeBox = { cx: number; cy: number; width: number; height: number }
export type Measure = (text: string, size: number) => number
export type BadgeLine = { role: 'title' | 'subtitle' | 'date'; text: string; size: number; y: number }

export const TITLE_MAX = 24
export const SUBTITLE_MAX = 40
export const MIN_SCALE = 0.4
export const MAX_SCALE = 2.5

/** Bottom band reserved for the badge (fractions of the canvas); the preview shows it as a guide. */
export const BADGE_SAFE_ZONE = { x: 0.08, y: 0.76, width: 0.84, height: 0.18 }

export const BADGE_TEMPLATES: { id: BadgeTemplate; label: string }[] = [
  { id: 'stamp', label: '도장' },
  { id: 'shield', label: '방패' },
  { id: 'ribbon', label: '리본' },
  { id: 'minimal', label: '미니멀' },
]

/** Badge ink colors are artwork content, not UI chrome. */
export const BADGE_COLORS: { value: string; label: string }[] = [
  { value: '#B4532A', label: '노을 주황' },
  { value: '#1F4E79', label: '바다 남색' },
  { value: '#2F6B3A', label: '숲 초록' },
  { value: '#7A2E4A', label: '동백 자주' },
  { value: '#C99A2E', label: '황금 노랑' },
  { value: '#18181B', label: '먹색' },
]

// Size of each template in units of 30% of the image's shorter edge, plus text layout hints:
// `textWidth` is the usable text width, `title` the title size as a fraction of the height,
// `lift` shifts the text block, `titleGap` adds room under the title, and `combine` joins the
// subtitle and date into one secondary line.
type Shape = {
  width: number
  height: number
  textWidth: number
  title: number
  secondary: number
  lift: number
  titleGap: number
  combine: boolean
}
const SHAPES: Record<BadgeTemplate, Shape> = {
  stamp: { width: 1, height: 1, textWidth: 0.7, title: 0.2, secondary: 0.55, lift: 0, titleGap: 0, combine: false },
  shield: { width: 0.9, height: 1.1, textWidth: 0.72, title: 0.18, secondary: 0.55, lift: -0.06, titleGap: 0, combine: false },
  ribbon: { width: 1.7, height: 0.58, textWidth: 0.72, title: 0.28, secondary: 0.6, lift: 0, titleGap: 0, combine: true },
  minimal: { width: 1.5, height: 0.5, textWidth: 0.8, title: 0.3, secondary: 0.5, lift: 0, titleGap: 0.3, combine: false },
}
const BASE_FRACTION = 0.3

/** Display date `YYYY.MM.DD`; rejects anything that is not a real calendar date. */
export function formatBadgeDate(raw: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (!match) return ''
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1 || month < 1 || month > 12) return ''
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
  if (day < 1 || day > daysInMonth) return ''
  return `${match[1]}.${match[2]}.${match[3]}`
}

export function defaultBadge(title = '', date = ''): BadgeConfig {
  return {
    template: 'stamp',
    title: title.slice(0, TITLE_MAX),
    subtitle: '',
    date: date.slice(0, 20),
    font: 'gowunbatang',
    color: BADGE_COLORS[0].value,
    x: 0.5,
    y: BADGE_SAFE_ZONE.y + BADGE_SAFE_ZONE.height / 2,
    scale: 1,
  }
}

export function hasBadgeText(config: BadgeConfig): boolean {
  return Boolean(config.title.trim() || config.subtitle.trim() || formatBadgeDate(config.date))
}

export function badgeBox(config: BadgeConfig, image: Size): BadgeBox {
  const unit = Math.min(image.width, image.height) * BASE_FRACTION * config.scale
  const shape = SHAPES[config.template]
  return {
    cx: config.x * image.width,
    cy: config.y * image.height,
    width: unit * shape.width,
    height: unit * shape.height,
  }
}

function clamp(value: number, low: number, high: number) {
  return low > high ? 0.5 : Math.min(Math.max(value, low), high)
}

/** Clamp the scale, fit the whole badge inside the image, then keep it off the edges. */
export function clampBadge(input: BadgeConfig, image: Size): BadgeConfig {
  const limited = { ...input, scale: clamp(input.scale, MIN_SCALE, MAX_SCALE) }
  const natural = badgeBox(limited, image)
  const fit = Math.min(1, image.width / natural.width, image.height / natural.height)
  const config = { ...limited, scale: clamp(limited.scale * fit, MIN_SCALE, MAX_SCALE) }
  const box = badgeBox(config, image)
  const halfX = box.width / 2 / image.width
  const halfY = box.height / 2 / image.height
  return { ...config, x: clamp(config.x, halfX, 1 - halfX), y: clamp(config.y, halfY, 1 - halfY) }
}

/** Move by a delta in output pixels. */
export function moveBadge(config: BadgeConfig, image: Size, dx: number, dy: number): BadgeConfig {
  return clampBadge(
    { ...config, x: config.x + dx / image.width, y: config.y + dy / image.height },
    image,
  )
}

/** Largest size ≤ `start` whose text fits `maxWidth`, never below `min`. */
export function fitText(measure: Measure, text: string, maxWidth: number, start: number, min: number): number {
  let size = start
  for (let attempt = 0; attempt < 64 && size > min && measure(text, size) > maxWidth; attempt++) {
    size = Math.max(min, size * 0.94)
  }
  return size
}

export function badgeText(config: BadgeConfig, box: BadgeBox, measure: Measure): BadgeLine[] {
  const shape = SHAPES[config.template]
  const maxWidth = box.width * shape.textWidth
  const titleSize = box.height * shape.title
  const subtitle = config.subtitle.trim().slice(0, SUBTITLE_MAX)
  const date = formatBadgeDate(config.date.trim())
  const wanted: { role: BadgeLine['role']; text: string; size: number }[] = shape.combine
    ? [
        { role: 'title', text: config.title.trim().slice(0, TITLE_MAX), size: titleSize },
        { role: 'subtitle', text: [subtitle, date].filter(Boolean).join(' · '), size: titleSize * shape.secondary },
      ]
    : [
        { role: 'title', text: config.title.trim().slice(0, TITLE_MAX), size: titleSize },
        { role: 'subtitle', text: subtitle, size: titleSize * shape.secondary },
        { role: 'date', text: date, size: titleSize * shape.secondary * 0.9 },
      ]
  const lines = wanted
    .filter((line) => line.text)
    .map((line) => ({ ...line, size: fitText(measure, line.text, maxWidth, line.size, 0) }))

  const gap = (index: number) =>
    index === 0
      ? 0
      : lines[index].size * 0.35 +
        (lines[index - 1].role === 'title' ? lines[index - 1].size * shape.titleGap : 0)
  const total = lines.reduce((sum, line, index) => sum + line.size + gap(index), 0)
  let cursor = box.cy + box.height * shape.lift - total / 2
  return lines.map((line, index) => {
    cursor += gap(index)
    const y = cursor + line.size / 2
    cursor += line.size
    return { ...line, y }
  })
}
