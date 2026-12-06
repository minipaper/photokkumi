import { fontFamilyList } from '../shared/fonts'
import {
  infoCardThemeById,
  type InfoCardCardStyle,
  type InfoCardSpec
} from '../shared/info-card'
import { ensureFont } from './text'

export type Ctx = CanvasRenderingContext2D

export interface Palette {
  cardStyle: InfoCardCardStyle
  accent: string
  secondary: string
  accentText: string
  surface: string
  surfaceStrong: string
  cardBg: string
  cardBorder: string
  ink: string
  muted: string
  divider: string
  rowAlt: string
  track: string
  onAccent: string
  proBg: string
  proBorder: string
  proFg: string
  conBg: string
  conBorder: string
  conFg: string
  starFill: string
}

const channels = (hex: string): [number, number, number] => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16)
]

export function mix(a: string, b: string, t: number): string {
  const x = channels(a), y = channels(b)
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`
}

export function rgba(hex: string, alpha: number): string {
  const [r, g, b] = channels(hex)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map(v => {
    const n = v / 255
    return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function buildPalette(style: InfoCardSpec['style']): Palette {
  const preset = infoCardThemeById(style.theme)
  const custom = style.accent.toLowerCase() !== preset.color.toLowerCase()
  const accent = style.accent.toLowerCase()
  const lightAccent = luminance(accent) > 0.44
  const cardStyle = style.cardStyle

  // Receipt uses crisp warm receipt paper; editorial uses gallery-clean off-white; sticker & soft embrace the Color Hunt paper tone.
  const cardBg = cardStyle === 'receipt'
    ? '#fffdf8'
    : cardStyle === 'editorial'
      ? '#ffffff'
      : custom ? mix(accent, '#fffdf9', 0.95) : preset.bg

  const surface = custom ? mix(accent, cardBg, 0.84) : preset.surface
  const secondary = custom ? mix(accent, '#f5c27b', 0.42) : preset.secondary
  const ink = preset.ink
  const muted = preset.muted

  const proBase = mix(accent, '#3d8b63', 0.45)
  const conBase = mix(secondary, '#c45b5b', 0.55)

  return {
    cardStyle,
    accent,
    secondary,
    accentText: lightAccent ? mix(accent, ink, 0.42) : accent,
    surface,
    surfaceStrong: mix(accent, surface, 0.22),
    cardBg,
    cardBorder: cardStyle === 'sticker' ? ink : mix(ink, cardBg, 0.82),
    ink,
    muted,
    divider: mix(ink, cardBg, 0.87),
    rowAlt: mix(surface, cardBg, 0.58),
    track: mix(ink, cardBg, 0.89),
    onAccent: lightAccent ? ink : '#ffffff',
    proBg: mix(proBase, cardBg, 0.88),
    proBorder: mix(proBase, cardBg, 0.62),
    proFg: mix(proBase, ink, 0.22),
    conBg: mix(conBase, cardBg, 0.89),
    conBorder: mix(conBase, cardBg, 0.64),
    conFg: mix(conBase, ink, 0.22),
    starFill: '#eba634'
  }
}

export async function ensureInfoCardFonts(fontId: string): Promise<void> {
  await Promise.all([ensureFont(fontId, false), ensureFont(fontId, true)])
}

export function fontCss(fontId: string, weight: 400 | 700, size: number): string {
  return `${weight} ${size}px ${fontFamilyList(fontId)}`
}

/** Word-aware line wrap that safely breaks long Korean/English words or URLs without horizontal overflow. */
export function wrapLines(ctx: Ctx, text: string, maxWidth: number): string[] {
  if (!text) return []
  const limit = Math.max(16, maxWidth)
  const out: string[] = []
  for (const para of text.split('\n')) {
    if (!para) {
      out.push('')
      continue
    }
    const tokens = para.split(/(\s+)/).filter(Boolean)
    let current = ''
    const pushBroken = (word: string) => {
      let chunk = ''
      for (const ch of Array.from(word)) {
        const next = chunk + ch
        if (chunk && ctx.measureText(next).width > limit) {
          out.push(chunk)
          chunk = ch
        } else {
          chunk = next
        }
      }
      current = chunk
    }
    for (const token of tokens) {
      const candidate = current ? current + token : token.trimStart()
      if (!candidate) continue
      if (ctx.measureText(candidate).width <= limit) {
        current = candidate
      } else if (!current) {
        pushBroken(token.trimStart())
      } else {
        out.push(current.trimEnd())
        const trimmed = token.trimStart()
        if (!trimmed) {
          current = ''
        } else if (ctx.measureText(trimmed).width <= limit) {
          current = trimmed
        } else {
          pushBroken(trimmed)
        }
      }
    }
    if (current.trimEnd()) out.push(current.trimEnd())
  }
  return out
}

export function drawWrappedText(
  ctx: Ctx,
  lines: readonly string[],
  x: number,
  y: number,
  lineHeight: number,
  font: string,
  color: string,
  align: CanvasTextAlign = 'left'
) {
  if (!lines.length) return
  ctx.save()
  ctx.font = font
  ctx.fillStyle = color
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], x, y + lineHeight * (i + 0.5))
  }
  ctx.restore()
}

export function drawSparkle(ctx: Ctx, cx: number, cy: number, r: number, color: string) {
  ctx.save()
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.moveTo(cx, cy - r)
  ctx.quadraticCurveTo(cx + r * 0.16, cy - r * 0.16, cx + r, cy)
  ctx.quadraticCurveTo(cx + r * 0.16, cy + r * 0.16, cx, cy + r)
  ctx.quadraticCurveTo(cx - r * 0.16, cy + r * 0.16, cx - r, cy)
  ctx.quadraticCurveTo(cx - r * 0.16, cy - r * 0.16, cx, cy - r)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

export function drawPill(
  ctx: Ctx,
  text: string,
  x: number,
  y: number,
  font: string,
  bg: string,
  fg: string,
  padX: number,
  height: number,
  options?: { border?: string; dot?: string; radius?: number }
): number {
  ctx.save()
  ctx.font = font
  const dotSpace = options?.dot ? height * 0.42 : 0
  const tw = ctx.measureText(text).width
  const w = Math.ceil(tw + padX * 2 + dotSpace)
  const r = options?.radius ?? height / 2
  ctx.fillStyle = bg
  ctx.beginPath()
  ctx.roundRect(x, y, w, height, r)
  ctx.fill()
  if (options?.border) {
    ctx.strokeStyle = options.border
    ctx.lineWidth = 1.4
    ctx.stroke()
  }
  if (options?.dot) {
    ctx.beginPath()
    ctx.arc(x + padX + height * 0.14, y + height / 2, Math.max(2.5, height * 0.14), 0, Math.PI * 2)
    ctx.fillStyle = options.dot
    ctx.fill()
  }
  ctx.fillStyle = fg
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, x + padX + dotSpace, y + height / 2 + 0.5)
  ctx.restore()
  return w
}

function starPath(ctx: Ctx, cx: number, cy: number, outerR: number, innerR: number) {
  ctx.beginPath()
  for (let i = 0; i < 10; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5
    const r = i % 2 === 0 ? outerR : innerR
    const px = cx + Math.cos(angle) * r
    const py = cy + Math.sin(angle) * r
    if (i === 0) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
  }
  ctx.closePath()
}

/** Draws 5 vector stars supporting 0.5 increments (empty / half / full). */
export function drawStars(ctx: Ctx, x: number, cy: number, rating: number, starSize: number, gap: number, emptyColor: string, fillColor: string): number {
  const outerR = starSize / 2
  const innerR = outerR * 0.46
  const clamped = Math.max(0, Math.min(5, Math.round(rating * 2) / 2))
  for (let i = 0; i < 5; i++) {
    const cx = x + i * (starSize + gap) + outerR
    ctx.save()
    starPath(ctx, cx, cy, outerR, innerR)
    ctx.fillStyle = emptyColor
    ctx.fill()
    ctx.restore()

    if (clamped >= i + 1) {
      ctx.save()
      starPath(ctx, cx, cy, outerR, innerR)
      ctx.fillStyle = fillColor
      ctx.fill()
      ctx.restore()
    } else if (clamped >= i + 0.5) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(cx - outerR - 1, cy - outerR - 1, outerR + 1, starSize + 2)
      ctx.clip()
      starPath(ctx, cx, cy, outerR, innerR)
      ctx.fillStyle = fillColor
      ctx.fill()
      ctx.restore()
    }
  }
  return 5 * starSize + 4 * gap
}

/** Draws a slanted stamp-style circular rating seal for receipt cards. */
export function drawRatingStamp(ctx: Ctx, cx: number, cy: number, radius: number, rating: number, fontId: string, palette: Palette, s: number) {
  ctx.save()
  ctx.translate(cx, cy)
  ctx.rotate(-0.11)
  ctx.fillStyle = rgba(palette.surface, 0.92)
  ctx.beginPath()
  ctx.arc(0, 0, radius, 0, Math.PI * 2)
  ctx.fill()

  ctx.strokeStyle = palette.accent
  ctx.lineWidth = Math.max(1.8, 2 * s)
  ctx.beginPath()
  ctx.arc(0, 0, radius, 0, Math.PI * 2)
  ctx.stroke()

  ctx.setLineDash([3 * s, 2.5 * s])
  ctx.lineWidth = Math.max(1, 1.1 * s)
  ctx.beginPath()
  ctx.arc(0, 0, radius - 4.5 * s, 0, Math.PI * 2)
  ctx.stroke()
  ctx.setLineDash([])

  ctx.fillStyle = palette.accentText
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = fontCss(fontId, 700, Math.round(9.5 * s))
  ctx.fillText('★ SCORE', 0, -radius * 0.42)
  ctx.font = fontCss(fontId, 700, Math.round(20 * s))
  ctx.fillText(rating.toFixed(1), 0, radius * 0.08)
  ctx.font = fontCss(fontId, 400, Math.round(9.5 * s))
  ctx.fillStyle = palette.muted
  ctx.fillText('/ 5.0', 0, radius * 0.52)
  ctx.restore()
}

/** Draws a cute segmented score gauge (sticker/receipt) or two-tone gradient capsule bar (editorial/soft). */
export function drawMetricGauge(
  ctx: Ctx,
  x: number,
  cy: number,
  width: number,
  height: number,
  score: number,
  palette: Palette,
  s: number
) {
  const clamped = Math.max(0, Math.min(5, Math.round(score * 2) / 2))
  if (palette.cardStyle === 'sticker') {
    // 5 chunky candy blocks with ink outline (half-filled supported!)
    const segCount = 5
    const gap = Math.round(6 * s)
    const segW = (width - gap * (segCount - 1)) / segCount
    const segH = Math.round(height * 1.25)
    const segR = Math.round(segH / 2)
    for (let i = 0; i < segCount; i++) {
      const sx = x + i * (segW + gap)
      const sy = cy - segH / 2
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(sx, sy, segW, segH, segR)
      ctx.fillStyle = palette.cardBg
      ctx.fill()
      ctx.clip()
      const fillRatio = Math.max(0, Math.min(1, clamped - i))
      if (fillRatio > 0) {
        ctx.fillStyle = i >= 3 ? palette.accent : mix(palette.secondary, palette.accent, i / 4)
        ctx.fillRect(sx, sy, segW * fillRatio, segH)
      }
      ctx.restore()
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(sx, sy, segW, segH, segR)
      ctx.strokeStyle = rgba(palette.ink, 0.72)
      ctx.lineWidth = Math.max(1.2, 1.4 * s)
      ctx.stroke()
      ctx.restore()
    }
    return
  }

  if (palette.cardStyle === 'receipt') {
    // 5 circular receipt score dots aligned left with dotted leader
    const dotR = Math.round(6.5 * s)
    const gap = Math.round(10 * s)
    const totalW = 5 * dotR * 2 + 4 * gap
    const startX = x + Math.max(0, width - totalW)
    if (startX > x + 12 * s) {
      ctx.save()
      ctx.strokeStyle = palette.divider
      ctx.lineWidth = 1.2
      ctx.setLineDash([2 * s, 4 * s])
      ctx.beginPath()
      ctx.moveTo(x, cy)
      ctx.lineTo(startX - 10 * s, cy)
      ctx.stroke()
      ctx.restore()
    }
    for (let i = 0; i < 5; i++) {
      const cx = startX + i * (dotR * 2 + gap) + dotR
      ctx.save()
      ctx.beginPath()
      ctx.arc(cx, cy, dotR, 0, Math.PI * 2)
      ctx.fillStyle = palette.track
      ctx.fill()
      const fillRatio = Math.max(0, Math.min(1, clamped - i))
      if (fillRatio >= 1) {
        ctx.fillStyle = palette.accent
        ctx.fill()
      } else if (fillRatio >= 0.5) {
        ctx.beginPath()
        ctx.arc(cx, cy, dotR, Math.PI / 2, Math.PI * 1.5)
        ctx.closePath()
        ctx.fillStyle = palette.accent
        ctx.fill()
      }
      ctx.restore()
    }
    return
  }

  // Editorial & Soft: two-tone gradient bar (secondary -> accent)
  const barH = palette.cardStyle === 'editorial' ? Math.max(6, Math.round(7 * s)) : Math.max(8, Math.round(10 * s))
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(x, cy - barH / 2, width, barH, barH / 2)
  ctx.fillStyle = palette.track
  ctx.fill()
  const ratio = clamped / 5
  if (ratio > 0) {
    const fillW = Math.max(barH, Math.round(width * ratio))
    const grad = ctx.createLinearGradient(x, cy, x + width, cy)
    grad.addColorStop(0, palette.secondary)
    grad.addColorStop(1, palette.accent)
    ctx.beginPath()
    ctx.roundRect(x, cy - barH / 2, fillW, barH, barH / 2)
    ctx.fillStyle = grad
    ctx.fill()
  }
  ctx.restore()
}

export function drawCheckCircle(ctx: Ctx, cx: number, cy: number, r: number, bg: string, fg: string) {
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.fillStyle = bg
  ctx.fill()
  ctx.strokeStyle = fg
  ctx.lineWidth = Math.max(1.5, r * 0.24)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(cx - r * 0.4, cy + r * 0.02)
  ctx.lineTo(cx - r * 0.1, cy + r * 0.32)
  ctx.lineTo(cx + r * 0.44, cy - r * 0.28)
  ctx.stroke()
  ctx.restore()
}

export function drawAlertCircle(ctx: Ctx, cx: number, cy: number, r: number, bg: string, fg: string) {
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.fillStyle = bg
  ctx.fill()
  ctx.strokeStyle = fg
  ctx.lineWidth = Math.max(1.5, r * 0.24)
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(cx, cy - r * 0.4)
  ctx.lineTo(cx, cy + r * 0.08)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(cx, cy + r * 0.36, Math.max(1, r * 0.12), 0, Math.PI * 2)
  ctx.fillStyle = fg
  ctx.fill()
  ctx.restore()
}

export function drawCheckbox(ctx: Ctx, x: number, y: number, size: number, checked: boolean, palette: Palette) {
  ctx.save()
  const radius = palette.cardStyle === 'sticker' ? size / 2 : Math.max(4, size * 0.28)
  ctx.beginPath()
  ctx.roundRect(x, y, size, size, radius)
  if (checked) {
    ctx.fillStyle = palette.accent
    ctx.fill()
    if (palette.cardStyle === 'sticker') {
      ctx.strokeStyle = palette.ink
      ctx.lineWidth = 1.5
      ctx.stroke()
    }
    ctx.strokeStyle = palette.onAccent
    ctx.lineWidth = Math.max(1.8, size * 0.13)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(x + size * 0.25, y + size * 0.52)
    ctx.lineTo(x + size * 0.43, y + size * 0.7)
    ctx.lineTo(x + size * 0.76, y + size * 0.32)
    ctx.stroke()
  } else {
    ctx.fillStyle = palette.cardBg
    ctx.fill()
    ctx.strokeStyle = palette.cardStyle === 'sticker' ? rgba(palette.ink, 0.7) : mix(palette.muted, palette.cardBg, 0.45)
    ctx.lineWidth = Math.max(1.5, size * 0.09)
    ctx.stroke()
  }
  ctx.restore()
}

export function drawDivider(ctx: Ctx, x: number, y: number, width: number, color: string, lineWidth = 1, dashed = false) {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = lineWidth
  if (dashed) ctx.setLineDash([4, 4])
  ctx.beginPath()
  ctx.moveTo(x, y + 0.5)
  ctx.lineTo(x + width, y + 0.5)
  ctx.stroke()
  ctx.restore()
}

/** Draws a ticket-style perforated divider with semicircular side cutouts for receipt cards. */
export function drawTicketPerforation(ctx: Ctx, cardX: number, y: number, cardW: number, palette: Palette, s: number) {
  const notch = Math.round(9 * s)
  ctx.save()
  ctx.strokeStyle = mix(palette.ink, palette.cardBg, 0.78)
  ctx.lineWidth = Math.max(1, 1.3 * s)
  ctx.setLineDash([5 * s, 5 * s])
  ctx.beginPath()
  ctx.moveTo(cardX + notch + 6 * s, y)
  ctx.lineTo(cardX + cardW - notch - 6 * s, y)
  ctx.stroke()
  ctx.restore()
}

/** Style-aware callout note (NO cliché left accent border bar!). */
export function drawCallout(
  ctx: Ctx,
  x: number,
  y: number,
  width: number,
  label: string | null,
  lines: readonly string[],
  lineHeight: number,
  font: string,
  badgeFont: string,
  palette: Palette,
  s: number
): number {
  const padX = Math.round(18 * s)
  const padY = Math.round(15 * s)
  const labelGap = label ? Math.round(7 * s) : 0
  const labelH = label ? Math.round(21 * s) : 0
  const textH = lines.length * lineHeight
  const totalH = padY * 2 + labelH + labelGap + textH

  if (palette.cardStyle === 'editorial') {
    // Clean editorial quote with top/bottom hairline rules and oversized quote glyph
    drawDivider(ctx, x, y, width, rgba(palette.ink, 0.25), 1.2)
    drawDivider(ctx, x, y + totalH - 1, width, rgba(palette.ink, 0.25), 1.2)
    ctx.save()
    ctx.font = `700 ${Math.round(34 * s)}px Georgia, serif`
    ctx.fillStyle = palette.secondary
    ctx.textBaseline = 'top'
    ctx.fillText('“', x + Math.round(4 * s), y + Math.round(6 * s))
    ctx.restore()

    let cy = y + padY
    const tx = x + Math.round(30 * s)
    if (label) {
      ctx.save()
      ctx.font = badgeFont
      ctx.fillStyle = palette.accentText
      ctx.textBaseline = 'middle'
      ctx.fillText(label.toUpperCase(), tx, cy + labelH / 2)
      ctx.restore()
      cy += labelH + labelGap
    }
    drawWrappedText(ctx, lines, tx, cy, lineHeight, font, palette.ink)
    return totalH
  }

  if (palette.cardStyle === 'receipt') {
    // Receipt memo section separated by dashed line
    drawDivider(ctx, x, y, width, mix(palette.ink, palette.cardBg, 0.78), 1.2, true)
    let cy = y + padY
    if (label) {
      ctx.save()
      ctx.font = badgeFont
      ctx.fillStyle = palette.accentText
      ctx.textBaseline = 'middle'
      ctx.fillText(`# ${label}`, x + Math.round(4 * s), cy + labelH / 2)
      ctx.restore()
      cy += labelH + labelGap
    }
    drawWrappedText(ctx, lines, x + Math.round(4 * s), cy, lineHeight, font, palette.ink)
    return totalH
  }

  if (palette.cardStyle === 'sticker') {
    // Cute dashed memo-note box with sparkle corner
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(x, y, width, totalH, Math.round(14 * s))
    ctx.fillStyle = palette.surface
    ctx.fill()
    ctx.setLineDash([5 * s, 4 * s])
    ctx.strokeStyle = rgba(palette.ink, 0.45)
    ctx.lineWidth = Math.max(1.3, 1.5 * s)
    ctx.stroke()
    ctx.restore()

    drawSparkle(ctx, x + width - Math.round(18 * s), y + Math.round(18 * s), Math.round(7 * s), palette.accent)
    let cy = y + padY
    const tx = x + padX
    if (label) {
      drawPill(ctx, label, tx, cy, badgeFont, palette.cardBg, palette.accentText, Math.round(9 * s), labelH, {
        border: rgba(palette.ink, 0.4),
        dot: palette.secondary
      })
      cy += labelH + labelGap
    }
    drawWrappedText(ctx, lines, tx, cy, lineHeight, font, palette.ink)
    return totalH
  }

  // Soft pastel note card
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(x, y, width, totalH, Math.round(14 * s))
  ctx.fillStyle = palette.surface
  ctx.fill()
  ctx.restore()

  let cy = y + padY
  const tx = x + padX
  if (label) {
    drawPill(ctx, label, tx, cy, badgeFont, palette.cardBg, palette.accentText, Math.round(10 * s), labelH, {
      dot: palette.accent
    })
    cy += labelH + labelGap
  }
  drawWrappedText(ctx, lines, tx, cy, lineHeight, font, palette.ink)
  return totalH
}

export function measureCalloutHeight(label: string | null, lineCount: number, lineHeight: number, s: number): number {
  const padY = Math.round(15 * s)
  const labelGap = label ? Math.round(7 * s) : 0
  const labelH = label ? Math.round(21 * s) : 0
  return padY * 2 + labelH + labelGap + lineCount * lineHeight
}

/** Decorative deterministic barcode footer for receipt style. */
export function drawReceiptBarcode(ctx: Ctx, x: number, y: number, width: number, palette: Palette, s: number) {
  const barH = Math.round(20 * s)
  const pattern = [2, 1, 3, 1, 1, 2, 1, 4, 1, 2, 1, 1, 3, 2, 1, 2, 1, 3, 1, 1, 2, 2, 1, 3, 1, 2, 1, 2, 3, 1, 1, 2]
  const unit = Math.max(1.5, 2.2 * s)
  const totalW = pattern.reduce((sum, n) => sum + n, 0) * unit
  let cx = x + (width - totalW) / 2
  ctx.save()
  ctx.fillStyle = rgba(palette.ink, 0.28)
  pattern.forEach((units, idx) => {
    const w = units * unit
    if (idx % 2 === 0) ctx.fillRect(cx, y, Math.max(1, w - 0.4), barH)
    cx += w
  })
  ctx.restore()
}

export function drawBadgeForStyle(
  ctx: Ctx,
  text: string,
  left: number,
  cy: number,
  innerW: number,
  font: string,
  badgeH: number,
  palette: Palette,
  s: number
) {
  if (palette.cardStyle === 'receipt') {
    ctx.save()
    ctx.font = font
    ctx.fillStyle = palette.accentText
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(`✦  ${text}  ✦`, left + innerW / 2, cy + badgeH / 2)
    ctx.restore()
    return
  }
  if (palette.cardStyle === 'editorial') {
    ctx.save()
    ctx.font = font
    ctx.fillStyle = palette.accentText
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, left, cy + badgeH / 2)
    const tw = ctx.measureText(text).width
    drawDivider(ctx, left + tw + Math.round(12 * s), cy + badgeH / 2, Math.max(12, innerW - tw - Math.round(12 * s)), rgba(palette.ink, 0.18), 1)
    ctx.restore()
    return
  }
  if (palette.cardStyle === 'sticker') {
    drawPill(ctx, text, left, cy, font, palette.surface, palette.ink, Math.round(11 * s), badgeH, {
      border: palette.ink,
      dot: palette.accent
    })
    return
  }
  // soft
  drawPill(ctx, text, left, cy, font, palette.cardBg, palette.accentText, Math.round(12 * s), badgeH, {
    dot: palette.secondary
  })
}
