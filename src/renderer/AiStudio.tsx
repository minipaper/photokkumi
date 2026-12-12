import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { STUDIO_ADDITIONAL_LIMIT, STUDIO_SIZES, type StudioColor, type StudioJob, type StudioRatio, type StudioStyleId } from '../shared/ai-studio'
import { CUTOUT_SESSION_PIXELS } from '../shared/cutout'
import { defaultBadge, hasBadgeText, type BadgeConfig } from '../shared/illust-badge'
import { ILLUST_RATIOS, ILLUST_SIZES, initialIllustPlacement, resizeIllustPlacement, spreadIllustPlacements } from '../shared/illust-compose'
import type { PhotoInfo } from '../shared/model'
import { CENTER_CROP, STUDIO_RATIOS, nearestRatio, type StudioCrop } from '../shared/studio-crop'
import { STUDIO_MAX_ATTEMPTS, solidProduct } from '../shared/studio-harmony'
import { STUDIO_COLOR_OPTIONS, STUDIO_SCENES, STUDIO_STYLES } from '../shared/studio-prompts'
import { PRODUCT_SCALE, defaultScene, scenesFirstFor, type StudioSubject } from '../shared/studio-scene'
import { CutoutImport, type CutoutItem } from './CutoutImport'
import { rgbaBitmap } from './cutout'
import { encodePng } from './export'
import { IllustCanvas, composeIllustBitmap, featherIllust, type IllustCutout } from './IllustCanvas'
import { IllustTitleCanvas, IllustTitleForm, composeIllustTitle } from './IllustTitleEditor'
import { BitmapCanvas, FitStage, PhotoView, ProductView, ResultStrip, RunOverlay } from './StudioViews'
import { BookCorners, PhotoPicker, StudioDialog } from './StudioDialogs'
import { InstallCard, LayerTools, Segmented, TileGrid } from './StudioPanels'
import { boundedPhoto, composeEdit, composeProduct, packPicture, photoInput, productInput, resized, unpackPicture, type PackedPicture, type ProductSetup } from './studio-draw'
import { useStudioEngine } from './studio-engine'

type Tab = 'draw' | 'product' | 'edit'
/** Wide enough for the strip on a sharp screen, and shown for a moment while a result is unpacked. */
const THUMB_WIDTH = 160
const LAYER_LIMIT = 8
const HISTORY_LIMIT = 40
/** Merged scenes are sometimes painted with a thin paper edge; this share of each side is cut away. */
const COLLAGE_TRIM = 0.03
const TABS = [{ id: 'draw', label: '그림으로 바꾸기' }, { id: 'product', label: '제품 스튜디오' }, { id: 'edit', label: '프롬프트로 수정' }] as const
const INPUTS = [{ id: 'photo', label: '사진 한 장' }, { id: 'collage', label: '여러 장' }] as const
const SUBJECTS = [{ id: 'object', label: '물건' }, { id: 'flat', label: '책·상자' }] as const
const SWATCHES: Record<StudioColor, string> = { coral: '#f0796a', sky: '#9fcdea', yellow: '#f5cf54', sage: '#a9bd9d' }
const REQUESTS: Record<Tab, { label: string; optional: boolean; placeholder: string }> = {
  draw: { label: '추가 요청', optional: true, placeholder: '예: 따뜻한 저녁 빛' },
  product: { label: '요청사항', optional: true, placeholder: '예: 안경 대신 어린 잎사귀를 놓아줘' },
  edit: { label: '수정할 내용', optional: false, placeholder: '예: 컵을 파란색으로 바꿔줘' }
}
const EDIT_EXAMPLES = ['컵을 파란색으로 바꿔줘', '뒤에 있는 꽃을 없애줘', '접시 옆에 포크를 하나 놓아줘', '해 질 무렵 분위기로 바꿔줘', '눈 오는 겨울로 바꿔줘']
const REQUEST_FAILED = '요청을 반영하지 못했습니다. 무엇을 어떻게 바꿀지 조금 더 자세히 적어 보세요.'
const POSITION_FAILED = '제품 위치가 맞지 않았습니다. 다른 배경을 고르거나 다시 시도하세요.'

interface PhotoInput { name: string; bitmap: ImageBitmap; ratio: StudioRatio; crop: StudioCrop }
interface Collage { name: string; ratio: StudioRatio; layers: IllustCutout[] }
interface Slot extends ProductSetup { name: string; bitmap: ImageBitmap | null }
interface StudioResult {
  /** `product`: what stands in a 제품 스튜디오 picture, so its set can be changed again without touching it. */
  product?: { bitmap: ImageBitmap; setup: ProductSetup; subject: StudioSubject }
  id: string; tab: Tab; ratio: StudioRatio; name: string; image: PackedPicture; before: PackedPicture; thumb: ImageBitmap; badge: BadgeConfig; titled: boolean; saved: boolean
}

/** The result on screen, unpacked. */
interface OpenResult { id: string; image: ImageBitmap; before: ImageBitmap }

/** 타이틀 넣기 switched off keeps what was typed but leaves the picture as it is. */
const NO_TITLE = defaultBadge()
const shownTitle = (item: StudioResult) => item.titled ? item.badge : NO_TITLE

const emptyCollage = (): Collage => ({ name: '', ratio: '3:4', layers: [] })
const emptySlot = (subject: StudioSubject): Slot => ({ name: '', bitmap: null, sceneId: defaultScene(subject), color: 'coral', scale: PRODUCT_SCALE.default })
/** Names go into a save request that refuses path characters. */
const safeName = (name: string) => name.replace(/[\\/]/g, '_')
const message = (error: unknown) => error instanceof Error ? error.message : '작업에 실패했습니다.'

export interface StudioActions {
  save(): void
  copy(): void
  /** Saves every unsaved result; false when the folder choice was cancelled. */
  saveUnsaved(): Promise<boolean>
}

interface Props {
  active: boolean
  toolbar: HTMLElement | null
  photos: PhotoInfo[]
  readPhoto(id: string): Promise<ImageBitmap>
  openPhotos(): Promise<string[]>
  actionsRef: RefObject<StudioActions>
  /** How many results are not saved yet. */
  onUnsavedChange(count: number): void
  onSaved(folderLabel: string): void
  onStatus(text: string): void
  onError(text: string): void
}

/** AI 변환: 그림으로 바꾸기, 제품 스튜디오 and 프롬프트로 수정. Work stays in memory for the session (docs/ai-studio.md). */
export function AiStudio({ active, toolbar, photos, readPhoto, openPhotos, actionsRef, onUnsavedChange, onSaved, onStatus, onError }: Props) {
  const engine = useStudioEngine(onStatus, onError)
  const [tab, setTab] = useState<Tab>('draw')
  const [format, setFormat] = useState<'png' | 'jpg'>('png')
  const [styleId, setStyleId] = useState<StudioStyleId>('travel_poster')
  const [requests, setRequests] = useState<Record<Tab, string>>({ draw: '', product: '', edit: '' })
  const [input, setInput] = useState<'photo' | 'collage'>('photo')
  const [photo, setPhoto] = useState<PhotoInput | null>(null)
  const [editPhoto, setEditPhoto] = useState<PhotoInput | null>(null)
  const [history, setHistory] = useState<{ past: Collage[]; present: Collage; future: Collage[] }>(() => ({ past: [], present: emptyCollage(), future: [] }))
  const [selection, setSelection] = useState<string | null>(null)
  const [titleArea, setTitleArea] = useState(false)
  const [subject, setSubject] = useState<StudioSubject>('object')
  const [productRatio, setProductRatio] = useState<StudioRatio>('3:4')
  const [slots, setSlots] = useState(() => ({ object: emptySlot('object'), flat: emptySlot('flat') }))
  const [results, setResults] = useState<StudioResult[]>([])
  const [selected, setSelected] = useState<Record<Tab, string | null>>({ draw: null, product: null, edit: null })
  const [opened, setOpened] = useState<OpenResult | null>(null)
  const [titleOpen, setTitleOpen] = useState(false)
  const [holding, setHolding] = useState(false)
  const [dialog, setDialog] = useState<'photo' | 'book' | 'cutout' | 'product' | null>(null)
  const [productPhoto, setProductPhoto] = useState<string | null>(null)
  const [running, setRunning] = useState<{ attempt: number; note?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const run = useRef<AbortController | null>(null)
  const photoList = useRef(photos)
  photoList.current = photos

  const collage = history.present, layers = collage.layers, slot = slots[subject]
  const layer = layers.find(item => item.id === selection)
  const tabResults = results.filter(item => item.tab === tab)
  const result = tabResults.find(item => item.id === selected[tab])
  const request = requests[tab].trim()
  const hasInput = tab === 'edit' ? !!editPhoto : tab === 'product' ? !!slot.bitmap : input === 'photo' ? !!photo : layers.length > 0
  const ratio = tab === 'edit' ? editPhoto?.ratio ?? '3:4' : tab === 'product' ? productRatio : input === 'photo' && photo ? photo.ratio : collage.ratio
  const size = ILLUST_SIZES[ratio]
  const off = busy || !!running
  const somethingToLose = tabResults.length > 0 || (tab === 'edit' ? !!editPhoto : tab === 'draw' ? !!photo || layers.length > 0 : !!slots.object.bitmap || !!slots.flat.bitmap)

  // Bitmaps live as long as something on screen or in the undo history points at them.
  const bitmaps = useRef(new Set<ImageBitmap>())
  useEffect(() => {
    const next = new Set<ImageBitmap>()
    for (const picked of [photo, editPhoto]) if (picked) next.add(picked.bitmap)
    for (const { layers } of [...history.past, history.present, ...history.future]) for (const { bitmap, feathered } of layers) { next.add(bitmap); if (feathered) next.add(feathered) }
    for (const { bitmap } of Object.values(slots)) if (bitmap) next.add(bitmap)
    for (const { thumb, product } of results) { next.add(thumb); if (product) next.add(product.bitmap) }
    if (opened) { next.add(opened.image); next.add(opened.before) }
    for (const bitmap of bitmaps.current) if (!next.has(bitmap)) bitmap.close()
    bitmaps.current = next
  }, [photo, editPhoto, history, slots, results, opened])
  useEffect(() => () => { run.current?.abort(); for (const bitmap of bitmaps.current) bitmap.close() }, [])

  const openResult = result?.id, view = opened && opened.id === openResult ? opened : null
  // Choosing another result unpacks it and lets go of the one before.
  const now = useRef({ result, opened })
  now.current = { result, opened }
  useEffect(() => {
    const { result: item, opened: shown } = now.current
    if (!item) { setOpened(null); return }
    if (shown?.id === item.id) return
    let live = true
    void Promise.all([unpackPicture(item.image), unpackPicture(item.before)]).then(([image, before]) => {
      if (live) setOpened({ id: item.id, image, before }); else { image.close(); before.close() }
    }, () => { if (live) onError('결과를 열지 못했습니다. 다시 선택해 보세요.') })
    return () => { live = false }
  }, [openResult, onError])

  const unsaved = results.filter(item => !item.saved).length
  useEffect(() => { onUnsavedChange(unsaved) }, [unsaved, onUnsavedChange])
  const titleShown = titleOpen && !!result?.titled
  useEffect(() => { setHolding(false); if (!openResult) setTitleOpen(false) }, [openResult])

  const select = (id: string | null) => setSelected(current => ({ ...current, [tab]: id }))
  /** Any change to what will be sent brings the layout back into view; results stay in the strip. */
  const edited = () => select(null)

  // ---- 여러 장 합치기: one undo step per finished gesture ----
  function commit(next: Collage) {
    setHistory(current => ({ past: [...current.past, current.present].slice(-HISTORY_LIMIT), present: next, future: [] }))
    edited()
  }
  const commitLayers = (next: IllustCutout[]) => commit({ ...collage, layers: next })
  const changeLayer = (id: string, patch: Partial<IllustCutout>) => commitLayers(layers.map(item => item.id === id ? { ...item, ...patch } : item))
  function step(direction: -1 | 1) {
    const { past, present, future } = history, next = direction < 0 ? past.at(-1) : future[0]
    if (!next) return
    setHistory(direction < 0 ? { past: past.slice(0, -1), present: next, future: [present, ...future] } : { past: [...past, present], present: next, future: future.slice(1) })
    const restored = next.layers.find(item => !present.layers.some(other => other.id === item.id))
    if (restored) setSelection(restored.id)
    else if (!next.layers.some(item => item.id === selection)) setSelection(next.layers.at(-1)?.id ?? null)
    edited()
  }
  function orderLayer(direction: -1 | 1) {
    const index = layers.findIndex(item => item.id === selection), target = index + direction
    if (index < 0 || target < 0 || target >= layers.length) return
    const next = layers.slice()
    ;[next[index], next[target]] = [next[target], next[index]]
    commitLayers(next)
  }
  function removeLayer() {
    const next = layers.filter(item => item.id !== selection)
    commitLayers(next)
    setSelection(next.at(-1)?.id ?? null)
  }
  const feather = (value: number) => layer && value !== layer.feather && guard(async () => {
    changeLayer(layer.id, { feather: value, feathered: await featherIllust(layer.bitmap, value) })
  })
  async function insertCutouts(items: CutoutItem[], empty: number) {
    if (!items.length) return
    if (layers.length + items.length > LAYER_LIMIT) throw new Error(`누끼는 최대 ${LAYER_LIMIT}개까지 넣을 수 있습니다.`)
    const area = (list: readonly { width: number; height: number }[]) => list.reduce((sum, { width, height }) => sum + width * height, 0)
    const added = area(items.map(item => item.image))
    // Reserve room for a feathered copy of every cutout.
    if ((area(layers.map(item => item.bitmap)) + added) * 2 > CUTOUT_SESSION_PIXELS) throw new Error('누끼 메모리 한도를 넘었습니다. 대상 영역을 좁히거나 기존 누끼를 줄이세요.')
    const created: IllustCutout[] = []
    for (const item of items) {
      // Preserve the same soft-mask colors in the Konva preview and the export canvas.
      const bitmap = await rgbaBitmap(item.image, 'premultiply')
      created.push({ id: crypto.randomUUID(), sourceName: safeName(item.photoName), bitmap, feather: 0, flipped: false, placement: initialIllustPlacement(bitmap, ILLUST_SIZES[collage.ratio], layers.length + created.length) })
    }
    // The first cutouts are spread over the canvas; later ones join next to what was already arranged.
    if (!layers.length) spreadIllustPlacements(created.map(item => item.bitmap), ILLUST_SIZES[collage.ratio]).forEach((placement, i) => { created[i].placement = placement })
    const next = { ...collage, name: layers.length ? collage.name : created[0].sourceName, layers: [...layers, ...created] }
    // Deleted cutouts kept only for undo give way when memory would run out.
    const kept = new Set([...history.past, next].flatMap(item => item.layers.map(({ bitmap }) => bitmap)))
    if (area([...kept]) * 2 > CUTOUT_SESSION_PIXELS) setHistory({ past: [], present: next, future: [] }); else commit(next)
    setInput('collage'); setSelection(created.at(-1)!.id); edited(); setDialog(null); onError('')
    onStatus(`누끼 ${created.length}개를 배치했습니다.${empty ? ` 피사체를 찾지 못한 사진 ${empty}장은 뺐습니다.` : ''}`)
  }

  function changeRatio(next: StudioRatio) {
    if (tab === 'edit') setEditPhoto(current => current && { ...current, ratio: next, crop: CENTER_CROP })
    else if (tab === 'product') setProductRatio(next)
    else if (input === 'photo' && photo) setPhoto({ ...photo, ratio: next, crop: CENTER_CROP })
    else commit({ ...collage, ratio: next, layers: layers.map(item => ({ ...item, placement: resizeIllustPlacement(item.placement, ILLUST_SIZES[collage.ratio], ILLUST_SIZES[next]) })) })
    edited()
  }
  const changeSlot = (patch: Partial<Slot>) => { setSlots(current => ({ ...current, [subject]: { ...current[subject], ...patch } })); edited() }

  async function guard(action: () => Promise<void>) {
    if (locked.current) return
    locked.current = true; setBusy(true); onError('')
    try { await action() } catch (error) { onError(message(error)) } finally { locked.current = false; setBusy(false) }
  }

  // ---- 사진 고르기 ----
  const pickPhoto = (id: string) => guard(async () => {
    setDialog(null)
    const bitmap = boundedPhoto(await readPhoto(id))
    const picked: PhotoInput = { name: safeName(photoList.current.find(item => item.id === id)?.name ?? '사진'), bitmap, ratio: nearestRatio(bitmap, tab === 'edit' ? STUDIO_RATIOS : undefined), crop: CENTER_CROP }
    if (tab === 'edit') setEditPhoto(picked); else { setPhoto(picked); setInput('photo') }
    edited()
  })
  /** With no open photos the picker would be empty, so the file dialog opens right away. */
  const choosePhoto = (then: 'photo' | 'book' | 'product') => {
    const pick = { photo: (id: string) => void pickPhoto(id), book: (id: string) => { setProductPhoto(id); setDialog('book') }, product: (id: string) => { setProductPhoto(id); setDialog('product') } }[then]
    onError('')
    if (photos.length) { setProductPhoto(null); setDialog(then); return }
    void guard(async () => openPhotos().then(ids => { if (ids[0]) newPhoto.current = { id: ids[0], pick } }))
  }
  // A photo opened just now is used once it is in the list (its name and size come from there).
  const newPhoto = useRef<{ id: string; pick(id: string): void } | null>(null)
  useEffect(() => {
    const waiting = newPhoto.current
    if (busy || !waiting || !photos.some(item => item.id === waiting.id)) return
    newPhoto.current = null
    waiting.pick(waiting.id)
  }, [photos, busy])
  async function takeProduct(items: CutoutItem[]) {
    if (!items[0]) return
    const product = solidProduct(items[0].image)
    if (!product) throw new Error('제품이 거의 남지 않았습니다. 영역을 다시 지정하거나 마스크를 보정하세요.')
    changeSlot({ name: safeName(items[0].photoName), bitmap: await rgbaBitmap(product, 'premultiply') })
    setDialog(null); onError('')
  }

  // ---- 만들기 ----
  /** `refine`: change the product picture on screen instead of making a new set. 프롬프트로 수정 always changes what is on screen. */
  async function generate(refine = false) {
    const ready = engine.status?.installed && hasInput && !off && (tab === 'edit' ? !!request : !refine || (!!request && !!result?.product))
    if (!ready) return
    onError('')
    const abort = run.current = new AbortController(), { signal } = abort, owned = new Set<ImageBitmap>()
    const own = (bitmap: ImageBitmap) => { owned.add(bitmap); return bitmap }
    const shown = tab === 'edit' || refine ? result : undefined
    const target = shown?.ratio ?? ratio, small = STUDIO_SIZES[target], final = ILLUST_SIZES[target]
    const draw = async (job: StudioJob, from: ImageBitmap) => {
      const png = (await encodePng(await createImageBitmap(from))).buffer as ArrayBuffer
      return () => engine.run({ job, ratio: target, seed: Math.floor(Math.random() * 0x7fffffff), png }).then(own)
    }
    /** Tries again with new seeds until `finish` accepts the picture: the product is still in its place, or the request shows. */
    const attempts = async (job: StudioJob, from: ImageBitmap, finish: (drawn: ImageBitmap) => Promise<ImageBitmap | null>, note?: string) => {
      const next = await draw(job, from)
      for (let attempt = 1; attempt <= STUDIO_MAX_ATTEMPTS && !signal.aborted; attempt++) {
        setRunning({ attempt, note })
        const drawn = await next()
        if (signal.aborted) return null
        owned.delete(drawn)
        const image = await finish(drawn)
        if (image) return own(image)
      }
      return null
    }
    const place = (item: NonNullable<StudioResult['product']>) => (drawn: ImageBitmap) => composeProduct(drawn, item.bitmap, item.setup, item.subject, final, signal)
    setRunning({ attempt: 1 })
    try {
      let image: ImageBitmap | null, before: ImageBitmap, name: string, product: StudioResult['product'], warning = ''
      if (tab === 'edit') {
        name = editPhoto!.name
        before = own(shown ? await unpackPicture(shown.before) : photoInput(editPhoto!.bitmap, editPhoto!.crop, final))
        const source = shown ? own(await unpackPicture(shown.image)) : before
        image = await attempts({ kind: 'edit', additional: request }, own(resized(source, small)), drawn => composeEdit(drawn, source, signal), '사진을 고치는 중')
        if (!image) warning = REQUEST_FAILED
      } else if (tab === 'product') {
        product = shown?.product ?? { bitmap: slot.bitmap!, setup: { sceneId: slot.sceneId, color: slot.color, scale: slot.scale }, subject }
        const retouch = (from: ImageBitmap) => attempts({ kind: 'retouch', subject: product!.subject, additional: request }, own(resized(from, small)), async drawn => {
          const set = await place(product!)(drawn)
          return set && composeEdit(set, from, signal)
        }, '요청사항을 반영하는 중')
        name = shown?.name ?? slot.name
        before = own(shown ? await unpackPicture(shown.before) : productInput(product.bitmap, product.setup, product.subject, small))
        if (shown) { image = await retouch(own(await unpackPicture(shown.image))); if (!image) warning = REQUEST_FAILED } else {
          image = await attempts({ kind: 'product', subject, sceneId: slot.sceneId, color: slot.color }, before, place(product))
          // The set's own props win over a request in the same prompt, so the request is made on the finished set.
          if (image && request && !signal.aborted) {
            const asked = await retouch(image)
            if (asked) image = asked; else warning = REQUEST_FAILED
          }
          if (!image) warning = POSITION_FAILED
        }
      } else {
        name = input === 'photo' ? photo!.name : collage.name
        before = own(input === 'photo' ? photoInput(photo!.bitmap, photo!.crop, small) : resized(own(composeIllustBitmap(layers, final)), small))
        const next = await draw({ kind: input, styleId, additional: request }, before), drawn = await next()
        image = signal.aborted ? null : resized(drawn, final, input === 'collage' ? COLLAGE_TRIM : 0)
      }
      if (image) own(image)
      if (signal.aborted) return
      if (!image) { onError(warning); return }
      const thumb = own(resized(image, { width: THUMB_WIDTH, height: Math.round(THUMB_WIDTH * image.height / image.width) }))
      const made: StudioResult = { id: crypto.randomUUID(), tab, ratio: target, name, image: await packPicture(image), before: shown?.before ?? await packPicture(before), thumb, product, badge: defaultBadge(), titled: false, saved: false }
      if (signal.aborted) return
      for (const bitmap of [image, before, thumb]) owned.delete(bitmap)
      setOpened({ id: made.id, image, before }); setResults(current => [...current, made]); select(made.id)
      if (warning) onError(warning); else onStatus('새 결과를 만들었습니다. 마음에 들면 저장하세요.')
    } catch (error) { if (!signal.aborted) onError(message(error)) }
    finally {
      for (const bitmap of owned) bitmap.close()
      if (run.current === abort) { run.current = null; setRunning(null) }
    }
  }
  /** The answer of a cancelled run is ignored; a new run waits until the engine has stopped. */
  const cancel = () => guard(async () => {
    run.current?.abort(); run.current = null
    setRunning(null)
    onStatus('만들기를 취소했습니다.')
    await window.photokkumi.cancelStudioRun()
  })

  // ---- 결과 저장 ----
  const finished = async (item: StudioResult) => {
    const title = shownTitle(item)
    if (!hasBadgeText(title)) return new Uint8Array(await item.image.blob.arrayBuffer())
    const image = await unpackPicture(item.image)
    try { return await encodePng(await composeIllustTitle(image, title)) } finally { image.close() }
  }
  async function saveResult(item: StudioResult): Promise<boolean> {
    const saved = await window.photokkumi.saveIllust({ sourceName: item.name, kind: hasBadgeText(shownTitle(item)) ? 'result-title' : 'result', format, png: await finished(item) })
    if (!saved.ok) throw new Error(saved.error)
    if (!saved.value) { onStatus('저장을 취소했습니다.'); return false }
    onSaved(saved.value.folderLabel)
    setResults(current => current.map(other => other.id === item.id && other.badge === item.badge && other.titled === item.titled ? { ...other, saved: true } : other))
    onStatus(`저장 완료 · ${saved.value.name}`)
    return true
  }
  const save = () => { if (result && !off) void guard(async () => { await saveResult(result) }) }
  const copy = () => { if (result && !off) void guard(async () => {
    const copied = await window.photokkumi.copyImage(await finished(result))
    if (!copied.ok) throw new Error(copied.error)
    onStatus('결과를 클립보드에 복사했습니다.')
  }) }
  useEffect(() => {
    actionsRef.current = { save, copy, saveUnsaved: async () => { for (const item of results) if (!item.saved && !await saveResult(item)) return false; return true } }
  })
  const changeTitle = (patch: Partial<Pick<StudioResult, 'badge' | 'titled'>>) => setResults(current => current.map(item => {
    if (item.id !== result?.id) return item
    const next = { ...item, ...patch }
    return { ...next, saved: item.saved && !hasBadgeText(shownTitle(item)) && !hasBadgeText(shownTitle(next)) }
  }))
  function removeResult(id: string) {
    const index = tabResults.findIndex(item => item.id === id)
    if (!tabResults[index]?.saved && !window.confirm('저장하지 않은 결과입니다. 지울까요?')) return
    setResults(current => current.filter(item => item.id !== id))
    select((tabResults[index + 1] ?? tabResults[index - 1])?.id ?? null)
  }
  function startOver() {
    const lost = tabResults.filter(item => !item.saved).length
    if (!window.confirm(`'${TABS.find(item => item.id === tab)!.label}' 작업을 처음부터 시작할까요? 고른 사진과 ${lost ? `저장하지 않은 결과 ${lost}개가` : '작업이'} 사라집니다.`)) return
    setResults(current => current.filter(item => item.tab !== tab)); select(null); onError('')
    setRequests(current => ({ ...current, [tab]: '' }))
    if (tab === 'edit') setEditPhoto(null)
    else if (tab === 'draw') { setPhoto(null); setHistory({ past: [], present: emptyCollage(), future: [] }); setSelection(null); setInput('photo') }
    else setSlots({ object: emptySlot('object'), flat: emptySlot('flat') })
    onStatus('새로 시작합니다.')
  }

  // ---- 단축키 (Ctrl+Z) ----
  const undoKey = useRef((_direction: -1 | 1) => {})
  undoKey.current = direction => { if (tab === 'draw' && input === 'collage' && !result && !off) step(direction) }
  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing || event.key.toLowerCase() !== 'z' || document.querySelector('dialog[open]')
        || (target instanceof HTMLElement && target.closest('input:not([type=checkbox], [type=range]), textarea'))) return
      event.preventDefault()
      undoKey.current(event.shiftKey ? 1 : -1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])
  const closeDialog = useCallback(() => setDialog(null), [])
  const book = photos.find(item => item.id === productPhoto)

  return <section className="studio" hidden={!active} aria-label="AI 변환">
    {toolbar && createPortal(<>
      <Segmented label="AI 변환 종류" items={TABS} value={tab} disabled={off} onChange={id => setTab(id)} />
      <button disabled={off || !somethingToLose} title="고른 사진과 결과를 비우고 처음부터 시작" onClick={startOver}>새로 만들기</button>
      <div className="toolbar-spacer" />
      <button className="toolbar-copy" aria-label="클립보드 복사" disabled={off || !result} title="결과를 클립보드에 복사 (Ctrl+Shift+C)" onClick={copy}><span className="label">클립보드 복사</span><span className="label-short">복사</span></button>
      <select aria-label="저장 형식" value={format} onChange={event => setFormat(event.target.value as 'png' | 'jpg')}><option value="png">PNG</option><option value="jpg">JPG</option></select>
      <button className="primary" disabled={off || !result} title="결과를 출력 폴더에 저장 (Ctrl+S)" onClick={save}>저장</button>
    </>, toolbar)}

    <div className="studio-main">
      <div className="studio-stage">
        {result ? <FitStage size={result.image}>{scale => !view
          ? <BitmapCanvas bitmap={result.thumb} width={result.image.width * scale} className="illust-canvas" label="결과를 여는 중" />
          : holding ? <BitmapCanvas bitmap={view.before} width={result.image.width * scale} className="illust-canvas" label="바꾸기 전" />
          : <IllustTitleCanvas source={view.image} badge={shownTitle(result)} scale={scale} disabled={off} onChange={badge => changeTitle({ badge })} onError={onError} />}</FitStage>
          : !hasInput ? <div className="empty"><div className="drop-target studio-empty">{tab === 'edit' ? <>
            <strong>글로 적어 사진을 고칩니다</strong>
            <span>바꾸고 싶은 것을 적으면 그 부분만 고치고 나머지는 그대로 둡니다.</span>
            <div><button className="primary" disabled={off} onClick={() => choosePhoto('photo')}>사진 고르기</button></div>
          </> : tab === 'draw' ? <>
            <strong>사진을 그림으로 바꿉니다</strong>
            <span>사진 한 장을 그대로 바꾸거나, 여러 장을 한 장면으로 합쳐 바꿀 수 있습니다.</span>
            <div><button className="primary" disabled={off} onClick={() => choosePhoto('photo')}>사진 고르기</button><button disabled={off} onClick={() => { onError(''); setDialog('cutout') }}>여러 장 합치기</button></div>
          </> : <>
            <strong>제품 사진의 배경을 만듭니다</strong>
            <span>{subject === 'object' ? '사진에서 제품만 오려 새 배경에 놓습니다. 제품 모습은 사진 그대로입니다.' : '표지나 상자 앞면을 정면으로 펴서 새 배경에 놓습니다.'}</span>
            <div><button className="primary" disabled={off} onClick={() => choosePhoto(subject === 'object' ? 'product' : 'book')}>사진 고르기</button></div>
          </>}</div></div>
            : tab === 'product' ? <FitStage size={size}>{scale => <ProductView product={slot.bitmap!} setup={slot} subject={subject} size={size} scale={scale} />}</FitStage>
              : tab === 'edit' ? <FitStage size={size}>{scale => <PhotoView photo={editPhoto!.bitmap} crop={editPhoto!.crop} size={size} scale={scale} disabled={off} onCrop={crop => setEditPhoto(current => current && { ...current, crop })} />}</FitStage>
              : input === 'photo' ? <FitStage size={size}>{scale => <PhotoView photo={photo!.bitmap} crop={photo!.crop} size={size} scale={scale} disabled={off} onCrop={crop => setPhoto(current => current && { ...current, crop })} />}</FitStage>
                : <IllustCanvas layers={layers} selectedId={selection} size={size} showTitleArea={titleArea} disabled={off} onSelect={setSelection} onChange={(id, placement) => changeLayer(id, { placement })} />}
        {running && <RunOverlay attempt={running.attempt} note={running.note} progress={engine.progress} onCancel={() => void cancel()} />}
      </div>
      {(result || hasInput) && <p className="studio-caption">{result ? `${result.image.width} × ${result.image.height} px · ${result.saved ? '저장됨' : '저장 전'}`
        : `${ratio} · ${size.width} × ${size.height} px${tab === 'product' ? ' · 배경을 만들기 전 밑그림' : ''}`}</p>}
      {tabResults.length > 0 && <ResultStrip inputLabel={tab === 'product' ? '밑그림' : tab === 'draw' && input === 'collage' ? '배치' : '원본'} results={tabResults} selected={result?.id ?? null} disabled={off}
        onSelect={select} onRemove={removeResult} onHold={setHolding} />}
    </div>

    <aside className="studio-side" aria-label="AI 변환 설정">
      {!titleShown && <fieldset className="studio-options" disabled={off}>
        {tab === 'edit' ? editPhoto && <div className="studio-source"><span title={editPhoto.name}>{editPhoto.name}</span><button onClick={() => choosePhoto('photo')}>바꾸기</button></div> : tab === 'draw' ? <>
          {(photo || layers.length > 0) && <Segmented label="사진 수" items={INPUTS} value={input} onChange={value => { setInput(value); edited() }} />}
          {input === 'photo' && photo && <div className="studio-source"><span title={photo.name}>{photo.name}</span><button onClick={() => choosePhoto('photo')}>바꾸기</button></div>}
          {input === 'collage' && (layers.length > 0 || history.past.length + history.future.length > 0) && <div className="studio-source">
            <button onClick={() => { onError(''); setDialog('cutout') }}>사진 누끼 넣기</button>
            <button className="icon" aria-label="실행 취소" title="실행 취소 (Ctrl+Z)" disabled={!history.past.length} onClick={() => step(-1)}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5.5 3.5 2.5 6.5l3 3"/><path d="M2.5 6.5h7a4 4 0 0 1 0 8H7"/></svg></button>
            <button className="icon" aria-label="다시 실행" title="다시 실행 (Ctrl+Shift+Z)" disabled={!history.future.length} onClick={() => step(1)}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="m10.5 3.5 3 3-3 3"/><path d="M13.5 6.5h-7a4 4 0 0 0 0 8H9"/></svg></button>
          </div>}
        </> : <>
          <Segmented label="제품 종류" items={SUBJECTS} value={subject} onChange={value => { setSubject(value); edited() }} />
          {slot.bitmap && <div className="studio-source"><span title={slot.name}>{slot.name}</span><button onClick={() => choosePhoto(subject === 'object' ? 'product' : 'book')}>바꾸기</button></div>}
        </>}
        {hasInput && <label className="field-row"><span>비율</span><select aria-label="캔버스 비율" value={ratio} onChange={event => changeRatio(event.target.value as StudioRatio)}>{(tab === 'edit' ? STUDIO_RATIOS : ILLUST_RATIOS).map(item => <option key={item}>{item}</option>)}</select></label>}
        {tab === 'product' && slot.bitmap && <label className="field-row"><span>크기</span><input type="range" aria-label="제품 크기" min={PRODUCT_SCALE.min} max={PRODUCT_SCALE.max} step={PRODUCT_SCALE.step} value={slot.scale} onChange={event => changeSlot({ scale: event.target.valueAsNumber })} /></label>}
        {tab === 'draw' && input === 'collage' && layer && <>
          <LayerTools layers={layers} selected={layer} onSelect={setSelection} onOrder={orderLayer} onFlip={() => changeLayer(layer.id, { flipped: !layer.flipped })} onFeather={value => void feather(value)} onRemove={removeLayer} />
          <label className="studio-check"><input type="checkbox" checked={titleArea} onChange={event => setTitleArea(event.target.checked)} />타이틀 안전 영역</label>
        </>}
        <h2>{tab === 'edit' ? '이렇게 적어 보세요' : tab === 'draw' ? '화풍' : '배경'}</h2>
        {tab === 'edit' ? <ul className="studio-examples">{EDIT_EXAMPLES.map(text => <li key={text}><button onClick={() => setRequests(current => ({ ...current, edit: text }))}>{text}</button></li>)}</ul>
          : tab === 'draw' ? <TileGrid label="화풍" kind="style" items={STUDIO_STYLES} value={styleId} onChange={id => setStyleId(id)} /> : <>
          <TileGrid label="배경" kind="scene" items={scenesFirstFor(subject, STUDIO_SCENES)} value={slot.sceneId} onChange={sceneId => changeSlot({ sceneId })} />
          {slot.sceneId === 'solid_color' && <div className="field-row"><span>색</span><div className="studio-colors" role="radiogroup" aria-label="배경색">
            {STUDIO_COLOR_OPTIONS.map(({ id, label }) => <button key={id} className="swatch" role="radio" aria-checked={slot.color === id} aria-label={label} title={label}
              style={{ background: SWATCHES[id] }} onClick={() => changeSlot({ color: id })} />)}
          </div></div>}
        </>}
        {engine.status?.installed && <button className="link studio-uninstall" onClick={() => void engine.uninstall()}>AI 파일 삭제</button>}
      </fieldset>}
      {result && <div className="studio-title-toggle">
        <label><input type="checkbox" checked={result.titled} disabled={off} onChange={event => { changeTitle({ titled: event.target.checked }); setTitleOpen(event.target.checked) }} />타이틀 넣기</label>
        {result.titled && <button aria-expanded={titleShown} disabled={off} onClick={() => setTitleOpen(!titleShown)}>{titleShown ? '접기' : '타이틀 편집'}</button>}
      </div>}
      {result && titleShown && <fieldset className="studio-options" disabled={off}><IllustTitleForm size={result.image} badge={result.badge} onChange={badge => changeTitle({ badge })} /></fieldset>}
      {!titleShown && <div className="studio-make">
        <label className="studio-extra">{REQUESTS[tab].label}{REQUESTS[tab].optional && <span> (선택)</span>}<textarea aria-label={REQUESTS[tab].label} rows={2} disabled={off} maxLength={STUDIO_ADDITIONAL_LIMIT} placeholder={REQUESTS[tab].placeholder}
          value={requests[tab]} onChange={event => { const text = event.target.value.replace(/\s*\n\s*/g, ' '); setRequests(current => ({ ...current, [tab]: text })) }} /></label>
        {engine.status?.installed ? <>
          {tab === 'edit' ? <button className="primary" disabled={off || !hasInput || !request} title="지금 보이는 그림을 고칩니다" onClick={() => void generate()}>{result ? '이어서 수정하기' : '수정하기'}</button>
            : tab === 'product' && result ? <div className="studio-make-row">
              <button disabled={off} title="고른 배경으로 처음부터 새로 만듭니다" onClick={() => void generate()}>배경 만들기</button>
              <button className="primary" disabled={off || !request} title={request ? '지금 보이는 사진에서 요청사항만 바꿉니다' : '요청사항을 적으면 지금 보이는 사진을 고칠 수 있습니다'} onClick={() => void generate(true)}>이 사진 고치기</button>
            </div>
              : <button className="primary" disabled={off || !hasInput} onClick={() => void generate()}>{tab === 'product' ? '배경 만들기' : tabResults.length ? '다시 바꾸기' : '그림으로 바꾸기'}</button>}
        </> : <InstallCard engine={engine} />}
      </div>}
    </aside>

    {dialog === 'photo' || (dialog === 'book' && !book) ? <StudioDialog labelledBy="studio-picker-title" className="studio-picker-dialog" onClose={closeDialog}>
      <PhotoPicker photos={photos} openPhotos={openPhotos} onClose={closeDialog} onPick={id => { if (dialog === 'photo') void pickPhoto(id); else setProductPhoto(id) }} />
    </StudioDialog> : dialog === 'book' && book ? <StudioDialog key={book.id} labelledBy="studio-corners-title" className="cutout-dialog" onClose={closeDialog}>
      <BookCorners photo={book} readPhoto={readPhoto} onOther={() => setProductPhoto(null)} onClose={closeDialog} onUse={(name, bitmap) => { changeSlot({ name: safeName(name), bitmap }); setDialog(null) }} />
    </StudioDialog> : dialog === 'cutout' || dialog === 'product' ? <StudioDialog labelledBy="cutout-title" className="cutout-dialog" onClose={closeDialog}>
      <CutoutImport photos={photos} disabled={busy} readPhoto={readPhoto} openPhotos={openPhotos} destination={dialog === 'product' ? 'product' : 'illust'} initialPhoto={dialog === 'product' ? productPhoto : null}
        onInsert={dialog === 'product' ? takeProduct : insertCutouts} onClose={closeDialog} />
    </StudioDialog> : null}
  </section>
}
