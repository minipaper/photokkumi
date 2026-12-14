import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MutableRefObject, type PointerEvent } from 'react'
import type { ExtractedFrameResult, PhotoInfo } from '../shared/model'
import type { ToolStatus } from '../shared/gif'
import {
  COLLAGE_BACKGROUNDS, COLLAGE_LAYOUTS, COLLAGE_WIDTHS, DEFAULT_AFTER_LABEL, DEFAULT_BEFORE_LABEL, DEFAULT_COLLAGE,
  LAYOUT_GROUPS, MAX_COMPARE_LABEL, MAX_GAP, MAX_RADIUS, MAX_ZOOM, STACK_MAX, arrangeCells, cellCount, compareLabels, isStack,
  layoutById, layoutGroupOf, layoutsInGroup, panView, placePhoto, planCollage, removeCell, swapCells, updateView, validCollageOptions, zoomView,
  type CellView, type CollageCell, type CollageLayoutId, type CollageOptions, type CollagePlan, type LayoutGroupId, type Size
} from '../shared/collage'
import { LAYOUT_STYLE_NAMES } from '../shared/collage-layouts'
import {
  DEFAULT_PHOTO_GIF, PHOTO_GIF_ASPECTS, PHOTO_GIF_DELAYS, PHOTO_GIF_MAX_PHOTOS, PHOTO_GIF_MIN_PHOTOS,
  PHOTO_GIF_WIDTHS, WIPE_FRAME_COUNT, WIPE_SPEEDS, photoGifSize, validPhotoGifOptions, wipeFps, wipeProgress, withGifDefaults,
  type PhotoGifAspect, type PhotoGifDelay, type PhotoGifMode, type PhotoGifOptions, type PhotoGifWidth
} from '../shared/photo-gif'
import {
  cellPath, drawBeforeAfterOverlay, drawCell, drawCoverFrame, drawWipeFrame,
  renderCollage, renderStopmotionFrames, renderWipeFrames, type CollageSource
} from './collage-draw'
import { FontSelect } from './MakerExtraPanels'
import { loadPref, savePref } from './remember'
import { ensureFont } from './text'
import { ColorField } from './TextPanel'

export interface CollageOutputState { canSave: boolean; canCopy: boolean; canSendToThumb: boolean; saving: boolean; copying: boolean; sendingToThumb: boolean; loading: boolean; saveLabel: string }
interface Props {
  active: boolean
  photos: PhotoInfo[]
  outputFolder: string | null
  /** Identity of a photo's current edits; a different value means its preview is out of date. */
  editsOf(id: string): unknown
  /** Quarter turns of a photo, for its strip thumbnail. */
  turnOf(id: string): number | undefined
  /** The photo as the editor would save it (edits applied, original resolution). The caller closes the bitmap. */
  renderPhoto(id: string): Promise<ImageBitmap>
  actionsRef?: MutableRefObject<{ save(): void; copy(): void; sendToThumb(): void }>
  onOutputChange?(state: CollageOutputState): void
  onSendToThumb?(result: ExtractedFrameResult): void | Promise<void>
  onSaved(folderLabel: string): void
  onStatus(text: string): void
  onError(text: string): void
  onBusyChange(busy: boolean): void
}
type CollageTab = 'collage' | 'gif'
const OPTIONS_KEY = 'pk.collage'
const GIF_OPTIONS_KEY = 'pk.photoGif'
/** Long edge of the cached preview copy of each photo. */
const PREVIEW_EDGE = 1200
const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent)
const formatBytes = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`
interface Cached extends CollageSource { edits: unknown }

/** Visual middle of a cell: its polygon's vertex average (inside a convex cell), else the box centre. */
function cellMiddle(plan: CollagePlan, index: number) {
  const shape = plan.shapes?.[index], rect = plan.cells[index]
  if (!shape) return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  return { x: shape.reduce((sum, point) => sum + point.x, 0) / shape.length, y: shape.reduce((sum, point) => sum + point.y, 0) / shape.length }
}
/** Small pictogram of a layout, drawn from its real plan. */
function LayoutIcon({ layout, size: box = 20 }: { layout: CollageLayoutId; size?: number }) {
  const plan = planCollage({ layout, width: 240, gap: 24, margin: false, radius: 0 }, [{ width: 10, height: 4 }, { width: 10, height: 4 }, { width: 10, height: 4 }])
  const size = Math.max(plan.width, plan.height)
  const midX = plan.width / 2, midY = plan.height / 2
  return <svg width={box} height={box} viewBox={`${(plan.width - size) / 2} ${(plan.height - size) / 2} ${size} ${size}`} aria-hidden="true">
    {plan.cells.map((cell, index) => plan.shapes
      ? <polygon key={index} points={plan.shapes[index].map(point => `${point.x},${point.y}`).join(' ')} fill="currentColor" fillOpacity={index ? 0.55 : 0.9} />
      : <rect key={index} x={cell.x} y={cell.y} width={cell.width} height={cell.height} rx="14" fill="currentColor" fillOpacity={index ? 0.55 : 0.9} />)}
    {layout === 'before-after' && <>
      <line x1={midX} y1={0} x2={midX} y2={plan.height} stroke="currentColor" strokeWidth="14" />
      <circle cx={midX} cy={midY} r="28" fill="currentColor" />
    </>}
  </svg>
}

export function CollageMaker({ active, photos, outputFolder, editsOf, turnOf, renderPhoto, actionsRef, onOutputChange, onSendToThumb, onSaved, onStatus, onError, onBusyChange }: Props) {
  const api = window.photokkumi
  const [tab, setTab] = useState<CollageTab>('collage')
  const [options, setOptions] = useState<CollageOptions>(() => loadPref(OPTIONS_KEY, DEFAULT_COLLAGE, validCollageOptions))
  const [gifOptions, setGifOptions] = useState<PhotoGifOptions>(() => withGifDefaults(loadPref(GIF_OPTIONS_KEY, DEFAULT_PHOTO_GIF, validPhotoGifOptions)))
  const [cells, setCells] = useState<CollageCell[]>([])
  const [selected, setSelected] = useState<number | null>(null)
  const [swapFrom, setSwapFrom] = useState<number | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerGroup, setPickerGroup] = useState<LayoutGroupId>('4')
  const [gifIds, setGifIds] = useState<string[]>([])
  const [wipePair, setWipePair] = useState<[string | null, string | null]>([null, null])
  const [wipeSlot, setWipeSlot] = useState<0 | 1>(0)
  const [gifPlaying, setGifPlaying] = useState(true)
  const [gifFrame, setGifFrame] = useState(0)
  const [tool, setTool] = useState<ToolStatus | null>(null)
  const [toolBusy, setToolBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [work, setWork] = useState<'save' | 'copy' | 'thumb' | null>(null)
  const [, setVersion] = useState(0)
  const saving = work === 'save'
  const copying = work === 'copy'
  const sendingToThumb = work === 'thumb'
  const busy = loading || work !== null
  useEffect(() => { onBusyChange(busy) }, [busy, onBusyChange])
  useEffect(() => { savePref(OPTIONS_KEY, options) }, [options])
  useEffect(() => { savePref(GIF_OPTIONS_KEY, gifOptions) }, [gifOptions])
  const change = (patch: Partial<CollageOptions>) => setOptions(current => ({ ...current, ...patch }))
  const changeGif = (patch: Partial<PhotoGifOptions>) => setGifOptions(current => ({ ...current, ...patch }))

  // Check ffmpeg when the user opens the 움짤 GIF tab (does not lock photo editing).
  useEffect(() => {
    if (!active || tab !== 'gif' || tool !== null || toolBusy) return
    let cancelled = false
    setToolBusy(true)
    void api.gifToolStatus().then(result => {
      if (cancelled) return
      if (result.ok) setTool(result.value)
      else onError(result.error)
    }).finally(() => { if (!cancelled) setToolBusy(false) })
    return () => { cancelled = true }
  }, [active, tab, tool, toolBusy, api, onError])

  // Cells follow the layout and the photo list: placed photos stay, removed ones leave, empty cells take unused photos.
  const photoIds = useMemo(() => photos.map(item => item.id), [photos])
  useEffect(() => {
    if (!active) return
    setCells(current => arrangeCells(current, options.layout, photoIds))
    setSelected(current => current !== null && current < cellCount(options.layout, STACK_MAX) ? current : null)
    setSwapFrom(null)
  }, [active, options.layout, photoIds])

  // Keep stopmotion list and wipe pair synced with the opened photo list.
  useEffect(() => {
    if (!active) return
    const valid = new Set(photoIds)
    setGifIds(current => {
      const kept = current.filter(id => valid.has(id))
      if (kept.length) return kept
      return photoIds.slice(0, PHOTO_GIF_MAX_PHOTOS)
    })
    setWipePair(current => {
      let [a, b] = current
      if (a && !valid.has(a)) a = null
      if (b && !valid.has(b)) b = null
      if (!a) a = photoIds.find(id => id !== b) ?? photoIds[0] ?? null
      if (!b) b = photoIds.find(id => id !== a) ?? photoIds[1] ?? null
      return [a, b]
    })
  }, [active, photoIds])

  // Preview copies of the edited photos, redrawn when a photo's edits change. One at a time: reading photos shares main's lock.
  const cache = useRef(new Map<string, Cached>())
  const failed = useRef(new Map<string, unknown>())
  const pumping = useRef(false)
  const wanted = useRef<string[]>([])
  const latest = useRef({ editsOf, renderPhoto, onError })
  latest.current = { editsOf, renderPhoto, onError }
  const stale = (id: string) => { const entry = cache.current.get(id); return (!entry || entry.edits !== latest.current.editsOf(id)) && failed.current.get(id) !== latest.current.editsOf(id) }
  const pump = useCallback(async () => {
    if (pumping.current) return
    pumping.current = true; setLoading(true)
    try {
      for (let id = wanted.current.find(stale); id; id = wanted.current.find(stale)) {
        const edits = latest.current.editsOf(id)
        try {
          const full = await latest.current.renderPhoto(id)
          const width = full.width, height = full.height, ratio = Math.min(1, PREVIEW_EDGE / Math.max(width, height))
          let bitmap = full
          if (ratio < 1) {
            try { bitmap = await createImageBitmap(full, { resizeWidth: Math.max(1, Math.round(width * ratio)), resizeHeight: Math.max(1, Math.round(height * ratio)), resizeQuality: 'high' }) }
            finally { full.close() }
          }
          cache.current.get(id)?.bitmap.close()
          cache.current.set(id, { edits, bitmap, width, height })
          failed.current.delete(id)
        } catch (error) {
          failed.current.set(id, edits)
          latest.current.onError(error instanceof Error ? error.message : '사진을 불러오지 못했습니다.')
        }
        setVersion(value => value + 1)
      }
    } finally { pumping.current = false; setLoading(false) }
  }, [])
  useEffect(() => {
    const activeIds = tab === 'collage'
      ? cells.map(cell => cell.photoId)
      : gifOptions.mode === 'wipe' ? wipePair : gifIds
    wanted.current = [...new Set(activeIds.filter((id): id is string => !!id))]
    // Only photos referenced by the active tab keep a preview copy.
    for (const [id, entry] of cache.current) if (!wanted.current.includes(id)) { entry.bitmap.close(); cache.current.delete(id) }
    if (active) void pump()
  }, [active, tab, cells, gifOptions.mode, gifIds, wipePair, pump])
  useEffect(() => () => { for (const entry of cache.current.values()) entry.bitmap.close(); cache.current.clear() }, [])

  // Real (edited) photo sizes for the stack; the photo's opened size stands in until its preview is ready.
  const sizeOf = (id: string | null): Size => {
    const entry = id ? cache.current.get(id) : undefined
    if (entry) return entry
    const info = photos.find(item => item.id === id)
    if (!info) return { width: 4, height: 3 }
    return (turnOf(info.id) ?? 0) % 2 ? { width: info.height, height: info.width } : info
  }
  let plan: CollagePlan | null = null, planError = ''
  try { if (cells.length) plan = planCollage(options, options.layout === 'stack' ? cells.map(cell => sizeOf(cell.photoId)) : []) }
  catch (error) { planError = error instanceof Error ? error.message : '합칠 수 없습니다.' }

  // Preview stage sizing (shared by both tabs).
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const gifCanvas = useRef<HTMLCanvasElement>(null)
  const [room, setRoom] = useState<Size>({ width: 1, height: 1 })
  useEffect(() => {
    const node = stage.current
    if (!node) return
    const observer = new ResizeObserver(() => setRoom({ width: node.clientWidth, height: node.clientHeight }))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const scale = plan ? Math.min(1, Math.max(1, room.width - 32) / plan.width, Math.max(1, room.height - 32) / plan.height) : 1
  const compare = compareLabels(options)
  const gifCompare = compareLabels(gifOptions)
  const gifSize = photoGifSize(gifOptions.width, gifOptions.aspect)
  // Label fonts are bundled files loaded on first use; redraw the previews once they are ready.
  const [, setFontsReady] = useState(0)
  useEffect(() => {
    let live = true
    void Promise.all([ensureFont(compare.font, true), ensureFont(gifCompare.font, true)]).catch(() => undefined)
      .then(() => { if (live) setFontsReady(tick => tick + 1) })
    return () => { live = false }
  }, [compare.font, gifCompare.font])
  const gifScale = Math.min(1, Math.max(1, room.width - 32) / gifSize.width, Math.max(1, room.height - 32) / gifSize.height)

  // Draw collage preview canvas.
  useEffect(() => {
    if (tab !== 'collage') return
    const node = canvas.current, context = node?.getContext('2d')
    if (!node || !context || !plan) return
    const ratio = window.devicePixelRatio || 1
    node.width = Math.max(1, Math.round(plan.width * scale * ratio)); node.height = Math.max(1, Math.round(plan.height * scale * ratio))
    context.setTransform(scale * ratio, 0, 0, scale * ratio, 0, 0)
    context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high'
    context.fillStyle = options.background
    context.fillRect(0, 0, plan.width, plan.height)
    plan.cells.forEach((rect, index) => {
      const cell = cells[index], entry = cell?.photoId ? cache.current.get(cell.photoId) : undefined
      if (entry && cell) { drawCell(context, rect, entry, cell.view, plan.radius, plan.shapes?.[index]); return }
      cellPath(context, rect, plan.radius, plan.shapes?.[index])
      context.fillStyle = '#c9ced8'; context.fill()
      context.fillStyle = '#6b7280'; context.font = `${Math.round(28 / scale)}px system-ui, sans-serif`; context.textAlign = 'center'; context.textBaseline = 'middle'
      const middle = cellMiddle(plan, index)
      context.fillText(cell?.photoId ? '…' : '+', middle.x, middle.y)
    })
    if (options.layout === 'before-after') drawBeforeAfterOverlay(context, plan, compare)
  })

  // Animate GIF preview frame counter.
  const gifReady = gifOptions.mode === 'stopmotion' ? gifIds.length >= PHOTO_GIF_MIN_PHOTOS : !!(wipePair[0] && wipePair[1])
  const gifTotalFrames = gifOptions.mode === 'stopmotion' ? Math.max(1, gifIds.length) : WIPE_FRAME_COUNT
  useEffect(() => { setGifFrame(0) }, [gifOptions.mode, gifIds.length, wipePair[0], wipePair[1]])
  useEffect(() => {
    if (!active || tab !== 'gif' || !gifPlaying || !gifReady || work !== null || (tool && !tool.found)) return
    const intervalMs = gifOptions.mode === 'stopmotion' ? gifOptions.delayMs : Math.round(1000 / wipeFps(gifOptions.wipeSpeed))
    const timer = window.setInterval(() => setGifFrame(current => (current + 1) % gifTotalFrames), intervalMs)
    return () => window.clearInterval(timer)
  }, [active, tab, gifPlaying, gifReady, gifOptions.mode, gifOptions.delayMs, gifOptions.wipeSpeed, gifTotalFrames, work, tool])

  // Draw live GIF animation preview canvas.
  useEffect(() => {
    if (tab !== 'gif' || !gifReady || (tool && !tool.found)) return
    const node = gifCanvas.current, context = node?.getContext('2d')
    if (!node || !context) return
    const ratio = window.devicePixelRatio || 1
    node.width = Math.max(1, Math.round(gifSize.width * gifScale * ratio))
    node.height = Math.max(1, Math.round(gifSize.height * gifScale * ratio))
    context.setTransform(gifScale * ratio, 0, 0, gifScale * ratio, 0, 0)
    context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high'
    context.fillStyle = '#111827'
    context.fillRect(0, 0, gifSize.width, gifSize.height)
    if (gifOptions.mode === 'stopmotion') {
      const id = gifIds[gifFrame % gifIds.length]
      const entry = id ? cache.current.get(id) : undefined
      if (entry) { drawCoverFrame(context, gifSize, entry); return }
    } else {
      const before = wipePair[0] ? cache.current.get(wipePair[0]) : undefined
      const after = wipePair[1] ? cache.current.get(wipePair[1]) : undefined
      if (before && after) {
        drawWipeFrame(context, gifSize, before, after, wipeProgress(gifFrame, WIPE_FRAME_COUNT), gifCompare)
        return
      }
    }
    context.fillStyle = '#9ca3af'
    context.font = `${Math.round(24 / gifScale)}px system-ui, sans-serif`
    context.textAlign = 'center'; context.textBaseline = 'middle'
    context.fillText('…', gifSize.width / 2, gifSize.height / 2)
  })

  // Drag inside a cell pans its photo; the wheel zooms it.
  const drag = useRef<{ index: number; x: number; y: number; view: CellView; pointer: number } | null>(null)
  const sourceSize = (index: number) => { const id = cells[index]?.photoId; return id ? cache.current.get(id) : undefined }
  const pickCell = (index: number) => {
    if (swapFrom !== null) {
      if (swapFrom !== index) { setCells(current => swapCells(current, swapFrom, index)); onStatus(`${swapFrom + 1}번과 ${index + 1}번 칸을 바꿨습니다.`) }
      setSwapFrom(null); setSelected(index); return
    }
    setSelected(index)
  }
  const pointerDown = (index: number, event: PointerEvent<HTMLButtonElement>) => {
    if (busy || event.button !== 0) return
    pickCell(index)
    const cell = cells[index]
    if (!cell || swapFrom !== null) return
    drag.current = { index, x: event.clientX, y: event.clientY, view: cell.view, pointer: event.pointerId }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const pointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current, source = current && sourceSize(current.index)
    if (!current || current.pointer !== event.pointerId || !source || !plan) return
    const next = panView(current.view, source, plan.cells[current.index], (event.clientX - current.x) / scale, (event.clientY - current.y) / scale)
    setCells(cellsNow => updateView(cellsNow, current.index, next))
  }
  const pointerUp = (event: PointerEvent<HTMLButtonElement>) => { if (drag.current?.pointer === event.pointerId) drag.current = null }
  const setZoom = (index: number, zoom: number) => {
    const cell = cells[index]
    if (!cell) return
    setCells(current => updateView(current, index, zoomView(cell.view, zoom)))
  }
  const cellKey = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    const source = sourceSize(index), step = event.shiftKey ? 50 : 10
    const offset: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
    if (offset[event.key] && source && plan) {
      event.preventDefault()
      setCells(current => updateView(current, index, panView(current[index].view, source, plan.cells[index], ...offset[event.key])))
    } else if (event.key === '+' || event.key === '=') { event.preventDefault(); setZoom(index, cells[index].view.zoom * 1.1) }
    else if (event.key === '-') { event.preventDefault(); setZoom(index, cells[index].view.zoom / 1.1) }
    else if (event.key === 'Escape') { setSwapFrom(null); setSelected(null) }
  }

  const choosePhoto = (id: string) => {
    if (busy) return
    if (tab === 'collage') {
      const placed = placePhoto(cells, options.layout, selected, id)
      if (!placed) { onStatus(options.layout === 'stack' ? `세로 이어붙이기는 ${STACK_MAX}장까지입니다.` : '바꿀 칸을 먼저 누르세요.'); return }
      setCells(placed.cells); setSelected(placed.index); setSwapFrom(null)
      return
    }
    if (gifOptions.mode === 'stopmotion') {
      setGifIds(current => {
        if (current.includes(id)) return current.filter(item => item !== id)
        if (current.length >= PHOTO_GIF_MAX_PHOTOS) { onStatus(`스톱모션 GIF는 최대 ${PHOTO_GIF_MAX_PHOTOS}장까지 선택할 수 있습니다.`); return current }
        return [...current, id]
      })
      return
    }
    setWipePair(current => {
      const next: [string | null, string | null] = [current[0], current[1]]
      next[wipeSlot] = id
      return next
    })
    setWipeSlot(current => current === 0 ? 1 : 0)
  }

  const missing = cells.some(cell => !cell.photoId)
  const canSaveCollage = !busy && !!plan && !missing && photos.length > 0
  const canSaveGif = !busy && !toolBusy && !!tool?.found && gifReady && photos.length >= 2
  const canSave = tab === 'collage' ? canSaveCollage : canSaveGif
  const canCopy = tab === 'collage' ? canSaveCollage : false
  const canSendToThumb = canCopy
  const saveLabel = tab === 'gif' ? 'GIF로 저장' : '합친 사진 저장'

  const loadFullSource = async (id: string): Promise<CollageSource> => {
    const bitmap = await renderPhoto(id)
    return { bitmap, width: bitmap.width, height: bitmap.height }
  }

  const save = async () => {
    if (tab === 'gif') {
      if (!canSaveGif) return
      setWork('save'); onError('')
      try {
        onStatus('움짤 GIF를 만드는 중…')
        const firstPhotoId = gifOptions.mode === 'stopmotion' ? gifIds[0] : wipePair[0]!
        const rendered = gifOptions.mode === 'stopmotion'
          ? await renderStopmotionFrames(gifSize, gifIds, gifOptions.delayMs, loadFullSource)
          : await ensureFont(gifCompare.font, true).then(() => renderWipeFrames(gifSize, wipePair[0]!, wipePair[1]!, gifCompare, loadFullSource, gifOptions.wipeSpeed))
        const result = await api.savePhotoGif({ firstPhotoId, mode: gifOptions.mode, fps: rendered.fps, frames: rendered.frames })
        if (!result.ok) throw new Error(result.error)
        if (!result.value) { onStatus('저장이 취소되었습니다.'); return }
        onSaved(result.value.folderLabel)
        onStatus(`움짤 GIF 저장 완료 · ${result.value.name} · ${formatBytes(result.value.bytes)}`)
      } catch (error) { onStatus(''); onError(error instanceof Error ? error.message : '움짤 GIF를 저장하지 못했습니다.') }
      finally { setWork(null) }
      return
    }
    if (!canSaveCollage || !plan) return
    setWork('save'); onError('')
    try {
      onStatus('합친 사진을 만드는 중…')
      await ensureFont(compare.font, true)
      const png = await renderCollage(plan, options.background, cells, loadFullSource, options.layout === 'before-after' ? compare : undefined)
      const result = await api.saveCollage({ photoId: cells[0].photoId!, png, format: options.format, width: plan.width, height: plan.height })
      if (!result.ok) throw new Error(result.error)
      if (!result.value) { onStatus('저장이 취소되었습니다.'); return }
      onSaved(result.value.folderLabel)
      onStatus(`합친 사진 저장 완료 · ${result.value.name}`)
    } catch (error) { onStatus(''); onError(error instanceof Error ? error.message : '합친 사진을 저장하지 못했습니다.') }
    finally { setWork(null) }
  }
  const copy = async () => {
    if (!canCopy || !plan) return
    setWork('copy'); onError('')
    try {
      onStatus('복사 중…')
      await ensureFont(compare.font, true)
      const png = await renderCollage(plan, options.background, cells, loadFullSource, options.layout === 'before-after' ? compare : undefined)
      const result = await api.copyImage(png)
      if (!result.ok) throw new Error(result.error)
      onStatus('클립보드에 복사했습니다 · 블로그 에디터에서 Ctrl+V로 붙여넣으세요.')
    } catch (error) { onStatus(''); onError(error instanceof Error ? error.message : '클립보드에 복사하지 못했습니다.') }
    finally { setWork(null) }
  }
  const sendToThumb = async () => {
    if (!canSendToThumb || !plan) return
    setWork('thumb'); onError('')
    try {
      onStatus('합친 사진을 썸네일로 보내는 중…')
      await ensureFont(compare.font, true)
      const png = await renderCollage(plan, options.background, cells, loadFullSource, options.layout === 'before-after' ? compare : undefined)
      const result = await api.importCollagePhoto(png)
      if (!result.ok) throw new Error(result.error)
      await onSendToThumb?.(result.value)
    } catch (error) { onStatus(''); onError(error instanceof Error ? error.message : '썸네일로 보내지 못했습니다.') }
    finally { setWork(null) }
  }
  if (actionsRef) actionsRef.current = { save: () => void save(), copy: () => void copy(), sendToThumb: () => void sendToThumb() }
  useEffect(() => {
    onOutputChange?.({ canSave, canCopy, canSendToThumb, saving, copying, sendingToThumb, loading, saveLabel })
  }, [canSave, canCopy, canSendToThumb, saving, copying, sendingToThumb, loading, saveLabel, onOutputChange])
  const saveShortcut = useRef(save)
  saveShortcut.current = save
  useEffect(() => {
    if (!active) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's' || event.repeat) return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault(); void saveShortcut.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])

  const locateTool = async () => {
    setToolBusy(true); onError('')
    try {
      const result = await api.locateGifTool()
      if (!result.ok) throw new Error(result.error)
      setTool(result.value)
      onStatus(result.value.found ? 'ffmpeg를 찾았습니다.' : 'ffmpeg를 찾지 못했습니다. 설치가 끝났는지 확인하거나 위치를 지정하세요.')
    } catch (error) { onError(error instanceof Error ? error.message : 'ffmpeg를 찾지 못했습니다.') }
    finally { setToolBusy(false) }
  }
  const chooseTool = async () => {
    setToolBusy(true); onError('')
    try {
      const result = await api.chooseGifTool()
      if (!result.ok) throw new Error(result.error)
      if (result.value) { setTool(result.value); onStatus('ffmpeg 위치를 저장했습니다.') }
    } catch (error) { onError(error instanceof Error ? error.message : 'ffmpeg 위치를 지정하지 못했습니다.') }
    finally { setToolBusy(false) }
  }

  const layout = layoutById(options.layout)
  /** The layout list opens on the tab of the current layout's photo count (the stack: the number of photos it holds). */
  const openPicker = () => { setPickerGroup(layoutGroupOf(isStack(layout) ? cells.length || photos.length : cellCount(options.layout))); setPickerOpen(true) }
  const nameOf = (id: string | null) => photos.find(item => item.id === id)?.name ?? '빈 칸'
  const current = selected !== null ? cells[selected] : undefined
  const sizeLabel = tab === 'gif'
    ? `${gifSize.width} × ${gifSize.height} px · GIF`
    : plan ? `${plan.width} × ${plan.height} px${plan.scale < 1 ? ' (한도에 맞춰 줄임)' : ''} · ${options.format === 'jpg' ? 'JPG' : 'PNG'}` : '-'

  return <div className="collage-host">
    <div className="maker-workspace" aria-label="사진 합치기">
      <div className="maker-main">
        <div className="collage-stage" ref={stage} data-testid="collage-stage">
          {tab === 'gif' && tool && !tool.found ? <section className="gif-setup" aria-label="ffmpeg 설치 안내">
            <h2>움짤 GIF 저장에는 ffmpeg가 필요합니다</h2>
            <p>포토꾸미는 ffmpeg를 포함하지 않습니다. 무료 프로그램인 ffmpeg를 한 번만 설치하면 선택한 사진으로 스톱모션·비포/애프터 GIF를 저장할 수 있습니다.</p>
            <ol>
              <li>{isMac ? '터미널을 엽니다.' : '시작 메뉴에서 “터미널” 또는 “명령 프롬프트”를 엽니다.'}</li>
              <li>아래 명령을 복사해 붙여 넣고 Enter를 누릅니다.
                <input className="command" readOnly aria-label="설치 명령" value={isMac ? 'brew install ffmpeg' : 'winget install Gyan.FFmpeg'} onFocus={event => event.currentTarget.select()} /></li>
              <li>설치가 끝나면 <b>다시 찾기</b>를 누릅니다.</li>
            </ol>
            <div className="gif-setup-actions">
              <button className="primary" disabled={toolBusy || busy} onClick={() => void locateTool()}>다시 찾기</button>
              <button disabled={toolBusy || busy} onClick={() => void chooseTool()}>ffmpeg 위치 선택</button>
            </div>
          </section>
          : !photos.length ? <p className="hint">사진 편집 탭에서 사진을 2장 이상 열면 여기서 한 장으로 합치거나 움짤 GIF로 만들 수 있습니다.</p>
          : tab === 'gif' ? (!gifReady ? <p className="hint">아래 사진 목록에서 2장 이상 선택하세요.</p>
            : <div className="collage-frame" style={{ width: gifSize.width * gifScale, height: gifSize.height * gifScale }}>
              <canvas ref={gifCanvas} aria-label="움짤 GIF 미리보기" style={{ width: gifSize.width * gifScale, height: gifSize.height * gifScale }} />
            </div>)
          : planError ? <p role="alert">{planError}</p>
          : plan && <div className="collage-frame" style={{ width: plan.width * scale, height: plan.height * scale }}>
            <canvas ref={canvas} aria-label="합친 사진 미리보기" style={{ width: plan.width * scale, height: plan.height * scale }} />
            {plan.cells.map((rect, index) => <button key={index} className={plan.shapes ? 'collage-cell shaped' : 'collage-cell'} aria-label={`칸 ${index + 1}: ${nameOf(cells[index]?.photoId ?? null)}`}
              aria-pressed={selected === index} data-swap={swapFrom === index || undefined} disabled={work !== null}
              title="누르면 선택 · 끌어서 위치 · 휠로 확대"
              style={{
                left: rect.x * scale, top: rect.y * scale, width: rect.width * scale, height: rect.height * scale, borderRadius: plan.shapes ? 0 : plan.radius * scale,
                // Slanted cells: only the polygon takes the pointer, so neighbouring boxes that overlap do not steal clicks.
                clipPath: plan.shapes ? `polygon(${plan.shapes[index].map(point => `${(point.x - rect.x) * scale}px ${(point.y - rect.y) * scale}px`).join(', ')})` : undefined
              }}
              onPointerDown={event => pointerDown(index, event)} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp}
              onWheel={event => { if (!busy && cells[index]?.photoId) { setSelected(index); setZoom(index, cells[index].view.zoom * Math.exp(-event.deltaY * 0.0015)) } }}
              onKeyDown={event => cellKey(index, event)} />)}
            {plan.shapes && (selected !== null || swapFrom !== null) && <svg className="collage-outline" width={plan.width * scale} height={plan.height * scale} aria-hidden="true">
              {[selected, swapFrom].map((index, at) => index !== null && plan.shapes?.[index] && <polygon key={at} data-swap={at === 1 || undefined}
                points={plan.shapes[index].map(point => `${point.x * scale},${point.y * scale}`).join(' ')} />)}
            </svg>}
          </div>}
        </div>
        <div className="view-tools">
          {tab === 'gif' ? <>
            <button className="collage-play" aria-label={gifPlaying ? '미리보기 일시정지' : '미리보기 재생'} disabled={!gifReady || busy || (!!tool && !tool.found)} onClick={() => setGifPlaying(value => !value)}>
              {gifPlaying ? '❚❚' : '▶'}
            </button>
            <span className="hint" data-testid="collage-hint">
              {gifOptions.mode === 'stopmotion'
                ? `${gifIds.length}장 · ${(gifFrame % Math.max(1, gifIds.length)) + 1}/${Math.max(1, gifIds.length)}프레임 · ${(gifOptions.delayMs / 1000).toFixed(1)}초 간격 — 아래 사진을 눌러 선택·해제`
                : `비포/애프터 슬라이드 · ${WIPE_FRAME_COUNT}프레임 루프 — 아래 사진을 눌러 ${wipeSlot === 0 ? 'BEFORE' : 'AFTER'} 지정`}
            </span>
          </> : <span className="hint" data-testid="collage-hint">{swapFrom !== null ? `바꿀 칸을 누르세요 (${swapFrom + 1}번 칸과 바꿉니다) · Esc 취소`
            : selected !== null ? `${selected + 1}번 칸 · ${current?.photoId ? nameOf(current.photoId) : '빈 칸'} — 아래 사진을 누르면 바뀝니다`
            : '칸을 누르고 아래 사진을 누르면 바뀝니다 · 끌어서 위치, 휠로 확대'}</span>}
          <span className="maker-size" data-testid="collage-size">{sizeLabel}</span>
        </div>
      </div>
      <aside className="collage-side">
        <div className="side-tabs" role="tablist" aria-label="합치기 방식">
          <button role="tab" aria-selected={tab === 'collage'} disabled={busy} onClick={() => setTab('collage')}>합친 사진</button>
          <button role="tab" aria-selected={tab === 'gif'} disabled={busy} onClick={() => setTab('gif')}>움짤 GIF</button>
        </div>
        {tab === 'collage' ? <section className="collage-panel" aria-label="합치기 설정">
          <div className="pane-heading"><h2>레이아웃 <small>{COLLAGE_LAYOUTS.length}가지</small></h2></div>
          <button className="collage-layout-pick" aria-label={`레이아웃: ${layout.name}`} aria-expanded={pickerOpen} aria-controls="collage-layout-picker" disabled={busy}
            title={pickerOpen ? '레이아웃 목록 닫기' : '레이아웃 고르기'} onClick={() => pickerOpen ? setPickerOpen(false) : openPicker()}>
            <LayoutIcon layout={options.layout} /><span className="name">{layout.name}</span><span className="summary">{pickerOpen ? '닫기 ▴' : '바꾸기 ▾'}</span>
          </button>
          {pickerOpen ? <div id="collage-layout-picker" className="collage-picker" role="group" aria-label="레이아웃 고르기"
            onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setPickerOpen(false) } }}>
            <div className="segmented collage-groups" role="radiogroup" aria-label="사진 장수">
              {LAYOUT_GROUPS.map(group => <button key={group.id} role="radio" aria-checked={pickerGroup === group.id} disabled={busy} onClick={() => setPickerGroup(group.id)}>{group.name}</button>)}
            </div>
            <div className="collage-layouts" role="radiogroup" aria-label="레이아웃">
              {layoutsInGroup(pickerGroup).map(item => <button key={item.id} role="radio" aria-checked={options.layout === item.id} aria-label={item.name}
                title={isStack(item) ? `${item.name} (2~${STACK_MAX}장, 사진마다 비율 유지)` : `${item.name} · ${LAYOUT_STYLE_NAMES[item.style]}`}
                disabled={busy} onClick={() => change({ layout: item.id })}><LayoutIcon layout={item.id} size={30} /><span>{item.short}</span></button>)}
            </div>
          </div> : <>
          {options.layout === 'before-after' && <div className="collage-compare" role="group" aria-label="비포/애프터 라벨">
            <label className="check"><input type="checkbox" aria-label="라벨 표시" checked={compare.showLabels} disabled={busy} onChange={e => change({ showLabels: e.target.checked })} />라벨</label>
            <input type="text" aria-label="비포 라벨" maxLength={MAX_COMPARE_LABEL} placeholder={DEFAULT_BEFORE_LABEL} disabled={busy || !compare.showLabels}
              value={options.beforeLabel ?? DEFAULT_BEFORE_LABEL} onChange={e => change({ beforeLabel: e.target.value.slice(0, MAX_COMPARE_LABEL) })} />
            <input type="text" aria-label="애프터 라벨" maxLength={MAX_COMPARE_LABEL} placeholder={DEFAULT_AFTER_LABEL} disabled={busy || !compare.showLabels}
              value={options.afterLabel ?? DEFAULT_AFTER_LABEL} onChange={e => change({ afterLabel: e.target.value.slice(0, MAX_COMPARE_LABEL) })} />
          </div>}
          <label className="collage-range">간격
            <input type="range" aria-label="간격 슬라이더" min="0" max={MAX_GAP} step="1" disabled={busy} value={options.gap} onChange={e => change({ gap: e.target.valueAsNumber })} />
            <input type="number" aria-label="간격" min="0" max={MAX_GAP} step="1" disabled={busy} value={options.gap}
              onChange={e => { const value = e.target.valueAsNumber; if (Number.isInteger(value) && value >= 0 && value <= MAX_GAP) change({ gap: value }) }} />
          </label>
          <label className="collage-range">모서리
            <input type="range" aria-label="모서리 둥글게 슬라이더" min="0" max={MAX_RADIUS} step="1" disabled={busy} value={options.radius} onChange={e => change({ radius: e.target.valueAsNumber })} />
            <input type="number" aria-label="모서리 둥글게" min="0" max={MAX_RADIUS} step="1" disabled={busy} value={options.radius}
              onChange={e => { const value = e.target.valueAsNumber; if (Number.isInteger(value) && value >= 0 && value <= MAX_RADIUS) change({ radius: value }) }} />
          </label>
          <label className="check"><input type="checkbox" checked={options.margin} disabled={busy} onChange={e => change({ margin: e.target.checked })} />바깥 여백 (간격과 같은 크기)</label>
          <div className="collage-colors" role="radiogroup" aria-label="배경색">
            {COLLAGE_BACKGROUNDS.map(item => <button key={item.color} role="radio" className="swatch" aria-checked={options.background === item.color} aria-label={`배경색: ${item.name}`} title={item.name}
              disabled={busy} style={{ background: item.color }} onClick={() => change({ background: item.color })} />)}
            <ColorField label="배경색 직접 고르기" value={options.background} disabled={busy} onLive={background => change({ background })} onCommit={() => undefined} />
          </div>
          <div className="collage-output">
            <label>너비<select aria-label="출력 너비" value={options.width} disabled={busy} onChange={e => change({ width: Number(e.target.value) as CollageOptions['width'] })}>
              {COLLAGE_WIDTHS.map(width => <option key={width} value={width}>{width}px</option>)}
            </select></label>
            <div className="segmented" role="radiogroup" aria-label="합친 사진 형식">
              {(['jpg', 'png'] as const).map(format => <button key={format} role="radio" aria-checked={options.format === format} disabled={busy} onClick={() => change({ format })}>{format.toUpperCase()}</button>)}
            </div>
          </div>
          <div className="collage-selected" role="group" aria-label="고른 칸">
            <label className="collage-range" title={selected === null ? '미리보기에서 칸을 누르세요' : `${selected + 1}번 칸 확대`}>확대
              <input type="range" aria-label="칸 확대" min="100" max={MAX_ZOOM * 100} step="1" disabled={busy || !current?.photoId} value={Math.round((current?.view.zoom ?? 1) * 100)}
                onChange={e => { if (selected !== null) setZoom(selected, e.target.valueAsNumber / 100) }} />
              <span className="collage-zoom">{Math.round((current?.view.zoom ?? 1) * 100)}%</span>
            </label>
            <div className="collage-actions">
              <button aria-pressed={swapFrom !== null} disabled={busy || selected === null || cells.length < 2} title="누른 뒤 바꿀 다른 칸을 누르세요"
                onClick={() => setSwapFrom(swapFrom === null ? selected : null)}>⇄ 다른 칸과 바꾸기</button>
              <button disabled={busy || selected === null || (!current?.photoId && (!isStack(layout) || cells.length <= 2))}
                title={isStack(layout) ? '이 사진을 뺍니다' : '칸을 비웁니다'} onClick={() => { if (selected === null) return; setCells(removeCell(cells, options.layout, selected)); setSelected(null); setSwapFrom(null) }}>빼기</button>
            </div>
          </div>
          </>}
        </section>
        : <section className="collage-panel" aria-label="움짤 GIF 설정">
          <div className="pane-heading"><h2>움짤 방식 <small>{gifOptions.mode === 'stopmotion' ? '2~10장' : '2장 비교'}</small></h2></div>
          <div className="segmented" role="radiogroup" aria-label="움짤 방식">
            {([['stopmotion', '스톱모션'], ['wipe', '비포/애프터']] as [PhotoGifMode, string][]).map(([mode, label]) =>
              <button key={mode} role="radio" aria-checked={gifOptions.mode === mode} disabled={busy} onClick={() => changeGif({ mode })}>{label}</button>
            )}
          </div>
          {gifOptions.mode === 'stopmotion' ? <>
            <div className="collage-gif-row">
              <label>전환 간격<select aria-label="전환 간격" value={gifOptions.delayMs} disabled={busy} onChange={e => changeGif({ delayMs: Number(e.target.value) as PhotoGifDelay })}>
                {PHOTO_GIF_DELAYS.map(ms => <option key={ms} value={ms}>{(ms / 1000).toFixed(1)}초 ({ms}ms)</option>)}
              </select></label>
            </div>
            <div className="collage-gif-order" role="group" aria-label="사진 순서">
              <span className="hint">선택한 사진 {gifIds.length}장 (2~{PHOTO_GIF_MAX_PHOTOS}장)</span>
              <div className="collage-gif-btns">
                <button disabled={busy || gifIds.length < 2} onClick={() => setGifIds(current => [...current].reverse())}>순서 뒤집기</button>
                <button disabled={busy || !photos.length} onClick={() => setGifIds(photoIds.slice(0, PHOTO_GIF_MAX_PHOTOS))}>전체 선택</button>
                <button disabled={busy || !gifIds.length} onClick={() => setGifIds([])}>비우기</button>
              </div>
            </div>
          </> : <>
            <div className="collage-wipe-slots" role="group" aria-label="비포/애프터 사진 선택">
              <button aria-pressed={wipeSlot === 0} disabled={busy} onClick={() => setWipeSlot(0)} title="누른 뒤 아래 사진 목록에서 BEFORE 사진을 고르세요">
                <strong>BEFORE</strong><span>{nameOf(wipePair[0])}</span>
              </button>
              <button aria-pressed={wipeSlot === 1} disabled={busy} onClick={() => setWipeSlot(1)} title="누른 뒤 아래 사진 목록에서 AFTER 사진을 고르세요">
                <strong>AFTER</strong><span>{nameOf(wipePair[1])}</span>
              </button>
            </div>
            <button className="collage-wipe-swap" disabled={busy || (!wipePair[0] && !wipePair[1])} onClick={() => setWipePair(([a, b]) => [b, a])}>⇄ 비포·애프터 바꾸기</button>
            <div className="collage-compare" role="group" aria-label="슬라이드 라벨">
              <label className="check"><input type="checkbox" aria-label="슬라이드 라벨 표시" checked={gifCompare.showLabels} disabled={busy} onChange={e => changeGif({ showLabels: e.target.checked })} />라벨</label>
              <input type="text" aria-label="슬라이드 비포 라벨" maxLength={MAX_COMPARE_LABEL} placeholder={DEFAULT_BEFORE_LABEL} disabled={busy || !gifCompare.showLabels}
                value={gifOptions.beforeLabel} onChange={e => changeGif({ beforeLabel: e.target.value.slice(0, MAX_COMPARE_LABEL) })} />
              <input type="text" aria-label="슬라이드 애프터 라벨" maxLength={MAX_COMPARE_LABEL} placeholder={DEFAULT_AFTER_LABEL} disabled={busy || !gifCompare.showLabels}
                value={gifOptions.afterLabel} onChange={e => changeGif({ afterLabel: e.target.value.slice(0, MAX_COMPARE_LABEL) })} />
            </div>
            <div className="field-row collage-label-style" role="group" aria-label="라벨 모양">
              <FontSelect label="라벨 글꼴" value={gifCompare.font} disabled={busy || !gifCompare.showLabels} onChange={labelFont => changeGif({ labelFont })} />
              <span className="color-label">글자</span>
              <ColorField label="라벨 글자색" value={gifCompare.color} disabled={busy || !gifCompare.showLabels} onLive={labelColor => changeGif({ labelColor })} onCommit={() => undefined} />
              <span className="color-label">배경</span>
              <ColorField label="라벨 배경색" value={gifCompare.background} disabled={busy || !gifCompare.showLabels} onLive={labelBackground => changeGif({ labelBackground })} onCommit={() => undefined} />
            </div>
            <div className="field-row"><span>막대 속도</span><div className="segmented three" role="radiogroup" aria-label="비교 막대 속도">
              {WIPE_SPEEDS.map(item => <button key={item.id} role="radio" aria-checked={gifOptions.wipeSpeed === item.id} disabled={busy}
                title={`한 번 오가는 데 ${(WIPE_FRAME_COUNT / item.fps).toFixed(1)}초`} onClick={() => changeGif({ wipeSpeed: item.id })}>{item.name}</button>)}
            </div></div>
          </>}
          <div className="collage-output">
            <label>너비<select aria-label="GIF 너비" value={gifOptions.width} disabled={busy} onChange={e => changeGif({ width: Number(e.target.value) as PhotoGifWidth })}>
              {PHOTO_GIF_WIDTHS.map(width => <option key={width} value={width}>{width}px</option>)}
            </select></label>
            <label>비율<select aria-label="GIF 비율" value={gifOptions.aspect} disabled={busy} onChange={e => changeGif({ aspect: e.target.value as PhotoGifAspect })}>
              {PHOTO_GIF_ASPECTS.map(aspect => <option key={aspect} value={aspect}>{aspect}</option>)}
            </select></label>
          </div>
          <p className="hint collage-gif-note">GIF는 클립보드 복사 대신 파일로 저장해 블로그에 올리세요.</p>
        </section>}
        <div className="maker-footer">
          <div className="gif-output"><span>출력 폴더</span><span className="folder-name" title={outputFolder ?? undefined}>{outputFolder ?? '미지정 · 저장 시 선택'}</span></div>
        </div>
      </aside>
    </div>
    {/* Only while shown: the editor's own strip uses the same classes and names. */}
    {active && !!photos.length && <section className="photo-list" aria-label="합칠 사진">
      <div className="photo-nav">
        <h2>{tab === 'collage'
          ? `${cells.filter(cell => cell.photoId).length} / ${cells.length}칸`
          : gifOptions.mode === 'stopmotion'
            ? `${gifIds.length} / ${PHOTO_GIF_MAX_PHOTOS}장`
            : `${wipePair.filter(Boolean).length} / 2장`}</h2>
      </div>
      <div className="photo-strip">
        {photos.map((item, index) => {
          const turn = turnOf(item.id)
          let activeBadge: string
          let pressed: boolean
          if (tab === 'collage') {
            const used = cells.map((cell, at) => cell.photoId === item.id ? at + 1 : 0).filter(Boolean)
            pressed = used.length > 0
            activeBadge = used.length ? `${used.join('·')}번 칸` : '안 씀'
          } else if (gifOptions.mode === 'stopmotion') {
            const pos = gifIds.indexOf(item.id)
            pressed = pos >= 0
            activeBadge = pos >= 0 ? `${pos + 1}번` : '안 씀'
          } else {
            const tags = [wipePair[0] === item.id ? 'BEFORE' : '', wipePair[1] === item.id ? 'AFTER' : ''].filter(Boolean)
            pressed = tags.length > 0
            activeBadge = tags.length ? tags.join('·') : '안 씀'
          }
          return <div key={item.id} className="photo-cell">
            <button className="photo-item" disabled={busy} aria-label={`사진 ${index + 1}: ${item.name}`} aria-pressed={pressed}
              title={tab === 'collage' ? (selected !== null ? `${selected + 1}번 칸에 넣기` : '빈 칸에 넣기')
                : gifOptions.mode === 'stopmotion' ? (pressed ? '스톱모션에서 빼기' : '스톱모션에 추가')
                : `${wipeSlot === 0 ? 'BEFORE' : 'AFTER'} 사진으로 지정`}
              onClick={() => choosePhoto(item.id)}>
              <img src={item.thumbnail} alt="" width="80" height="60" loading="lazy" data-turn={turn} style={turn ? { transform: `rotate(${turn * 90}deg)` } : undefined} />
              <span>{index + 1}. {item.name}</span>
              <small>{activeBadge}</small>
            </button>
          </div>
        })}
      </div>
    </section>}
  </div>
}
