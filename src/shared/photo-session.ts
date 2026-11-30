import type { PhotoInfo } from './model'
import { emptyHistory, referencedAiLayers, referencedAssets, sceneAiLayerIds, type Scene, type SceneHistory } from './scene'
export type PhotoSortMode = 'name' | 'takenAt'
export interface PhotoSession { history: SceneHistory; checkpoint: Scene; dirty: boolean; saved: boolean; outputKey: string | null; savedFolder: string | null }
export function createPhotoSession(): PhotoSession {
  const history = emptyHistory()
  return { history, checkpoint: history.present, dirty: false, saved: false, outputKey: null, savedFolder: null }
}
export function editPhotoSession(session: PhotoSession, history: SceneHistory): PhotoSession {
  return { ...session, history, dirty: true }
}
export function savePhotoSession(session: PhotoSession, outputKey: string | null = null, savedFolder: string | null = null): PhotoSession {
  return { ...session, checkpoint: session.history.present, dirty: false, saved: true, outputKey, savedFolder }
}
export function discardPhotoSession(session: PhotoSession): PhotoSession {
  return { ...session, history: { present: session.checkpoint, past: [], future: [] }, dirty: false }
}
export function sessionAssets(session: PhotoSession): string[] {
  return [...new Set([...referencedAssets(session.history), ...session.checkpoint.stickers.map(item => item.assetId)])]
}
export function sessionAiLayers(session: PhotoSession): string[] {
  return [...new Set([...referencedAiLayers(session.history), ...sceneAiLayerIds(session.checkpoint)])]
}
export function isPhotoSaved(session: PhotoSession | undefined, currentOutputKey: string, currentOutputFolder: string | null): boolean {
  return !!session && !session.dirty && session.saved && session.outputKey === currentOutputKey && session.savedFolder === currentOutputFolder
}
export function reorderPhotos(photos: PhotoInfo[], fromId: string, toId: string): PhotoInfo[] {
  if (fromId === toId) return photos
  const fromIndex = photos.findIndex(item => item.id === fromId)
  const toIndex = photos.findIndex(item => item.id === toId)
  if (fromIndex < 0 || toIndex < 0) return photos
  const next = [...photos]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}
const comparePhotoName = (a: PhotoInfo, b: PhotoInfo) => a.name.localeCompare(b.name, 'ko', { numeric: true })
export function sortPhotos(photos: PhotoInfo[], mode: PhotoSortMode): PhotoInfo[] {
  const next = [...photos]
  if (mode === 'name') return next.sort(comparePhotoName)
  return next.sort((a, b) => {
    const timeA = a.exif?.takenAt
    const timeB = b.exif?.takenAt
    const hasA = typeof timeA === 'number' && Number.isFinite(timeA)
    const hasB = typeof timeB === 'number' && Number.isFinite(timeB)
    if (hasA && hasB) return timeA !== timeB ? timeA - timeB : comparePhotoName(a, b)
    if (hasA !== hasB) return hasA ? -1 : 1
    return comparePhotoName(a, b)
  })
}
