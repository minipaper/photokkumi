import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { CUTOUT_BATCH_MAX, CUTOUT_EMPTY_MESSAGE, EDGE_RANGE, RequestGate, boxFromDrag, type CutoutBox } from '../shared/cutout'
import { formatModelBytes, type AiModelInfo, type AiModelProgress } from '../shared/ai-models'
import type { PhotoInfo } from '../shared/model'
import type { Rgba } from '../shared/picture-import'
import { stopAiWorker } from './ai-engine'
import { IllustMaskEditor } from './IllustMaskEditor'
import { finishCutout, paintRgba, runCutoutMatte, type RawCutout } from './cutout'

/** A trimmed cutout with refined edges, ready to place. */
export interface CutoutItem { photoName: string; image: Rgba }
interface Props {
  photos: PhotoInfo[]
  disabled: boolean
  /** `product` takes exactly one photo (제품 스튜디오). */
  destination?: 'thumb' | 'illust' | 'product'
  initialPhoto?: string | null
  /** Decodes a photo from the photo list (EXIF applied); the dialog closes the bitmap. */
  readPhoto(id: string): Promise<ImageBitmap>
  /** Opens photos with the usual dialog; returns the ids that were chosen (already open ones included). */
  openPhotos(): Promise<string[]>
  onInsert(items: CutoutItem[], empty: number): Promise<void>
  onClose(): void
}
const PREVIEW_SIDE = 720
const ORMBG_BYTES = 88_117_930
const boxKey = (box: CutoutBox | undefined) => box ? [box.x, box.y, box.width, box.height].map(value => value.toFixed(4)).join(',') : 'all'
type Outcome = { key: string; raw: RawCutout } | { key: string; empty: true } | { key: string; error: string }

/** 사진 누끼 넣기: pick photos, optionally box the subject, run ORMBG one photo at a time, tune the edge, insert as stickers. */
export function CutoutImport({ photos, disabled, destination = 'thumb', initialPhoto = null, readPhoto, openPhotos, onInsert, onClose }: Props) {
  const [editingMask, setEditingMask] = useState(false)
  const [selected, setSelected] = useState<string[]>(initialPhoto ? [initialPhoto] : [])
  const [active, setActive] = useState<string | null>(initialPhoto)
  const [boxes, setBoxes] = useState<Record<string, CutoutBox | undefined>>({})
  const [draft, setDraft] = useState<CutoutBox | null>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const [level, setLevel] = useState<number>(EDGE_RANGE.default)
  // Raw mattes live in a ref (several MB each); `version` re-renders when one lands.
  const outcomes = useRef(new Map<string, Outcome>())
  const [version, setVersion] = useState(0)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [inserting, setInserting] = useState(false)
  const [error, setError] = useState('')
  const [model, setModel] = useState<AiModelInfo | null>(null)
  const [download, setDownload] = useState<AiModelProgress | null>(null)
  const downloading = useRef(false)
  const gate = useRef(new RequestGate())
  const stage = useRef<HTMLCanvasElement>(null)
  const result = useRef<HTMLCanvasElement>(null)
  const [stageReady, setStageReady] = useState<string | null>(null)
  const [resultState, setResultState] = useState<'none' | 'ready' | 'empty'>('none')
  const working = !!progress || inserting
  const off = disabled || working
  const illust = destination !== 'thumb', single = destination === 'product'
  const insertLabel = single ? '제품으로 쓰기' : illust ? '콜라주에 넣기' : '썸네일에 넣기'
  const title = single ? '제품 오려내기' : '사진 누끼 넣기'

  useEffect(() => {
    let alive = true
    void window.photokkumi.aiModelStatus().then(value => { if (alive && value.ok) setModel(value.value.find(item => item.id === 'ormbg') ?? null) })
    const stop = window.photokkumi.onAiModelProgress(value => { if (value.id === 'ormbg' && downloading.current) setDownload(value) })
    const pending = gate.current, cache = outcomes.current
    // Closing the dialog (or leaving the tab) discards anything still running and drops the cached mattes.
    return () => { alive = false; stop(); pending.cancel(); stopAiWorker(); cache.clear() }
  }, [])
  // Photos removed from the list leave the selection.
  useEffect(() => {
    const ids = new Set(photos.map(item => item.id))
    setSelected(current => current.some(id => !ids.has(id)) ? current.filter(id => ids.has(id)) : current)
    setActive(current => current && !ids.has(current) ? null : current)
  }, [photos])

  const outcomeOf = (id: string) => { const item = outcomes.current.get(id); return item && item.key === boxKey(boxes[id]) ? item : undefined }
  const ready = selected.filter(id => { const item = outcomeOf(id); return !!item && 'raw' in item })
  const pending = selected.filter(id => { const item = outcomeOf(id); return !item || 'error' in item })
  const activeInfo = photos.find(item => item.id === active) ?? null
  const shownBox = draft ?? (active ? boxes[active] : undefined) ?? null

  // The active photo drawn small for drawing the target box (request id so a slow decode cannot overwrite a newer one).
  useEffect(() => {
    setStageReady(null)
    if (!active || editingMask) return
    let alive = true
    void readPhoto(active).then(bitmap => {
      try {
        const canvas = stage.current
        if (!alive || !canvas) return
        const scale = Math.min(1, PREVIEW_SIDE / Math.max(bitmap.width, bitmap.height))
        canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale))
        const ctx = canvas.getContext('2d')!
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        setStageReady(active)
      } finally { bitmap.close() }
    }).catch(value => { if (alive) setError(value instanceof Error ? value.message : '사진을 읽을 수 없습니다.') })
    return () => { alive = false }
  }, [active, editingMask])
  // Result preview with the current edge level (debounced: refine runs on the full cutout).
  const activeOutcome = active ? outcomeOf(active) : undefined
  useEffect(() => {
    if (editingMask) return
    if (!activeOutcome || !('raw' in activeOutcome)) { setResultState(activeOutcome && 'empty' in activeOutcome ? 'empty' : 'none'); return }
    const timer = setTimeout(() => {
      const image = finishCutout(activeOutcome.raw, level)
      if (!image) { setResultState('empty'); return }
      if (result.current) paintRgba(result.current, image)
      setResultState('ready')
    }, 120)
    return () => clearTimeout(timer)
  }, [activeOutcome, level, version, editingMask])

  function pick(id: string) {
    setError('')
    if (single) { if (selected[0] !== id) { outcomes.current.clear(); setSelected([id]); setActive(id) } return }
    if (!selected.includes(id)) {
      if (selected.length >= CUTOUT_BATCH_MAX) { setError(`한 번에 ${CUTOUT_BATCH_MAX}장까지 고를 수 있습니다.`); return }
      setSelected([...selected, id]); setActive(id); return
    }
    if (active !== id) { setActive(id); return }
    const rest = selected.filter(item => item !== id)
    if (illust) outcomes.current.delete(id)
    setSelected(rest); setActive(rest.at(-1) ?? null)
  }
  const openMore = async () => {
    setError('')
    try {
      const ids = await openPhotos()
      if (single) { if (ids[0]) pick(ids[0]); return }
      const next = [...selected, ...ids.filter(id => !selected.includes(id))].slice(0, CUTOUT_BATCH_MAX)
      setSelected(next)
      const first = ids.find(id => next.includes(id))
      if (first) setActive(first)
      if (ids.some(id => !next.includes(id))) setError(`한 번에 ${CUTOUT_BATCH_MAX}장까지 고를 수 있습니다.`)
    } catch (value) { setError(value instanceof Error ? value.message : '사진을 열 수 없습니다.') }
  }

  // Target box drawing in fractions of the photo.
  const point = (event: ReactPointerEvent<HTMLElement>) => {
    const rect = stage.current!.getBoundingClientRect()
    return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height }
  }
  const boxDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (off || !activeInfo || stageReady !== active || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = point(event); setDraft(null)
  }
  const boxMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (!drag.current || !activeInfo) return
    const box = boxFromDrag(drag.current, point(event), activeInfo.width, activeInfo.height)
    setDraft(box)
  }
  const boxUp = (event: ReactPointerEvent<HTMLElement>) => {
    if (!drag.current || !activeInfo) return
    const box = boxFromDrag(drag.current, point(event), activeInfo.width, activeInfo.height)
    drag.current = null; setDraft(null)
    if (box) setBoxes(current => ({ ...current, [activeInfo.id]: box }))
  }
  const clearBox = () => { if (active) setBoxes(current => ({ ...current, [active]: undefined })) }

  const run = async () => {
    const todo = pending
    if (!todo.length) return
    setError('')
    const token = gate.current.start()
    setProgress({ done: 0, total: todo.length })
    try {
      for (const [index, id] of todo.entries()) {
        const box = boxes[id], key = boxKey(box)
        let bitmap: ImageBitmap | null = null
        try {
          bitmap = await readPhoto(id)
          if (!gate.current.isCurrent(token)) return
          const raw = await runCutoutMatte(bitmap, box ?? null)
          if (!gate.current.isCurrent(token)) return
          outcomes.current.set(id, illust || raw.alpha.some(value => value > 20) ? { key, raw } : { key, empty: true })
        } catch (value) {
          if (!gate.current.isCurrent(token)) return
          const message = value instanceof Error ? value.message : 'AI 배경 제거에 실패했습니다.'
          outcomes.current.set(id, { key, error: message })
          setError(message)
          // A missing model fails every photo the same way.
          if (/설치되어 있지 않습니다/.test(message)) { setModel(current => current ? { ...current, installed: false } : current); break }
        } finally { bitmap?.close() }
        setVersion(value => value + 1)
        setProgress({ done: index + 1, total: todo.length })
      }
    } finally { if (gate.current.isCurrent(token)) setProgress(null) }
  }
  const cancel = () => { gate.current.cancel(); stopAiWorker(); setProgress(null); setError('누끼 만들기를 취소했습니다. 끝난 사진은 그대로 남습니다.') }

  const insert = async () => {
    setError(''); setInserting(true)
    try {
      const items: CutoutItem[] = []
      let empty = 0
      for (const id of ready) {
        const item = outcomeOf(id), info = photos.find(photo => photo.id === id)
        if (!item || !('raw' in item) || !info) continue
        const image = finishCutout(item.raw, level)
        if (image) items.push({ photoName: info.name, image }); else empty++
      }
      if (!items.length) { setError(CUTOUT_EMPTY_MESSAGE); return }
      await onInsert(items, empty + selected.filter(id => { const item = outcomeOf(id); return !!item && 'empty' in item }).length)
    } catch (value) { setError(value instanceof Error ? value.message : '누끼를 넣지 못했습니다.') }
    finally { setInserting(false) }
  }
  const downloadModel = async () => {
    setError(''); downloading.current = true
    setDownload({ id: 'ormbg', received: 0, total: model?.bytes ?? ORMBG_BYTES, ratio: 0, phase: 'downloading' })
    try {
      const value = await window.photokkumi.downloadAiModel('ormbg')
      if (!value.ok) { setError(value.error); return }
      setModel(value.value.find(item => item.id === 'ormbg') ?? null)
    } finally { downloading.current = false; setDownload(null) }
  }

  const installed = !!model?.installed
  const percent = (value: number) => `${(value * 100).toFixed(2)}%`
  const emptyActive = resultState === 'empty'
  if (editingMask && active && activeOutcome && 'raw' in activeOutcome) {
    return <IllustMaskEditor raw={activeOutcome.raw} onCancel={() => setEditingMask(false)} onApply={alpha => {
      outcomes.current.set(active, { ...activeOutcome, raw: { ...activeOutcome.raw, alpha } })
      setVersion(value => value + 1)
      setEditingMask(false)
    }} />
  }
  return <div className="cutout-import" data-version={version}>
    <div className="cutout-head">
      <h2 id="cutout-title">{title}</h2>
      <button disabled={inserting} onClick={() => { if (progress) cancel(); onClose() }}>닫기</button>
    </div>
    <div className="cutout-photos" role="group" aria-label="누끼 만들 사진">
      <button className="add-photo" disabled={off} onClick={() => void openMore()} title="사진 파일을 골라 목록에 더합니다">＋ 사진 열기</button>
      {photos.map(item => {
        const index = selected.indexOf(item.id), outcome = outcomeOf(item.id)
        const badge = !outcome ? '' : 'raw' in outcome ? '완료' : 'empty' in outcome ? '없음' : '실패'
        return <button key={item.id} className="cutout-cell" disabled={off} aria-pressed={index >= 0} aria-current={active === item.id ? 'true' : undefined}
          aria-label={`누끼 사진: ${item.name}`} title={index < 0 ? `${item.name} · 눌러서 고르기` : active === item.id ? `${item.name} · 한 번 더 누르면 빼기` : `${item.name} · 눌러서 영역 보기`}
          onClick={() => pick(item.id)}>
          <img src={item.thumbnail} alt="" />
          {index >= 0 && !single && <span className="order">{index + 1}</span>}
          {badge && <span className={`state ${badge === '완료' ? 'ok' : 'bad'}`}>{badge}</span>}
        </button>
      })}
    </div>
    <div className="cutout-panes">
      <figure>
        <div className="cutout-frame">
          <div className="cutout-sheet" hidden={!active || stageReady !== active} onPointerDown={boxDown} onPointerMove={boxMove} onPointerUp={boxUp}
            onPointerCancel={() => { drag.current = null; setDraft(null) }} aria-label="대상 영역 지정: 사진 위를 끌어 상자를 그립니다" data-testid="cutout-stage">
            <canvas ref={stage} />
            {shownBox && <span className="cutout-box" data-testid="cutout-box" style={{ left: percent(shownBox.x), top: percent(shownBox.y), width: percent(shownBox.width), height: percent(shownBox.height) }} />}
          </div>
          {(!active || stageReady !== active) && <span className="cutout-placeholder">{active ? '사진을 불러오는 중…' : single ? '위 목록에서 제품 사진을 고르세요.' : '위 목록에서 사진을 고르세요. 여러 장을 한 번에 고를 수 있습니다.'}</span>}
        </div>
        <figcaption>{active ? (boxes[active] ? '대상 영역 안만 AI에 보냅니다' : single ? <strong>제품만 네모로 감싸 주세요. 받침대나 배경이 딸려 오지 않습니다.</strong> : '사진 전체 · 끌어서 대상 영역 지정') : '원본'}</figcaption>
      </figure>
      <figure>
        <div className="cutout-frame checker">
          <canvas ref={result} hidden={resultState !== 'ready'} aria-label="누끼 미리보기" />
          {resultState !== 'ready' && <span className="cutout-placeholder">{emptyActive ? CUTOUT_EMPTY_MESSAGE : '누끼 만들기를 누르면 여기에 결과가 보입니다.'}</span>}
        </div>
        <figcaption>결과 미리보기</figcaption>
      </figure>
    </div>
    <div className="cutout-controls">
      <button disabled={off || !active || !boxes[active]} onClick={clearBox} title="대상 영역을 지우고 사진 전체를 씁니다">영역 지우기</button>
      {illust && <button disabled={off || !activeOutcome || !('raw' in activeOutcome)}
        onClick={() => setEditingMask(true)}>마스크 보정</button>}
      <label className="cutout-edge" title="가장자리를 안쪽으로 조금 깎고 부드럽게 해 배경색 테두리를 없앱니다">가장자리 다듬기
        <input type="range" aria-label="가장자리 다듬기" min={EDGE_RANGE.min} max={EDGE_RANGE.max} step={1} value={level} disabled={inserting} onChange={event => setLevel(event.target.valueAsNumber)} />
        <span className="slider-value">{level}</span>
      </label>
    </div>
    {!installed ? <div className="cutout-model">
      {download ? <div className="ai-progress-box">
        <progress value={Math.round(download.ratio * 100)} max={100} aria-label="AI 배경 제거 모델 다운로드 진행률" />
        <div className="ai-progress-row"><span>{download.phase === 'verifying' ? '무결성 확인 중…' : `다운로드 중… ${Math.round(download.ratio * 100)}%`}</span>
          <button onClick={() => void window.photokkumi.cancelAiModelDownload('ormbg')}>취소</button></div>
      </div> : <>
        <small>누끼는 내 PC의 AI 배경 제거 모델로 만듭니다. 사진은 밖으로 보내지 않습니다. (최초 1회 {formatModelBytes(model?.bytes ?? ORMBG_BYTES)} 다운로드)</small>
        <button className="primary" disabled={off || !model} onClick={() => void downloadModel()}>AI 모델 다운로드 ({formatModelBytes(model?.bytes ?? ORMBG_BYTES)})</button>
      </>}
    </div> : progress ? <div className="ai-progress-box" aria-live="polite">
      <progress value={progress.done} max={progress.total} aria-label="누끼 만들기 진행률" />
      <div className="ai-progress-row"><span>누끼 만드는 중… {progress.done}/{progress.total}</span><button onClick={cancel}>취소</button></div>
    </div> : <div className="cutout-actions">
      <button disabled={off || !pending.length} onClick={() => void run()}>{pending.length && !single ? `누끼 만들기 (${pending.length}장)` : '누끼 만들기'}</button>
      <button className="primary" disabled={off || !ready.length} onClick={() => void insert()}>{ready.length && !single ? `${insertLabel} (${ready.length}개)` : insertLabel}</button>
    </div>}
    {error && <p className="cutout-error" role="alert">{error}</p>}
  </div>
}
