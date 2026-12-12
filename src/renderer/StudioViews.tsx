import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { STUDIO_MAX_ATTEMPTS } from '../shared/studio-harmony'
import type { StudioRunProgress } from '../shared/ai-studio'
import type { IllustSize } from '../shared/illust-compose'
import { moveCrop, type StudioCrop } from '../shared/studio-crop'
import type { StudioSubject } from '../shared/studio-scene'
import { drawPhoto, drawProduct, type ProductSetup } from './studio-draw'

/** Gives its child the scale that fits `size` into the free space. */
export function FitStage({ size, children }: { size: IllustSize; children(scale: number): ReactNode }) {
  const host = useRef<HTMLDivElement>(null)
  const [available, setAvailable] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => setAvailable({ width, height }))
    observer.observe(host.current!)
    return () => observer.disconnect()
  }, [])
  const scale = Math.min(available.width / size.width, available.height / size.height)
  return <div className="illust-canvas-host" ref={host}>{scale > 0 && children(scale)}</div>
}

const displaySize = (size: IllustSize, scale: number) => ({ width: Math.max(1, Math.round(size.width * scale * devicePixelRatio)), height: Math.max(1, Math.round(size.height * scale * devicePixelRatio)) })

/** The photo as it will be sent: drag (or arrow keys) to choose what stays inside the ratio. */
export function PhotoView({ photo, crop, size, scale, disabled, onCrop }: { photo: ImageBitmap; crop: StudioCrop; size: IllustSize; scale: number; disabled: boolean; onCrop(crop: StudioCrop): void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const last = useRef<{ x: number; y: number } | null>(null)
  const { width, height } = displaySize(size, scale)
  useLayoutEffect(() => { drawPhoto(canvas.current!.getContext('2d')!, photo, crop, { width, height }) }, [photo, crop, width, height])
  const move = (dx: number, dy: number) => onCrop(moveCrop(photo, size, crop, dx, dy))
  return <canvas ref={canvas} className="illust-canvas studio-photo" width={width} height={height} style={{ width: size.width * scale, height: size.height * scale }}
    role="img" aria-label="바꿀 사진 · 끌거나 방향키로 위치 조절" tabIndex={disabled ? -1 : 0}
    onPointerDown={event => { if (!disabled && event.button === 0) { event.currentTarget.setPointerCapture(event.pointerId); last.current = { x: event.clientX, y: event.clientY } } }}
    onPointerMove={event => {
      if (!last.current || disabled) return
      move((event.clientX - last.current.x) / scale, (event.clientY - last.current.y) / scale)
      last.current = { x: event.clientX, y: event.clientY }
    }}
    onPointerUp={() => { last.current = null }} onPointerCancel={() => { last.current = null }}
    onKeyDown={event => {
      const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
      if (!direction || disabled) return
      event.preventDefault()
      const step = event.shiftKey ? 60 : 12
      move(direction[0] * step, direction[1] * step)
    }} />
}

export function ProductView({ product, setup, subject, size, scale }: { product: ImageBitmap; setup: ProductSetup; subject: StudioSubject; size: IllustSize; scale: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { width, height } = displaySize(size, scale)
  useLayoutEffect(() => { drawProduct(canvas.current!.getContext('2d')!, product, setup, subject, { width, height }) }, [product, setup, subject, width, height])
  return <canvas ref={canvas} className="illust-canvas" width={width} height={height} style={{ width: size.width * scale, height: size.height * scale }} role="img" aria-label="제품 배치 밑그림" />
}

/** A bitmap drawn at a fixed pixel size (thumbnails and the before picture). */
export function BitmapCanvas({ bitmap, width, label, className }: { bitmap: ImageBitmap; width: number; label?: string; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const w = Math.max(1, Math.round(width * devicePixelRatio)), h = Math.max(1, Math.round(w * bitmap.height / bitmap.width))
  useLayoutEffect(() => {
    const context = canvas.current!.getContext('2d')!
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, w, h)
  }, [bitmap, w, h])
  return <canvas ref={canvas} className={className} width={w} height={h} style={{ width, height: width * bitmap.height / bitmap.width }} {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })} />
}

export interface StripResult { id: string; thumb: ImageBitmap; saved: boolean }
export function ResultStrip({ inputLabel, results, selected, disabled, onSelect, onRemove, onHold }: {
  inputLabel: string; results: readonly StripResult[]; selected: string | null; disabled: boolean
  onSelect(id: string | null): void; onRemove(id: string): void; onHold(held: boolean): void
}) {
  const release = () => onHold(false)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { list.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [selected, results.length])
  return <div className="studio-strip">
    <div className="studio-versions" ref={list} role="group" aria-label="결과" onWheel={event => { if (!event.deltaX) event.currentTarget.scrollLeft += event.deltaY }}>
      <button className="studio-version input" aria-pressed={selected === null} disabled={disabled} title="바꾸기 전 화면으로 돌아가 고치기" onClick={() => onSelect(null)}>{inputLabel}</button>
      {results.map(({ id, thumb, saved }, index) => <div key={id} className="studio-version-cell">
        <button className="studio-version" aria-label={`결과 ${index + 1}${saved ? ' · 저장됨' : ''}`} title={saved ? '저장됨' : '저장 전'} aria-pressed={selected === id} disabled={disabled} onClick={() => onSelect(id)}>
          <BitmapCanvas bitmap={thumb} width={52} />
          {saved && <span className="studio-saved" aria-hidden="true">✓</span>}
        </button>
        {selected === id && !disabled && <button className="studio-remove" aria-label={`결과 ${index + 1} 지우기`} title="이 결과 지우기" onClick={() => onRemove(id)}>×</button>}
      </div>)}
    </div>
    {selected && <button className="studio-hold" disabled={disabled} title="누르고 있는 동안 바꾸기 전 모습을 보여줍니다"
      onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); onHold(true) }} onPointerUp={release} onPointerCancel={release} onBlur={release}
      onKeyDown={event => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); onHold(true) } }} onKeyUp={release}>원본 보기</button>}
  </div>
}

const PHASES = { loading: 'AI를 준비하는 중', drawing: '그리는 중', finishing: '마무리하는 중' } as const
const SLOW_LOAD_SECONDS = 5
export function RunOverlay({ attempt, note, progress, onCancel }: { attempt: number; note?: string; progress: StudioRunProgress | null; onCancel(): void }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const started = Date.now(), timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 500)
    return () => clearInterval(timer)
  }, [])
  const phase = progress?.phase ?? 'loading'
  return <div className="studio-overlay"><div className="studio-progress">
    <strong role="status" aria-label="만들기 상태">{attempt > 1 ? `${note ? '요청이 덜 반영되어' : '위치가 어긋나'} 다시 만드는 중 (${attempt}/${STUDIO_MAX_ATTEMPTS})` : note ?? PHASES[phase]}</strong>
    <progress aria-label="만들기 진행률" max={progress?.steps ?? 4} {...(phase === 'loading' ? {} : { value: progress?.step ?? 0 })} />
    <div className="ai-progress-row"><span>{phase === 'loading' || !progress ? '' : `${progress.step}/${progress.steps}단계 · `}{seconds}초</span><button onClick={onCancel}>취소</button></div>
    {phase === 'loading' && seconds >= SLOW_LOAD_SECONDS && <p className="studio-note">AI 파일을 읽고 있습니다. PC를 켜고 처음 만들 때 가장 오래 걸립니다.</p>}
  </div></div>
}
