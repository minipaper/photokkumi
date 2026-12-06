import { useState, type DragEvent, type MutableRefObject } from 'react'
import type { PhotoInfo } from '../shared/model'
import type { PhotoSession, PhotoSortMode } from '../shared/photo-session'

export const PHOTO_DRAG_MIME = 'application/x-photokkumi-photo'

interface Props {
  photos: readonly PhotoInfo[]
  currentPhotoId: string | null
  photoIndex: number
  busy: boolean
  pendingPhoto: boolean
  outputLoaded: boolean
  outputError: string
  unsavedCount: number
  sortMode: PhotoSortMode | null
  draggingPhotoIdRef: MutableRefObject<string | null>
  getSession(id: string): PhotoSession
  getPhotoState(session: PhotoSession): string
  onSelectPhoto(id: string): void
  onRemovePhoto(id: string): void
  onSort(mode: PhotoSortMode): void
  onReorder(fromId: string, targetId: string): void
  onSaveAll(): void
}

export function PhotoFilmstrip({
  photos,
  currentPhotoId,
  photoIndex,
  busy,
  pendingPhoto,
  outputLoaded,
  outputError,
  unsavedCount,
  sortMode,
  draggingPhotoIdRef,
  getSession,
  getPhotoState,
  onSelectPhoto,
  onRemovePhoto,
  onSort,
  onReorder,
  onSaveAll
}: Props) {
  const [dragPhotoId, setDragPhotoId] = useState<string | null>(null)
  const [dropPhotoId, setDropPhotoId] = useState<string | null>(null)

  function handleDragStart(event: DragEvent, id: string) {
    if (busy || photos.length < 2) { event.preventDefault(); return }
    draggingPhotoIdRef.current = id
    setDragPhotoId(id)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData(PHOTO_DRAG_MIME, id)
  }
  function handleDragOver(event: DragEvent, id: string) {
    if (event.dataTransfer.files.length > 0) return
    if (busy || (!draggingPhotoIdRef.current && !Array.from(event.dataTransfer.types).includes(PHOTO_DRAG_MIME))) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    if (draggingPhotoIdRef.current !== id && dropPhotoId !== id) setDropPhotoId(id)
  }
  function handleDragLeave(id: string) {
    if (dropPhotoId === id) setDropPhotoId(null)
  }
  function handleDrop(event: DragEvent, targetId: string) {
    if (event.dataTransfer.files.length > 0) return
    const fromId = event.dataTransfer.getData(PHOTO_DRAG_MIME) || draggingPhotoIdRef.current
    if (busy || !fromId) return
    event.preventDefault()
    event.stopPropagation()
    draggingPhotoIdRef.current = null
    setDragPhotoId(null)
    setDropPhotoId(null)
    if (fromId !== targetId) onReorder(fromId, targetId)
  }
  function handleDragEnd() {
    draggingPhotoIdRef.current = null
    setDragPhotoId(null)
    setDropPhotoId(null)
  }

  return (
    <section className="photo-list" aria-label="사진 목록">
      <div className="photo-nav">
        <div className="photo-nav-row">
          <button className="icon nav" aria-label="이전 사진" disabled={busy || photoIndex <= 0} onClick={() => onSelectPhoto(photos[photoIndex - 1].id)}>‹</button>
          <h2>{photoIndex + 1} / {photos.length}</h2>
          <button className="icon nav" aria-label="다음 사진" disabled={busy || photoIndex >= photos.length - 1} onClick={() => onSelectPhoto(photos[photoIndex + 1].id)}>›</button>
        </div>
        <div className="photo-sort" role="group" aria-label="사진 정렬">
          <button type="button" className="sort-btn" disabled={busy || photos.length < 2} aria-pressed={sortMode === 'name'} title="파일 이름순 정렬" onClick={() => onSort('name')}>이름순</button>
          <button type="button" className="sort-btn" disabled={busy || photos.length < 2} aria-pressed={sortMode === 'takenAt'} title="EXIF 촬영 시각순 정렬" onClick={() => onSort('takenAt')}>촬영순</button>
        </div>
      </div>
      <div className="photo-strip">
        {photos.map((item, index) => {
          const session = getSession(item.id)
          const state = getPhotoState(session)
          const itemTitle = `${item.name}${item.exif?.takenAtText ? ` · ${item.exif.takenAtText}` : ''} · ${state}`
          return <div key={item.id} className="photo-cell">
            <button
              className={`photo-item${dragPhotoId === item.id ? ' is-dragging' : ''}${dropPhotoId === item.id ? ' is-drop-target' : ''}`}
              data-state={state}
              disabled={busy}
              draggable={!busy && photos.length > 1}
              aria-label={`사진 ${index + 1}: ${item.name}`}
              aria-pressed={currentPhotoId === item.id}
              onClick={() => onSelectPhoto(item.id)}
              onDragStart={event => handleDragStart(event, item.id)}
              onDragOver={event => handleDragOver(event, item.id)}
              onDragLeave={() => handleDragLeave(item.id)}
              onDrop={event => handleDrop(event, item.id)}
              onDragEnd={handleDragEnd}
              title={itemTitle}>
              <img src={item.thumbnail} alt="" width="80" height="60" loading="lazy" draggable={false} data-turn={session.history.present.turn}
                style={session.history.present.turn ? { transform: `rotate(${session.history.present.turn * 90}deg)` } : undefined} />
              <span>{index + 1}. {item.name}</span>
              <small>{state}</small>
            </button>
            <button className="photo-remove" disabled={busy || pendingPhoto} aria-label={`${item.name} 목록에서 제거`} title="목록에서 제거 (원본 파일은 유지)" onClick={() => onRemovePhoto(item.id)}>×</button>
          </div>
        })}
      </div>
      <div className="photo-batch">
        <button
          type="button"
          className="primary photo-save-all"
          disabled={busy || !outputLoaded || unsavedCount === 0 || !!outputError}
          title={unsavedCount > 0 ? `미저장 사진 ${unsavedCount}장을 순서대로 저장합니다` : '모든 사진이 저장되었습니다'}
          onClick={onSaveAll}>
          {unsavedCount > 0 ? `모두 저장 (${unsavedCount})` : '모두 저장'}
        </button>
      </div>
    </section>
  )
}
