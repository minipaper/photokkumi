import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { applyMaskStroke, type MaskPoint, type MaskStroke } from '../shared/illust-mask'
import { paintRgba, type RawCutout } from './cutout'

const OVERLAYS = [
  { name: '파랑', rgb: [32, 113, 237] },
  { name: '빨강', rgb: [225, 46, 64] },
  { name: '초록', rgb: [22, 164, 89] },
  { name: '자홍', rgb: [216, 47, 178] },
  { name: '주황', rgb: [239, 131, 17] }
] as const

const HISTORY_LIMIT = 7

interface Props {
  raw: RawCutout
  onApply(alpha: Uint8ClampedArray): void
  onCancel(): void
}

export function IllustMaskEditor({ raw, onApply, onCancel }: Props) {
  const [history, setHistory] = useState({ masks: [raw.alpha], index: 0 })
  const [mode, setMode] = useState<MaskStroke['mode']>('add')
  const [radius, setRadius] = useState(12)
  const [fill, setFill] = useState(true)
  const [colorIndex, setColorIndex] = useState(0)
  const photo = useRef<HTMLCanvasElement>(null)
  const overlay = useRef<HTMLCanvasElement>(null)
  const gesture = useRef<{ id: number; points: MaskPoint[]; settings: Omit<MaskStroke, 'points'> } | null>(null)
  const { width, height } = raw.source
  const current = history.masks[history.index]
  const [r, g, b] = OVERLAYS[colorIndex].rgb

  useLayoutEffect(() => { paintRgba(photo.current!, raw.source) }, [raw.source])

  function refreshOverlay() {
    const context = overlay.current!.getContext('2d')!
    const frame = context.createImageData(width, height)
    for (let i = 0; i < current.length; i++) {
      const offset = i * 4
      frame.data[offset] = r
      frame.data[offset + 1] = g
      frame.data[offset + 2] = b
      frame.data[offset + 3] = Math.round(current[i] * 0.58)
    }
    context.putImageData(frame, 0, 0)
  }
  useLayoutEffect(refreshOverlay, [current, r, g, b])

  const point = (event: PointerEvent<HTMLCanvasElement>): MaskPoint => {
    const area = event.currentTarget.getBoundingClientRect()
    return {
      x: Math.max(0, Math.min(width - 1, (event.clientX - area.left) * width / area.width)),
      y: Math.max(0, Math.min(height - 1, (event.clientY - area.top) * height / area.height))
    }
  }
  const preview = (from: MaskPoint, to: MaskPoint, settings: Omit<MaskStroke, 'points'>) => {
    const context = overlay.current!.getContext('2d')!
    context.save()
    context.globalCompositeOperation = settings.mode === 'erase' ? 'destination-out' : 'source-over'
    context.strokeStyle = settings.mode === 'erase' ? '#000' : `rgba(${r}, ${g}, ${b}, 0.58)`
    context.lineCap = 'round'
    context.lineWidth = settings.radius * 2
    context.beginPath()
    context.moveTo(from.x, from.y)
    context.lineTo(to.x === from.x && to.y === from.y ? to.x + 0.01 : to.x, to.y)
    context.stroke()
    context.restore()
  }
  const begin = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0 || gesture.current) return
    const start = point(event)
    const settings = { mode, radius, fill }
    gesture.current = { id: event.pointerId, points: [start], settings }
    event.currentTarget.setPointerCapture(event.pointerId)
    preview(start, start, settings)
  }
  const move = (event: PointerEvent<HTMLCanvasElement>) => {
    const stroke = gesture.current
    if (!stroke || stroke.id !== event.pointerId) return
    const next = point(event), last = stroke.points.at(-1)!
    if (Math.hypot(next.x - last.x, next.y - last.y) < 1) return
    stroke.points.push(next)
    preview(last, next, stroke.settings)
  }
  const finish = (event: PointerEvent<HTMLCanvasElement>) => {
    const stroke = gesture.current
    if (!stroke || stroke.id !== event.pointerId) return
    move(event)
    gesture.current = null
    const alpha = applyMaskStroke(current, width, height, { ...stroke.settings, points: stroke.points })
    const masks = [...history.masks.slice(0, history.index + 1), alpha].slice(-HISTORY_LIMIT)
    setHistory({ masks, index: masks.length - 1 })
  }
  const cancelStroke = (event: PointerEvent<HTMLCanvasElement>) => {
    if (gesture.current?.id !== event.pointerId) return
    gesture.current = null
    refreshOverlay()
  }
  const step = (direction: -1 | 1) => {
    if (gesture.current) return
    setHistory(value => ({ ...value, index: Math.max(0, Math.min(value.masks.length - 1, value.index + direction)) }))
  }

  return <div className="cutout-import illust-mask" onKeyDown={event => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return
    event.preventDefault()
    event.stopPropagation()
    step(event.shiftKey ? 1 : -1)
  }}>
    <h2 id="cutout-title">누끼 마스크 보정</h2>
    <div className="illust-mask-image">
      <div>
        <canvas ref={photo} aria-hidden="true" />
        <canvas ref={overlay} width={width} height={height} role="img" aria-label="마스크 보정 캔버스" tabIndex={0}
          onPointerDown={begin} onPointerMove={move} onPointerUp={finish}
          onPointerCancel={cancelStroke} onLostPointerCapture={cancelStroke} />
      </div>
    </div>
    <div className="illust-mask-controls">
      <button aria-pressed={mode === 'add'} onClick={() => setMode('add')}>추가 브러시</button>
      <button aria-pressed={mode === 'erase'} onClick={() => setMode('erase')}>지우기 브러시</button>
      <label>브러시 크기 <input aria-label="브러시 크기" type="range" min={1} max={96} value={radius} onChange={event => setRadius(event.target.valueAsNumber)} /></label>
      <label><input type="checkbox" checked={fill} disabled={mode === 'erase'} onChange={event => setFill(event.target.checked)} /> 닫힌 영역 채우기</label>
      <label>마스크 색 <select value={colorIndex} onChange={event => setColorIndex(Number(event.target.value))}>
        {OVERLAYS.map(({ name }, index) => <option key={name} value={index}>{name}</option>)}
      </select></label>
    </div>
    <div className="illust-mask-controls illust-mask-actions">
      <button disabled={history.index === 0} onClick={() => step(-1)}>실행 취소</button>
      <button disabled={history.index === history.masks.length - 1} onClick={() => step(1)}>다시 실행</button>
      <button onClick={onCancel}>취소</button>
      <button className="primary" onClick={() => onApply(current)}>마스크 적용</button>
    </div>
  </div>
}
