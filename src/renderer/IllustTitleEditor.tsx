import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Group, Image, Layer, Stage } from 'react-konva'
import {
  BADGE_COLORS, BADGE_TEMPLATES, MAX_SCALE, MIN_SCALE, SUBTITLE_MAX, TITLE_MAX,
  badgeBox, badgeText, clampBadge, hasBadgeText, moveBadge, type BadgeConfig
} from '../shared/illust-badge'
import { BUNDLED_FONTS, CATEGORY_LABELS, type FontCategory, type FontRef } from '../shared/fonts'
import type { IllustSize } from '../shared/illust-compose'
import { composeIllustBitmap, type IllustCutout } from './IllustCanvas'
import type { IllustVersion } from './IllustBridge'
import { ensureFont, fontCss } from './text'

const FONT_CATEGORIES = Object.keys(CATEGORY_LABELS) as FontCategory[]
const PAPER = '#fffbf2'

interface BadgeArtwork {
  image: HTMLCanvasElement
  cx: number
  cy: number
  width: number
  height: number
}

function shieldPath(context: CanvasRenderingContext2D, width: number, height: number, inset: number) {
  const left = inset, right = width - inset, top = inset, bottom = height - inset
  const upper = top + height * 0.55
  const corner = width * 0.08
  context.beginPath()
  context.moveTo(left + corner, top)
  context.lineTo(right - corner, top)
  context.quadraticCurveTo(right, top, right, top + corner)
  context.lineTo(right, upper)
  context.quadraticCurveTo(right, height * 0.85, width / 2, bottom)
  context.quadraticCurveTo(left, height * 0.85, left, upper)
  context.lineTo(left, top + corner)
  context.quadraticCurveTo(left, top, left + corner, top)
  context.closePath()
}

function drawBadgeShape(context: CanvasRenderingContext2D, badge: BadgeConfig, width: number, height: number) {
  const stroke = Math.min(width, height) * 0.045
  context.fillStyle = PAPER
  context.strokeStyle = badge.color
  context.lineWidth = stroke
  if (badge.template === 'stamp') {
    const radius = Math.min(width, height) / 2
    context.beginPath()
    context.arc(width / 2, height / 2, radius - stroke / 2, 0, Math.PI * 2)
    context.fill()
    context.stroke()
    context.beginPath()
    context.arc(width / 2, height / 2, radius * 0.84, 0, Math.PI * 2)
    context.lineWidth = stroke * 0.28
    context.stroke()
  } else if (badge.template === 'shield') {
    shieldPath(context, width, height, stroke / 2)
    context.fill()
    context.stroke()
    shieldPath(context, width, height, stroke * 1.8)
    context.lineWidth = stroke * 0.28
    context.stroke()
  } else if (badge.template === 'ribbon') {
    const notch = height * 0.29
    context.beginPath()
    context.moveTo(0, 0)
    context.lineTo(width, 0)
    context.lineTo(width - notch, height / 2)
    context.lineTo(width, height)
    context.lineTo(0, height)
    context.lineTo(notch, height / 2)
    context.closePath()
    context.fillStyle = badge.color
    context.fill()
    context.strokeStyle = PAPER
    context.lineWidth = Math.max(1, stroke * 0.25)
    context.setLineDash([stroke, stroke * 0.75])
    context.beginPath()
    context.moveTo(width * 0.13, height * 0.09)
    context.lineTo(width * 0.87, height * 0.09)
    context.moveTo(width * 0.13, height * 0.91)
    context.lineTo(width * 0.87, height * 0.91)
    context.stroke()
    context.setLineDash([])
  } else {
    context.beginPath()
    context.roundRect(0, 0, width, height, height * 0.22)
    context.globalAlpha = 0.88
    context.fill()
    context.globalAlpha = 1
  }
}

function renderBadgeArtwork(input: BadgeConfig, size: IllustSize): BadgeArtwork | null {
  if (!hasBadgeText(input)) return null
  const badge = clampBadge(input, size)
  const box = badgeBox(badge, size)
  const image = document.createElement('canvas')
  image.width = Math.max(1, Math.floor(box.width))
  image.height = Math.max(1, Math.floor(box.height))
  const { width, height } = image
  const context = image.getContext('2d')!
  drawBadgeShape(context, badge, width, height)

  const cx = width / 2
  const lines = badgeText(badge, { cx, cy: height / 2, width, height }, (text, size) => {
    context.font = fontCss(badge.font, true, size)
    return context.measureText(text).width
  })
  context.fillStyle = badge.template === 'ribbon' ? PAPER : badge.color
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  for (const line of lines) {
    context.font = fontCss(badge.font, true, line.size)
    context.fillText(line.text, cx, line.y)
    if (badge.template === 'minimal' && line.role === 'title') {
      const underline = context.measureText(line.text).width
      context.fillRect(cx - underline / 2, line.y + line.size * 0.62, underline, Math.max(1, line.size * 0.045))
    }
  }
  return { image, cx: box.cx, cy: box.cy, width, height }
}

export async function composeIllustTitle(source: ImageBitmap, badge: BadgeConfig): Promise<ImageBitmap> {
  if (!hasBadgeText(badge)) return createImageBitmap(source)
  await ensureFont(badge.font, true)
  const artwork = renderBadgeArtwork(badge, source)!
  const canvas = new OffscreenCanvas(source.width, source.height)
  const context = canvas.getContext('2d')!
  context.drawImage(source, 0, 0)
  context.drawImage(artwork.image, artwork.cx - artwork.width / 2, artwork.cy - artwork.height / 2)
  return canvas.transferToImageBitmap()
}

interface Props {
  layers: readonly IllustCutout[]
  size: IllustSize
  versions: readonly IllustVersion[]
  selected: IllustVersion | undefined
  badge: BadgeConfig
  format: 'jpg' | 'png'
  disabled: boolean
  onSourceChange(id: string): void
  onChange(badge: BadgeConfig): void
  onFormatChange(format: 'jpg' | 'png'): void
  onError(message: string): void
}

export function IllustTitleEditor({ layers, size, versions, selected, badge, format, disabled, onSourceChange, onChange, onFormatChange, onError }: Props) {
  const [composition, setComposition] = useState<HTMLCanvasElement | null>(null)
  const source = selected?.after ?? composition
  const [artwork, setArtwork] = useState<BadgeArtwork | null>(null)
  const [readyFont, setReadyFont] = useState<FontRef | null>(null)
  const font = badge.font
  const host = useRef<HTMLDivElement>(null)
  const [available, setAvailable] = useState({ width: 0, height: 0 })
  const scale = source ? Math.min(available.width / source.width, available.height / source.height) : 0

  useLayoutEffect(() => {
    if (selected || !layers.length) { setComposition(null); return }
    const bitmap = composeIllustBitmap(layers, size)
    try {
      // A queued Konva draw can still reference the previous source after a source change.
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
      setComposition(canvas)
    } finally {
      bitmap.close()
    }
  }, [layers, selected, size])

  useEffect(() => {
    let live = true
    void ensureFont(font, true).then(() => { if (live) setReadyFont(font) })
      .catch(() => { if (live) onError('타이틀 글꼴을 불러오지 못했습니다.') })
    return () => { live = false }
  }, [font, onError])

  useLayoutEffect(() => {
    setArtwork(source && readyFont === badge.font ? renderBadgeArtwork(badge, source) : null)
  }, [badge, readyFont, source])

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) => setAvailable({ width: contentRect.width, height: contentRect.height }))
    observer.observe(host.current!)
    return () => observer.disconnect()
  }, [])

  const change = (patch: Partial<BadgeConfig>) => {
    if (source) onChange(clampBadge({ ...badge, ...patch }, source))
  }

  return <div className="illust-layout illust-title">
    <div className="illust-canvas-host" ref={host}>
      {source && scale > 0 && <div className="illust-canvas" role="group" aria-label="타이틀 미리보기"
        tabIndex={artwork && !disabled ? 0 : -1} onKeyDown={event => {
          const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
          if (!artwork || disabled || !direction) return
          event.preventDefault()
          const step = event.shiftKey ? 10 : 1
          onChange(moveBadge(badge, source, direction[0] * step, direction[1] * step))
        }}>
        <Stage width={source.width * scale} height={source.height * scale}>
          <Layer>
            <Group scaleX={scale} scaleY={scale}>
              <Image image={source} listening={false} />
              {artwork && <Image image={artwork.image} x={artwork.cx} y={artwork.cy}
                offsetX={artwork.width / 2} offsetY={artwork.height / 2}
                draggable={!disabled} dragBoundFunc={position => {
                  const bounded = clampBadge({ ...badge, x: position.x / scale / source.width, y: position.y / scale / source.height }, source)
                  return { x: bounded.x * source.width * scale, y: bounded.y * source.height * scale }
                }} onDragEnd={event => change({ x: event.target.x() / source.width, y: event.target.y() / source.height })} />}
            </Group>
          </Layer>
        </Stage>
      </div>}
    </div>
    <fieldset className="illust-tools" disabled={disabled || !source}>
      <label>타이틀 대상 <select value={selected?.id ?? 'composition'} onChange={event => onSourceChange(event.target.value)}>
        {layers.length > 0 && <option value="composition">현재 합성본</option>}
        {versions.map(({ id, name }) => <option key={id} value={id}>변환 · {name}</option>)}
      </select></label>
      <label>제목 <input maxLength={TITLE_MAX} value={badge.title} onChange={event => change({ title: event.target.value })} /></label>
      <label>부제 <input maxLength={SUBTITLE_MAX} value={badge.subtitle} onChange={event => change({ subtitle: event.target.value })} /></label>
      <label>날짜 <input type="date" min="0001-01-01" max="9999-12-31" value={badge.date}
        onChange={event => change({ date: event.target.value })} /></label>
      <label>글꼴 <select aria-label="타이틀 글꼴" value={font} onChange={event => change({ font: event.target.value })}>
        {FONT_CATEGORIES.map(category => <optgroup key={category} label={CATEGORY_LABELS[category]}>
          {BUNDLED_FONTS.filter(item => item.category === category).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </optgroup>)}
      </select></label>
      <div className="illust-title-options">
        <label>템플릿 <select aria-label="타이틀 템플릿" value={badge.template} onChange={event => change({ template: event.target.value as BadgeConfig['template'] })}>
          {BADGE_TEMPLATES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        <label>팔레트 <select aria-label="타이틀 팔레트" value={badge.color} onChange={event => change({ color: event.target.value })}>
          {BADGE_COLORS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select></label>
      </div>
      <label>타이틀 크기 <input type="range" min={MIN_SCALE} max={MAX_SCALE} step={0.05} value={badge.scale}
        onChange={event => change({ scale: event.target.valueAsNumber })} /></label>
      <label>최종 형식 <select aria-label="최종 형식" value={format} onChange={event => onFormatChange(event.target.value as 'png' | 'jpg')}>
        <option value="png">PNG</option><option value="jpg">JPG</option>
      </select></label>
    </fieldset>
  </div>
}
