import { useEffect, useLayoutEffect, useState } from 'react'
import { Group, Image, Layer, Stage } from 'react-konva'
import {
  BADGE_COLORS, BADGE_TEMPLATES, MAX_SCALE, MIN_SCALE, SUBTITLE_MAX, TITLE_MAX,
  badgeBox, badgeText, clampBadge, hasBadgeText, moveBadge, type BadgeConfig
} from '../shared/illust-badge'
import { BUNDLED_FONTS, CATEGORY_LABELS, type FontCategory, type FontRef } from '../shared/fonts'
import type { IllustSize } from '../shared/illust-compose'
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

interface CanvasProps {
  source: ImageBitmap
  badge: BadgeConfig
  scale: number
  disabled: boolean
  onChange(badge: BadgeConfig): void
  onError(message: string): void
}

/** The finished picture with its title; the title moves by dragging or with the arrow keys. */
export function IllustTitleCanvas({ source, badge, scale, disabled, onChange, onError }: CanvasProps) {
  const [artwork, setArtwork] = useState<BadgeArtwork | null>(null)
  const [readyFont, setReadyFont] = useState<FontRef | null>(null)
  const font = badge.font, titled = hasBadgeText(badge)

  useEffect(() => {
    if (!titled) return
    let live = true
    void ensureFont(font, true).then(() => { if (live) setReadyFont(font) })
      .catch(() => { if (live) onError('타이틀 글꼴을 불러오지 못했습니다.') })
    return () => { live = false }
  }, [font, titled, onError])
  useLayoutEffect(() => { setArtwork(readyFont === badge.font ? renderBadgeArtwork(badge, source) : null) }, [badge, readyFont, source])

  return <div className="illust-canvas" role="group" aria-label={artwork ? '결과 이미지 · 방향키로 타이틀 이동' : '결과 이미지'} data-testid="studio-result"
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
            }} onDragEnd={event => onChange(clampBadge({ ...badge, x: event.target.x() / source.width, y: event.target.y() / source.height }, source))} />}
        </Group>
      </Layer>
    </Stage>
  </div>
}

interface FormProps { size: IllustSize; badge: BadgeConfig; onChange(badge: BadgeConfig): void }

export function IllustTitleForm({ size, badge, onChange }: FormProps) {
  const change = (patch: Partial<BadgeConfig>) => onChange(clampBadge({ ...badge, ...patch }, size))
  return <>
    <label className="field-row"><span>제목</span><input aria-label="제목" maxLength={TITLE_MAX} value={badge.title} onChange={event => change({ title: event.target.value })} /></label>
    <label className="field-row"><span>부제</span><input aria-label="부제" maxLength={SUBTITLE_MAX} value={badge.subtitle} onChange={event => change({ subtitle: event.target.value })} /></label>
    <label className="field-row"><span>날짜</span><input aria-label="날짜" type="date" min="0001-01-01" max="9999-12-31" value={badge.date}
      onChange={event => change({ date: event.target.value })} /></label>
    <label className="field-row"><span>모양</span><select aria-label="타이틀 템플릿" value={badge.template} onChange={event => change({ template: event.target.value as BadgeConfig['template'] })}>
      {BADGE_TEMPLATES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    <label className="field-row"><span>색</span><select aria-label="타이틀 팔레트" value={badge.color} onChange={event => change({ color: event.target.value })}>
      {BADGE_COLORS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <label className="field-row"><span>글꼴</span><select aria-label="타이틀 글꼴" value={badge.font} onChange={event => change({ font: event.target.value })}>
      {FONT_CATEGORIES.map(category => <optgroup key={category} label={CATEGORY_LABELS[category]}>
        {BUNDLED_FONTS.filter(item => item.category === category).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </optgroup>)}
    </select></label>
    <label className="field-row"><span>크기</span><input aria-label="타이틀 크기" type="range" min={MIN_SCALE} max={MAX_SCALE} step={0.05} value={badge.scale}
      onChange={event => change({ scale: event.target.valueAsNumber })} /></label>
    <p className="hint">그림 위의 타이틀은 끌거나 방향키로 옮깁니다.</p>
  </>
}
