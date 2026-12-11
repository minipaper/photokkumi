import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { ILLUST_ADDITIONAL_LIMIT, ILLUST_STYLES, type IllustStyleId } from '../shared/illust-prompts'

export interface IllustSnapshot {
  bitmap: ImageBitmap
  name: string
  origin: 'export' | 'import'
}

export interface IllustVersion {
  id: string
  name: string
  before: IllustSnapshot
  after: ImageBitmap
  saved: boolean
}

export const ILLUST_VERSION_LIMIT = 4

function IllustComparison({ version }: { version: IllustVersion }) {
  const { before, after } = version
  const [position, setPosition] = useState(50)
  const host = useRef<HTMLDivElement>(null)
  const beforeCanvas = useRef<HTMLCanvasElement>(null)
  const afterCanvas = useRef<HTMLCanvasElement>(null)
  const dividerInput = useRef<HTMLInputElement>(null)
  const [available, setAvailable] = useState({ width: 0, height: 0 })
  const { width, height } = after
  const scale = Math.min(available.width / width, available.height / height)

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) => setAvailable({ width: contentRect.width, height: contentRect.height }))
    observer.observe(host.current!)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    beforeCanvas.current?.getContext('2d')?.drawImage(before.bitmap, 0, 0)
    afterCanvas.current?.getContext('2d')?.drawImage(after, 0, 0)
  }, [before, after])

  function placeDivider(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    setPosition(Math.round(Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) * 100))
  }

  return <div className="illust-compare-host" ref={host}>
    <div className="illust-comparison" role="group" aria-label="변환 전후 비교" style={{ width: width * scale, height: height * scale }}
      onPointerDown={event => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        dividerInput.current?.focus()
        placeDivider(event)
      }}
      onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) placeDivider(event) }}>
      <canvas ref={afterCanvas} width={width} height={height} role="img" aria-label="변환 후 이미지" />
      <canvas ref={beforeCanvas} width={width} height={height} role="img" aria-label="비교 기준 합성본"
        style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }} />
      <div className="illust-compare-divider" style={{ left: `${position}%` }} aria-hidden="true" />
      <div className="illust-compare-labels" aria-hidden="true"><span>변환 전</span><span>변환 후</span></div>
      <input ref={dividerInput} type="range" min={0} max={100} value={position} aria-label="변환 전후 비교 위치" aria-valuetext={`경계 ${position}%`}
        onChange={event => setPosition(event.target.valueAsNumber)} />
    </div>
  </div>
}

interface Props {
  busy: boolean
  canImport: boolean
  versions: readonly IllustVersion[]
  selected: IllustVersion | undefined
  onSelect(id: string): void
  onCopyPrompt(styleId: IllustStyleId, additional: string): void
  onOpen(): void
  onPaste(): void
  onSave(version: IllustVersion): void
  onRemove(id: string): void
}

export function IllustBridge({ busy, canImport, versions, selected, onSelect, onCopyPrompt, onOpen, onPaste, onSave, onRemove }: Props) {
  const [styleId, setStyleId] = useState<IllustStyleId>(ILLUST_STYLES[0].id)
  const [additional, setAdditional] = useState('')
  return <div className="illust-layout illust-bridge">
    {selected ? <IllustComparison key={selected.id} version={selected} /> : <div className="illust-compare-empty">
      <p>합성 이미지와 프롬프트를 각각 복사해 원하는 도구에서 변환하세요.<br />결과 이미지를 가져오면 합성본과 비교할 수 있어요.</p>
    </div>}
    <fieldset className="illust-tools" disabled={busy}>
      <label>일러스트 스타일 <select value={styleId} onChange={event => setStyleId(event.target.value as IllustStyleId)}>
        {ILLUST_STYLES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label>추가 요청 <textarea rows={2} maxLength={ILLUST_ADDITIONAL_LIMIT} value={additional}
        onChange={event => setAdditional(event.target.value)} /></label>
      <button onClick={() => onCopyPrompt(styleId, additional)}>프롬프트 복사</button>
      <div className="illust-result-tools">
        <button disabled={!canImport} onClick={onOpen}>결과 파일 열기</button>
        <button disabled={!canImport} onClick={onPaste} title="Ctrl+V로도 변환 결과를 가져올 수 있습니다">이미지 붙여넣기</button>
      </div>
      {versions.length >= ILLUST_VERSION_LIMIT && <small>최대 {ILLUST_VERSION_LIMIT}개입니다. 기존 결과를 삭제한 뒤 추가하세요.</small>}
      {selected && <>
        <label>변환 버전 <select value={selected.id} onChange={event => onSelect(event.target.value)}>
          {versions.map(({ id, name }, index) => <option key={id} value={id}>{index + 1}. {name}</option>)}
        </select></label>
        <small>{selected.before.origin === 'export' ? '비교 기준 · 마지막으로 내보낸 합성본' : '비교 기준 · 가져올 때의 합성본'}</small>
        <div className="illust-result-tools">
          <button onClick={() => onSave(selected)}>변환 PNG 저장</button>
          <button onClick={() => onRemove(selected.id)}>버전 삭제</button>
        </div>
      </>}
    </fieldset>
  </div>
}
