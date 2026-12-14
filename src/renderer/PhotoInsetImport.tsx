import { useEffect, useRef, useState } from 'react'
import { DEFAULT_INSET, INSET_SHAPES, INSET_SHAPE_LABELS, MAX_INSET_CAPTION, planPhotoInset, type InsetShape, type PhotoInsetOptions } from '../shared/photo-inset'
import type { PhotoInfo } from '../shared/model'
import type { Rgba } from '../shared/picture-import'
import { drawPhotoInset, renderPhotoInsetRgba } from './photo-inset'
import { ensureFont } from './text'
import { ColorField } from './TextPanel'

export interface PhotoInsetItem { photoName: string; shape: InsetShape; image: Rgba }
interface Props {
  photos: PhotoInfo[]
  disabled: boolean
  readPhoto(id: string): Promise<ImageBitmap>
  openPhotos(): Promise<string[]>
  onInsert(item: PhotoInsetItem): Promise<void>
  onClose(): void
}

const BORDER_SWATCHES: [string, string][] = [
  ['#ffffff', '흰색'],
  ['#fff3c4', '연노랑'],
  ['#ffe1ed', '연분홍'],
  ['#222222', '검정']
]

/** 원형·둥근 사각·폴라로이드 서브 사진 넣기: pick a photo, adjust frame/crop, insert onto the thumbnail canvas. */
export function PhotoInsetImport({ photos, disabled, readPhoto, openPhotos, onInsert, onClose }: Props) {
  const [selected, setSelected] = useState<string | null>(() => photos[0]?.id ?? null)
  const [options, setOptions] = useState<PhotoInsetOptions>(DEFAULT_INSET)
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null)
  const [loading, setLoading] = useState(false)
  const [inserting, setInserting] = useState(false)
  const [error, setError] = useState('')
  const preview = useRef<HTMLCanvasElement>(null)
  const bitmapRef = useRef<ImageBitmap | null>(null)

  // Keep selection valid if the photo list changes.
  useEffect(() => {
    const ids = new Set(photos.map(item => item.id))
    setSelected(current => current && ids.has(current) ? current : (photos[0]?.id ?? null))
  }, [photos])

  // Decode the selected photo (and release the previous bitmap cleanly).
  useEffect(() => {
    if (!selected) {
      bitmapRef.current?.close(); bitmapRef.current = null
      setBitmap(null); return
    }
    let alive = true
    setLoading(true); setError('')
    void readPhoto(selected).then(loaded => {
      if (!alive) { loaded.close(); return }
      bitmapRef.current?.close()
      bitmapRef.current = loaded
      setBitmap(loaded)
    }).catch(value => {
      if (alive) setError(value instanceof Error ? value.message : '사진을 불러오지 못했습니다.')
    }).finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [selected, readPhoto])

  useEffect(() => () => { bitmapRef.current?.close(); bitmapRef.current = null }, [])

  // Redraw live preview whenever bitmap or options change.
  useEffect(() => {
    const canvas = preview.current
    if (!canvas || !bitmap) return
    let alive = true
    const draw = () => {
      if (!alive) return
      const plan = planPhotoInset(options)
      canvas.width = plan.canvasWidth; canvas.height = plan.canvasHeight
      const context = canvas.getContext('2d')
      if (context) drawPhotoInset(context, bitmap, options)
    }
    if (options.shape === 'polaroid' && options.caption.trim()) void ensureFont('pretendard', true).then(draw)
    else draw()
    return () => { alive = false }
  }, [bitmap, options])

  const patch = (next: Partial<PhotoInsetOptions>) => setOptions(current => ({ ...current, ...next }))
  const openMore = async () => {
    setError('')
    try {
      const added = await openPhotos()
      if (added[0]) setSelected(added[0])
    } catch (value) { setError(value instanceof Error ? value.message : '사진을 열지 못했습니다.') }
  }
  const insert = async () => {
    const info = photos.find(item => item.id === selected)
    if (!bitmap || !info) return
    setError(''); setInserting(true)
    try {
      const image = await renderPhotoInsetRgba(bitmap, options)
      await onInsert({ photoName: info.name, shape: options.shape, image })
    } catch (value) { setError(value instanceof Error ? value.message : '사진 액자를 넣지 못했습니다.') }
    finally { setInserting(false) }
  }

  const busy = disabled || inserting
  return <div className="cutout-import inset-import">
    <div className="cutout-head">
      <h2 id="inset-title">원형·액자 사진 넣기</h2>
      <button disabled={inserting} onClick={onClose}>닫기</button>
    </div>
    <div className="cutout-photos" role="group" aria-label="액자에 넣을 사진">
      <button className="add-photo" disabled={busy} onClick={() => void openMore()} title="사진 파일을 골라 목록에 더합니다">＋ 사진 열기</button>
      {photos.map(item => <button key={item.id} className="cutout-cell" disabled={busy} aria-pressed={selected === item.id}
        aria-label={`액자 사진: ${item.name}`} title={item.name} onClick={() => setSelected(item.id)}>
        <img src={item.thumbnail} alt="" />
      </button>)}
    </div>
    <div className="inset-body">
      <div className="cutout-frame checker inset-preview">
        <canvas ref={preview} hidden={!bitmap || loading} aria-label="사진 액자 미리보기" />
        {(!bitmap || loading) && <span className="cutout-placeholder">{loading ? '사진을 불러오는 중…' : '위에서 사진을 고르거나 사진 열기를 눌러 주세요.'}</span>}
      </div>
      <div className="inset-controls">
        <div className="segmented three" role="radiogroup" aria-label="액자 모양">
          {INSET_SHAPES.map(shape => <button key={shape} role="radio" aria-checked={options.shape === shape} disabled={busy}
            onClick={() => patch({ shape })}>{INSET_SHAPE_LABELS[shape]}</button>)}
        </div>
        <div className="region-fields text-fields">
          <label>확대
            <input type="range" aria-label="액자 사진 확대" min="100" max="300" step="1" disabled={busy || !bitmap} value={options.zoom}
              onChange={e => patch({ zoom: e.target.valueAsNumber })} />
            <span className="slider-value">{options.zoom}%</span>
          </label>
          <label>좌우 위치
            <input type="range" aria-label="액자 좌우 위치" min="0" max="100" step="1" disabled={busy || !bitmap} value={options.focusX}
              onChange={e => patch({ focusX: e.target.valueAsNumber })} />
            <span className="slider-value">{options.focusX}</span>
          </label>
          <label>위아래 위치
            <input type="range" aria-label="액자 위아래 위치" min="0" max="100" step="1" disabled={busy || !bitmap} value={options.focusY}
              onChange={e => patch({ focusY: e.target.valueAsNumber })} />
            <span className="slider-value">{options.focusY}</span>
          </label>
          <label>테두리
            <input type="range" aria-label="액자 테두리 두께" min="0" max="40" step="1" disabled={busy} value={options.borderWidth}
              onChange={e => patch({ borderWidth: e.target.valueAsNumber })} />
            <span className="slider-value">{options.borderWidth}</span>
          </label>
        </div>
        <div className="inset-border-row" role="group" aria-label="테두리 색과 그림자">
          <div className="inset-swatches">
            {BORDER_SWATCHES.map(([color, label]) => <button key={color} type="button" className="swatch" aria-label={`테두리 색: ${label}`}
              aria-pressed={options.borderColor.toLowerCase() === color} disabled={busy} style={{ background: color }} onClick={() => patch({ borderColor: color })} />)}
            <ColorField label="테두리 색 직접 고르기" value={options.borderColor} disabled={busy} onLive={borderColor => patch({ borderColor })} onCommit={() => undefined} />
          </div>
          <label className="check"><input type="checkbox" checked={options.shadow} disabled={busy} onChange={e => patch({ shadow: e.target.checked })} />그림자</label>
        </div>
        {options.shape === 'polaroid' && <label className="inset-caption-row">하단 문구
          <input type="text" aria-label="폴라로이드 하단 문구" maxLength={MAX_INSET_CAPTION} placeholder="예: B1 캡슐팡" disabled={busy}
            value={options.caption} onChange={e => patch({ caption: e.target.value.slice(0, MAX_INSET_CAPTION) })} />
        </label>}
      </div>
    </div>
    <div className="cutout-actions">
      <button disabled={inserting} onClick={onClose}>취소</button>
      <button className="primary" disabled={busy || !bitmap || loading} onClick={() => void insert()}>{inserting ? '넣는 중…' : '썸네일에 넣기'}</button>
    </div>
    {error && <p className="cutout-error" role="alert">{error}</p>}
  </div>
}
