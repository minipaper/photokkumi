import { fontFamilyList } from '../shared/fonts'
import {
  activeCardSpec,
  infoCardThemeById,
  MAX_INFO_CARD_HEIGHT,
  MAX_INFO_CARD_PIXELS,
  type ChecklistCardData,
  type CompareCardData,
  type InfoCardCardStyle,
  type InfoCardSpec,
  type InfoCardState,
  type PlaceCardData,
  type ReviewCardData
} from '../shared/info-card'
import { ensureFont } from './text'

type Ctx = CanvasRenderingContext2D

interface Palette {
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

function mix(a: string, b: string, t: number): string {
  const x = channels(a), y = channels(b)
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`
}

function rgba(hex: string, alpha: number): string {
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

function buildPalette(style: InfoCardSpec['style']): Palette {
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

function fontCss(fontId: string, weight: 400 | 700, size: number): string {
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

function drawWrappedText(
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

function drawSparkle(ctx: Ctx, cx: number, cy: number, r: number, color: string) {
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

function drawPill(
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
function drawStars(ctx: Ctx, x: number, cy: number, rating: number, starSize: number, gap: number, emptyColor: string, fillColor: string): number {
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
function drawRatingStamp(ctx: Ctx, cx: number, cy: number, radius: number, rating: number, fontId: string, palette: Palette, s: number) {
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
function drawMetricGauge(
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

function drawCheckCircle(ctx: Ctx, cx: number, cy: number, r: number, bg: string, fg: string) {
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

function drawAlertCircle(ctx: Ctx, cx: number, cy: number, r: number, bg: string, fg: string) {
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

function drawCheckbox(ctx: Ctx, x: number, y: number, size: number, checked: boolean, palette: Palette) {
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

function drawDivider(ctx: Ctx, x: number, y: number, width: number, color: string, lineWidth = 1, dashed = false) {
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
function drawTicketPerforation(ctx: Ctx, cardX: number, y: number, cardW: number, palette: Palette, s: number) {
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
function drawCallout(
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

function measureCalloutHeight(label: string | null, lineCount: number, lineHeight: number, s: number): number {
  const padY = Math.round(15 * s)
  const labelGap = label ? Math.round(7 * s) : 0
  const labelH = label ? Math.round(21 * s) : 0
  return padY * 2 + labelH + labelGap + lineCount * lineHeight
}

/** Decorative deterministic barcode footer for receipt style. */
function drawReceiptBarcode(ctx: Ctx, x: number, y: number, width: number, palette: Palette, s: number) {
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

function drawBadgeForStyle(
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

interface LayoutPlan {
  cardH: number
  headerH: number
  paint(ctx: Ctx, cardX: number, cardY: number, cardW: number): void
}

function planPlaceCard(measureCtx: Ctx, data: PlaceCardData, fontId: string, cardW: number, palette: Palette, s: number): LayoutPlan {
  const padX = Math.round(30 * s)
  const padTop = Math.round((palette.cardStyle === 'sticker' ? 32 : 28) * s)
  const padBottom = Math.round((palette.cardStyle === 'receipt' ? 24 : 28) * s)
  const innerW = cardW - padX * 2
  const receipt = palette.cardStyle === 'receipt'

  const badgeFont = fontCss(fontId, 700, Math.round(12.5 * s))
  const titleFont = fontCss(fontId, 700, Math.round(25 * s))
  const titleLH = Math.round(34 * s)
  const labelFont = fontCss(fontId, 700, Math.round(14 * s))
  const valueFont = fontCss(fontId, 400, Math.round(14.5 * s))
  const rowLH = Math.round(22 * s)
  const commentFont = fontCss(fontId, 400, Math.round(14 * s))
  const commentLH = Math.round(21.5 * s)
  const ratingFont = fontCss(fontId, 700, Math.round(15 * s))
  const ratingSubFont = fontCss(fontId, 400, Math.round(12.5 * s))

  const badge = data.badge.trim()
  const badgeH = badge ? Math.round(26 * s) : 0
  const stampReserve = receipt && data.showRating ? Math.round(92 * s) : 0
  measureCtx.font = titleFont
  const titleLines = wrapLines(measureCtx, data.title.trim() || '장소 이름을 입력하세요', innerW - stampReserve)
  const ratingH = data.showRating && !receipt ? Math.round(28 * s) : 0

  const labelColW = Math.round(innerW * 0.24)
  const colGap = Math.round(14 * s)
  const valueColW = innerW - labelColW - colGap
  const rowPadY = Math.round(11 * s)

  const activeRows = data.rows.filter(r => r.label.trim() || r.value.trim())
  const measuredRows = activeRows.map(row => {
    measureCtx.font = labelFont
    const labelLines = wrapLines(measureCtx, row.label.trim() || '항목', labelColW)
    measureCtx.font = valueFont
    const valueLines = wrapLines(measureCtx, row.value.trim() || '-', valueColW)
    const lines = Math.max(1, labelLines.length, valueLines.length)
    return { labelLines, valueLines, height: lines * rowLH + rowPadY * 2 }
  })

  const commentText = data.comment.trim()
  measureCtx.font = commentFont
  const commentInnerW = innerW - Math.round(42 * s)
  const commentLines = commentText ? wrapLines(measureCtx, commentText, commentInnerW) : []
  const commentH = commentLines.length ? measureCalloutHeight('한줄평', commentLines.length, commentLH, s) : 0
  const barcodeH = receipt ? Math.round(34 * s) : 0

  let headerEnd = padTop
  if (badge) headerEnd += badgeH + Math.round(10 * s)
  headerEnd += titleLines.length * titleLH
  if (ratingH) headerEnd += Math.round(10 * s) + ratingH
  headerEnd += Math.round(18 * s)

  let y = headerEnd
  if (measuredRows.length) {
    y += measuredRows.reduce((sum, r) => sum + r.height, 0)
  } else {
    y += Math.round(36 * s)
  }
  if (commentH) y += Math.round(16 * s) + commentH
  if (barcodeH) y += Math.round(14 * s) + barcodeH
  y += padBottom

  return {
    cardH: y,
    headerH: headerEnd,
    paint(ctx, cardX, cardY, width) {
      const left = cardX + padX
      let cy = cardY + padTop

      if (badge) {
        drawBadgeForStyle(ctx, badge, left, cy, innerW, badgeFont, badgeH, palette, s)
        cy += badgeH + Math.round(10 * s)
      }
      drawWrappedText(ctx, titleLines, receipt ? left + (innerW - stampReserve) / 2 : left, cy, titleLH, titleFont, palette.ink, receipt ? 'center' : 'left')

      if (receipt && data.showRating) {
        drawRatingStamp(ctx, left + innerW - Math.round(40 * s), cardY + padTop + Math.round(44 * s), Math.round(37 * s), data.rating, fontId, palette, s)
      }
      cy += titleLines.length * titleLH

      if (ratingH) {
        cy += Math.round(10 * s)
        const starSize = Math.round(19 * s)
        const starsW = drawStars(ctx, left, cy + ratingH / 2, data.rating, starSize, Math.round(3 * s), palette.track, palette.starFill)
        ctx.save()
        ctx.font = ratingFont
        ctx.fillStyle = palette.ink
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        const scoreStr = data.rating.toFixed(1)
        const scoreX = left + starsW + Math.round(10 * s)
        ctx.fillText(scoreStr, scoreX, cy + ratingH / 2 + 0.5)
        const sw = ctx.measureText(scoreStr).width
        ctx.font = ratingSubFont
        ctx.fillStyle = palette.muted
        ctx.fillText(' / 5.0', scoreX + sw, cy + ratingH / 2 + 0.5)
        ctx.restore()
        cy += ratingH
      }

      cy += Math.round(14 * s)
      if (receipt) drawTicketPerforation(ctx, cardX, cy, width, palette, s)
      else drawDivider(ctx, left, cy, innerW, palette.cardStyle === 'editorial' ? rgba(palette.ink, 0.78) : palette.divider, palette.cardStyle === 'editorial' ? 1.6 : 1.2)
      cy += Math.round(4 * s)

      if (measuredRows.length) {
        measuredRows.forEach((row, index) => {
          if (index > 0) drawDivider(ctx, left, cy, innerW, palette.divider, 1, receipt)
          const textTop = cy + rowPadY
          if (palette.cardStyle === 'sticker') {
            drawPill(ctx, row.labelLines[0] ?? '항목', left, textTop - Math.round(1 * s), fontCss(fontId, 700, Math.round(12.5 * s)), palette.surface, palette.accentText, Math.round(9 * s), Math.round(23 * s))
          } else {
            drawWrappedText(ctx, row.labelLines, left, textTop, rowLH, labelFont, palette.accentText)
          }
          drawWrappedText(ctx, row.valueLines, left + labelColW + colGap, textTop, rowLH, valueFont, palette.ink)
          cy += row.height
        })
      } else {
        drawWrappedText(ctx, ['정보 행을 추가해 주세요.'], left, cy + Math.round(8 * s), rowLH, valueFont, palette.muted)
        cy += Math.round(36 * s)
      }

      if (commentLines.length) {
        cy += Math.round(16 * s)
        cy += drawCallout(ctx, left, cy, innerW, '한줄평', commentLines, commentLH, commentFont, fontCss(fontId, 700, Math.round(11.5 * s)), palette, s)
      }
      if (barcodeH) {
        cy += Math.round(18 * s)
        drawReceiptBarcode(ctx, left, cy, innerW, palette, s)
      }
    }
  }
}

function planReviewCard(measureCtx: Ctx, data: ReviewCardData, fontId: string, cardW: number, palette: Palette, s: number): LayoutPlan {
  const padX = Math.round(30 * s)
  const padTop = Math.round((palette.cardStyle === 'sticker' ? 32 : 28) * s)
  const padBottom = Math.round((palette.cardStyle === 'receipt' ? 24 : 28) * s)
  const innerW = cardW - padX * 2
  const receipt = palette.cardStyle === 'receipt'
  const sticker = palette.cardStyle === 'sticker'
  const editorial = palette.cardStyle === 'editorial'

  const badgeFont = fontCss(fontId, 700, Math.round(12.5 * s))
  const titleFont = fontCss(fontId, 700, Math.round(24 * s))
  const titleLH = Math.round(33 * s)
  const metricLabelFont = fontCss(fontId, 700, Math.round(13.5 * s))
  const metricScoreFont = fontCss(fontId, 700, Math.round(13.5 * s))
  const boxHeadFont = fontCss(fontId, 700, Math.round(13.5 * s))
  const bulletFont = fontCss(fontId, 400, Math.round(13.5 * s))
  const bulletLH = Math.round(20 * s)
  const summaryFont = fontCss(fontId, 400, Math.round(14 * s))
  const summaryLH = Math.round(21.5 * s)

  const badge = data.badge.trim()
  const badgeH = badge ? Math.round(26 * s) : 0
  const stampReserve = receipt ? Math.round(92 * s) : 0
  measureCtx.font = titleFont
  const titleLines = wrapLines(measureCtx, data.title.trim() || '리뷰 제목을 입력하세요', innerW - stampReserve)

  const ratingBoxH = receipt ? 0 : Math.round(58 * s)
  const activeMetrics = data.metrics.filter(m => m.label.trim())
  const metricRowH = Math.round(31 * s)
  const metricsBlockH = activeMetrics.length ? activeMetrics.length * metricRowH + Math.round(8 * s) : 0

  const pros = data.pros.map(item => item.trim()).filter(Boolean)
  const cons = data.cons.map(item => item.trim()).filter(Boolean)
  const hasProsCons = pros.length > 0 || cons.length > 0
  const colGap = Math.round(12 * s)
  const colW = Math.floor((innerW - colGap) / 2)
  const boxPadX = Math.round(15 * s)
  const boxPadY = Math.round(14 * s)
  const bulletTextW = colW - boxPadX * 2 - Math.round(18 * s)
  const itemGap = Math.round(7 * s)

  measureCtx.font = bulletFont
  const prosWrapped = pros.map(item => wrapLines(measureCtx, item, bulletTextW))
  const consWrapped = cons.map(item => wrapLines(measureCtx, item, bulletTextW))
  const listHeight = (list: string[][]) => {
    const headH = Math.round(24 * s) + Math.round(9 * s)
    if (!list.length) return boxPadY * 2 + headH + bulletLH
    const bodyH = list.reduce((sum, lines, i) => sum + lines.length * bulletLH + (i > 0 ? itemGap : 0), 0)
    return boxPadY * 2 + headH + bodyH
  }
  const prosConsH = hasProsCons ? Math.max(listHeight(prosWrapped), listHeight(consWrapped)) : 0

  const summaryText = data.summary.trim()
  measureCtx.font = summaryFont
  const summaryLines = summaryText ? wrapLines(measureCtx, summaryText, innerW - Math.round(42 * s)) : []
  const summaryH = summaryLines.length ? measureCalloutHeight('한줄 총평', summaryLines.length, summaryLH, s) : 0
  const barcodeH = receipt ? Math.round(34 * s) : 0

  let headerEnd = padTop
  if (badge) headerEnd += badgeH + Math.round(10 * s)
  headerEnd += titleLines.length * titleLH + Math.round(14 * s)

  let y = headerEnd
  if (ratingBoxH) y += ratingBoxH
  else y += Math.round(8 * s)
  if (metricsBlockH) y += Math.round(16 * s) + metricsBlockH
  if (prosConsH) y += Math.round(16 * s) + prosConsH
  if (summaryH) y += Math.round(16 * s) + summaryH
  if (barcodeH) y += Math.round(14 * s) + barcodeH
  y += padBottom

  return {
    cardH: y,
    headerH: headerEnd + (palette.cardStyle === 'soft' ? Math.round(6 * s) : 0),
    paint(ctx, cardX, cardY, width) {
      const left = cardX + padX
      let cy = cardY + padTop

      if (badge) {
        drawBadgeForStyle(ctx, badge, left, cy, innerW, badgeFont, badgeH, palette, s)
        cy += badgeH + Math.round(10 * s)
      }
      drawWrappedText(ctx, titleLines, receipt ? left + (innerW - stampReserve) / 2 : left, cy, titleLH, titleFont, palette.ink, receipt ? 'center' : 'left')

      if (receipt) {
        drawRatingStamp(ctx, left + innerW - Math.round(40 * s), cardY + padTop + Math.round(44 * s), Math.round(37 * s), data.rating, fontId, palette, s)
      }
      cy += titleLines.length * titleLH + Math.round(14 * s)

      if (receipt) {
        drawTicketPerforation(ctx, cardX, cy + Math.round(2 * s), width, palette, s)
        cy += Math.round(8 * s)
      } else if (editorial) {
        // Editorial asymmetric rating strip: bold large number on left + stars on right
        drawDivider(ctx, left, cy, innerW, rgba(palette.ink, 0.8), 1.6)
        const midY = cy + ratingBoxH / 2
        ctx.save()
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.font = fontCss(fontId, 700, Math.round(30 * s))
        ctx.fillStyle = palette.accentText
        const scoreText = data.rating.toFixed(1)
        ctx.fillText(scoreText, left, midY + 1)
        const sw = ctx.measureText(scoreText).width
        ctx.font = fontCss(fontId, 400, Math.round(13 * s))
        ctx.fillStyle = palette.muted
        ctx.fillText(' / 5.0', left + sw + 2, midY + 5 * s)
        ctx.restore()

        const starSize = Math.round(20 * s)
        const starsW = 5 * starSize + 4 * Math.round(4 * s)
        drawStars(ctx, left + innerW - starsW, midY, data.rating, starSize, Math.round(4 * s), palette.track, palette.starFill)
        drawDivider(ctx, left, cy + ratingBoxH, innerW, palette.divider, 1)
        cy += ratingBoxH
      } else {
        // Sticker & Soft rating banner
        ctx.save()
        if (sticker) {
          ctx.fillStyle = rgba(palette.secondary, 0.55)
          ctx.beginPath()
          ctx.roundRect(left + 3 * s, cy + 3 * s, innerW, ratingBoxH, Math.round(14 * s))
          ctx.fill()
        }
        ctx.beginPath()
        ctx.roundRect(left, cy, innerW, ratingBoxH, Math.round(14 * s))
        ctx.fillStyle = sticker ? '#ffffff' : palette.surface
        ctx.fill()
        if (sticker) {
          ctx.strokeStyle = palette.ink
          ctx.lineWidth = Math.max(1.5, 1.7 * s)
          ctx.stroke()
        }
        ctx.restore()

        const midY = cy + ratingBoxH / 2
        drawPill(ctx, '종합 평점', left + Math.round(14 * s), midY - Math.round(12 * s), fontCss(fontId, 700, Math.round(12 * s)), palette.surface, palette.accentText, Math.round(10 * s), Math.round(24 * s))

        const starSize = Math.round(22 * s)
        const starsX = left + Math.round(104 * s)
        drawStars(ctx, starsX, midY, data.rating, starSize, Math.round(4 * s), palette.track, palette.starFill)

        ctx.save()
        ctx.textAlign = 'right'
        ctx.textBaseline = 'middle'
        ctx.font = fontCss(fontId, 400, Math.round(13 * s))
        ctx.fillStyle = palette.muted
        const denomText = ' / 5.0'
        const denomW = ctx.measureText(denomText).width
        ctx.fillText(denomText, left + innerW - Math.round(16 * s), midY + 1)
        ctx.font = fontCss(fontId, 700, Math.round(25 * s))
        ctx.fillStyle = palette.accentText
        ctx.fillText(data.rating.toFixed(1), left + innerW - Math.round(16 * s) - denomW, midY)
        ctx.restore()
        cy += ratingBoxH
      }

      // Metrics gauges
      if (activeMetrics.length) {
        cy += Math.round(16 * s)
        const labelW = Math.round(innerW * 0.28)
        const scoreW = Math.round(42 * s)
        const barX = left + labelW + Math.round(10 * s)
        const barW = innerW - labelW - scoreW - Math.round(20 * s)
        const barH = Math.max(8, Math.round(10 * s))

        for (const metric of activeMetrics) {
          const rowMid = cy + metricRowH / 2
          ctx.save()
          ctx.font = metricLabelFont
          ctx.fillStyle = palette.ink
          ctx.textAlign = 'left'
          ctx.textBaseline = 'middle'
          let label = metric.label.trim()
          while (label.length > 1 && ctx.measureText(label).width > labelW) label = label.slice(0, -1)
          ctx.fillText(label, left, rowMid + 0.5)
          ctx.restore()

          drawMetricGauge(ctx, barX, rowMid, barW, barH, metric.score, palette, s)

          ctx.save()
          ctx.font = metricScoreFont
          ctx.fillStyle = palette.accentText
          ctx.textAlign = 'right'
          ctx.textBaseline = 'middle'
          ctx.fillText(metric.score.toFixed(1), left + innerW, rowMid + 0.5)
          ctx.restore()
          cy += metricRowH
        }
        cy += Math.round(8 * s)
      }

      // Pros & Cons 2-column box (harmonized with Color Hunt palette!)
      if (hasProsCons) {
        cy += Math.round(16 * s)
        const drawBox = (
          bx: number,
          title: string,
          bg: string,
          border: string,
          headColor: string,
          iconBg: string,
          list: string[][],
          isPro: boolean
        ) => {
          ctx.save()
          if (sticker) {
            ctx.fillStyle = rgba(palette.ink, 0.1)
            ctx.beginPath()
            ctx.roundRect(bx + 3 * s, cy + 3 * s, colW, prosConsH, Math.round(14 * s))
            ctx.fill()
          }
          ctx.beginPath()
          ctx.roundRect(bx, cy, colW, prosConsH, Math.round(editorial ? 8 * s : 14 * s))
          ctx.fillStyle = editorial ? palette.cardBg : bg
          ctx.fill()
          ctx.strokeStyle = sticker ? palette.ink : border
          ctx.lineWidth = sticker ? Math.max(1.4, 1.5 * s) : 1.1
          if (receipt) ctx.setLineDash([4 * s, 3 * s])
          ctx.stroke()
          ctx.restore()

          const ix = bx + boxPadX
          let iy = cy + boxPadY
          const iconR = Math.round(9 * s)
          if (isPro) drawCheckCircle(ctx, ix + iconR, iy + Math.round(11 * s), iconR, iconBg, headColor)
          else drawAlertCircle(ctx, ix + iconR, iy + Math.round(11 * s), iconR, iconBg, headColor)

          ctx.save()
          ctx.font = boxHeadFont
          ctx.fillStyle = headColor
          ctx.textAlign = 'left'
          ctx.textBaseline = 'middle'
          ctx.fillText(title, ix + iconR * 2 + Math.round(7 * s), iy + Math.round(11 * s) + 0.5)
          ctx.restore()
          iy += Math.round(24 * s) + Math.round(9 * s)

          if (!list.length) {
            drawWrappedText(ctx, ['내용 없음'], ix, iy, bulletLH, bulletFont, palette.muted)
            return
          }
          list.forEach((lines, idx) => {
            if (idx > 0) iy += itemGap
            ctx.save()
            ctx.strokeStyle = headColor
            ctx.lineWidth = Math.max(1.5, 1.7 * s)
            ctx.lineCap = 'round'
            ctx.lineJoin = 'round'
            const dotY = iy + bulletLH * 0.5
            if (isPro) {
              ctx.beginPath()
              ctx.moveTo(ix + 2 * s, dotY)
              ctx.lineTo(ix + 5.5 * s, dotY + 3.5 * s)
              ctx.lineTo(ix + 11 * s, dotY - 3 * s)
              ctx.stroke()
            } else {
              ctx.beginPath()
              ctx.moveTo(ix + 3 * s, dotY)
              ctx.lineTo(ix + 10 * s, dotY)
              ctx.stroke()
            }
            ctx.restore()
            drawWrappedText(ctx, lines, ix + Math.round(16 * s), iy, bulletLH, bulletFont, palette.ink)
            iy += lines.length * bulletLH
          })
        }

        drawBox(left, '장점', palette.proBg, palette.proBorder, palette.proFg, mix(palette.proFg, palette.cardBg, 0.8), prosWrapped, true)
        drawBox(left + colW + colGap, '아쉬운 점', palette.conBg, palette.conBorder, palette.conFg, mix(palette.conFg, palette.cardBg, 0.8), consWrapped, false)
        cy += prosConsH
      }

      if (summaryLines.length) {
        cy += Math.round(16 * s)
        cy += drawCallout(ctx, left, cy, innerW, '한줄 총평', summaryLines, summaryLH, summaryFont, fontCss(fontId, 700, Math.round(11.5 * s)), palette, s)
      }
      if (barcodeH) {
        cy += Math.round(18 * s)
        drawReceiptBarcode(ctx, left, cy, innerW, palette, s)
      }
    }
  }
}

function planCompareCard(measureCtx: Ctx, data: CompareCardData, fontId: string, cardW: number, palette: Palette, s: number): LayoutPlan {
  const padX = Math.round(30 * s)
  const padTop = Math.round((palette.cardStyle === 'sticker' ? 32 : 28) * s)
  const padBottom = Math.round((palette.cardStyle === 'receipt' ? 24 : 28) * s)
  const innerW = cardW - padX * 2
  const receipt = palette.cardStyle === 'receipt'
  const sticker = palette.cardStyle === 'sticker'

  const badgeFont = fontCss(fontId, 700, Math.round(12 * s))
  const titleFont = fontCss(fontId, 700, Math.round(24 * s))
  const titleLH = Math.round(33 * s)
  const headFont = fontCss(fontId, 700, Math.round(14 * s))
  const headLH = Math.round(20 * s)
  const featureFont = fontCss(fontId, 700, Math.round(13.5 * s))
  const cellFont = fontCss(fontId, 400, Math.round(13.5 * s))
  const cellWinFont = fontCss(fontId, 700, Math.round(13.5 * s))
  const cellLH = Math.round(20 * s)
  const winBadgeFont = fontCss(fontId, 700, Math.round(10.5 * s))
  const conclFont = fontCss(fontId, 400, Math.round(14 * s))
  const conclLH = Math.round(21.5 * s)

  const badgeH = Math.round(26 * s)
  measureCtx.font = titleFont
  const titleLines = wrapLines(measureCtx, data.title.trim() || 'A vs B 비교표', innerW)

  const featW = Math.round(innerW * 0.22)
  const sideW = Math.floor((innerW - featW) / 2)
  const rightW = innerW - featW - sideW
  const cellPadX = Math.round(11 * s)
  const cellPadY = Math.round(11 * s)
  const winBadgeH = Math.round(18 * s)
  const winBadgeGap = Math.round(4 * s)

  measureCtx.font = headFont
  const leftHeadLines = wrapLines(measureCtx, data.leftName.trim() || '항목 A', sideW - cellPadX * 2)
  const rightHeadLines = wrapLines(measureCtx, data.rightName.trim() || '항목 B', rightW - cellPadX * 2)
  const headH = Math.max(1, leftHeadLines.length, rightHeadLines.length) * headLH + cellPadY * 2

  const activeRows = data.rows.filter(r => r.feature.trim() || r.left.trim() || r.right.trim())
  const measuredRows = activeRows.map(row => {
    const winner = row.winner ?? 'none'
    measureCtx.font = featureFont
    const featLines = wrapLines(measureCtx, row.feature.trim() || '-', featW - cellPadX * 2)
    measureCtx.font = winner === 'left' ? cellWinFont : cellFont
    const leftLines = wrapLines(measureCtx, row.left.trim() || '-', sideW - cellPadX * 2)
    measureCtx.font = winner === 'right' ? cellWinFont : cellFont
    const rightLines = wrapLines(measureCtx, row.right.trim() || '-', rightW - cellPadX * 2)
    const leftH = leftLines.length * cellLH + (winner === 'left' ? winBadgeH + winBadgeGap : 0)
    const rightH = rightLines.length * cellLH + (winner === 'right' ? winBadgeH + winBadgeGap : 0)
    const featH = featLines.length * cellLH
    return { winner, featLines, leftLines, rightLines, height: Math.max(featH, leftH, rightH, cellLH) + cellPadY * 2 }
  })

  const tableH = headH + (measuredRows.length ? measuredRows.reduce((sum, r) => sum + r.height, 0) : Math.round(44 * s))

  const conclText = data.conclusion.trim()
  measureCtx.font = conclFont
  const conclLines = conclText ? wrapLines(measureCtx, conclText, innerW - Math.round(42 * s)) : []
  const conclH = conclLines.length ? measureCalloutHeight('한줄 결론', conclLines.length, conclLH, s) : 0
  const barcodeH = receipt ? Math.round(34 * s) : 0

  const headerEnd = padTop + badgeH + Math.round(10 * s) + titleLines.length * titleLH + Math.round(16 * s)
  let y = headerEnd + tableH
  if (conclH) y += Math.round(16 * s) + conclH
  if (barcodeH) y += Math.round(14 * s) + barcodeH
  y += padBottom

  return {
    cardH: y,
    headerH: headerEnd,
    paint(ctx, cardX, cardY) {
      const left = cardX + padX
      let cy = cardY + padTop

      drawBadgeForStyle(ctx, 'VS 비교', left, cy, innerW, badgeFont, badgeH, palette, s)
      cy += badgeH + Math.round(10 * s)
      drawWrappedText(ctx, titleLines, receipt ? left + innerW / 2 : left, cy, titleLH, titleFont, palette.ink, receipt ? 'center' : 'left')
      cy += titleLines.length * titleLH + Math.round(16 * s)

      const tableTop = cy
      const tableRadius = Math.round(palette.cardStyle === 'editorial' ? 8 * s : 14 * s)
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(left, tableTop, innerW, tableH, tableRadius)
      ctx.clip()

      ctx.fillStyle = palette.surface
      ctx.fillRect(left, tableTop, innerW, headH)
      drawWrappedText(ctx, ['항목'], left + cellPadX, tableTop + (headH - headLH) / 2, headLH, headFont, palette.muted)
      drawWrappedText(ctx, leftHeadLines, left + featW + sideW / 2, tableTop + (headH - leftHeadLines.length * headLH) / 2, headLH, headFont, palette.accentText, 'center')
      drawWrappedText(ctx, rightHeadLines, left + featW + sideW + rightW / 2, tableTop + (headH - rightHeadLines.length * headLH) / 2, headLH, headFont, palette.accentText, 'center')

      let ry = tableTop + headH
      if (measuredRows.length) {
        measuredRows.forEach((row, index) => {
          if (index % 2 === 1) {
            ctx.fillStyle = palette.rowAlt
            ctx.fillRect(left, ry, innerW, row.height)
          }
          if (row.winner === 'left') {
            ctx.fillStyle = rgba(palette.secondary, 0.22)
            ctx.fillRect(left + featW, ry, sideW, row.height)
          } else if (row.winner === 'right') {
            ctx.fillStyle = rgba(palette.secondary, 0.22)
            ctx.fillRect(left + featW + sideW, ry, rightW, row.height)
          }
          drawDivider(ctx, left, ry, innerW, palette.divider, 1, receipt)

          drawWrappedText(ctx, row.featLines, left + cellPadX, ry + cellPadY, cellLH, featureFont, palette.muted)

          let ly = ry + cellPadY
          if (row.winner === 'left') {
            drawPill(ctx, '★ 추천', left + featW + cellPadX, ly, winBadgeFont, palette.accent, palette.onAccent, Math.round(8 * s), winBadgeH)
            ly += winBadgeH + winBadgeGap
          }
          drawWrappedText(ctx, row.leftLines, left + featW + cellPadX, ly, cellLH, row.winner === 'left' ? cellWinFont : cellFont, row.winner === 'left' ? palette.accentText : palette.ink)

          let rry = ry + cellPadY
          if (row.winner === 'right') {
            drawPill(ctx, '★ 추천', left + featW + sideW + cellPadX, rry, winBadgeFont, palette.accent, palette.onAccent, Math.round(8 * s), winBadgeH)
            rry += winBadgeH + winBadgeGap
          }
          drawWrappedText(ctx, row.rightLines, left + featW + sideW + cellPadX, rry, cellLH, row.winner === 'right' ? cellWinFont : cellFont, row.winner === 'right' ? palette.accentText : palette.ink)

          ry += row.height
        })
      } else {
        drawDivider(ctx, left, ry, innerW, palette.divider, 1)
        drawWrappedText(ctx, ['비교 행을 추가해 주세요.'], left + innerW / 2, ry + Math.round(12 * s), cellLH, cellFont, palette.muted, 'center')
      }

      ctx.strokeStyle = palette.divider
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(left + featW + 0.5, tableTop)
      ctx.lineTo(left + featW + 0.5, tableTop + tableH)
      ctx.moveTo(left + featW + sideW + 0.5, tableTop)
      ctx.lineTo(left + featW + sideW + 0.5, tableTop + tableH)
      ctx.stroke()
      ctx.restore()

      ctx.save()
      ctx.beginPath()
      ctx.roundRect(left, tableTop, innerW, tableH, tableRadius)
      ctx.strokeStyle = sticker ? palette.ink : palette.divider
      ctx.lineWidth = sticker ? 1.5 : 1.2
      ctx.stroke()
      ctx.restore()

      cy = tableTop + tableH
      if (conclLines.length) {
        cy += Math.round(16 * s)
        cy += drawCallout(ctx, left, cy, innerW, '한줄 결론', conclLines, conclLH, conclFont, fontCss(fontId, 700, Math.round(11.5 * s)), palette, s)
      }
      if (barcodeH) {
        cy += Math.round(18 * s)
        drawReceiptBarcode(ctx, left, cy, innerW, palette, s)
      }
    }
  }
}

function planChecklistCard(measureCtx: Ctx, data: ChecklistCardData, fontId: string, cardW: number, palette: Palette, s: number): LayoutPlan {
  const padX = Math.round(30 * s)
  const padTop = Math.round((palette.cardStyle === 'sticker' ? 32 : 28) * s)
  const padBottom = Math.round((palette.cardStyle === 'receipt' ? 24 : 26) * s)
  const innerW = cardW - padX * 2
  const receipt = palette.cardStyle === 'receipt'

  const badgeFont = fontCss(fontId, 700, Math.round(12.5 * s))
  const titleFont = fontCss(fontId, 700, Math.round(24 * s))
  const titleLH = Math.round(33 * s)
  const itemFont = fontCss(fontId, 700, Math.round(15 * s))
  const itemDoneFont = fontCss(fontId, 400, Math.round(15 * s))
  const itemLH = Math.round(22 * s)
  const noteFont = fontCss(fontId, 400, Math.round(12.5 * s))
  const noteLH = Math.round(18 * s)

  const subtitle = data.subtitle.trim()
  const badgeH = Math.round(26 * s)
  measureCtx.font = titleFont
  const titleLines = wrapLines(measureCtx, data.title.trim() || '체크리스트 제목을 입력하세요', innerW)

  const boxSize = Math.round(20 * s)
  const textOffsetX = boxSize + Math.round(12 * s)
  const textMaxW = innerW - textOffsetX
  const rowPadY = Math.round(11 * s)
  const noteGap = Math.round(3 * s)

  const activeItems = data.items.filter(item => item.text.trim() || item.note?.trim())
  const checkedCount = activeItems.filter(item => item.checked).length

  const measuredItems = activeItems.map(item => {
    measureCtx.font = item.checked ? itemDoneFont : itemFont
    const textLines = wrapLines(measureCtx, item.text.trim() || '항목', textMaxW)
    measureCtx.font = noteFont
    const noteText = item.note?.trim() ?? ''
    const noteLines = noteText ? wrapLines(measureCtx, noteText, textMaxW) : []
    const contentH = textLines.length * itemLH + (noteLines.length ? noteGap + noteLines.length * noteLH : 0)
    return { checked: item.checked, textLines, noteLines, height: Math.max(boxSize, contentH) + rowPadY * 2 }
  })

  const barH = Math.max(7, Math.round(8 * s))
  const barcodeH = receipt ? Math.round(34 * s) : 0
  const headerEnd = padTop + badgeH + Math.round(10 * s) + titleLines.length * titleLH + Math.round(14 * s) + barH + Math.round(12 * s)
  let y = headerEnd
  if (measuredItems.length) {
    y += measuredItems.reduce((sum, item) => sum + item.height, 0)
  } else {
    y += Math.round(44 * s)
  }
  if (barcodeH) y += Math.round(14 * s) + barcodeH
  y += padBottom

  return {
    cardH: y,
    headerH: headerEnd,
    paint(ctx, cardX, cardY) {
      const left = cardX + padX
      let cy = cardY + padTop

      if (subtitle) {
        drawPill(ctx, subtitle, left, cy, badgeFont, palette.surface, palette.accentText, Math.round(12 * s), badgeH, {
          border: palette.cardStyle === 'sticker' ? palette.ink : undefined,
          dot: palette.accent
        })
      }
      const progText = `${checkedCount} / ${activeItems.length} 완료`
      ctx.save()
      ctx.font = badgeFont
      const progW = Math.ceil(ctx.measureText(progText).width + Math.round(22 * s))
      ctx.restore()
      drawPill(ctx, progText, left + innerW - progW, cy, badgeFont, palette.surfaceStrong, palette.accentText, Math.round(11 * s), badgeH)

      cy += badgeH + Math.round(10 * s)
      drawWrappedText(ctx, titleLines, left, cy, titleLH, titleFont, palette.ink)
      cy += titleLines.length * titleLH + Math.round(14 * s)

      // Two-tone progress bar
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(left, cy, innerW, barH, barH / 2)
      ctx.fillStyle = palette.track
      ctx.fill()
      const ratio = activeItems.length ? checkedCount / activeItems.length : 0
      if (ratio > 0) {
        const grad = ctx.createLinearGradient(left, cy, left + innerW, cy)
        grad.addColorStop(0, palette.secondary)
        grad.addColorStop(1, palette.accent)
        ctx.beginPath()
        ctx.roundRect(left, cy, Math.max(barH, Math.round(innerW * ratio)), barH, barH / 2)
        ctx.fillStyle = grad
        ctx.fill()
      }
      ctx.restore()
      cy += barH + Math.round(12 * s)

      if (measuredItems.length) {
        measuredItems.forEach((item, index) => {
          if (index > 0) drawDivider(ctx, left, cy, innerW, palette.divider, 1, receipt)
          const boxY = cy + rowPadY + Math.max(0, Math.round((itemLH - boxSize) / 2))
          drawCheckbox(ctx, left, boxY, boxSize, item.checked, palette)

          const tx = left + textOffsetX
          let ty = cy + rowPadY
          drawWrappedText(ctx, item.textLines, tx, ty, itemLH, item.checked ? itemDoneFont : itemFont, item.checked ? palette.muted : palette.ink)
          ty += item.textLines.length * itemLH
          if (item.noteLines.length) {
            ty += noteGap
            drawWrappedText(ctx, item.noteLines, tx, ty, noteLH, noteFont, palette.muted)
          }
          cy += item.height
        })
      } else {
        drawWrappedText(ctx, ['체크리스트 항목을 추가해 주세요.'], left, cy + Math.round(10 * s), itemLH, itemDoneFont, palette.muted)
      }
      if (barcodeH) {
        cy += Math.round(18 * s)
        drawReceiptBarcode(ctx, left, cy, innerW, palette, s)
      }
    }
  }
}

/** Builds a zigzag-edged receipt paper path (serrated top & bottom edges). */
function receiptPath(ctx: Ctx, x: number, y: number, w: number, h: number, toothW: number, toothH: number) {
  const count = Math.max(8, Math.round(w / toothW))
  const step = w / count
  ctx.beginPath()
  ctx.moveTo(x, y + toothH)
  for (let i = 0; i < count; i++) {
    ctx.lineTo(x + step * (i + 0.5), y)
    ctx.lineTo(x + step * (i + 1), y + toothH)
  }
  ctx.lineTo(x + w, y + h - toothH)
  for (let i = count - 1; i >= 0; i--) {
    ctx.lineTo(x + step * (i + 0.5), y + h)
    ctx.lineTo(x + step * i, y + h - toothH)
  }
  ctx.closePath()
}

/** Draws a cute slightly-tilted translucent masking tape strip across the top of a sticker card. */
function drawTopMaskingTape(ctx: Ctx, cx: number, cy: number, width: number, height: number, color: string) {
  ctx.save()
  ctx.translate(cx, cy)
  ctx.rotate(-0.025)
  const hw = width / 2
  const hh = height / 2
  const teeth = 5
  const step = height / teeth
  const jag = Math.max(3, height * 0.14)
  ctx.beginPath()
  ctx.moveTo(-hw, -hh)
  ctx.lineTo(hw, -hh)
  for (let i = 0; i < teeth; i++) {
    const ty = -hh + step * i
    ctx.lineTo(hw - (i % 2 === 0 ? jag : 0), ty + step * 0.5)
    ctx.lineTo(hw, ty + step)
  }
  ctx.lineTo(-hw, hh)
  for (let i = teeth - 1; i >= 0; i--) {
    const ty = -hh + step * i
    ctx.lineTo(-hw + (i % 2 === 0 ? jag : 0), ty + step * 0.5)
    ctx.lineTo(-hw, ty)
  }
  ctx.closePath()
  ctx.fillStyle = rgba(color, 0.78)
  ctx.fill()
  ctx.strokeStyle = rgba('#ffffff', 0.45)
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.restore()
}

/**
 * Renders any of the 4 blog info cards to a crisp HTMLCanvasElement at the exact configured width.
 * Preview, clipboard copy, and PNG export all call this same function.
 */
export function renderInfoCard(input: InfoCardState | InfoCardSpec): HTMLCanvasElement {
  const spec: InfoCardSpec = 'place' in input.data ? activeCardSpec(input as InfoCardState) : (input as InfoCardSpec)
  const { style } = spec
  const width = style.width
  const s = width / 720
  const cardStyle = style.cardStyle
  const outerPadX = Math.round((cardStyle === 'soft' ? 20 : cardStyle === 'sticker' ? 16 : 14) * s)
  const outerPadTop = Math.round((cardStyle === 'sticker' ? 22 : cardStyle === 'soft' ? 20 : 14) * s)
  const outerPadBottom = Math.round((cardStyle === 'sticker' ? 20 : cardStyle === 'soft' ? 22 : 14) * s)
  const cardW = width - outerPadX * 2
  const palette = buildPalette(style)

  const measureCanvas = document.createElement('canvas')
  measureCanvas.width = 1
  measureCanvas.height = 1
  const measureCtx = measureCanvas.getContext('2d')
  if (!measureCtx) throw new Error('Canvas를 만들 수 없습니다.')

  const plan: LayoutPlan = spec.kind === 'place'
    ? planPlaceCard(measureCtx, spec.data, style.fontId, cardW, palette, s)
    : spec.kind === 'review'
      ? planReviewCard(measureCtx, spec.data, style.fontId, cardW, palette, s)
      : spec.kind === 'compare'
        ? planCompareCard(measureCtx, spec.data, style.fontId, cardW, palette, s)
        : planChecklistCard(measureCtx, spec.data, style.fontId, cardW, palette, s)

  const cardH = Math.ceil(plan.cardH)
  const height = Math.ceil(cardH + outerPadTop + outerPadBottom)
  if (height > MAX_INFO_CARD_HEIGHT || width * height > MAX_INFO_CARD_PIXELS) {
    throw new Error('카드가 너무 깁니다. 항목 수나 글자 길이를 줄여 주세요.')
  }

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas를 만들 수 없습니다.')

  const cardX = outerPadX
  const cardY = outerPadTop
  const radius = Math.round((cardStyle === 'soft' ? 24 : cardStyle === 'sticker' ? 22 : 14) * s)

  if (cardStyle === 'sticker') {
    // 1. Offset pop shadow in theme secondary color
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(cardX + Math.round(6 * s), cardY + Math.round(6 * s), cardW, cardH, radius)
    ctx.fillStyle = rgba(palette.secondary, 0.72)
    ctx.fill()
    ctx.restore()

    // 2. Warm paper body + subtle polka dot background accent
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(cardX, cardY, cardW, cardH, radius)
    ctx.fillStyle = palette.cardBg
    ctx.fill()
    ctx.clip()

    // Subtle soft dot grid in upper corner for cute diary/stationery texture
    ctx.fillStyle = rgba(palette.secondary, 0.24)
    const dotStep = Math.round(24 * s)
    for (let dx = cardX + cardW - Math.round(132 * s); dx < cardX + cardW - Math.round(12 * s); dx += dotStep) {
      for (let dy = cardY + Math.round(18 * s); dy < cardY + Math.round(108 * s); dy += dotStep) {
        ctx.beginPath()
        ctx.arc(dx, dy, Math.max(1.4, 2 * s), 0, Math.PI * 2)
        ctx.fill()
      }
    }
    plan.paint(ctx, cardX, cardY, cardW)
    ctx.restore()

    // 3. Crisp 2.2px tinted ink border
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(cardX + 1, cardY + 1, cardW - 2, cardH - 2, radius)
    ctx.strokeStyle = palette.ink
    ctx.lineWidth = Math.max(2, 2.2 * s)
    ctx.stroke()
    ctx.restore()

    // 4. Translucent masking tape sticker across the top edge
    drawTopMaskingTape(ctx, cardX + cardW / 2, cardY + Math.round(2 * s), Math.round(128 * s), Math.round(24 * s), palette.secondary)
    return canvas
  }

  if (cardStyle === 'receipt') {
    const toothW = Math.round(16 * s)
    const toothH = Math.round(7 * s)
    ctx.save()
    ctx.shadowColor = rgba(palette.ink, 0.1)
    ctx.shadowBlur = Math.round(16 * s)
    ctx.shadowOffsetX = 0
    ctx.shadowOffsetY = Math.round(5 * s)
    receiptPath(ctx, cardX, cardY, cardW, cardH, toothW, toothH)
    ctx.fillStyle = palette.cardBg
    ctx.fill()
    ctx.restore()

    ctx.save()
    receiptPath(ctx, cardX, cardY, cardW, cardH, toothW, toothH)
    ctx.clip()
    plan.paint(ctx, cardX, cardY, cardW)
    ctx.restore()

    ctx.save()
    receiptPath(ctx, cardX, cardY, cardW, cardH, toothW, toothH)
    ctx.strokeStyle = rgba(palette.ink, 0.16)
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.restore()
    return canvas
  }

  if (cardStyle === 'editorial') {
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(cardX, cardY, cardW, cardH, radius)
    ctx.fillStyle = palette.cardBg
    ctx.fill()
    ctx.clip()
    plan.paint(ctx, cardX, cardY, cardW)
    ctx.restore()

    // Crisp outer border + delicate inner inset frame
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1, radius)
    ctx.strokeStyle = rgba(palette.ink, 0.72)
    ctx.lineWidth = Math.max(1.2, 1.4 * s)
    ctx.stroke()
    ctx.beginPath()
    ctx.roundRect(cardX + Math.round(6 * s), cardY + Math.round(6 * s), cardW - Math.round(12 * s), cardH - Math.round(12 * s), Math.max(4, radius - Math.round(5 * s)))
    ctx.strokeStyle = rgba(palette.ink, 0.14)
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.restore()
    return canvas
  }

  // 'soft': multi-layered soft shadow + pastel two-tone header wash
  ctx.save()
  ctx.shadowColor = rgba(palette.ink, 0.1)
  ctx.shadowBlur = Math.round(24 * s)
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = Math.round(8 * s)
  ctx.beginPath()
  ctx.roundRect(cardX, cardY, cardW, cardH, radius)
  ctx.fillStyle = palette.cardBg
  ctx.fill()
  ctx.restore()

  ctx.save()
  ctx.beginPath()
  ctx.roundRect(cardX, cardY, cardW, cardH, radius)
  ctx.clip()
  // Soft two-tone pastel header wash (no harsh solid stripe!)
  const headerGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + plan.headerH)
  headerGrad.addColorStop(0, palette.surface)
  headerGrad.addColorStop(1, mix(palette.secondary, palette.cardBg, 0.76))
  ctx.fillStyle = headerGrad
  ctx.fillRect(cardX, cardY, cardW, plan.headerH)
  plan.paint(ctx, cardX, cardY, cardW)
  ctx.restore()

  ctx.save()
  ctx.beginPath()
  ctx.roundRect(cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1, radius)
  ctx.strokeStyle = rgba(palette.ink, 0.1)
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.restore()

  return canvas
}

export async function infoCardPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('요약 카드 PNG를 만들지 못했습니다.')
  return new Uint8Array(await blob.arrayBuffer())
}
