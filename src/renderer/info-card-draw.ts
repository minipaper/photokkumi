import { fontFamilyList } from '../shared/fonts'
import {
  activeCardSpec,
  MAX_INFO_CARD_HEIGHT,
  MAX_INFO_CARD_PIXELS,
  type ChecklistCardData,
  type CompareCardData,
  type InfoCardSpec,
  type InfoCardState,
  type PlaceCardData,
  type ReviewCardData
} from '../shared/info-card'
import { ensureFont } from './text'

type Ctx = CanvasRenderingContext2D

interface Palette {
  accent: string
  accentText: string
  accentSoft: string
  accentSoftStrong: string
  accentBorder: string
  onAccent: string
  cardBg: string
  cardBorder: string
  ink: string
  muted: string
  divider: string
  rowAlt: string
  track: string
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

function buildPalette(accent: string, cardStyle: InfoCardSpec['style']['cardStyle']): Palette {
  const light = luminance(accent) > 0.42
  const note = cardStyle === 'note'
  const baseBg = note ? '#fdfaf2' : '#ffffff'
  return {
    accent,
    accentText: light ? mix(accent, '#000000', 0.34) : accent,
    accentSoft: mix(accent, baseBg, note ? 0.87 : 0.90),
    accentSoftStrong: mix(accent, baseBg, note ? 0.78 : 0.82),
    accentBorder: mix(accent, baseBg, 0.65),
    onAccent: light ? '#1f242c' : '#ffffff',
    cardBg: baseBg,
    cardBorder: note ? '#e5dcc5' : '#dfe4ec',
    ink: note ? '#26231d' : '#1e242c',
    muted: note ? '#6d6556' : '#5f6876',
    divider: note ? '#ece3ce' : '#eaedf3',
    rowAlt: note ? '#f7f1e3' : '#f8f9fc',
    track: note ? '#ebe3d0' : '#e8ecf2'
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

function drawPill(
  ctx: Ctx,
  text: string,
  x: number,
  y: number,
  font: string,
  bg: string,
  fg: string,
  padX: number,
  height: number
): number {
  ctx.save()
  ctx.font = font
  const tw = ctx.measureText(text).width
  const w = Math.ceil(tw + padX * 2)
  ctx.fillStyle = bg
  ctx.beginPath()
  ctx.roundRect(x, y, w, height, height / 2)
  ctx.fill()
  ctx.fillStyle = fg
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, x + w / 2, y + height / 2 + 0.5)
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
function drawStars(ctx: Ctx, x: number, cy: number, rating: number, starSize: number, gap: number, emptyColor: string): number {
  const outerR = starSize / 2
  const innerR = outerR * 0.44
  const fillColor = '#f59e0b'
  const clamped = Math.max(0, Math.min(5, Math.round(rating * 2) / 2))
  for (let i = 0; i < 5; i++) {
    const cx = x + i * (starSize + gap) + outerR
    // Base empty star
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
  ctx.moveTo(cx - r * 0.42, cy + r * 0.02)
  ctx.lineTo(cx - r * 0.1, cy + r * 0.34)
  ctx.lineTo(cx + r * 0.46, cy - r * 0.3)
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
  ctx.moveTo(cx, cy - r * 0.42)
  ctx.lineTo(cx, cy + r * 0.08)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(cx, cy + r * 0.38, Math.max(1, r * 0.12), 0, Math.PI * 2)
  ctx.fillStyle = fg
  ctx.fill()
  ctx.restore()
}

function drawCheckbox(ctx: Ctx, x: number, y: number, size: number, checked: boolean, palette: Palette) {
  ctx.save()
  const radius = Math.max(4, size * 0.28)
  ctx.beginPath()
  ctx.roundRect(x, y, size, size, radius)
  if (checked) {
    ctx.fillStyle = palette.accent
    ctx.fill()
    ctx.strokeStyle = palette.onAccent
    ctx.lineWidth = Math.max(1.8, size * 0.13)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(x + size * 0.25, y + size * 0.52)
    ctx.lineTo(x + size * 0.43, y + size * 0.70)
    ctx.lineTo(x + size * 0.76, y + size * 0.32)
    ctx.stroke()
  } else {
    ctx.fillStyle = palette.cardBg
    ctx.fill()
    ctx.strokeStyle = mix(palette.muted, palette.cardBg, 0.45)
    ctx.lineWidth = Math.max(1.5, size * 0.09)
    ctx.stroke()
  }
  ctx.restore()
}

function drawDivider(ctx: Ctx, x: number, y: number, width: number, color: string, lineWidth = 1) {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = lineWidth
  ctx.beginPath()
  ctx.moveTo(x, y + 0.5)
  ctx.lineTo(x + width, y + 0.5)
  ctx.stroke()
  ctx.restore()
}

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
  const padX = Math.round(16 * s)
  const padY = Math.round(13 * s)
  const barW = Math.max(3, Math.round(4 * s))
  const labelGap = label ? Math.round(6 * s) : 0
  const labelH = label ? Math.round(20 * s) : 0
  const textH = lines.length * lineHeight
  const totalH = padY * 2 + labelH + labelGap + textH

  if (ctx) {
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(x, y, width, totalH, Math.round(10 * s))
    ctx.fillStyle = palette.accentSoft
    ctx.fill()
    ctx.clip()
    ctx.fillStyle = palette.accent
    ctx.fillRect(x, y, barW, totalH)
    ctx.restore()

    let cy = y + padY
    const tx = x + barW + padX
    if (label) {
      drawPill(ctx, label, tx, cy, badgeFont, palette.accentSoftStrong, palette.accentText, Math.round(8 * s), labelH)
      cy += labelH + labelGap
    }
    drawWrappedText(ctx, lines, tx, cy, lineHeight, font, palette.ink)
  }
  return totalH
}

function measureCalloutHeight(label: string | null, lineCount: number, lineHeight: number, s: number): number {
  const padY = Math.round(13 * s)
  const labelGap = label ? Math.round(6 * s) : 0
  const labelH = label ? Math.round(20 * s) : 0
  return padY * 2 + labelH + labelGap + lineCount * lineHeight
}

interface LayoutPlan {
  cardH: number
  paint(ctx: Ctx, cardX: number, cardY: number, cardW: number): void
}

function planPlaceCard(measureCtx: Ctx, data: PlaceCardData, fontId: string, cardW: number, palette: Palette, s: number): LayoutPlan {
  const padX = Math.round(28 * s)
  const padTop = Math.round(26 * s)
  const padBottom = Math.round(26 * s)
  const innerW = cardW - padX * 2

  const badgeFont = fontCss(fontId, 700, Math.round(12.5 * s))
  const titleFont = fontCss(fontId, 700, Math.round(25 * s))
  const titleLH = Math.round(34 * s)
  const labelFont = fontCss(fontId, 700, Math.round(14.5 * s))
  const valueFont = fontCss(fontId, 400, Math.round(14.5 * s))
  const rowLH = Math.round(22 * s)
  const commentFont = fontCss(fontId, 400, Math.round(14 * s))
  const commentLH = Math.round(21.5 * s)
  const ratingFont = fontCss(fontId, 700, Math.round(15 * s))
  const ratingSubFont = fontCss(fontId, 400, Math.round(13 * s))

  const badge = data.badge.trim()
  const badgeH = badge ? Math.round(26 * s) : 0
  measureCtx.font = titleFont
  const titleLines = wrapLines(measureCtx, data.title.trim() || '장소 이름을 입력하세요', innerW)
  const ratingH = data.showRating ? Math.round(26 * s) : 0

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
  const commentInnerW = innerW - Math.round(36 * s)
  const commentLines = commentText ? wrapLines(measureCtx, commentText, commentInnerW) : []
  const commentH = commentLines.length ? measureCalloutHeight('한줄평', commentLines.length, commentLH, s) : 0

  let y = padTop
  if (badge) y += badgeH + Math.round(10 * s)
  y += titleLines.length * titleLH
  if (data.showRating) y += Math.round(10 * s) + ratingH
  y += Math.round(18 * s) // divider gap
  if (measuredRows.length) {
    y += measuredRows.reduce((sum, r) => sum + r.height, 0)
  } else {
    y += Math.round(36 * s)
  }
  if (commentH) y += Math.round(16 * s) + commentH
  y += padBottom

  return {
    cardH: y,
    paint(ctx, cardX, cardY, width) {
      const left = cardX + padX
      let cy = cardY + padTop

      if (badge) {
        drawPill(ctx, badge, left, cy, badgeFont, palette.accentSoft, palette.accentText, Math.round(12 * s), badgeH)
        cy += badgeH + Math.round(10 * s)
      }
      drawWrappedText(ctx, titleLines, left, cy, titleLH, titleFont, palette.ink)
      cy += titleLines.length * titleLH

      if (data.showRating) {
        cy += Math.round(10 * s)
        const starSize = Math.round(19 * s)
        const starsW = drawStars(ctx, left, cy + ratingH / 2, data.rating, starSize, Math.round(3 * s), palette.track)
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
      drawDivider(ctx, left, cy, width - padX * 2, palette.divider, Math.max(1, Math.round(1.5 * s)))
      cy += Math.round(4 * s)

      if (measuredRows.length) {
        measuredRows.forEach((row, index) => {
          if (index > 0) drawDivider(ctx, left, cy, innerW, palette.divider, 1)
          const textTop = cy + rowPadY
          drawWrappedText(ctx, row.labelLines, left, textTop, rowLH, labelFont, palette.accentText)
          drawWrappedText(ctx, row.valueLines, left + labelColW + colGap, textTop, rowLH, valueFont, palette.ink)
          cy += row.height
        })
      } else {
        drawWrappedText(ctx, ['정보 행을 추가해 주세요.'], left, cy + Math.round(8 * s), rowLH, valueFont, palette.muted)
        cy += Math.round(36 * s)
      }

      if (commentLines.length) {
        cy += Math.round(16 * s)
        drawCallout(ctx, left, cy, innerW, '한줄평', commentLines, commentLH, commentFont, fontCss(fontId, 700, Math.round(11.5 * s)), palette, s)
      }
    }
  }
}

function planReviewCard(measureCtx: Ctx, data: ReviewCardData, fontId: string, cardW: number, palette: Palette, s: number): LayoutPlan {
  const padX = Math.round(28 * s)
  const padTop = Math.round(26 * s)
  const padBottom = Math.round(26 * s)
  const innerW = cardW - padX * 2

  const badgeFont = fontCss(fontId, 700, Math.round(12.5 * s))
  const titleFont = fontCss(fontId, 700, Math.round(24 * s))
  const titleLH = Math.round(33 * s)
  const metricLabelFont = fontCss(fontId, 700, Math.round(13.5 * s))
  const metricScoreFont = fontCss(fontId, 700, Math.round(13.5 * s))
  const boxHeadFont = fontCss(fontId, 700, Math.round(14 * s))
  const bulletFont = fontCss(fontId, 400, Math.round(13.5 * s))
  const bulletLH = Math.round(20 * s)
  const summaryFont = fontCss(fontId, 400, Math.round(14 * s))
  const summaryLH = Math.round(21.5 * s)

  const badge = data.badge.trim()
  const badgeH = badge ? Math.round(26 * s) : 0
  measureCtx.font = titleFont
  const titleLines = wrapLines(measureCtx, data.title.trim() || '리뷰 제목을 입력하세요', innerW)

  const ratingBoxH = Math.round(54 * s)
  const activeMetrics = data.metrics.filter(m => m.label.trim())
  const metricRowH = Math.round(30 * s)
  const metricsBlockH = activeMetrics.length ? activeMetrics.length * metricRowH + Math.round(6 * s) : 0

  const pros = data.pros.map(item => item.trim()).filter(Boolean)
  const cons = data.cons.map(item => item.trim()).filter(Boolean)
  const hasProsCons = pros.length > 0 || cons.length > 0
  const colGap = Math.round(12 * s)
  const colW = Math.floor((innerW - colGap) / 2)
  const boxPadX = Math.round(14 * s)
  const boxPadY = Math.round(14 * s)
  const bulletTextW = colW - boxPadX * 2 - Math.round(18 * s)
  const itemGap = Math.round(7 * s)

  measureCtx.font = bulletFont
  const prosWrapped = pros.map(item => wrapLines(measureCtx, item, bulletTextW))
  const consWrapped = cons.map(item => wrapLines(measureCtx, item, bulletTextW))
  const listHeight = (list: string[][]) => {
    const headH = Math.round(24 * s) + Math.round(8 * s)
    if (!list.length) return boxPadY * 2 + headH + bulletLH
    const bodyH = list.reduce((sum, lines, i) => sum + lines.length * bulletLH + (i > 0 ? itemGap : 0), 0)
    return boxPadY * 2 + headH + bodyH
  }
  const prosConsH = hasProsCons ? Math.max(listHeight(prosWrapped), listHeight(consWrapped)) : 0

  const summaryText = data.summary.trim()
  measureCtx.font = summaryFont
  const summaryLines = summaryText ? wrapLines(measureCtx, summaryText, innerW - Math.round(36 * s)) : []
  const summaryH = summaryLines.length ? measureCalloutHeight('한줄 총평', summaryLines.length, summaryLH, s) : 0

  let y = padTop
  if (badge) y += badgeH + Math.round(10 * s)
  y += titleLines.length * titleLH
  y += Math.round(14 * s) + ratingBoxH
  if (metricsBlockH) y += Math.round(16 * s) + metricsBlockH
  if (prosConsH) y += Math.round(16 * s) + prosConsH
  if (summaryH) y += Math.round(16 * s) + summaryH
  y += padBottom

  return {
    cardH: y,
    paint(ctx, cardX, cardY) {
      const left = cardX + padX
      let cy = cardY + padTop

      if (badge) {
        drawPill(ctx, badge, left, cy, badgeFont, palette.accentSoft, palette.accentText, Math.round(12 * s), badgeH)
        cy += badgeH + Math.round(10 * s)
      }
      drawWrappedText(ctx, titleLines, left, cy, titleLH, titleFont, palette.ink)
      cy += titleLines.length * titleLH + Math.round(14 * s)

      // Overall rating banner
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(left, cy, innerW, ratingBoxH, Math.round(12 * s))
      ctx.fillStyle = palette.accentSoft
      ctx.fill()
      ctx.restore()

      const midY = cy + ratingBoxH / 2
      ctx.save()
      ctx.font = fontCss(fontId, 700, Math.round(13.5 * s))
      ctx.fillStyle = palette.accentText
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.fillText('종합 평점', left + Math.round(18 * s), midY + 0.5)
      ctx.restore()

      const starSize = Math.round(22 * s)
      const starsX = left + Math.round(92 * s)
      drawStars(ctx, starsX, midY, data.rating, starSize, Math.round(4 * s), mix(palette.accent, '#ffffff', 0.72))

      ctx.save()
      ctx.textAlign = 'right'
      ctx.textBaseline = 'middle'
      ctx.font = fontCss(fontId, 400, Math.round(13 * s))
      ctx.fillStyle = palette.muted
      const denomText = ' / 5.0'
      const denomW = ctx.measureText(denomText).width
      ctx.fillText(denomText, left + innerW - Math.round(18 * s), midY + 1)
      ctx.font = fontCss(fontId, 700, Math.round(24 * s))
      ctx.fillStyle = palette.accentText
      ctx.fillText(data.rating.toFixed(1), left + innerW - Math.round(18 * s) - denomW, midY)
      ctx.restore()
      cy += ratingBoxH

      // Metrics bars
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
          // Truncate single-line metric label safely if overly long
          let label = metric.label.trim()
          while (label.length > 1 && ctx.measureText(label).width > labelW) label = label.slice(0, -1)
          ctx.fillText(label, left, rowMid + 0.5)

          // Track
          ctx.beginPath()
          ctx.roundRect(barX, rowMid - barH / 2, barW, barH, barH / 2)
          ctx.fillStyle = palette.track
          ctx.fill()

          // Filled bar
          const ratio = Math.max(0, Math.min(1, metric.score / 5))
          if (ratio > 0) {
            const fillW = Math.max(barH, Math.round(barW * ratio))
            ctx.beginPath()
            ctx.roundRect(barX, rowMid - barH / 2, fillW, barH, barH / 2)
            ctx.fillStyle = palette.accent
            ctx.fill()
          }

          ctx.font = metricScoreFont
          ctx.fillStyle = palette.accentText
          ctx.textAlign = 'right'
          ctx.fillText(metric.score.toFixed(1), left + innerW, rowMid + 0.5)
          ctx.restore()
          cy += metricRowH
        }
        cy += Math.round(6 * s)
      }

      // Pros & Cons 2-column box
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
          ctx.beginPath()
          ctx.roundRect(bx, cy, colW, prosConsH, Math.round(12 * s))
          ctx.fillStyle = bg
          ctx.fill()
          ctx.strokeStyle = border
          ctx.lineWidth = 1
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
          iy += Math.round(24 * s) + Math.round(8 * s)

          if (!list.length) {
            drawWrappedText(ctx, ['내용 없음'], ix, iy, bulletLH, bulletFont, palette.muted)
            return
          }
          list.forEach((lines, idx) => {
            if (idx > 0) iy += itemGap
            // Bullet icon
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

        drawBox(left, '장점', '#effaf3', '#c8ebd5', '#157f3b', '#d4f3e0', prosWrapped, true)
        drawBox(left + colW + colGap, '아쉬운 점', '#fef3f2', '#f7d1ce', '#be2535', '#fce0de', consWrapped, false)
        cy += prosConsH
      }

      if (summaryLines.length) {
        cy += Math.round(16 * s)
        drawCallout(ctx, left, cy, innerW, '한줄 총평', summaryLines, summaryLH, summaryFont, fontCss(fontId, 700, Math.round(11.5 * s)), palette, s)
      }
    }
  }
}

function planCompareCard(measureCtx: Ctx, data: CompareCardData, fontId: string, cardW: number, palette: Palette, s: number): LayoutPlan {
  const padX = Math.round(28 * s)
  const padTop = Math.round(26 * s)
  const padBottom = Math.round(26 * s)
  const innerW = cardW - padX * 2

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

  const badgeH = Math.round(25 * s)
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
  const conclLines = conclText ? wrapLines(measureCtx, conclText, innerW - Math.round(36 * s)) : []
  const conclH = conclLines.length ? measureCalloutHeight('한줄 결론', conclLines.length, conclLH, s) : 0

  let y = padTop + badgeH + Math.round(10 * s) + titleLines.length * titleLH + Math.round(16 * s) + tableH
  if (conclH) y += Math.round(16 * s) + conclH
  y += padBottom

  return {
    cardH: y,
    paint(ctx, cardX, cardY) {
      const left = cardX + padX
      let cy = cardY + padTop

      drawPill(ctx, 'VS 비교', left, cy, badgeFont, palette.accent, palette.onAccent, Math.round(12 * s), badgeH)
      cy += badgeH + Math.round(10 * s)
      drawWrappedText(ctx, titleLines, left, cy, titleLH, titleFont, palette.ink)
      cy += titleLines.length * titleLH + Math.round(16 * s)

      const tableTop = cy
      const tableRadius = Math.round(12 * s)
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(left, tableTop, innerW, tableH, tableRadius)
      ctx.clip()

      // Table header background
      ctx.fillStyle = palette.accentSoft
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
          // Winner cell highlight
          if (row.winner === 'left') {
            ctx.fillStyle = rgba(palette.accent, 0.1)
            ctx.fillRect(left + featW, ry, sideW, row.height)
          } else if (row.winner === 'right') {
            ctx.fillStyle = rgba(palette.accent, 0.1)
            ctx.fillRect(left + featW + sideW, ry, rightW, row.height)
          }
          drawDivider(ctx, left, ry, innerW, palette.divider, 1)

          drawWrappedText(ctx, row.featLines, left + cellPadX, ry + cellPadY, cellLH, featureFont, palette.muted)

          // Left cell
          let ly = ry + cellPadY
          if (row.winner === 'left') {
            drawPill(ctx, '★ 추천', left + featW + cellPadX, ly, winBadgeFont, palette.accent, palette.onAccent, Math.round(7 * s), winBadgeH)
            ly += winBadgeH + winBadgeGap
          }
          drawWrappedText(ctx, row.leftLines, left + featW + cellPadX, ly, cellLH, row.winner === 'left' ? cellWinFont : cellFont, row.winner === 'left' ? palette.accentText : palette.ink)

          // Right cell
          let rry = ry + cellPadY
          if (row.winner === 'right') {
            drawPill(ctx, '★ 추천', left + featW + sideW + cellPadX, rry, winBadgeFont, palette.accent, palette.onAccent, Math.round(7 * s), winBadgeH)
            rry += winBadgeH + winBadgeGap
          }
          drawWrappedText(ctx, row.rightLines, left + featW + sideW + cellPadX, rry, cellLH, row.winner === 'right' ? cellWinFont : cellFont, row.winner === 'right' ? palette.accentText : palette.ink)

          ry += row.height
        })
      } else {
        drawDivider(ctx, left, ry, innerW, palette.divider, 1)
        drawWrappedText(ctx, ['비교 행을 추가해 주세요.'], left + innerW / 2, ry + Math.round(12 * s), cellLH, cellFont, palette.muted, 'center')
      }

      // Vertical column dividers
      ctx.strokeStyle = palette.divider
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(left + featW + 0.5, tableTop)
      ctx.lineTo(left + featW + 0.5, tableTop + tableH)
      ctx.moveTo(left + featW + sideW + 0.5, tableTop)
      ctx.lineTo(left + featW + sideW + 0.5, tableTop + tableH)
      ctx.stroke()
      ctx.restore()

      // Table outer border
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(left, tableTop, innerW, tableH, tableRadius)
      ctx.strokeStyle = palette.divider
      ctx.lineWidth = 1.2
      ctx.stroke()
      ctx.restore()

      cy = tableTop + tableH
      if (conclLines.length) {
        cy += Math.round(16 * s)
        drawCallout(ctx, left, cy, innerW, '한줄 결론', conclLines, conclLH, conclFont, fontCss(fontId, 700, Math.round(11.5 * s)), palette, s)
      }
    }
  }
}

function planChecklistCard(measureCtx: Ctx, data: ChecklistCardData, fontId: string, cardW: number, palette: Palette, s: number): LayoutPlan {
  const padX = Math.round(28 * s)
  const padTop = Math.round(26 * s)
  const padBottom = Math.round(24 * s)
  const innerW = cardW - padX * 2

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

  const barH = Math.max(6, Math.round(7 * s))
  let y = padTop + badgeH + Math.round(10 * s) + titleLines.length * titleLH + Math.round(14 * s) + barH + Math.round(10 * s)
  if (measuredItems.length) {
    y += measuredItems.reduce((sum, item) => sum + item.height, 0)
  } else {
    y += Math.round(44 * s)
  }
  y += padBottom

  return {
    cardH: y,
    paint(ctx, cardX, cardY) {
      const left = cardX + padX
      let cy = cardY + padTop

      if (subtitle) {
        drawPill(ctx, subtitle, left, cy, badgeFont, palette.accentSoft, palette.accentText, Math.round(12 * s), badgeH)
      }
      // Progress pill on top-right
      const progText = `${checkedCount} / ${activeItems.length} 완료`
      ctx.save()
      ctx.font = badgeFont
      const progW = Math.ceil(ctx.measureText(progText).width + Math.round(22 * s))
      ctx.restore()
      drawPill(ctx, progText, left + innerW - progW, cy, badgeFont, palette.accentSoftStrong, palette.accentText, Math.round(11 * s), badgeH)

      cy += badgeH + Math.round(10 * s)
      drawWrappedText(ctx, titleLines, left, cy, titleLH, titleFont, palette.ink)
      cy += titleLines.length * titleLH + Math.round(14 * s)

      // Progress bar
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(left, cy, innerW, barH, barH / 2)
      ctx.fillStyle = palette.track
      ctx.fill()
      const ratio = activeItems.length ? checkedCount / activeItems.length : 0
      if (ratio > 0) {
        ctx.beginPath()
        ctx.roundRect(left, cy, Math.max(barH, Math.round(innerW * ratio)), barH, barH / 2)
        ctx.fillStyle = palette.accent
        ctx.fill()
      }
      ctx.restore()
      cy += barH + Math.round(10 * s)

      if (measuredItems.length) {
        measuredItems.forEach((item, index) => {
          if (index > 0) drawDivider(ctx, left, cy, innerW, palette.divider, 1)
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
    }
  }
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
  const outerPad = Math.round((style.cardStyle === 'shadow' ? 20 : 10) * s)
  const cardW = width - outerPad * 2
  const palette = buildPalette(style.accent, style.cardStyle)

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
  const height = Math.ceil(cardH + outerPad * 2)
  if (height > MAX_INFO_CARD_HEIGHT || width * height > MAX_INFO_CARD_PIXELS) {
    throw new Error('카드가 너무 깁니다. 항목 수나 글자 길이를 줄여 주세요.')
  }

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas를 만들 수 없습니다.')

  const radius = Math.round((style.cardStyle === 'shadow' ? 20 : 18) * s)
  const cardX = outerPad
  const cardY = outerPad

  // Card outer container + shadow
  ctx.save()
  if (style.cardStyle === 'shadow') {
    ctx.shadowColor = 'rgba(15, 23, 42, 0.11)'
    ctx.shadowBlur = Math.round(22 * s)
    ctx.shadowOffsetX = 0
    ctx.shadowOffsetY = Math.round(6 * s)
  }
  ctx.beginPath()
  ctx.roundRect(cardX, cardY, cardW, cardH, radius)
  ctx.fillStyle = palette.cardBg
  ctx.fill()
  ctx.restore()

  // Clipped top accent stripe (+ subtle notebook margin rule for 'note')
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(cardX, cardY, cardW, cardH, radius)
  ctx.clip()

  const stripeH = Math.max(5, Math.round(6 * s))
  ctx.fillStyle = palette.accent
  ctx.fillRect(cardX, cardY, cardW, stripeH)

  if (style.cardStyle === 'note') {
    // Subtle cream notebook paper lines in background
    ctx.strokeStyle = 'rgba(180, 160, 120, 0.14)'
    ctx.lineWidth = 1
    const step = Math.round(32 * s)
    for (let ly = cardY + stripeH + step; ly < cardY + cardH; ly += step) {
      ctx.beginPath()
      ctx.moveTo(cardX, ly + 0.5)
      ctx.lineTo(cardX + cardW, ly + 0.5)
      ctx.stroke()
    }
  }

  plan.paint(ctx, cardX, cardY + Math.round(4 * s), cardW)
  ctx.restore()

  // Crisp outer border
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1, radius)
  ctx.strokeStyle = style.cardStyle === 'shadow' ? rgba(palette.cardBorder, 0.85) : palette.cardBorder
  ctx.lineWidth = style.cardStyle === 'clean' ? Math.max(1.5, 1.5 * s) : 1
  ctx.stroke()
  ctx.restore()

  return canvas
}

export async function infoCardPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('요약 카드 PNG를 만들지 못했습니다.')
  return new Uint8Array(await blob.arrayBuffer())
}
