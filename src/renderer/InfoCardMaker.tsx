import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { BUNDLED_FONTS, CATEGORY_LABELS, type FontCategory } from '../shared/fonts'
import {
  activeCardSpec,
  cloneDefaultData,
  DEFAULT_INFO_CARD_STATE,
  INFO_CARD_KIND_LABELS,
  INFO_CARD_KINDS,
  INFO_CARD_STYLE_LABELS,
  INFO_CARD_STYLES,
  INFO_CARD_THEMES,
  INFO_CARD_WIDTHS,
  infoCardFileName,
  MAX_BADGE_LEN,
  MAX_BULLET_LEN,
  MAX_CHECKLIST_ITEMS,
  MAX_COMPARE_ROWS,
  MAX_LABEL_LEN,
  MAX_MY_INFO_CARDS,
  MAX_PLACE_ROWS,
  MAX_REVIEW_CONS,
  MAX_REVIEW_METRICS,
  MAX_REVIEW_PROS,
  MAX_SUMMARY_LEN,
  MAX_TITLE_LEN,
  MAX_VALUE_LEN,
  parseInfoCardState,
  parseMyInfoCards,
  validHalfScore,
  type ChecklistCardData,
  type ChecklistItem,
  type CompareCardData,
  type CompareRow,
  type CompareWinner,
  type InfoCardKind,
  type InfoCardSpec,
  type InfoCardState,
  type InfoCardStyle,
  type InfoCardWidth,
  type MyInfoCard,
  type PlaceCardData,
  type PlaceRow,
  type ReviewCardData,
  type ReviewMetric
} from '../shared/info-card'
import { ensureInfoCardFonts, infoCardPng, renderInfoCard } from './info-card-draw'
import { loadPref, savePref } from './remember'
import { previewFamily } from './text'
import { ColorField } from './TextPanel'

export interface InfoCardOutputState {
  canSave: boolean
  canCopy: boolean
  saving: boolean
  copying: boolean
  width: InfoCardWidth
}

export interface InfoCardActions {
  save(): void
  copy(): void
  setWidth(width: InfoCardWidth): void
}

interface Props {
  active: boolean
  outputFolder: string | null
  actionsRef?: MutableRefObject<InfoCardActions>
  onOutputChange?(state: InfoCardOutputState): void
  onSaved(folderLabel: string): void
  onStatus(text: string): void
  onError(text: string): void
  onBusyChange(busy: boolean): void
}

type CardTab = 'content' | 'design' | 'mine'
const STATE_KEY = 'pk.infoCard'
const MINE_KEY = 'pk.infoCardsMine'
const anyValue = (value: unknown): value is unknown => value !== undefined

let myIds = 0
const newId = () => `${Date.now().toString(36)}-${++myIds}`

// eslint-disable-next-line no-control-regex
const cleanSingle = (value: string, max: number) => value.replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').slice(0, max)
// eslint-disable-next-line no-control-regex
const cleanMulti = (value: string, max: number) => value.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').split('\n').slice(0, 6).join('\n').slice(0, max)
const clampHalf = (value: number) => {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(5, Math.round(value * 2) / 2))
}

function MineCardThumb({ item, label, disabled, onApply, onDelete }: {
  item: MyInfoCard
  label: string
  disabled: boolean
  onApply(): void
  onDelete(): void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const key = useMemo(() => JSON.stringify({ kind: item.kind, data: item.data, style: item.style }), [item])
  useEffect(() => {
    let alive = true
    const timer = setTimeout(() => {
      void ensureInfoCardFonts(item.style.fontId)
        .then(() => renderInfoCard(item))
        .catch(() => null)
        .then(rendered => {
          const node = canvasRef.current
          const ctx = node?.getContext('2d')
          if (!alive || !node || !ctx || !rendered) return
          const ratio = window.devicePixelRatio || 1
          const w = 112, h = 84
          node.width = Math.round(w * ratio)
          node.height = Math.round(h * ratio)
          ctx.clearRect(0, 0, node.width, node.height)
          const scale = Math.min((node.width * 0.92) / rendered.width, (node.height * 0.92) / rendered.height)
          const dw = rendered.width * scale
          const dh = rendered.height * scale
          ctx.drawImage(rendered, (node.width - dw) / 2, (node.height - dh) / 2, dw, dh)
        })
    }, 80)
    return () => { alive = false; clearTimeout(timer) }
  }, [key, item])

  return (
    <div className="info-card-mine-item">
      <button type="button" className="info-card-mine-btn" disabled={disabled} aria-label={label} title={label} onClick={onApply}>
        <canvas ref={canvasRef} width={112} height={84} aria-hidden="true" />
        <span className="info-card-mine-meta">
          <small>{INFO_CARD_KIND_LABELS[item.kind]}</small>
          <b>{item.data.title.trim() || INFO_CARD_KIND_LABELS[item.kind]}</b>
        </span>
      </button>
      <button type="button" className="remove" disabled={disabled} aria-label={`${label} 삭제`} title="내 카드 삭제" onClick={onDelete}>×</button>
    </div>
  )
}

export function InfoCardMaker({ active, outputFolder, actionsRef, onOutputChange, onSaved, onStatus, onError, onBusyChange }: Props) {
  const api = window.photokkumi
  const [state, setState] = useState<InfoCardState>(() => parseInfoCardState(loadPref(STATE_KEY, DEFAULT_INFO_CARD_STATE as unknown, anyValue)))
  const [mine, setMine] = useState<MyInfoCard[]>(() => parseMyInfoCards(loadPref(MINE_KEY, [] as unknown, anyValue)))
  const [tab, setTab] = useState<CardTab>('content')
  const [backdrop, setBackdrop] = useState<'white' | 'checker' | 'dark'>('white')
  const [work, setWork] = useState<'save' | 'copy' | null>(null)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [renderError, setRenderError] = useState('')
  const preview = useRef<HTMLCanvasElement>(null)
  const busy = work !== null

  useEffect(() => { onBusyChange(busy) }, [busy, onBusyChange])
  useEffect(() => { savePref(STATE_KEY, state) }, [state])

  const spec: InfoCardSpec = useMemo(() => activeCardSpec(state), [state])

  const renderCurrent = useCallback(async (): Promise<HTMLCanvasElement> => {
    await ensureInfoCardFonts(spec.style.fontId)
    return renderInfoCard(spec)
  }, [spec])

  useEffect(() => {
    let alive = true
    void renderCurrent()
      .then(rendered => {
        if (!alive) return
        const node = preview.current
        const ctx = node?.getContext('2d')
        if (!node || !ctx) return
        setRenderError('')
        node.width = rendered.width
        node.height = rendered.height
        ctx.clearRect(0, 0, node.width, node.height)
        ctx.drawImage(rendered, 0, 0)
        setSize({ width: rendered.width, height: rendered.height })
      })
      .catch((error: unknown) => {
        if (!alive) return
        setRenderError(error instanceof Error ? error.message : '요약 카드를 그리지 못했습니다.')
        setSize(null)
      })
    return () => { alive = false }
  }, [renderCurrent])

  const setKind = (kind: InfoCardKind) => setState(current => ({ ...current, kind }))
  const setStyle = useCallback((patch: Partial<InfoCardStyle>) => {
    setState(current => ({ ...current, style: { ...current.style, ...patch } }))
  }, [])
  const setPlace = (patch: Partial<PlaceCardData>) => setState(current => ({ ...current, data: { ...current.data, place: { ...current.data.place, ...patch } } }))
  const setReview = (patch: Partial<ReviewCardData>) => setState(current => ({ ...current, data: { ...current.data, review: { ...current.data.review, ...patch } } }))
  const setCompare = (patch: Partial<CompareCardData>) => setState(current => ({ ...current, data: { ...current.data, compare: { ...current.data.compare, ...patch } } }))
  const setChecklist = (patch: Partial<ChecklistCardData>) => setState(current => ({ ...current, data: { ...current.data, checklist: { ...current.data.checklist, ...patch } } }))

  const act = useCallback(async (kindOfWork: 'save' | 'copy', action: () => Promise<void>) => {
    setWork(kindOfWork)
    onError('')
    try { await action() }
    catch (error) { onError(error instanceof Error ? error.message : kindOfWork === 'copy' ? '클립보드에 복사하지 못했습니다.' : '요약 카드를 저장하지 못했습니다.') }
    finally { setWork(null) }
  }, [onError])

  const saveCurrent = () => {
    if (busy || !size) return
    void act('save', async () => {
      const canvas = await renderCurrent()
      const png = await infoCardPng(canvas)
      const name = infoCardFileName(spec)
      const result = await api.saveInfoCard({ name, png })
      if (!result.ok) throw new Error(result.error)
      if (!result.value) {
        onStatus('저장이 취소되었습니다.')
        return
      }
      onSaved(result.value.folderLabel)
      onStatus(`요약 카드 저장 완료 · ${result.value.name} (${canvas.width} × ${canvas.height})`)
    })
  }

  const copyCurrent = () => {
    if (busy || !size) return
    void act('copy', async () => {
      const canvas = await renderCurrent()
      const png = await infoCardPng(canvas)
      const result = await api.copyImage(png)
      if (!result.ok) throw new Error(result.error)
      onStatus('클립보드에 복사했습니다 · 블로그 에디터에서 Ctrl+V로 붙여넣으세요.')
    })
  }

  const canOutput = !busy && !!size
  const saving = work === 'save'
  const copying = work === 'copy'
  if (actionsRef) {
    actionsRef.current = {
      save: saveCurrent,
      copy: copyCurrent,
      setWidth: width => setStyle({ width })
    }
  }
  useEffect(() => {
    onOutputChange?.({ canSave: canOutput, canCopy: canOutput, saving, copying, width: state.style.width })
  }, [canOutput, saving, copying, state.style.width, onOutputChange])

  const saveShortcut = useRef(saveCurrent)
  saveShortcut.current = saveCurrent
  useEffect(() => {
    if (!active) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's' || event.repeat) return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      saveShortcut.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])

  const storeMine = (next: MyInfoCard[]) => {
    setMine(next)
    savePref(MINE_KEY, next)
  }

  const saveMine = () => {
    if (busy || !size || mine.length >= MAX_MY_INFO_CARDS) return
    const item: MyInfoCard = { id: newId(), ...structuredClone(spec) }
    storeMine([item, ...mine])
    onStatus('내 카드에 저장했습니다. 언제든 다시 불러와 수정할 수 있어요.')
  }

  const applyMine = (item: MyInfoCard) => {
    setState(current => {
      const nextData = { ...current.data }
      if (item.kind === 'place') nextData.place = structuredClone(item.data)
      else if (item.kind === 'review') nextData.review = structuredClone(item.data)
      else if (item.kind === 'compare') nextData.compare = structuredClone(item.data)
      else nextData.checklist = structuredClone(item.data)
      return { kind: item.kind, data: nextData, style: structuredClone(item.style) }
    })
    setTab('content')
    onStatus(`'${item.data.title.trim() || INFO_CARD_KIND_LABELS[item.kind]}' 카드를 불러왔습니다.`)
  }

  const resetCurrentSample = () => {
    const kind = state.kind
    setState(current => {
      const nextData = { ...current.data }
      if (kind === 'place') nextData.place = cloneDefaultData('place')
      else if (kind === 'review') nextData.review = cloneDefaultData('review')
      else if (kind === 'compare') nextData.compare = cloneDefaultData('compare')
      else nextData.checklist = cloneDefaultData('checklist')
      return { ...current, data: nextData }
    })
    onStatus(`${INFO_CARD_KIND_LABELS[kind]} 기본 샘플로 되돌렸습니다.`)
  }

  // Per-kind list helpers
  const place = state.data.place
  const review = state.data.review
  const compare = state.data.compare
  const checklist = state.data.checklist

  const updatePlaceRow = (index: number, patch: Partial<PlaceRow>) => {
    const rows = place.rows.map((row, i) => i === index ? { ...row, ...patch } : row)
    setPlace({ rows })
  }
  const movePlaceRow = (index: number, dir: -1 | 1) => {
    const target = index + dir
    if (target < 0 || target >= place.rows.length) return
    const rows = [...place.rows]
    const [picked] = rows.splice(index, 1)
    rows.splice(target, 0, picked)
    setPlace({ rows })
  }

  const updateMetric = (index: number, patch: Partial<ReviewMetric>) => {
    const metrics = review.metrics.map((item, i) => i === index ? { ...item, ...patch } : item)
    setReview({ metrics })
  }

  const updateCompareRow = (index: number, patch: Partial<CompareRow>) => {
    const rows = compare.rows.map((row, i) => i === index ? { ...row, ...patch } : row)
    setCompare({ rows })
  }

  const updateChecklistItem = (index: number, patch: Partial<ChecklistItem>) => {
    const items = checklist.items.map((item, i) => i === index ? { ...item, ...patch } : item)
    setChecklist({ items })
  }

  return (
    <div className="maker-workspace info-card-workspace" aria-label="요약 카드 만들기">
      <div className="maker-main">
        <div className={`maker-preview info-card-preview ${backdrop}`} data-testid="card-preview">
          <canvas ref={preview} width={1} height={1} aria-label="요약 카드 미리보기" hidden={!size} />
          {!size && <p className="hint">{renderError || '내용을 입력하면 여기에 요약 카드가 보입니다.'}</p>}
        </div>
        <div className="view-tools">
          <span className="hint">미리보기 바탕</span>
          {([['white', '흰색'], ['checker', '투명'], ['dark', '어두운 색']] as const).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={backdrop === value} onClick={() => setBackdrop(value)}>{label}</button>
          ))}
          <span className="maker-size" data-testid="card-size">{size ? `${size.width} × ${size.height} px · PNG` : ''}</span>
        </div>
      </div>

      <aside className="maker-side info-card-side">
        <div className="segmented four info-card-kinds" role="radiogroup" aria-label="요약 카드 종류">
          {INFO_CARD_KINDS.map(kind => (
            <button key={kind} type="button" role="radio" aria-checked={state.kind === kind} disabled={busy}
              onClick={() => setKind(kind)}>{INFO_CARD_KIND_LABELS[kind]}</button>
          ))}
        </div>

        <div className="side-tabs" role="tablist" aria-label="요약 카드 패널">
          <button type="button" role="tab" aria-selected={tab === 'content'} onClick={() => setTab('content')}>내용</button>
          <button type="button" role="tab" aria-selected={tab === 'design'} onClick={() => setTab('design')}>디자인</button>
          <button type="button" role="tab" aria-selected={tab === 'mine'} onClick={() => setTab('mine')}>
            내 카드{!!mine.length && <span className="tab-count">{mine.length}</span>}
          </button>
        </div>

        {tab === 'content' ? (
          <section className="maker-panel maker-fields info-card-panel" aria-label="카드 내용">
            {state.kind === 'place' && <>
              <label>배지·카테고리
                <input type="text" aria-label="카드 배지" maxLength={MAX_BADGE_LEN} disabled={busy} value={place.badge}
                  placeholder="예: 카페 · 성수동" onChange={e => setPlace({ badge: cleanSingle(e.target.value, MAX_BADGE_LEN) })} />
              </label>
              <label>장소 이름
                <input type="text" aria-label="카드 제목" maxLength={MAX_TITLE_LEN} disabled={busy} value={place.title}
                  placeholder="장소·가게 이름" onChange={e => setPlace({ title: cleanSingle(e.target.value, MAX_TITLE_LEN) })} />
              </label>
              <div className="card-rating-row">
                <label className="check">
                  <input type="checkbox" disabled={busy} checked={place.showRating} onChange={e => setPlace({ showRating: e.target.checked })} />
                  별점 표시
                </label>
                <input type="range" aria-label="별점 슬라이더" min="0" max="5" step="0.5" disabled={busy || !place.showRating} value={place.rating}
                  onChange={e => setPlace({ rating: clampHalf(e.target.valueAsNumber) })} />
                <input type="number" aria-label="별점" min="0" max="5" step="0.5" disabled={busy || !place.showRating} value={place.rating}
                  onChange={e => { const v = e.target.valueAsNumber; if (validHalfScore(v)) setPlace({ rating: v }) }} />
              </div>

              <div className="card-section-head">
                <span>정보 행 <small>{place.rows.length}/{MAX_PLACE_ROWS}</small></span>
                <button type="button" className="small-btn" disabled={busy || place.rows.length >= MAX_PLACE_ROWS}
                  onClick={() => setPlace({ rows: [...place.rows, { label: '', value: '' }] })}>+ 행 추가</button>
              </div>
              <div className="card-rows" aria-label="장소 정보 행">
                {place.rows.map((row, index) => (
                  <div key={index} className="card-row-item">
                    <div className="card-row-pair">
                      <input type="text" className="card-row-label" aria-label={`정보 항목 ${index + 1}`} maxLength={MAX_LABEL_LEN} disabled={busy}
                        value={row.label} placeholder="항목" onChange={e => updatePlaceRow(index, { label: cleanSingle(e.target.value, MAX_LABEL_LEN) })} />
                      <input type="text" className="card-row-value" aria-label={`정보 내용 ${index + 1}`} maxLength={MAX_VALUE_LEN} disabled={busy}
                        value={row.value} placeholder="내용 입력" onChange={e => updatePlaceRow(index, { value: cleanSingle(e.target.value, MAX_VALUE_LEN) })} />
                    </div>
                    <div className="card-row-ctrl">
                      <button type="button" className="mini" aria-label={`정보 행 ${index + 1} 위로`} disabled={busy || index === 0} onClick={() => movePlaceRow(index, -1)}>↑</button>
                      <button type="button" className="mini" aria-label={`정보 행 ${index + 1} 아래로`} disabled={busy || index === place.rows.length - 1} onClick={() => movePlaceRow(index, 1)}>↓</button>
                      <button type="button" className="mini danger" aria-label={`정보 행 ${index + 1} 삭제`} disabled={busy}
                        onClick={() => setPlace({ rows: place.rows.filter((_, i) => i !== index) })}>×</button>
                    </div>
                  </div>
                ))}
              </div>

              <label>한줄평
                <textarea aria-label="한줄평" rows={2} maxLength={MAX_SUMMARY_LEN} disabled={busy} value={place.comment}
                  placeholder="방문 소감을 한 줄로 정리하세요" onChange={e => setPlace({ comment: cleanMulti(e.target.value, MAX_SUMMARY_LEN) })} />
              </label>
            </>}

            {state.kind === 'review' && <>
              <label>배지
                <input type="text" aria-label="카드 배지" maxLength={MAX_BADGE_LEN} disabled={busy} value={review.badge}
                  placeholder="예: 내돈내산 리뷰" onChange={e => setReview({ badge: cleanSingle(e.target.value, MAX_BADGE_LEN) })} />
              </label>
              <label>리뷰 제목
                <input type="text" aria-label="카드 제목" maxLength={MAX_TITLE_LEN} disabled={busy} value={review.title}
                  placeholder="제품·서비스 이름" onChange={e => setReview({ title: cleanSingle(e.target.value, MAX_TITLE_LEN) })} />
              </label>
              <div className="card-rating-row">
                <span className="card-rating-label">전체 별점</span>
                <input type="range" aria-label="전체 별점 슬라이더" min="0" max="5" step="0.5" disabled={busy} value={review.rating}
                  onChange={e => setReview({ rating: clampHalf(e.target.valueAsNumber) })} />
                <input type="number" aria-label="전체 별점" min="0" max="5" step="0.5" disabled={busy} value={review.rating}
                  onChange={e => { const v = e.target.valueAsNumber; if (validHalfScore(v)) setReview({ rating: v }) }} />
              </div>

              <div className="card-section-head">
                <span>항목별 점수 <small>{review.metrics.length}/{MAX_REVIEW_METRICS}</small></span>
                <button type="button" className="small-btn" disabled={busy || review.metrics.length >= MAX_REVIEW_METRICS}
                  onClick={() => setReview({ metrics: [...review.metrics, { label: '새 항목', score: 4 }] })}>+ 점수 추가</button>
              </div>
              <div className="card-rows" aria-label="항목별 점수">
                {review.metrics.map((metric, index) => (
                  <div key={index} className="card-metric-row">
                    <input type="text" aria-label={`점수 항목 ${index + 1}`} maxLength={MAX_LABEL_LEN} disabled={busy} value={metric.label}
                      placeholder="항목명" onChange={e => updateMetric(index, { label: cleanSingle(e.target.value, MAX_LABEL_LEN) })} />
                    <input type="number" aria-label={`점수 값 ${index + 1}`} min="0" max="5" step="0.5" disabled={busy} value={metric.score}
                      onChange={e => { const v = e.target.valueAsNumber; if (validHalfScore(v)) updateMetric(index, { score: v }) }} />
                    <button type="button" className="mini danger" aria-label={`점수 항목 ${index + 1} 삭제`} disabled={busy}
                      onClick={() => setReview({ metrics: review.metrics.filter((_, i) => i !== index) })}>×</button>
                  </div>
                ))}
              </div>

              <div className="card-section-head">
                <span>장점 <small>{review.pros.length}/{MAX_REVIEW_PROS}</small></span>
                <button type="button" className="small-btn" disabled={busy || review.pros.length >= MAX_REVIEW_PROS}
                  onClick={() => setReview({ pros: [...review.pros, ''] })}>+ 장점</button>
              </div>
              <div className="card-rows" aria-label="장점 목록">
                {review.pros.map((text, index) => (
                  <div key={index} className="card-simple-row">
                    <input type="text" aria-label={`장점 ${index + 1}`} maxLength={MAX_BULLET_LEN} disabled={busy} value={text}
                      placeholder="좋았던 점 입력" onChange={e => setReview({ pros: review.pros.map((v, i) => i === index ? cleanSingle(e.target.value, MAX_BULLET_LEN) : v) })} />
                    <button type="button" className="mini danger" aria-label={`장점 ${index + 1} 삭제`} disabled={busy}
                      onClick={() => setReview({ pros: review.pros.filter((_, i) => i !== index) })}>×</button>
                  </div>
                ))}
              </div>

              <div className="card-section-head">
                <span>아쉬운 점 <small>{review.cons.length}/{MAX_REVIEW_CONS}</small></span>
                <button type="button" className="small-btn" disabled={busy || review.cons.length >= MAX_REVIEW_CONS}
                  onClick={() => setReview({ cons: [...review.cons, ''] })}>+ 단점</button>
              </div>
              <div className="card-rows" aria-label="아쉬운 점 목록">
                {review.cons.map((text, index) => (
                  <div key={index} className="card-simple-row">
                    <input type="text" aria-label={`아쉬운 점 ${index + 1}`} maxLength={MAX_BULLET_LEN} disabled={busy} value={text}
                      placeholder="아쉬운 점 입력" onChange={e => setReview({ cons: review.cons.map((v, i) => i === index ? cleanSingle(e.target.value, MAX_BULLET_LEN) : v) })} />
                    <button type="button" className="mini danger" aria-label={`아쉬운 점 ${index + 1} 삭제`} disabled={busy}
                      onClick={() => setReview({ cons: review.cons.filter((_, i) => i !== index) })}>×</button>
                  </div>
                ))}
              </div>

              <label>한줄 총평
                <textarea aria-label="한줄 총평" rows={2} maxLength={MAX_SUMMARY_LEN} disabled={busy} value={review.summary}
                  placeholder="핵심 총평을 한 줄로 적어 주세요" onChange={e => setReview({ summary: cleanMulti(e.target.value, MAX_SUMMARY_LEN) })} />
              </label>
            </>}

            {state.kind === 'compare' && <>
              <label>비교표 제목
                <input type="text" aria-label="카드 제목" maxLength={MAX_TITLE_LEN} disabled={busy} value={compare.title}
                  placeholder="비교 주제" onChange={e => setCompare({ title: cleanSingle(e.target.value, MAX_TITLE_LEN) })} />
              </label>
              <div className="card-two-col">
                <label>항목 A
                  <input type="text" aria-label="항목 A 이름" maxLength={MAX_LABEL_LEN} disabled={busy} value={compare.leftName}
                    placeholder="항목 A" onChange={e => setCompare({ leftName: cleanSingle(e.target.value, MAX_LABEL_LEN) })} />
                </label>
                <label>항목 B
                  <input type="text" aria-label="항목 B 이름" maxLength={MAX_LABEL_LEN} disabled={busy} value={compare.rightName}
                    placeholder="항목 B" onChange={e => setCompare({ rightName: cleanSingle(e.target.value, MAX_LABEL_LEN) })} />
                </label>
              </div>

              <div className="card-section-head">
                <span>비교 행 <small>{compare.rows.length}/{MAX_COMPARE_ROWS}</small></span>
                <button type="button" className="small-btn" disabled={busy || compare.rows.length >= MAX_COMPARE_ROWS}
                  onClick={() => setCompare({ rows: [...compare.rows, { feature: '', left: '', right: '', winner: 'none' }] })}>+ 행 추가</button>
              </div>
              <div className="card-rows" aria-label="비교 행 목록">
                {compare.rows.map((row, index) => (
                  <div key={index} className="card-compare-item">
                    <div className="card-compare-top">
                      <input type="text" aria-label={`비교 항목 ${index + 1}`} maxLength={MAX_LABEL_LEN} disabled={busy} value={row.feature}
                        placeholder="항목 (예: 가격)" onChange={e => updateCompareRow(index, { feature: cleanSingle(e.target.value, MAX_LABEL_LEN) })} />
                      <div className="segmented three card-winner" role="radiogroup" aria-label={`비교 행 ${index + 1} 우세`}>
                        {([['none', '동등'], ['left', 'A'], ['right', 'B']] as [CompareWinner, string][]).map(([w, lbl]) => (
                          <button key={w} type="button" role="radio" aria-checked={(row.winner ?? 'none') === w} disabled={busy}
                            onClick={() => updateCompareRow(index, { winner: w })}>{lbl}</button>
                        ))}
                      </div>
                      <button type="button" className="mini danger" aria-label={`비교 행 ${index + 1} 삭제`} disabled={busy}
                        onClick={() => setCompare({ rows: compare.rows.filter((_, i) => i !== index) })}>×</button>
                    </div>
                    <div className="card-two-col">
                      <input type="text" aria-label={`비교 행 ${index + 1} A 내용`} maxLength={MAX_BULLET_LEN} disabled={busy} value={row.left}
                        placeholder="A 내용" onChange={e => updateCompareRow(index, { left: cleanSingle(e.target.value, MAX_BULLET_LEN) })} />
                      <input type="text" aria-label={`비교 행 ${index + 1} B 내용`} maxLength={MAX_BULLET_LEN} disabled={busy} value={row.right}
                        placeholder="B 내용" onChange={e => updateCompareRow(index, { right: cleanSingle(e.target.value, MAX_BULLET_LEN) })} />
                    </div>
                  </div>
                ))}
              </div>

              <label>한줄 결론
                <textarea aria-label="한줄 결론" rows={2} maxLength={MAX_SUMMARY_LEN} disabled={busy} value={compare.conclusion}
                  placeholder="어떤 분께 무엇을 추천하는지 적어 주세요" onChange={e => setCompare({ conclusion: cleanMulti(e.target.value, MAX_SUMMARY_LEN) })} />
              </label>
            </>}

            {state.kind === 'checklist' && <>
              <label>부제·배지
                <input type="text" aria-label="카드 부제" maxLength={MAX_BADGE_LEN} disabled={busy} value={checklist.subtitle}
                  placeholder="예: 방문 전 체크" onChange={e => setChecklist({ subtitle: cleanSingle(e.target.value, MAX_BADGE_LEN) })} />
              </label>
              <label>체크리스트 제목
                <input type="text" aria-label="카드 제목" maxLength={MAX_TITLE_LEN} disabled={busy} value={checklist.title}
                  placeholder="체크리스트 제목" onChange={e => setChecklist({ title: cleanSingle(e.target.value, MAX_TITLE_LEN) })} />
              </label>

              <div className="card-section-head">
                <span>항목 <small>{checklist.items.length}/{MAX_CHECKLIST_ITEMS}</small></span>
                <button type="button" className="small-btn" disabled={busy || checklist.items.length >= MAX_CHECKLIST_ITEMS}
                  onClick={() => setChecklist({ items: [...checklist.items, { text: '', checked: false }] })}>+ 항목 추가</button>
              </div>
              <div className="card-rows" aria-label="체크리스트 항목">
                {checklist.items.map((item, index) => (
                  <div key={index} className="card-check-item">
                    <div className="card-check-top">
                      <input type="checkbox" aria-label={`항목 ${index + 1} 완료`} disabled={busy} checked={item.checked}
                        onChange={e => updateChecklistItem(index, { checked: e.target.checked })} />
                      <input type="text" aria-label={`항목 ${index + 1} 내용`} maxLength={MAX_BULLET_LEN} disabled={busy} value={item.text}
                        placeholder="체크할 내용" onChange={e => updateChecklistItem(index, { text: cleanSingle(e.target.value, MAX_BULLET_LEN) })} />
                      <button type="button" className="mini danger" aria-label={`항목 ${index + 1} 삭제`} disabled={busy}
                        onClick={() => setChecklist({ items: checklist.items.filter((_, i) => i !== index) })}>×</button>
                    </div>
                    <input type="text" className="card-check-note" aria-label={`항목 ${index + 1} 메모`} maxLength={MAX_BULLET_LEN} disabled={busy}
                      value={item.note ?? ''} placeholder="보조 메모 (선택)"
                      onChange={e => {
                        const val = cleanSingle(e.target.value, MAX_BULLET_LEN)
                        updateChecklistItem(index, val ? { note: val } : { note: undefined })
                      }} />
                  </div>
                ))}
              </div>
            </>}
          </section>
        ) : tab === 'design' ? (
          <section className="maker-panel maker-fields info-card-panel" aria-label="카드 디자인">
            <div className="card-section-head"><span>컬러 팔레트</span></div>
            <div className="info-card-themes" role="radiogroup" aria-label="색 테마">
              {INFO_CARD_THEMES.map(theme => (
                <button key={theme.id} type="button" role="radio" className="theme-chip"
                  aria-checked={state.style.theme === theme.id && state.style.accent.toLowerCase() === theme.color}
                  aria-label={`테마: ${theme.name}`} title={theme.name} disabled={busy}
                  onClick={() => setStyle({ theme: theme.id, accent: theme.color })}>
                  <span className="theme-swatch" aria-hidden="true">
                    <i style={{ background: theme.bg }} />
                    <i style={{ background: theme.surface }} />
                    <i style={{ background: theme.secondary }} />
                    <i style={{ background: theme.color }} />
                  </span>
                  <span>{theme.name}</span>
                </button>
              ))}
            </div>

            <div className="field-row">
              <span>포인트 색 직접 고르기</span>
              <ColorField label="강조색 직접 고르기" value={state.style.accent} disabled={busy}
                onLive={accent => setStyle({ accent: accent.toLowerCase() })} onCommit={() => undefined} />
            </div>

            <div className="card-section-head"><span>카드 스타일</span></div>
            <div className="info-card-styles" role="radiogroup" aria-label="카드 스타일">
              {INFO_CARD_STYLES.map(cs => (
                <button key={cs} type="button" role="radio" aria-checked={state.style.cardStyle === cs} disabled={busy}
                  onClick={() => setStyle({ cardStyle: cs })}>{INFO_CARD_STYLE_LABELS[cs]}</button>
              ))}
            </div>

            <label>글꼴
              <select aria-label="카드 글꼴" disabled={busy} value={state.style.fontId} style={{ fontFamily: previewFamily(state.style.fontId) }}
                onChange={e => setStyle({ fontId: e.target.value })}>
                {(Object.keys(CATEGORY_LABELS) as FontCategory[]).map(category => (
                  <optgroup key={category} label={`앱 글꼴 · ${CATEGORY_LABELS[category]}`}>
                    {BUNDLED_FONTS.filter(font => font.category === category).map(font => (
                      <option key={font.id} value={font.id}>{font.name}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>

            <div className="card-section-head"><span>출력 너비</span></div>
            <div className="segmented four" role="radiogroup" aria-label="출력 너비">
              {INFO_CARD_WIDTHS.map(w => (
                <button key={w} type="button" role="radio" aria-checked={state.style.width === w} disabled={busy}
                  onClick={() => setStyle({ width: w })}>{w}px</button>
              ))}
            </div>
            <p className="hint">블로그 본문 폭에는 720px 또는 860px가 선명하고 잘 맞습니다. 높이는 내용 길이에 맞춰 자동으로 늘어납니다.</p>

            <button type="button" className="card-reset-btn" disabled={busy} onClick={resetCurrentSample}>
              현재 카드 기본 샘플로 초기화
            </button>
          </section>
        ) : (
          <section className="maker-panel info-card-panel" aria-label="내 카드">
            <button type="button" className="info-card-save-mine" disabled={busy || !size || mine.length >= MAX_MY_INFO_CARDS} onClick={saveMine}
              title={mine.length >= MAX_MY_INFO_CARDS ? `내 카드는 ${MAX_MY_INFO_CARDS}개까지 저장됩니다` : '지금 카드(내용·스타일)를 저장'}>
              ＋ 지금 카드 저장 ({mine.length}/{MAX_MY_INFO_CARDS})
            </button>
            {mine.length ? (
              <div className="info-card-mine-list" aria-label="저장된 내 카드 목록">
                {mine.map((item, index) => (
                  <MineCardThumb key={item.id} item={item}
                    label={`내 카드 ${index + 1}: ${item.data.title.trim() || INFO_CARD_KIND_LABELS[item.kind]}`}
                    disabled={busy} onApply={() => applyMine(item)}
                    onDelete={() => storeMine(mine.filter(entry => entry.id !== item.id))} />
                ))}
              </div>
            ) : (
              <p className="hint">자주 쓰는 맛집·리뷰 카드 양식을 저장해 두면 다음 글에서 내용만 바꿔 바로 쓸 수 있어요.</p>
            )}
          </section>
        )}

        <div className="maker-footer">
          <div className="gif-output">
            <span>출력 폴더</span>
            <span className="folder-name" title={outputFolder ?? undefined}>{outputFolder ?? '미지정 · 저장 시 선택'}</span>
          </div>
        </div>
      </aside>
    </div>
  )
}
