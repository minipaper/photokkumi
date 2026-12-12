import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flattenQuad, flattenedSize, insetQuad, scaleQuad, validQuad, type Point, type Quad } from '../shared/homography'
import type { PhotoInfo } from '../shared/model'
import type { Rgba } from '../shared/picture-import'
import { paintRgba } from './cutout'
import { flattenPhoto, resized } from './studio-draw'

export function StudioDialog({ labelledBy, className, onClose, children }: { labelledBy: string; className: string; onClose(): void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => { dialog.current?.showModal() }, [])
  return <dialog ref={dialog} className={className} aria-labelledby={labelledBy} onCancel={event => { event.preventDefault(); onClose() }}>{children}</dialog>
}

/** One photo from those already open in the app, or from disk. */
export function PhotoPicker({ photos, openPhotos, onPick, onClose }: { photos: PhotoInfo[]; openPhotos(): Promise<string[]>; onPick(id: string): void; onClose(): void }) {
  const [notice, setNotice] = useState('')
  const open = async () => {
    setNotice('')
    try {
      const before = photos.length, ids = await openPhotos()
      if (ids[0]) onPick(ids[0])
      else if (before) setNotice('새로 연 사진이 없습니다. 이미 열린 사진은 아래에서 고르세요.')
    } catch (error) { setNotice(error instanceof Error ? error.message : '사진을 열 수 없습니다.') }
  }
  return <>
    <div className="cutout-head"><h2 id="studio-picker-title">사진 고르기</h2><button onClick={onClose}>닫기</button></div>
    <div className="studio-picker">
      <button className="add-photo" onClick={() => void open()}>＋ 사진 열기</button>
      {photos.map(photo => <button key={photo.id} aria-label={`사진: ${photo.name}`} title={photo.name} onClick={() => onPick(photo.id)}><img src={photo.thumbnail} alt="" /></button>)}
    </div>
    {notice && <p className="cutout-error" role="status">{notice}</p>}
  </>
}

const SOURCE_SIDE = 1000, PREVIEW_SIDE = 360
const CORNERS = ['왼쪽 위', '오른쪽 위', '오른쪽 아래', '왼쪽 아래'] as const
const clamp = (value: number) => Math.min(1, Math.max(0, value))

/** 책·상자: four corners on the photo, flattened to a straight front view. */
export function BookCorners({ photo, readPhoto, onUse, onOther, onClose }: { photo: PhotoInfo; readPhoto(id: string): Promise<ImageBitmap>; onUse(name: string, bitmap: ImageBitmap): void; onOther(): void; onClose(): void }) {
  const [quad, setQuad] = useState(() => insetQuad())
  const [source, setSource] = useState<Rgba | null>(null)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const stage = useRef<HTMLCanvasElement>(null)
  const preview = useRef<HTMLCanvasElement>(null)
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const valid = validQuad(scaleQuad(quad, photo.width, photo.height))

  useEffect(() => {
    let current = true
    void readPhoto(photo.id).then(bitmap => {
      const scale = Math.min(1, SOURCE_SIDE / Math.max(bitmap.width, bitmap.height))
      const small = resized(bitmap, { width: Math.max(1, Math.round(bitmap.width * scale)), height: Math.max(1, Math.round(bitmap.height * scale)) })
      bitmap.close()
      const canvas = stage.current
      if (current && canvas) {
        canvas.width = small.width; canvas.height = small.height
        const context = canvas.getContext('2d', { willReadFrequently: true })!
        context.drawImage(small, 0, 0)
        setSource({ data: context.getImageData(0, 0, small.width, small.height).data, width: small.width, height: small.height })
      }
      small.close()
    }).catch(value => { if (current) setError(value instanceof Error ? value.message : '사진을 읽을 수 없습니다.') })
    return () => { current = false }
  }, [photo.id, readPhoto])

  useEffect(() => {
    if (!source || !valid) return
    const frame = requestAnimationFrame(() => {
      const corners = scaleQuad(quad, source.width, source.height), size = flattenedSize(corners, PREVIEW_SIDE)
      if (preview.current) paintRgba(preview.current, flattenQuad(source, corners, size.width, size.height))
    })
    return () => cancelAnimationFrame(frame)
  }, [quad, source, valid])

  const place = (index: number, point: Point) => setQuad(current => current.map((corner, i) => i === index ? { x: clamp(point.x), y: clamp(point.y) } : corner) as Quad)
  const drag = (index: number, event: { clientX: number; clientY: number }) => {
    const area = stage.current!.getBoundingClientRect()
    place(index, { x: (event.clientX - area.left) / area.width, y: (event.clientY - area.top) / area.height })
  }
  const use = async () => {
    setError(''); setWorking(true)
    try {
      const bitmap = await readPhoto(photo.id)
      const flat = await flattenPhoto(bitmap, scaleQuad(quad, bitmap.width, bitmap.height))
      if (live.current) onUse(photo.name, flat); else flat.close()
    } catch (value) { if (live.current) { setError(value instanceof Error ? value.message : '사진을 펴지 못했습니다.'); setWorking(false) } }
  }
  const points = quad.map(({ x, y }) => `${x * 100},${y * 100}`).join(' ')
  return <div className="cutout-import">
    <div className="cutout-head"><h2 id="studio-corners-title">모서리 맞추기</h2><button onClick={onClose}>닫기</button></div>
    <div className="cutout-panes">
      <figure>
        <div className="cutout-frame">
          <div className="studio-corners" hidden={!source}>
            <canvas ref={stage} />
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polygon points={points} /></svg>
            {quad.map((corner, index) => <button key={CORNERS[index]} className="studio-corner" aria-label={`${CORNERS[index]} 모서리`} disabled={working} style={{ left: `${corner.x * 100}%`, top: `${corner.y * 100}%` }}
              onPointerDown={event => { if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId) }}
              onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) drag(index, event) }}
              onKeyDown={event => {
                const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
                if (!direction) return
                event.preventDefault()
                const step = event.shiftKey ? 0.02 : 0.002
                place(index, { x: corner.x + direction[0] * step, y: corner.y + direction[1] * step })
              }} />)}
          </div>
          {!source && !error && <span className="cutout-placeholder">사진을 불러오는 중…</span>}
        </div>
        <figcaption>네 점을 책이나 상자의 모서리로 끌어다 놓으세요</figcaption>
      </figure>
      <figure>
        <div className="cutout-frame"><canvas ref={preview} role="img" aria-label="정면으로 편 모습" hidden={!source || !valid} />
          {source && !valid && <span className="cutout-placeholder">점의 순서가 엇갈렸습니다. 네 점을 각 모서리에 놓으세요.</span>}</div>
        <figcaption>정면으로 편 모습</figcaption>
      </figure>
    </div>
    <div className="cutout-actions studio-corner-actions">
      <button disabled={working} onClick={onOther}>다른 사진</button>
      <button className="primary" disabled={!source || !valid || working} onClick={() => void use()}>{working ? '펴는 중…' : '제품으로 쓰기'}</button>
    </div>
    {error && <p className="cutout-error" role="alert">{error}</p>}
  </div>
}
