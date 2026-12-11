import { useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_USER_CHARACTER, DEFAULT_USER_THEME, EMOTICON_THEMES, USER_EMOTICON_CHARACTERS,
  type EmoticonTheme, type UserEmoticon, type UserEmoticonCharacter
} from '../shared/emoticon'
import type { LibrarySticker } from '../shared/library'
import type { PictureFile } from '../shared/model'
import {
  BORDER_RANGE, DEFAULT_PIECE_OPTIONS, GRID_PRESETS, MAX_GRID, MAX_PIECES, TOLERANCE_RANGE, detectBoxes, gridBoxes, pieceNames, pieceScale, processPiece, scaleBoxes,
  type Box, type PieceOptions, type PreviewBackground, type Rgba, type SplitMode
} from '../shared/picture-import'
import { formatModelBytes, type AiModelInfo, type AiModelProgress } from '../shared/ai-models'
import { applyMatteToBitmap, runAiBackgroundMatte } from './ai-engine'

/** A chosen drawing decoded once; the bitmap is closed by the owner when it is replaced or closed. */
export interface OpenedPicture { name: string; bitmap: ImageBitmap }
/** Asks main for a JPG/PNG and decodes it (EXIF orientation applied); null when cancelled. */
export async function openPicture(): Promise<OpenedPicture | null> {
  const result = await window.photokkumi.choosePicture()
  if (!result.ok) throw new Error(result.error)
  return result.value ? decodePicture(result.value) : null
}

export async function decodePicture(file: PictureFile): Promise<OpenedPicture> {
  try {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(file.bytes)], { type: file.mime }), { imageOrientation: 'from-image' })
    return { name: file.name, bitmap }
  } catch { throw new Error('그림을 읽을 수 없습니다. 손상되었거나 지원하지 않는 형식입니다.') }
}

interface Props {
  target?: 'library' | 'emoticons'
  picture: OpenedPicture
  items?: LibrarySticker[]
  emoticonCount?: number
  busy: boolean
  run(action: () => Promise<void>): Promise<void>
  onOpenAnother(): void
  onAdded?(stickers: LibrarySticker[], text: string): void
  onAddedEmoticons?(emoticons: UserEmoticon[], text: string, firstId?: string): void
  onClose(): void
}
const WORK_SIDE = 600, THUMB_SIDE = 150
const MODES: { id: SplitMode; label: string }[] = [{ id: 'single', label: '한 장 그대로' }, { id: 'grid', label: '칸 나누기' }, { id: 'auto', label: '자동 감지' }]
const BACKGROUNDS: { id: PreviewBackground; label: string }[] = [{ id: 'checker', label: '격자' }, { id: 'white', label: '흰색' }, { id: 'dark', label: '어두운색' }]
const NEW_CATEGORY = '\u0000new'

function canvasOf(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width; canvas.height = height
  return canvas
}
/** Draws `box` of the bitmap at `scale` and returns its pixels. */
function readBox(bitmap: ImageBitmap, box: Box, scale: number): Rgba {
  const width = Math.max(1, Math.round(box.width * scale)), height = Math.max(1, Math.round(box.height * scale))
  const context = canvasOf(width, height).getContext('2d', { willReadFrequently: true })!
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, box.x, box.y, box.width, box.height, 0, 0, width, height)
  const image = context.getImageData(0, 0, width, height)
  return { data: image.data, width, height }
}
function toCanvas(image: Rgba) {
  const canvas = canvasOf(image.width, image.height)
  canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0)
  return canvas
}
async function pngOf(canvas: HTMLCanvasElement) {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('PNG를 만들지 못했습니다.')
  return new Uint8Array(await blob.arrayBuffer())
}

export function PictureImport({ target = 'library', picture, items = [], emoticonCount = 0, busy, run, onOpenAnother, onAdded, onAddedEmoticons, onClose }: Props) {
  const { bitmap } = picture
  const [mode, setMode] = useState<SplitMode>('single')
  const [grid, setGrid] = useState({ cols: 2, rows: 2, margin: 0, padding: 0 })
  const [merge, setMerge] = useState(30)
  const [options, setOptions] = useState<PieceOptions>(DEFAULT_PIECE_OPTIONS)
  const [background, setBackground] = useState<PreviewBackground>('checker')
  const [excluded, setExcluded] = useState<{ key: string; set: Set<number> }>({ key: '', set: new Set() })
  const [name, setName] = useState(picture.name || '그림')
  const [category, setCategory] = useState('')
  const [newCategory, setNewCategory] = useState('')
  const [emoticonChar, setEmoticonChar] = useState<UserEmoticonCharacter>(DEFAULT_USER_CHARACTER)
  const [emoticonTheme, setEmoticonTheme] = useState<EmoticonTheme>(DEFAULT_USER_THEME)
  const [thumbs, setThumbs] = useState<(string | null)[]>([])
  const [bgMethod, setBgMethod] = useState<'solid' | 'ai'>('solid')
  const [aiBitmap, setAiBitmap] = useState<ImageBitmap | null>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [ormbgInfo, setOrmbgInfo] = useState<AiModelInfo | null>(null)
  const [ormbgProgress, setOrmbgProgress] = useState<AiModelProgress | null>(null)
  const ormbgDownloadingRef = useRef(false)
  const [aiError, setAiError] = useState('')
  const sheet = useRef<HTMLCanvasElement>(null)
  useEffect(() => { setName(picture.name || '그림'); setAiBitmap(null); setAiError('') }, [picture])
  useEffect(() => () => aiBitmap?.close(), [aiBitmap])
  useEffect(() => {
    let alive = true
    void window.photokkumi.aiModelStatus().then(result => {
      if (alive && result.ok) setOrmbgInfo(result.value.find(item => item.id === 'ormbg') ?? null)
    })
    const off = window.photokkumi.onAiModelProgress(prog => {
      if (prog.id === 'ormbg' && ormbgDownloadingRef.current) setOrmbgProgress(prog)
    })
    return () => { alive = false; off() }
  }, [])

  const downloadOrmbg = async () => {
    setAiError('')
    ormbgDownloadingRef.current = true
    setOrmbgProgress({ id: 'ormbg', received: 0, total: ormbgInfo?.bytes ?? 1, ratio: 0, phase: 'downloading' })
    try {
      const result = await window.photokkumi.downloadAiModel('ormbg')
      if (!result.ok) { setAiError(result.error); return }
      setOrmbgInfo(result.value.find(item => item.id === 'ormbg') ?? null)
    } finally {
      ormbgDownloadingRef.current = false
      setOrmbgProgress(null)
    }
  }
  const cancelOrmbg = () => { void window.photokkumi.cancelAiModelDownload('ormbg') }
  const runAiCutout = async () => {
    setAiError('')
    setAiBusy(true)
    try {
      const { layer } = await runAiBackgroundMatte(bitmap)
      try {
        const cutout = await applyMatteToBitmap(bitmap, layer.bitmap)
        setAiBitmap(cutout)
      } finally {
        layer.bitmap.close()
      }
    } catch (error) {
      setAiError(error instanceof Error ? error.message : 'AI 배경 제거에 실패했습니다.')
    } finally {
      setAiBusy(false)
    }
  }

  const activeBitmap = bgMethod === 'ai' && aiBitmap ? aiBitmap : bitmap
  const effectiveOptions: PieceOptions = bgMethod === 'ai' ? { ...options, removeBackground: false } : options
  const fit = Math.min(1, WORK_SIDE / Math.max(activeBitmap.width, activeBitmap.height))
  // Small copy for auto-detect, made once per picture.
  const work = useMemo(() => readBox(activeBitmap, { x: 0, y: 0, width: activeBitmap.width, height: activeBitmap.height }, fit), [activeBitmap, fit])
  const detected = useMemo(() => mode !== 'auto' ? [] : scaleBoxes(
    detectBoxes(work, { tolerance: effectiveOptions.tolerance, mergeDistance: Math.max(1, merge * fit) }), 1 / fit, activeBitmap.width, activeBitmap.height,
    Math.round(Math.max(activeBitmap.width, activeBitmap.height) * 0.006) + 2), [mode, work, effectiveOptions.tolerance, merge, fit, activeBitmap])
  const all: Box[] = mode === 'single' ? [{ x: 0, y: 0, width: activeBitmap.width, height: activeBitmap.height }]
    : mode === 'grid' ? gridBoxes(activeBitmap.width, activeBitmap.height, grid.cols, grid.rows, grid.margin, grid.padding) : detected
  const boxes = all.slice(0, MAX_PIECES)
  const boxKey = JSON.stringify(boxes)
  const off = excluded.key === boxKey ? excluded.set : new Set<number>()
  const chosen = boxes.map((_, index) => index).filter(index => !off.has(index))
  const toggle = (index: number) => {
    const next = new Set(off)
    if (next.has(index)) next.delete(index); else next.add(index)
    setExcluded({ key: boxKey, set: next })
  }

  // Sheet preview: the picture scaled into the frame; boxes are positioned over it in %.
  useEffect(() => {
    const canvas = sheet.current
    if (!canvas) return
    const scale = Math.min(1, 520 / activeBitmap.width, 300 / activeBitmap.height)
    canvas.width = Math.max(1, Math.round(activeBitmap.width * scale)); canvas.height = Math.max(1, Math.round(activeBitmap.height * scale))
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(activeBitmap, 0, 0, canvas.width, canvas.height)
  }, [activeBitmap])

  // Processed thumbnails (debounced); border and padding are scaled like the real piece.
  const optionsKey = JSON.stringify(effectiveOptions)
  useEffect(() => {
    let alive = true
    const timer = setTimeout(() => {
      const next = boxes.map(box => {
        const final = pieceScale(box.width, box.height, effectiveOptions.border)
        const scale = Math.min(final, THUMB_SIDE / Math.max(box.width, box.height))
        const result = processPiece(readBox(activeBitmap, box, scale), effectiveOptions, scale / final)
        return result ? toCanvas(result).toDataURL('image/png') : null
      })
      if (alive) setThumbs(next)
    }, 120)
    return () => { alive = false; clearTimeout(timer) }
  }, [boxKey, optionsKey, activeBitmap])

  const categories = [...new Set(items.map(item => item.category).filter(Boolean))].sort()
  const targetCategory = (category === NEW_CATEGORY ? newCategory : category).replace(/\p{Cc}/gu, '').trim().slice(0, 40)
  const existingCount = target === 'emoticons' ? emoticonCount : items.length
  const room = 100 - existingCount
  const add = () => run(async () => {
    const results: Rgba[] = []
    for (const index of chosen) {
      const box = boxes[index]
      const result = processPiece(readBox(activeBitmap, box, pieceScale(box.width, box.height, effectiveOptions.border)), effectiveOptions)
      if (!result) continue
      if (result.width > 8192 || result.height > 8192 || result.width * result.height > 4_000_000) throw new Error('조각이 스티커 크기 제한(400만 화소)을 넘습니다. 칸을 더 나누어 주세요.')
      results.push(result)
    }
    const empty = chosen.length - results.length, names = pieceNames(name, results.length)
    const pieces: { name: string; png: Uint8Array }[] = []
    for (const [order, result] of results.entries()) pieces.push({ name: names[order], png: await pngOf(toCanvas(result)) })
    if (!pieces.length) throw new Error('배경을 지우고 남은 그림이 없습니다. 감도를 낮추거나 배경 지우기를 꺼 보세요.')
    if (target === 'emoticons') {
      const result = await window.photokkumi.addEmoticons(pieces, { character: emoticonChar, theme: emoticonTheme })
      if (!result.ok) throw new Error(result.error)
      const added = result.value.emoticons.length - existingCount
      const skipped = pieces.length - added
      onAddedEmoticons?.(
        result.value.emoticons,
        `그림 ${added}개를 내 캐릭터에 추가했습니다.${skipped > 0 ? ` 같은 그림 ${skipped}개는 이미 있어 건너뛰었습니다.` : ''}${empty ? ` 빈 조각 ${empty}개는 뺐습니다.` : ''}`,
        result.value.importedIds[0]
      )
      return
    }
    const result = await window.photokkumi.addMakerStickers({ items: pieces, category: targetCategory })
    if (!result.ok) throw new Error(result.error)
    const added = result.value.stickers.length - existingCount
    const skipped = pieces.length - added
    onAdded?.(result.value.stickers, `그림 ${added}개를 스티커 라이브러리 '${targetCategory || '미분류'}' 분류에 추가했습니다.${skipped > 0 ? ` 같은 그림 ${skipped}개는 이미 있어 건너뛰었습니다.` : ''}${empty ? ` 빈 조각 ${empty}개는 뺐습니다.` : ''}`)
  })
  const setOption = <K extends keyof PieceOptions>(key: K, value: PieceOptions[K]) => setOptions(current => ({ ...current, [key]: value }))
  const presetActive = (preset: { cols: number; rows: number }) => preset.cols === grid.cols && preset.rows === grid.rows

  return <section className="picture-import" aria-label="그림 가져오기">
    <div className="picture-head">
      <h3>그림 가져오기 <small>{bitmap.width} × {bitmap.height}</small></h3>
      <div className="picture-head-actions">
        <button disabled={busy} onClick={onOpenAnother}>다른 그림</button>
        <button disabled={busy} onClick={onClose}>닫기</button>
      </div>
    </div>
    <div className="segmented three picture-modes" role="radiogroup" aria-label="나누기 방식">
      {MODES.map(item => <button key={item.id} role="radio" aria-checked={mode === item.id} disabled={busy} onClick={() => setMode(item.id)}>{item.label}</button>)}
    </div>
    <div className="picture-body">
      <div className="picture-preview">
        <div className="picture-sheet">
          <canvas ref={sheet} aria-label="가져온 그림" />
          {boxes.map((box, index) => <button key={index} className="picture-box" aria-label={`조각 ${index + 1}`} aria-pressed={!off.has(index)} disabled={busy || mode === 'single'}
            title={off.has(index) ? '눌러서 다시 넣기' : '눌러서 빼기'} onClick={() => toggle(index)}
            style={{ left: `${box.x / bitmap.width * 100}%`, top: `${box.y / bitmap.height * 100}%`, width: `${box.width / bitmap.width * 100}%`, height: `${box.height / bitmap.height * 100}%` }}>
            <span>{index + 1}</span>
          </button>)}
        </div>
        {mode === 'auto' && !boxes.length && <p className="hint">그림을 찾지 못했습니다. 감도를 바꾸거나 칸 나누기를 써 보세요.</p>}
        {all.length > MAX_PIECES && <p className="hint">한 번에 {MAX_PIECES}개까지 가져옵니다. 앞의 {MAX_PIECES}개만 표시합니다.</p>}
        <div className={`picture-pieces ${background}`} aria-label="조각 미리보기">
          {boxes.map((_, index) => <figure key={index} className={off.has(index) ? 'off' : ''}>
            {thumbs[index] ? <img src={thumbs[index]!} alt={`조각 ${index + 1} 미리보기`} /> : <span className="empty">빈 조각</span>}
            <figcaption>{index + 1}</figcaption>
          </figure>)}
        </div>
        <div className="segmented three" role="radiogroup" aria-label="미리보기 배경">
          {BACKGROUNDS.map(item => <button key={item.id} role="radio" aria-checked={background === item.id} onClick={() => setBackground(item.id)}>{item.label}</button>)}
        </div>
      </div>
      <div className="picture-options">
        {mode === 'grid' && <fieldset>
          <legend>칸</legend>
          <div className="picture-presets">
            {GRID_PRESETS.map(preset => <button key={`${preset.cols}x${preset.rows}`} aria-pressed={presetActive(preset)} disabled={busy}
              onClick={() => setGrid(current => ({ ...current, ...preset }))}>{preset.cols}×{preset.rows}</button>)}
          </div>
          <label>가로 칸<input type="number" aria-label="가로 칸" min={1} max={MAX_GRID} value={grid.cols} disabled={busy}
            onChange={event => setGrid(current => ({ ...current, cols: Math.min(MAX_GRID, Math.max(1, Math.round(Number(event.target.value)) || 1)) }))} /></label>
          <label>세로 칸<input type="number" aria-label="세로 칸" min={1} max={MAX_GRID} value={grid.rows} disabled={busy}
            onChange={event => setGrid(current => ({ ...current, rows: Math.min(MAX_GRID, Math.max(1, Math.round(Number(event.target.value)) || 1)) }))} /></label>
          <label>바깥 여백 {grid.margin}%<input type="range" aria-label="바깥 여백" min={0} max={20} value={grid.margin} disabled={busy} onChange={event => setGrid(current => ({ ...current, margin: Number(event.target.value) }))} /></label>
          <label>칸 안쪽 여백 {grid.padding}%<input type="range" aria-label="칸 안쪽 여백" min={0} max={20} value={grid.padding} disabled={busy} onChange={event => setGrid(current => ({ ...current, padding: Number(event.target.value) }))} /></label>
        </fieldset>}
        {mode === 'auto' && <fieldset>
          <legend>자동 감지</legend>
          <label>가까운 장식 합치기 {merge}px<input type="range" aria-label="합치기 거리" min={0} max={150} value={merge} disabled={busy} onChange={event => setMerge(Number(event.target.value))} /></label>
          <small>반짝이·하트처럼 캐릭터 옆 작은 그림을 한 조각으로 묶습니다.</small>
        </fieldset>}
        <fieldset>
          <legend>배경</legend>
          <div className="segmented" role="radiogroup" aria-label="배경 제거 방식">
            <button type="button" role="radio" aria-checked={bgMethod === 'solid'} disabled={busy || aiBusy} onClick={() => setBgMethod('solid')}>단색 배경</button>
            <button type="button" role="radio" aria-checked={bgMethod === 'ai'} disabled={busy || aiBusy} onClick={() => setBgMethod('ai')}>AI 배경 제거</button>
          </div>
          {bgMethod === 'solid' ? <>
            <label className="checkbox"><input type="checkbox" checked={options.removeBackground} disabled={busy} onChange={event => setOption('removeBackground', event.target.checked)} />배경 지우기</label>
            <label>감도 {options.tolerance}<input type="range" aria-label="배경 감도" min={TOLERANCE_RANGE.min} max={TOLERANCE_RANGE.max} value={options.tolerance} disabled={busy || !options.removeBackground}
              onChange={event => setOption('tolerance', Number(event.target.value))} /></label>
            <label className="checkbox"><input type="checkbox" checked={options.innerWhite} disabled={busy || !options.removeBackground} onChange={event => setOption('innerWhite', event.target.checked)} />안쪽 흰 구멍도 지우기</label>
          </> : <div className="picture-ai-box" data-testid="picture-ai-bg">
            {!ormbgInfo?.installed ? (
              ormbgProgress ? (
                <div className="ai-progress-box">
                  <progress value={Math.round(ormbgProgress.ratio * 100)} max={100} aria-label="AI 배경 제거 모델 다운로드 진행률" />
                  <div className="ai-progress-row">
                    <span>{ormbgProgress.phase === 'verifying' ? '무결성 확인 중…' : `다운로드 중… ${Math.round(ormbgProgress.ratio * 100)}%`}</span>
                    <button type="button" onClick={cancelOrmbg}>취소</button>
                  </div>
                </div>
              ) : (
                <>
                  <small>실사 사진의 복잡한 배경을 로컬 AI로 지웁니다. (최초 1회 {formatModelBytes(ormbgInfo?.bytes ?? 88_117_930)} 다운로드)</small>
                  <button type="button" className="primary" disabled={busy || aiBusy} onClick={() => void downloadOrmbg()}>
                    AI 모델 다운로드 ({formatModelBytes(ormbgInfo?.bytes ?? 88_117_930)})
                  </button>
                </>
              )
            ) : (
              <>
                <div className="ai-btn-row">
                  <button type="button" className="primary" disabled={busy || aiBusy} onClick={() => void runAiCutout()}>
                    {aiBusy ? '배경 지우는 중…' : aiBitmap ? 'AI 배경 다시 지우기' : 'AI로 배경 지우기'}
                  </button>
                  {aiBitmap && <button type="button" disabled={busy || aiBusy} onClick={() => setAiBitmap(null)}>원래대로</button>}
                </div>
                <small>{aiBitmap ? 'AI 배경 제거가 적용되었습니다. 아래 흰 테두리 옵션도 함께 쓸 수 있습니다.' : '버튼을 누르면 피사체만 자동으로 남깁니다.'}</small>
              </>
            )}
            {aiError && <p className="hint" role="alert">{aiError}</p>}
          </div>}
        </fieldset>
        <fieldset>
          <legend>흰 테두리</legend>
          <label className="checkbox"><input type="checkbox" checked={options.border > 0} disabled={busy} onChange={event => setOption('border', event.target.checked ? 8 : 0)} />테두리 넣기</label>
          <label>두께 {options.border}px<input type="range" aria-label="테두리 두께" min={BORDER_RANGE.min} max={BORDER_RANGE.max} value={options.border} disabled={busy} onChange={event => setOption('border', Number(event.target.value))} /></label>
          <label>색<input type="color" aria-label="테두리 색" value={options.borderColor} disabled={busy} onChange={event => setOption('borderColor', event.target.value)} /></label>
        </fieldset>
        <fieldset>
          <legend>{target === 'emoticons' ? '내 캐릭터에 넣기' : '라이브러리에 넣기'}</legend>
          <label>이름<input aria-label="그림 이름" maxLength={50} value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
          {target === 'emoticons' && <>
            <label>캐릭터<select aria-label="캐릭터 분류" value={emoticonChar} disabled={busy}
              onChange={event => setEmoticonChar(event.target.value as UserEmoticonCharacter)}>
              <option value={DEFAULT_USER_CHARACTER}>기타</option>
              {USER_EMOTICON_CHARACTERS.filter(item => item.id !== DEFAULT_USER_CHARACTER).map(item =>
                <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
            <label>주제<select aria-label="주제 분류" value={emoticonTheme} disabled={busy}
              onChange={event => setEmoticonTheme(event.target.value as EmoticonTheme)}>
              {EMOTICON_THEMES.map(item => <option key={item} value={item}>{item}</option>)}
            </select></label>
          </>}
          {target === 'library' && <>
            <label>분류<select aria-label="넣을 분류" value={category} disabled={busy} onChange={event => setCategory(event.target.value)}>
              <option value="">미분류</option>
              {categories.map(item => <option key={item} value={item}>{item}</option>)}
              <option value={NEW_CATEGORY}>새 분류…</option>
            </select></label>
            {category === NEW_CATEGORY && <label>새 분류<input aria-label="새 분류 이름" maxLength={40} value={newCategory} disabled={busy} onChange={event => setNewCategory(event.target.value)} /></label>}
          </>}
          <button className="primary" disabled={busy || !chosen.length || chosen.length > room || (target === 'library' && category === NEW_CATEGORY && !targetCategory)} onClick={() => { void add() }}>
            {chosen.length ? `${chosen.length}개 ${target === 'emoticons' ? '내 캐릭터에 추가' : '라이브러리에 추가'}` : '넣을 조각을 고르세요'}
          </button>
          {chosen.length > room && <small role="alert">{target === 'emoticons' ? '내 캐릭터는' : '라이브러리는'} 최대 100개입니다. {Math.max(0, room)}개까지 넣을 수 있습니다.</small>}
          {chosen.length > 1 && <small>{pieceNames(name, chosen.length)[0]} … _{chosen.length} 이름으로 들어갑니다.</small>}
        </fieldset>
      </div>
    </div>
  </section>
}
