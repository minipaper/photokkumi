import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { PhotoApi } from '../shared/model'
import { validUpdateState } from '../shared/update'
import { validAiModelProgress } from '../shared/ai-models'
import { validStudioDownloadProgress, validStudioRunProgress } from '../shared/ai-studio'
let closeCallback: ((requestId: string) => void) | null = null
let queuedClose: string | null = null
ipcRenderer.on('window:close-requested', (_event, requestId: unknown) => {
  if (typeof requestId !== 'string' || requestId.length !== 36) return
  if (closeCallback) closeCallback(requestId)
  else queuedClose = requestId
})
const droppedPaths = (files: File[]) => Array.from(files).slice(0, 200).map(file => { try { return webUtils.getPathForFile(file) } catch { return '' } }).filter(Boolean)
const api: PhotoApi = {
  onCloseRequested: callback => {
    closeCallback = callback
    if (queuedClose) { callback(queuedClose); queuedClose = null }
    return () => { if (closeCallback === callback) closeCallback = null }
  },
  resolveClose: request => ipcRenderer.invoke('window:resolve-close', request),
  listStickers: () => ipcRenderer.invoke('library:list'),
  importStickers: () => ipcRenderer.invoke('library:import'),
  setStickerReferences: (photoId, assetIds) => ipcRenderer.invoke('editor:references', photoId, assetIds),
  useSticker: id => ipcRenderer.invoke('library:use', id),
  updateSticker: (id, metadata) => ipcRenderer.invoke('library:update', id, metadata),
  deleteSticker: id => ipcRenderer.invoke('library:delete', id),
  backupLibrary: () => ipcRenderer.invoke('library:backup'),
  restoreLibrary: () => ipcRenderer.invoke('library:restore'),
  choosePicture: () => ipcRenderer.invoke('library:picture'),
  choosePhotos: () => ipcRenderer.invoke('photo:choose'),
  pastePhoto: () => ipcRenderer.invoke('photo:paste'),
  readPhoto: id => ipcRenderer.invoke('photo:read', id),
  prefetchPhotos: ids => ipcRenderer.invoke('photo:prefetch', ids),
  choosePhotoFolder: () => ipcRenderer.invoke('photo:folder'),
  // Only OS-backed File objects from a real drop resolve to a path; the renderer never sees or sends raw paths.
  importDroppedFiles: files => {
    const paths = droppedPaths(files)
    return paths.length ? ipcRenderer.invoke('photo:drop', paths) : Promise.resolve({ ok: false, error: '끌어 놓은 항목에서 파일을 찾지 못했습니다.' })
  },
  importDroppedStickers: files => {
    const paths = droppedPaths(files)
    return paths.length ? ipcRenderer.invoke('library:drop', paths) : Promise.resolve({ ok: false, error: '끌어 놓은 항목에서 파일을 찾지 못했습니다.' })
  },
  onPhotoProgress: callback => {
    const listener = (_event: unknown, value: unknown) => {
      const { done, total } = (value ?? {}) as { done?: unknown; total?: unknown }
      if (Number.isInteger(done) && Number.isInteger(total) && (done as number) >= 0 && (done as number) <= (total as number) && (total as number) <= 200) callback(done as number, total as number)
    }
    ipcRenderer.on('photo:progress', listener)
    return () => { ipcRenderer.removeListener('photo:progress', listener) }
  },
  removePhoto: id => ipcRenderer.invoke('photo:remove', id),
  getUpdateState: () => ipcRenderer.invoke('update:get'),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateState: callback => {
    const listener = (_event: unknown, state: unknown) => { if (validUpdateState(state)) callback(state) }
    ipcRenderer.on('update:state', listener)
    return () => { ipcRenderer.removeListener('update:state', listener) }
  },
  gifToolStatus: () => ipcRenderer.invoke('gif:tool-status'),
  locateGifTool: () => ipcRenderer.invoke('gif:tool-locate'),
  chooseGifTool: () => ipcRenderer.invoke('gif:tool-choose'),
  openVideo: () => ipcRenderer.invoke('gif:open-video'),
  loadVideo: id => ipcRenderer.invoke('gif:load-video', id),
  trackFrames: (id, start, end) => ipcRenderer.invoke('video:track-frames', id, start, end),
  createGif: (id, options, overlays) => ipcRenderer.invoke('gif:create', id, options, overlays),
  exportMp4: (id, options, overlays) => ipcRenderer.invoke('video:export-mp4', id, options, overlays),
  extractVideoFrame: (videoId, timeSec, crop = null) => ipcRenderer.invoke('video:extract-frame', videoId, timeSec, crop),
  cancelGif: () => ipcRenderer.invoke('gif:cancel'),
  onGifProgress: callback => {
    const listener = (_event: unknown, ratio: unknown) => { if (typeof ratio === 'number' && ratio >= 0 && ratio <= 1) callback(ratio) }
    ipcRenderer.on('gif:progress', listener)
    return () => { ipcRenderer.removeListener('gif:progress', listener) }
  },
  chooseOutputFolder: () => ipcRenderer.invoke('output:folder'),
  getOutputFolder: () => ipcRenderer.invoke('output:current'),
  getOutputSettings: () => ipcRenderer.invoke('output:get'),
  updateOutputSettings: output => ipcRenderer.invoke('output:update', output),
  saveImage: (request) => ipcRenderer.invoke('photo:save', request),
  saveThumbnail: request => ipcRenderer.invoke('thumb:save', request),
  saveCollage: request => ipcRenderer.invoke('collage:save', request),
  saveIllust: request => ipcRenderer.invoke('illust:save', request),
  copyIllustPrompt: request => ipcRenderer.invoke('illust:copy-prompt', request),
  pasteIllustResult: () => ipcRenderer.invoke('illust:paste'),
  savePhotoGif: request => ipcRenderer.invoke('collage:save-gif', request),
  saveMakerStickers: request => ipcRenderer.invoke('maker:save', request),
  addMakerStickers: request => ipcRenderer.invoke('maker:library', request),
  saveInfoCard: request => ipcRenderer.invoke('card:save', request),
  copyImage: png => ipcRenderer.invoke('clipboard:copy-image', png),
  listEmoticons: () => ipcRenderer.invoke('emoticons:list'),
  addEmoticons: (items, meta) => ipcRenderer.invoke('emoticons:add', meta ? { items, ...meta } : { items }),
  updateEmoticon: (id, metadata) => ipcRenderer.invoke('emoticons:update', id, metadata),
  readEmoticon: id => ipcRenderer.invoke('emoticons:read', id),
  deleteEmoticon: id => ipcRenderer.invoke('emoticons:delete', id),
  aiModelStatus: () => ipcRenderer.invoke('ai:model-status'),
  downloadAiModel: id => ipcRenderer.invoke('ai:model-download', id),
  cancelAiModelDownload: id => ipcRenderer.invoke('ai:model-cancel', id),
  deleteAiModel: id => ipcRenderer.invoke('ai:model-delete', id),
  onAiModelProgress: callback => {
    const listener = (_event: unknown, progress: unknown) => { if (validAiModelProgress(progress)) callback(progress) }
    ipcRenderer.on('ai:model-progress', listener)
    return () => { ipcRenderer.removeListener('ai:model-progress', listener) }
  },
  studioStatus: () => ipcRenderer.invoke('studio:status'),
  downloadStudio: () => ipcRenderer.invoke('studio:download'),
  cancelStudioDownload: () => ipcRenderer.invoke('studio:download-cancel'),
  deleteStudio: () => ipcRenderer.invoke('studio:delete'),
  onStudioDownloadProgress: callback => {
    const listener = (_event: unknown, progress: unknown) => { if (validStudioDownloadProgress(progress)) callback(progress) }
    ipcRenderer.on('studio:download-progress', listener)
    return () => { ipcRenderer.removeListener('studio:download-progress', listener) }
  },
  runStudio: request => ipcRenderer.invoke('studio:run', request),
  cancelStudioRun: () => ipcRenderer.invoke('studio:run-cancel'),
  onStudioRunProgress: callback => {
    const listener = (_event: unknown, progress: unknown) => { if (validStudioRunProgress(progress)) callback(progress) }
    ipcRenderer.on('studio:run-progress', listener)
    return () => { ipcRenderer.removeListener('studio:run-progress', listener) }
  },
  loadStudioDraft: () => ipcRenderer.invoke('studio:draft-load'),
  saveStudioDraft: draft => ipcRenderer.invoke('studio:draft-save', draft),
  clearStudioDraft: () => ipcRenderer.invoke('studio:draft-clear')
}
contextBridge.exposeInMainWorld('photokkumi', api)
