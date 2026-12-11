import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type DragEvent } from 'react'
import { createRoot } from 'react-dom/client'
import type { ExtractedFrameResult, ImageAsset, PhotoApi, PhotoInfo, Placement, RegionShape, RegionStyle } from '../shared/model'
import { isColorRegionStyle, REGION_COLORS, REGION_STYLE_LABELS, REGION_STYLES, regionColor, validPlacement, validRegionColor } from '../shared/model'
import type { LibrarySticker, StickerMetadata } from '../shared/library'
import { LibraryPanel } from './LibraryPanel'
import { PictureImport, decodePicture, openPicture, type OpenedPicture } from './PictureImport'
import { CutoutImport, type CutoutItem } from './CutoutImport'
import { bitmapPng, rgbaBitmap } from './cutout'
import { CUTOUT_ASSET_PREFIX, CUTOUT_SESSION_PIXELS, cutoutName, cutoutPlacements, fitsCutoutBudget, isCutoutAssetId } from '../shared/cutout'
import { EditorCanvas, type SlotHint } from './EditorCanvas'
import { cutoutSlotPlaces, emptySlots } from '../shared/thumb-slots'
import { GifMaker } from './GifMaker'
import { StickerMaker } from './StickerMaker'
import { EmoticonMaker } from './EmoticonMaker'
import {
  DEFAULT_EMOTICON_OUTPUT_SIZE, EMOTICON_OUTPUT_MAX, EMOTICON_OUTPUT_MIN, EMOTICON_OUTPUT_PRESETS,
  clampEmoticonOutputSize, validEmoticonOutputSize
} from '../shared/emoticon'
import { CollageMaker } from './CollageMaker'
import { IllustCanvas, composeIllustBitmap, containIllustResult, featherIllust, type IllustCutout } from './IllustCanvas'
import { IllustBridge, ILLUST_VERSION_LIMIT, type IllustSnapshot, type IllustVersion } from './IllustBridge'
import { IllustTitleEditor, composeIllustTitle } from './IllustTitleEditor'
import { defaultBadge, hasBadgeText, type BadgeConfig } from '../shared/illust-badge'
import type { IllustStyleId } from '../shared/illust-prompts'
import { ILLUST_RATIOS, ILLUST_SIZES, initialIllustPlacement, resizeIllustPlacement, type IllustRatio } from '../shared/illust-compose'
import { InfoCardMaker, type InfoCardActions, type InfoCardOutputState } from './InfoCardMaker'
import { DEFAULT_INFO_CARD_WIDTH, INFO_CARD_WIDTHS } from '../shared/info-card'
import type { VideoRef } from '../shared/gif'
import type { UpdateState } from '../shared/update'
import { loadPref, savePref } from './remember'
import { ColorField, TextPanel } from './TextPanel'
import { FramePanel } from './FramePanel'
import { DEFAULT_FRAME, frameLayout, isNoFrame, sameFrame, validPhotoFrame, type PhotoFrame } from '../shared/frame'
import { BackgroundPanel, ShapePanel, TemplateGallery, validMyTemplates, MAX_MY_TEMPLATES, type MyTemplate, type ShapePreset, type TemplateFilter } from './ThumbPanel'
import { drawLayout, layoutTemplate, renderBackground, type ThumbLayout } from './thumb'
import { THUMB_TEMPLATES, templateById, templateColors, type ThumbTemplate } from '../shared/thumb-templates'
import { sceneEffectKeys, type StickerEffect } from '../shared/sticker-effects'
import { pruneStickerEffects } from './sticker-effect-cache'
import { StickerEffectPanel } from './StickerEffectPanel'
import { DEFAULT_BACKGROUND, SHAPE_STYLE_KEYS, THUMB_SESSION_ID, THUMB_SIZE, palette, validBackground, type ShapeItem, type ShapeStyle, type ThumbBackground } from '../shared/shapes'
import { ensureFont, ensureTextFonts, listSystemFonts, withMeasuredSize } from './text'
import { DEFAULT_TEXT, DEFAULT_TEXT_STYLE, MAX_MY_PRESETS, MAX_TEXTS, samePreset, validFontSize, validMyPresets, validRelSize, validTextStyle, type MyPreset, type TextItem, type TextStyle } from '../shared/text'
interface IllustTitleDraft { badge: BadgeConfig; savedBadge?: BadgeConfig }
const EMPTY_ILLUST_BADGE = defaultBadge()

function dirtyIllustTitle(draft: IllustTitleDraft | undefined): boolean {
  if (!draft || draft.badge === draft.savedBadge) return false
  return hasBadgeText(draft.badge) || !!draft.savedBadge && hasBadgeText(draft.savedBadge)
}

type RegionEffect = { style: RegionStyle; strength: number; shape: RegionShape; color?: string }
const validRegionEffect = (value: unknown): value is RegionEffect => {
  const v = value as Record<string, unknown> | null
  return !!v && typeof v === 'object' && REGION_STYLES.includes(v.style as RegionStyle) && typeof v.strength === 'number' && validStrength(v.strength)
    && ['ellipse', 'rect'].includes(v.shape as string) && (v.color === undefined || validRegionColor(v.color))
}
import { addAnnotation, addInpaintPatch, addInstance, addRegion, addShape, addText, applyLayout, applySavedLayout, fitSceneToSlots, orderSceneSlots, applyTheme, setBackground, setThumbRatio, setBgRemoval, setDemoire, setFrame, updateAnnotation, updateSelectedShape, setStickerEffect, clearAnnotations, clearInpaintPatches, clearRegions, clearShapes, clearStickers, clearTexts, updateSelectedText, setAdjustments, updateSelectedRegion, validStrength, updateSelected, removeSelected, duplicateSelected, reorderSelected, emptyHistory, commitScene, undoScene, redoScene, MAX_INSTANCES, MAX_REGIONS, MAX_DECODED_STICKER_PIXELS, type Scene, type SceneHistory } from '../shared/scene'
import { DEFAULT_ANNOTATION_SETTINGS, moveAnnotation, validAnnotationDefaults, type AnnotationDefaults, type AnnotationItem, type AnnotationKind } from '../shared/annotations'
import { AnnotationPanel } from './AnnotationPanel'
import { AiPanel, type AiSubTab } from './AiPanel'
import type { AiModelId, AiModelInfo, AiModelProgress } from '../shared/ai-models'
import { DEFAULT_BG_BLUR, DEFAULT_BG_COLOR, DEFAULT_DEMOIRE_MAX_SIDE, MAX_AI_LAYER_PIXELS, type BgRemoval, type BgRemovalMode, type BrushStroke, type DemoireMaxSide } from '../shared/ai-edit'
import { DemoireCancelledError, resetAiModelSession, runAiBackgroundMatte, runAiDemoire, runAiInpaint, stopAiWorker, type AiLayerEntry } from './ai-engine'
import { renderPhotoWithPatches } from './ai-compose'
import { createPhotoSession, editPhotoSession, savePhotoSession, discardPhotoSession, sessionAiLayers, sessionAssets, isPhotoSaved, reorderPhotos, sortPhotos, type PhotoSession, type PhotoSortMode } from '../shared/photo-session'
import { DEFAULT_OUTPUT, validOutput, outputSize, outputKey, type OutputSettings } from '../shared/output'
import { BUNDLED_FONTS } from '../shared/fonts'
import { DEFAULT_WATERMARK, WATERMARK_COLORS, WATERMARK_POSITION_LABELS, WATERMARK_POSITIONS, validWatermark, type WatermarkSettings } from '../shared/watermark'
import { ensureWatermarkFont } from './watermark'
import { composeBitmap, composePng, encodePng } from './export'
import { thumbCanvasSize, type ThumbRatio } from '../shared/thumb-ratio'
import { isNeutral, MAX_USER_ADJUST_PRESETS, normalizeAdjustPresetName, sameAdjustments, NEUTRAL_ADJUSTMENTS, validUserAdjustPresets, type AdjustPreset, type Adjustments } from '../shared/filters'
import { AdjustPanel } from './AdjustPanel'
import { ModeRail, type Mode } from './ModeRail'
import { PHOTO_DRAG_MIME, PhotoFilmstrip } from './PhotoFilmstrip'
import { StatusBar } from './StatusBar'
import { ShortcutsModal } from './ShortcutsModal'
import { CROP_LABELS, CROP_PRESETS, aspectRatio, centeredCrop, cropArea, fullCrop, hasOrientation, isPortraitAspect, moveCrop, normalizeCrop, orient, sameCrop, type Crop, type CropAspect, type CropRect } from '../shared/crop'
import { turnScene, turnedSize, type Turn } from '../shared/turn'
import { renderOriented, sampleOriented } from './turn-photo'
import { LEVEL_RANGE, estimateTilt } from '../shared/level'
import { faceRegion } from '../shared/faces'
import { detectFaces } from './face-detect'
import { MAX_STRAIGHTEN, normalizeStraighten } from '../shared/straighten'
import './style.css'
const validTextDefaults = (value: unknown): value is { style: TextStyle; relSize: number } => {
  const v = value as Record<string, unknown> | null
  return !!v && typeof v === 'object' && validTextStyle(v.style) && validRelSize(v.relSize)
}
/** Which side tab edits the selected item. */
function selectedKind(scene: Scene): 'stickers' | 'regions' | 'text' | 'annotations' | 'shapes' | null {
  const id = scene.selectedId
  if (!id) return null
  return scene.texts.some(item => item.id === id) ? 'text'
    : (scene.annotations ?? []).some(item => item.id === id) ? 'annotations'
    : scene.shapes.some(item => item.id === id) ? 'shapes'
    : scene.regions.some(item => item.id === id) ? 'regions'
    : scene.stickers.some(item => item.id === id) ? 'stickers'
    : null
}

declare global { interface Window { photokkumi: PhotoApi } }
const THUMB = THUMB_SESSION_ID
const blobUrl = (blob: Blob) => new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result as string); reader.onerror = () => reject(new Error('미리보기를 만들 수 없습니다.')); reader.readAsDataURL(blob) })
interface DecodedAsset extends Omit<ImageAsset, 'bytes'> { bitmap: ImageBitmap }
/** Decoded library stickers count against MAX_DECODED_STICKER_PIXELS; session cutouts have their own budget (shared/cutout.ts). */
const libraryPixels = (map: ReadonlyMap<string, DecodedAsset>) => [...map.values()].reduce((sum, item) => isCutoutAssetId(item.id) ? sum : sum + item.width * item.height, 0)
async function decode(asset: ImageAsset): Promise<DecodedAsset> {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(asset.bytes)], { type: asset.mime }), { imageOrientation: 'from-image' })
  if (bitmap.width !== asset.width || bitmap.height !== asset.height) {
    bitmap.close()
    throw new Error('이미지의 방향 또는 크기를 확인할 수 없습니다.')
  }
  return { id: asset.id, name: asset.name, width: asset.width, height: asset.height, mime: asset.mime, bitmap }
}
function App() {
  const [output, setOutput] = useState<OutputSettings>({ ...DEFAULT_OUTPUT })
  const [outputLoaded, setOutputLoaded] = useState(false)
  const outputWrite = useRef<Promise<void>>(Promise.resolve())
  const [outputFolder, setOutputFolder] = useState<string | null>(null)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<'format' | 'watermark'>('format')
  const settingsAnchor = useRef<HTMLDivElement>(null)
  const [update, setUpdate] = useState<UpdateState | null>(null)
  const [dismissedUpdate, setDismissedUpdate] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void window.photokkumi.getUpdateState().then(result => { if (alive && result.ok) setUpdate(result.value) })
    const off = window.photokkumi.onUpdateState(state => setUpdate(state))
    return () => { alive = false; off() }
  }, [])
  // HEIC photos take about a second each to convert, so a batch reports how far it got.
  // Progress arrives on its own IPC channel and can land after the import's result; only show it while an import is waiting.
  const importingPhotos = useRef(0)
  useEffect(() => window.photokkumi.onPhotoProgress((done, total) => { if (importingPhotos.current) setStatus(`사진 불러오는 중… ${done}/${total}`) }), [])
  async function importPhotos<T>(call: () => Promise<T>): Promise<T> {
    importingPhotos.current++
    try { return await call() } finally { importingPhotos.current-- }
  }
  const [dragging, setDragging] = useState<false | 'photos' | 'stickers'>(false)
  // Numeric position fields stay folded until wanted; the choice is a per-viewer convenience.
  const [fieldsOpen, setFieldsOpen] = useState(() => { try { return localStorage.getItem('pk.placementFields') === 'open' } catch { return false } })
  const toggleFields = () => setFieldsOpen(open => { try { localStorage.setItem('pk.placementFields', open ? 'closed' : 'open') } catch { /* storage unavailable */ } return !open })
  const dragDepth = useRef(0)
  const libraryDialog = useRef<HTMLDialogElement>(null)
  const [photos, setPhotos] = useState<PhotoInfo[]>([])
  const photosRef = useRef(photos)
  photosRef.current = photos
  const [sortMode, setSortMode] = useState<PhotoSortMode | null>(null)
  const draggingPhotoId = useRef<string | null>(null)
  const [, setSessionTick] = useState(0)
  const sessions = useRef(new Map<string, PhotoSession>())
  const activeId = useRef<string | null>(null)
  const [pendingPhoto, setPendingPhoto] = useState<string | null>(null)
  const switchDialog = useRef<HTMLDialogElement>(null)
  /** The decoded photo as opened (EXIF applied); `photo` below is it turned by the scene's quarter turns. */
  const [rawPhoto, setPhotoState] = useState<DecodedAsset | null>(null)
  // The shown photo also in a ref: a save right after switching back from the thumbnail must not see the old render's value.
  const livePhoto = useRef<DecodedAsset | null>(null)
  const setPhoto = (next: DecodedAsset | null) => { livePhoto.current = next; setPhotoState(next) }
  // Pre-convert the next 1–2 photos in the background while editing so "저장하고 다음" switches immediately.
  useEffect(() => {
    const id = rawPhoto?.id
    if (!id || photos.length < 2) return
    const index = photos.findIndex(item => item.id === id)
    if (index < 0) return
    const upcoming = photos.slice(index + 1, index + 3).map(item => item.id)
    if (upcoming.length) void window.photokkumi.prefetchPhotos(upcoming)
  }, [rawPhoto?.id, photos])
  const [history, setHistory] = useState<SceneHistory>(emptyHistory)
  const currentHistory = useRef(history)
  const assets = useRef(new Map<string, DecodedAsset>())
  const scene = history.present
  /** Turned/straightened copy of the current photo; rebuilt only when the photo, its turn or its tilt changes. */
  const turnCache = useRef<{ raw: DecodedAsset; turn?: Turn; straighten?: number; photo: DecodedAsset } | null>(null)
  function turnedPhoto(raw: DecodedAsset | null, turn: Turn | undefined, straighten: number | undefined): DecodedAsset | null {
    if (!raw || (!turn && !straighten)) return raw
    const cached = turnCache.current
    if (cached?.raw === raw && cached.turn === turn && cached.straighten === straighten) return cached.photo
    const photo = { ...raw, ...turnedSize(raw, turn), bitmap: renderOriented(raw.bitmap, turn, straighten) }
    // The canvas may still show the previous copy until this render commits.
    if (cached) setTimeout(() => cached.photo.bitmap.close(), 1000)
    turnCache.current = { raw, turn, straighten, photo }
    return photo
  }
  const photo = turnedPhoto(rawPhoto, scene.turn, scene.straighten)
  const placement = scene.stickers.find(item => item.id === scene.selectedId) ?? null
  const region = scene.regions.find(item => item.id === scene.selectedId) ?? null
  const textItem = scene.texts.find(item => item.id === scene.selectedId) ?? null
  const shapeItem = scene.shapes.find(item => item.id === scene.selectedId) ?? null
  const annotationItem = (scene.annotations ?? []).find(item => item.id === scene.selectedId) ?? null
  const selection: Placement | null = placement ?? region ?? textItem ?? shapeItem
  const [regionDefaults, setRegionDefaults] = useState<RegionEffect>(() => loadPref('pk.regionDefaults', { style: 'blur', strength: 50, shape: 'ellipse' }, validRegionEffect))
  const [annotationDefaults, setAnnotationDefaults] = useState<AnnotationDefaults>(() => loadPref('pk.annotationDefaults', { ...DEFAULT_ANNOTATION_SETTINGS }, validAnnotationDefaults))
  const liveBase = useRef<Scene | null>(null)
  type SideTab = 'stickers' | 'regions' | 'ai' | 'text' | 'annotations' | 'adjust' | 'crop' | 'frame'
  const [sideTab, setSideTab] = useState<SideTab>('stickers')
  const [aiSubTab, setAiSubTab] = useState<AiSubTab>('eraser')
  const [aiModels, setAiModels] = useState<AiModelInfo[]>([])
  const [aiProgress, setAiProgress] = useState<Partial<Record<AiModelId, AiModelProgress>>>({})
  const aiDownloadingRef = useRef(new Set<AiModelId>())
  const [aiWorking, setAiWorking] = useState(false)
  const [demoireMaxSide, setDemoireMaxSide] = useState<DemoireMaxSide>(DEFAULT_DEMOIRE_MAX_SIDE)
  const [demoireProgress, setDemoireProgress] = useState<{ done: number; total: number } | null>(null)
  const demoireAbortRef = useRef<AbortController | null>(null)
  const [eraserRadius, setEraserRadius] = useState(32)
  const [eraserStrokes, setEraserStrokes] = useState<BrushStroke[]>([])
  const [bgDefaults, setBgDefaults] = useState<{ mode: BgRemovalMode; blur: number; color: string }>({ mode: 'transparent', blur: DEFAULT_BG_BLUR, color: DEFAULT_BG_COLOR })
  const aiLayers = useRef(new Map<string, AiLayerEntry>())
  const [aiLayerVersion, setAiLayerVersion] = useState(0)
  // Look of the next text; relSize is the font size relative to the photo's short edge so captions match across photos.
  type TextDefaults = { style: TextStyle; relSize: number }
  const [textDefaults, setTextDefaults] = useState<TextDefaults>(() => loadPref('pk.textDefaults', { style: { ...DEFAULT_TEXT_STYLE }, relSize: 0.08 }, validTextDefaults))
  const [systemFonts, setSystemFonts] = useState<string[] | null>(null)
  const [myPresets, setMyPresets] = useState<MyPreset[]>(() => loadPref('pk.textPresets', [], validMyPresets))
  function storeMyPresets(next: MyPreset[]) { setMyPresets(next); savePref('pk.textPresets', next) }
  const textArea = useRef<HTMLTextAreaElement>(null)
  const focusNewText = useRef(false)
  const [mode, setMode] = useState<Mode>('photo')
  type ThumbTab = 'template' | 'background' | 'text' | 'deco'
  const [thumbTab, setThumbTab] = useState<ThumbTab>('template')
  const [decoTab, setDecoTab] = useState<'stickers' | 'shapes'>('stickers')
  const [templateFilter, setTemplateFilter] = useState<TemplateFilter>('all')
  const [thumbFormat, setThumbFormat] = useState<'jpg' | 'png'>(() => loadPref('pk.thumbFormat', 'jpg', (value): value is 'jpg' | 'png' => value === 'jpg' || value === 'png'))
  const [myTemplates, setMyTemplates] = useState<MyTemplate[]>(() => loadPref('pk.thumbTemplates', [], validMyTemplates))
  /** The photo the editor showed before the thumbnail tab opened; it comes back on return. */
  const photoModeId = useRef<string | null>(null)
  /** Decoded background photo of the thumbnail (full size, cover-cropped when drawn). */
  const thumbSource = useRef<{ id: string; bitmap: ImageBitmap } | null>(null)
  const [thumbPhoto, setThumbPhoto] = useState<ImageBitmap | null>(null)
  const textTabOpen = mode === 'thumb' ? thumbTab === 'text' : sideTab === 'text'
  useEffect(() => { if (textTabOpen && systemFonts === null) void listSystemFonts().then(setSystemFonts) }, [textTabOpen, systemFonts])
  // The region tab is the blur/mosaic tool: it stays on until another tab, Esc or the toolbar button.
  const drawMode = sideTab === 'regions' && mode === 'photo' && !!photo
  const lamaInstalled = !!aiModels.find(item => item.id === 'lama')?.installed
  const eraserMode = sideTab === 'ai' && aiSubTab === 'eraser' && lamaInstalled && mode === 'photo' && !!photo && !aiWorking
  // The annotation tab draws arrows, callouts, numbered badges and loupes directly on the photo.
  const annotationMode = sideTab === 'annotations' && mode === 'photo' && !!photo
  // The crop tab is the crop tool: the canvas shows the whole photo with the crop box until the tab closes.
  const cropMode = sideTab === 'crop' && mode === 'photo' && !!photo
  /** Crop being edited; it becomes one undo step when the tool closes (완료/Enter, another tab, saving, switching photos). Esc drops it. */
  type CropDraft = { photoId: string; width: number; height: number; crop: Crop }
  const [cropDraft, setCropDraftState] = useState<CropDraft | null>(null)
  const cropDraftRef = useRef<CropDraft | null>(null)
  const setCropDraft = (next: CropDraft | null) => { cropDraftRef.current = next; setCropDraftState(next) }
  /** 가로/세로 choice for ratio presets (4:3 ↔ 3:4). */
  const [cropPortrait, setCropPortrait] = useState(false)
  const [incomingVideo, setIncomingVideo] = useState<{ ref: VideoRef; nonce: number } | null>(null)
  const [gifBusy, setGifBusy] = useState(false)
  const [makerBusy, setMakerBusy] = useState(false)
  const [emoticonBusy, setEmoticonBusy] = useState(false)
  const [emoticonOutputSize, setEmoticonOutputSize] = useState<number>(() =>
    loadPref('pk.emoticonOutputSize', DEFAULT_EMOTICON_OUTPUT_SIZE, validEmoticonOutputSize)
  )
  const [emoticonSizeText, setEmoticonSizeText] = useState<string>(() => String(emoticonOutputSize))
  const applyEmoticonOutputSize = (next: number) => {
    const clamped = clampEmoticonOutputSize(next, emoticonOutputSize)
    setEmoticonOutputSize(clamped)
    setEmoticonSizeText(String(clamped))
    savePref('pk.emoticonOutputSize', clamped)
  }
  const handleEmoticonSizeInput = (raw: string) => {
    setEmoticonSizeText(raw)
    const trimmed = raw.trim()
    if (!/^\d+$/.test(trimmed)) return
    const parsed = Number(trimmed)
    if (validEmoticonOutputSize(parsed)) {
      setEmoticonOutputSize(parsed)
      savePref('pk.emoticonOutputSize', parsed)
    }
  }
  const commitEmoticonSizeInput = () => {
    const trimmed = emoticonSizeText.trim()
    if (!trimmed) { setEmoticonSizeText(String(emoticonOutputSize)); return }
    applyEmoticonOutputSize(Number(trimmed))
  }
  const [collageBusy, setCollageBusy] = useState(false)
  const [cardBusy, setCardBusy] = useState(false)
  const [makerOutput, setMakerOutput] = useState({ canSave: false, canCopy: false, saving: false, copying: false })
  const [emoticonOutput, setEmoticonOutput] = useState({ canSave: false, canCopy: false, saving: false, copying: false })
  const [collageOutput, setCollageOutput] = useState({ canSave: false, canCopy: false, saving: false, copying: false, loading: false, saveLabel: '합친 사진 저장' })
  const [gifFrameState, setGifFrameState] = useState({ canExtract: false, extracting: false })
  const gifActions = useRef({ extractFrame: () => {} })
  const [cardOutput, setCardOutput] = useState<InfoCardOutputState>({ canSave: false, canCopy: false, saving: false, copying: false, width: DEFAULT_INFO_CARD_WIDTH })
  const makerActions = useRef({ save: () => {}, copy: () => {} })
  const emoticonActions = useRef({ save: () => {}, copy: () => {} })
  const collageActions = useRef({ save: () => {}, copy: () => {} })
  const cardActions = useRef<InfoCardActions>({ save: () => {}, copy: () => {}, setWidth: () => {} })
  const showError = useCallback((text: string) => setError(text), [])
  const showStatus = useCallback((text: string) => setStatus(text), [])
  const activeSession = photo ? sessions.current.get(photo.id) : undefined
  const referencedAssetsForCurrent = activeSession ? sessionAssets(activeSession) : []
  const watermark: WatermarkSettings = output.watermark ?? DEFAULT_WATERMARK
  const watermarkStickerId = output.watermark?.enabled && output.watermark.kind === 'sticker' ? output.watermark.stickerId : null
  const watermarkStickerRef = useRef<string | null>(null)
  watermarkStickerRef.current = watermarkStickerId
  const [watermarkBitmap, setWatermarkBitmap] = useState<ImageBitmap | null>(null)
  const watermarkDecode = useRef<{ id: string; promise: Promise<ImageBitmap | null> } | null>(null)
  const referencedIds = [...new Set([...[...sessions.current.values()].flatMap(sessionAssets), ...(watermarkStickerId ? [watermarkStickerId] : [])])]
  const [busy, setBusy] = useState(false)
  // Type right away into a new text: the placeholder is selected so the first keystroke replaces it.
  // Runs once the add operation has finished, because the textarea is disabled while busy.
  useEffect(() => {
    const input = textArea.current
    if (!focusNewText.current || busy || !input || input.disabled) return
    focusNewText.current = false
    input.focus(); input.select()
  }, [busy, history])
  const operation = useRef(false)
  const [status, setStatus] = useState('사진을 열어 시작하세요.')
  const [error, setError] = useState('')
  const [libraryItems, setLibraryItems] = useState<LibrarySticker[]>([])
  const libraryItemsRef = useRef<LibrarySticker[]>([])
  libraryItemsRef.current = libraryItems
  const [dirty, setDirty] = useState(false)
  const [illustLayers, setIllustLayers] = useState<IllustCutout[]>([])
  const [illustRatio, setIllustRatio] = useState<IllustRatio>('3:4')
  const [illustTitleArea, setIllustTitleArea] = useState(false)
  const [illustSelection, setIllustSelection] = useState<string | null>(null)
  const [illustName, setIllustName] = useState('')
  const [illustDirty, setIllustDirty] = useState(false)
  const [illustStage, setIllustStage] = useState<'layout' | 'bridge' | 'title'>('layout')
  const illustBridge = illustStage === 'bridge'
  const illustTitle = illustStage === 'title'
  const [illustTitles, setIllustTitles] = useState<Record<string, IllustTitleDraft>>({})
  const [illustTitleSource, setIllustTitleSource] = useState('composition')
  const [illustFinalFormat, setIllustFinalFormat] = useState<'png' | 'jpg'>('png')
  const [illustExport, setIllustExport] = useState<IllustSnapshot | null>(null)
  const [illustVersions, setIllustVersions] = useState<IllustVersion[]>([])
  const [illustVersionId, setIllustVersionId] = useState<string | null>(null)
  const illustVersion = illustVersions.find(version => version.id === illustVersionId)
  const illustTitleVersion = illustVersions.find(version => version.id === illustTitleSource)
    ?? (illustLayers.length ? undefined : illustVersions.at(-1))
  const illustTitleKey = illustTitleVersion?.id ?? 'composition'
  const illustTitleBadge = illustTitles[illustTitleKey]?.badge ?? EMPTY_ILLUST_BADGE
  const illustHasSource = illustLayers.length > 0 || illustVersions.length > 0
  const canImportIllust = illustLayers.length > 0 && illustVersions.length < ILLUST_VERSION_LIMIT
  const illustSize = ILLUST_SIZES[illustRatio]
  const illustSelected = illustLayers.find(layer => layer.id === illustSelection)
  const illustBitmaps = useRef(new Set<ImageBitmap>())
  useEffect(() => {
    const next = new Set<ImageBitmap>()
    for (const { bitmap, feathered } of illustLayers) {
      next.add(bitmap)
      if (feathered) next.add(feathered)
    }
    if (illustExport) next.add(illustExport.bitmap)
    for (const version of illustVersions) { next.add(version.before.bitmap); next.add(version.after) }
    for (const bitmap of illustBitmaps.current) if (!next.has(bitmap)) bitmap.close()
    illustBitmaps.current = next
  }, [illustLayers, illustExport, illustVersions])
  useEffect(() => () => { for (const bitmap of illustBitmaps.current) bitmap.close() }, [])
  // Edits can wait in both the thumbnail and the editor's photo (switching tabs does not ask to save).
  const cropPending = !!cropDraft && !!photo && cropDraft.photoId === photo.id && !sameCrop(normalizeCrop(cropDraft.crop, cropDraft), scene.crop)
  const anyDirty = illustDirty || Object.values(illustTitles).some(dirtyIllustTitle) || illustVersions.some(version => !version.saved) || dirty || cropPending || [...sessions.current.values()].some(session => session.dirty)
  const [closeRequest, setCloseRequest] = useState<string | null>(null)
  const closeDialog = useRef<HTMLDialogElement>(null)
  useEffect(() => window.photokkumi.onCloseRequested(setCloseRequest), [])
  useEffect(() => {
    if (!closeRequest || busy) return
    switchDialog.current?.close(); setPendingPhoto(null)
    libraryDialog.current?.close(); setLibraryOpen(false)
    setCutoutOpen(false)
    if (!anyDirty) {
      void resolveClose('close').catch(value => setError(String(value)))
    } else if (!closeDialog.current?.open) closeDialog.current?.showModal()
  }, [closeRequest, busy, anyDirty])
  useEffect(() => {
    if (!settingsOpen) { setSettingsTab('format'); return }
    const close = (event: PointerEvent) => { if (!settingsAnchor.current?.contains(event.target as Node)) setSettingsOpen(false) }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [settingsOpen])
  useEffect(() => { if (libraryOpen && !libraryDialog.current?.open) libraryDialog.current?.showModal() }, [libraryOpen])
  const closeLibrary = () => { if (!operation.current) { libraryDialog.current?.close(); setLibraryOpen(false) } }
  // 그림 가져오기 lives inside the sticker manager; its decoded picture is closed when replaced or when the manager closes.
  const [picture, setPicture] = useState<OpenedPicture | null>(null)
  const [libraryNotice, setLibraryNotice] = useState('')
  useEffect(() => () => picture?.bitmap.close(), [picture])
  useEffect(() => { if (!libraryOpen) { setPicture(null); setLibraryNotice('') } }, [libraryOpen])
  // The cutout dialog owns the matte cache while open.
  const [cutoutOpen, setCutoutOpen] = useState(false)
  const cutoutDialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = cutoutDialog.current
    if (cutoutOpen && dialog && !dialog.open) dialog.showModal()
    if (!cutoutOpen && dialog?.open) dialog.close()
  }, [cutoutOpen])
  useEffect(() => { if (mode !== 'thumb' && mode !== 'illust') setCutoutOpen(false) }, [mode])
  useEffect(() => () => {
    rawPhoto?.bitmap.close()
    const cached = turnCache.current
    if (cached && cached.raw === rawPhoto) { turnCache.current = null; setTimeout(() => cached.photo.bitmap.close(), 1000) }
  }, [rawPhoto])
  useEffect(() => () => thumbSource.current?.bitmap.close(), [])
  useEffect(() => {
    const keep = new Set([...sessions.current.values()].flatMap(sessionAssets))
    if (watermarkStickerId) keep.add(watermarkStickerId)
    for (const [id, asset] of assets.current) if (!keep.has(id)) { asset.bitmap.close(); assets.current.delete(id) }
    const keepAi = new Set([...sessions.current.values()].flatMap(sessionAiLayers))
    for (const [id, layer] of aiLayers.current) if (!keepAi.has(id)) { layer.bitmap.close(); aiLayers.current.delete(id) }
    const effectScenes = [...sessions.current.values()].flatMap(item => [item.history.present, ...item.history.past, ...item.history.future, item.checkpoint])
    pruneStickerEffects(effectScenes.flatMap(sceneEffectKeys), sceneEffectKeys(history.present))
  }, [history, photo, dirty, photos, watermarkStickerId])
  useEffect(() => {
    const cache = assets.current
    const aiCache = aiLayers.current
    return () => {
      for (const asset of cache.values()) asset.bitmap.close(); cache.clear()
      for (const layer of aiCache.values()) layer.bitmap.close(); aiCache.clear()
      stopAiWorker()
    }
  }, [])
  useEffect(() => {
    let alive = true
    const loadModels = () => {
      void window.photokkumi.aiModelStatus().then(result => {
        if (alive && result.ok) setAiModels(result.value)
      })
    }
    loadModels()
    const off = window.photokkumi.onAiModelProgress(prog => {
      if (!aiDownloadingRef.current.has(prog.id)) return
      setAiProgress(current => ({ ...current, [prog.id]: prog }))
    })
    return () => { alive = false; off() }
  }, [])
  useEffect(() => {
    if (sideTab === 'ai' || !libraryOpen) {
      void window.photokkumi.aiModelStatus().then(result => { if (result.ok) setAiModels(result.value) })
    }
  }, [sideTab, libraryOpen])
  useEffect(() => { setEraserStrokes([]) }, [photo?.id, sideTab, aiSubTab])
  const watermarkFontId = output.watermark?.enabled && output.watermark.kind === 'text' ? output.watermark.fontId : null
  useEffect(() => {
    if (watermarkFontId) void ensureWatermarkFont(output.watermark).catch(() => undefined)
  }, [watermarkFontId])
  const watermarkStickerExists = !!watermarkStickerId && libraryItems.some(item => item.id === watermarkStickerId)
  async function ensureWatermarkSticker(id = watermarkStickerRef.current): Promise<ImageBitmap | null> {
    if (!id || !libraryItemsRef.current.some(item => item.id === id)) {
      if (watermarkStickerRef.current === id) setWatermarkBitmap(null)
      return null
    }
    const cached = assets.current.get(id)
    if (cached) {
      if (watermarkStickerRef.current === id) setWatermarkBitmap(cached.bitmap)
      return cached.bitmap
    }
    if (watermarkDecode.current?.id === id) return watermarkDecode.current.promise
    const promise = (async () => {
      try {
        const result = await window.photokkumi.useSticker(id)
        if (!result.ok) return null
        const existing = assets.current.get(id)
        if (existing) {
          if (watermarkStickerRef.current === id) setWatermarkBitmap(existing.bitmap)
          return existing.bitmap
        }
        const total = libraryPixels(assets.current)
        if (total + result.value.width * result.value.height > MAX_DECODED_STICKER_PIXELS) return null
        const decoded = await decode(result.value)
        assets.current.set(id, decoded)
        if (watermarkStickerRef.current === id) setWatermarkBitmap(decoded.bitmap)
        if (activeId.current && activeId.current !== THUMB) void syncReferences().catch(() => undefined)
        return decoded.bitmap
      } catch {
        return null
      } finally {
        if (watermarkDecode.current?.id === id) watermarkDecode.current = null
      }
    })()
    watermarkDecode.current = { id, promise }
    return promise
  }
  useEffect(() => {
    if (!watermarkStickerId || !watermarkStickerExists) { setWatermarkBitmap(null); return }
    const cached = assets.current.get(watermarkStickerId)
    if (cached) { setWatermarkBitmap(cached.bitmap); return }
    if (busy || !photo || photo.id === THUMB) return
    void ensureWatermarkSticker(watermarkStickerId)
  }, [watermarkStickerId, watermarkStickerExists, busy, photo])
  useEffect(() => {
    if (!busy && activeId.current && activeId.current !== THUMB) void syncReferences().catch(() => undefined)
  }, [watermarkStickerId, watermarkBitmap])
  function updateWatermark(patch: Partial<WatermarkSettings>) {
    const next: WatermarkSettings = { ...watermark, ...patch }
    if (!validWatermark(next)) return
    setOutput(current => ({ ...current, watermark: next }))
  }
  async function syncReferences(id = activeId.current) {
    if (!id) return
    const session = sessions.current.get(id)!
    const wmId = watermarkStickerRef.current
    // Session cutouts are not library stickers: main never sees their ids.
    const ids = [...new Set([...sessionAssets(session).filter(item => !isCutoutAssetId(item)), ...(wmId && assets.current.has(wmId) ? [wmId] : [])])]
    const result = await window.photokkumi.setStickerReferences(id, ids)
    if (!result.ok) throw new Error(result.error)
  }
  function applyHistory(next: SceneHistory) {
    if (!activeId.current) return
    sessions.current.set(activeId.current, editPhotoSession(sessions.current.get(activeId.current)!, next))
    currentHistory.current = next; setHistory(next)
    setDirty(true); setStatus('')
    void syncReferences().catch(value => setError(String(value)))
  }
  function editScene(next: Scene) { liveBase.current = null; applyHistory(commitScene(currentHistory.current, next)) }
  /** Slider drags preview without history entries; commitLive turns the whole drag into one undo step. */
  function liveEdit(next: Scene) {
    if (!activeId.current) return
    liveBase.current ??= currentHistory.current.present
    const history = { ...currentHistory.current, present: next }
    sessions.current.set(activeId.current, editPhotoSession(sessions.current.get(activeId.current)!, history))
    currentHistory.current = history; setHistory(history); setDirty(true)
  }
  function commitLive() {
    const base = liveBase.current
    if (!base) return
    liveBase.current = null
    applyHistory(commitScene({ ...currentHistory.current, present: base }, currentHistory.current.present))
  }
  /**
   * 얼굴 자동 가리기: finds faces in the photo as shown and adds an ellipse region on each with the current
   * blur/mosaic and strength, as one undo step. Faces already under a region are skipped, so pressing it again adds nothing.
   */
  const autoBlurFaces = () => run(async () => {
    if (!photo || photo.id === THUMB || mode !== 'photo') return
    commitLive()
    setStatus('얼굴을 찾는 중…')
    const { faces, scale } = await detectFaces(photo.bitmap)
    const current = currentHistory.current.present
    const covered = (x: number, y: number) => current.regions.some(item => ((x - item.x) / (item.width / 2)) ** 2 + ((y - item.y) / (item.height / 2)) ** 2 <= 1)
    let next = current, added = 0, skipped = 0, over = 0
    for (const face of faces) {
      const box = faceRegion(face, scale, photo)
      if (!box) continue
      if (covered(box.x, box.y)) { skipped++; continue }
      if (next.regions.length >= MAX_REGIONS) { over++; continue }
      next = addRegion(next, {
        id: crypto.randomUUID(), ...box, rotation: 0, style: regionDefaults.style, strength: regionDefaults.strength, shape: 'ellipse',
        ...(isColorRegionStyle(regionDefaults.style) ? { color: regionColor(regionDefaults) } : {})
      })
      added++
    }
    if (added) editScene({ ...next, selectedId: null })
    const effect = REGION_STYLE_LABELS[regionDefaults.style]
    const effectWith = regionDefaults.style === 'solid' ? `${effect}으로` : `${effect}로`
    setStatus(added
      ? `얼굴 ${added}곳을 ${effectWith} 가렸습니다.${skipped ? ` 이미 가린 ${skipped}곳은 건너뛰었습니다.` : ''}${over ? ` 한 사진 최대 ${MAX_REGIONS}곳이라 ${over}곳은 넣지 못했습니다.` : ''} 놓친 얼굴은 직접 그리고, 잘못 잡힌 곳은 선택해 지우세요.`
      : skipped ? `찾은 얼굴 ${skipped}곳은 이미 가려져 있습니다.` : '얼굴을 찾지 못했습니다. 작거나 옆을 본 얼굴은 놓칠 수 있으니 직접 그려 가려 주세요.')
  })
  function changeRegionEffect(effect: RegionEffect, live = false) {
    if (!validStrength(effect.strength)) return
    if (effect.color !== undefined && !validRegionColor(effect.color)) return
    const stored: RegionEffect = effect.color !== undefined ? { ...effect, color: effect.color.toLowerCase() } : effect
    setRegionDefaults(stored)
    savePref('pk.regionDefaults', stored)
    const current = currentHistory.current.present
    if (!current.regions.some(item => item.id === current.selectedId)) return
    const applied = isColorRegionStyle(stored.style) ? { ...stored, color: regionColor(stored) } : stored
    const next = updateSelectedRegion(current, applied)
    if (live) liveEdit(next); else editScene(next)
  }
  function changeAdjust(key: keyof Adjustments, value: number, live = false) {
    if (!photo || !Number.isInteger(value) || Math.abs(value) > 100) return
    const current = currentHistory.current.present
    if (current.adjust[key] === value) return
    const next = setAdjustments(current, { ...current.adjust, [key]: value })
    if (live) liveEdit(next); else editScene(next)
  }
  const [userAdjustPresets, setUserAdjustPresets] = useState<AdjustPreset[]>(() => loadPref('pk.adjustPresets', [] as AdjustPreset[], validUserAdjustPresets))
  const storeUserAdjustPresets = (next: AdjustPreset[]) => { setUserAdjustPresets(next); savePref('pk.adjustPresets', next) }
  function applyAdjustPreset(values: Adjustments, label: string) {
    if (!photo) return
    commitLive()
    const current = currentHistory.current.present
    if (sameAdjustments(current.adjust, values)) return
    editScene(setAdjustments(current, { ...values }))
    setStatus(`'${label}' 보정 프리셋을 적용했습니다.`)
  }
  function saveUserAdjustPreset(name: string, values: Adjustments) {
    const clean = normalizeAdjustPresetName(name)
    if (!clean || isNeutral(values) || userAdjustPresets.length >= MAX_USER_ADJUST_PRESETS) return
    storeUserAdjustPresets([...userAdjustPresets, { id: crypto.randomUUID(), name: clean, values: { ...values } }])
    setStatus(`'${clean}' 보정 프리셋을 저장했습니다.`)
  }
  function deleteUserAdjustPreset(id: string) {
    storeUserAdjustPresets(userAdjustPresets.filter(item => item.id !== id))
  }
  function resetAdjust() { if (photo && !isNeutral(currentHistory.current.present.adjust)) editScene(setAdjustments(currentHistory.current.present, NEUTRAL_ADJUSTMENTS)) }
  function applyAdjustToAll() {
    commitLive()
    const adjust = currentHistory.current.present.adjust
    let count = 0
    for (const item of photos) {
      const session = sessions.current.get(item.id)
      if (!session || item.id === activeId.current || sameAdjustments(session.history.present.adjust, adjust)) continue
      sessions.current.set(item.id, editPhotoSession(session, commitScene(session.history, setAdjustments(session.history.present, adjust))))
      count++
    }
    setStatus(count ? `보정 값을 다른 사진 ${count}장에 적용했습니다. 사진마다 실행 취소할 수 있습니다.` : '다른 사진에 이미 같은 보정이 적용되어 있습니다.')
  }
  function changeFrame(nextFrame: PhotoFrame, live = false) {
    if (!photo || !validPhotoFrame(nextFrame)) return
    const current = currentHistory.current.present
    if (sameFrame(current.frame, nextFrame)) return
    const next = setFrame(current, nextFrame)
    if (live) liveEdit(next); else editScene(next)
  }
  function resetFrame() { if (photo && !isNoFrame(currentHistory.current.present.frame)) editScene(setFrame(currentHistory.current.present, DEFAULT_FRAME)) }
  function applyFrameToAll() {
    commitLive()
    const frame = currentHistory.current.present.frame
    let count = 0
    for (const item of photos) {
      const session = sessions.current.get(item.id)
      if (!session || item.id === activeId.current || sameFrame(session.history.present.frame, frame)) continue
      sessions.current.set(item.id, editPhotoSession(session, commitScene(session.history, setFrame(session.history.present, frame))))
      count++
    }
    setStatus(count ? `프레임 설정을 다른 사진 ${count}장에 적용했습니다. 사진마다 실행 취소할 수 있습니다.` : '다른 사진에 이미 같은 프레임이 적용되어 있습니다.')
  }
  /** Writes a crop draft into its photo's history (the active photo or one already switched away from). */
  function commitCropDraft(pending: CropDraft) {
    const session = sessions.current.get(pending.photoId)
    if (!session) return
    const crop = normalizeCrop(pending.crop, pending), active = pending.photoId === activeId.current
    const present = active ? currentHistory.current.present : session.history.present
    if (sameCrop(present.crop, crop)) return
    if (active) editScene({ ...present, crop })
    else sessions.current.set(pending.photoId, editPhotoSession(session, commitScene(session.history, { ...present, crop })))
  }
  function commitCrop() { if (cropDraftRef.current) commitCropDraft(cropDraftRef.current) }
  /** The scene crop the draft was last synced with: a tilt rebuilds the photo but keeps this object, so the draft stays. */
  const cropBase = useRef<Crop | undefined>(undefined)
  useEffect(() => {
    const pending = cropDraftRef.current
    // Leaving the tool some other way (a toolbar button, another mode or photo) still keeps the crop.
    if (pending && (!cropMode || pending.photoId !== photo?.id)) commitCropDraft(pending)
    if (!cropMode || !photo) { setCropDraft(null); return }
    // Undo/redo or a commit changed the crop: show the photo's crop (an unchanged draft keeps its preset).
    if (pending?.photoId === photo.id && pending.width === photo.width && pending.height === photo.height
      && (scene.crop === cropBase.current || sameCrop(normalizeCrop(pending.crop, pending), scene.crop))) { cropBase.current = scene.crop; return }
    cropBase.current = scene.crop
    const crop = scene.crop ?? fullCrop(photo)
    setCropDraft({ photoId: photo.id, width: photo.width, height: photo.height, crop })
    setCropPortrait(hasOrientation(crop.aspect) ? isPortraitAspect(crop.aspect) : photo.height > photo.width)
    // commitCropDraft only reads refs and session state.
  }, [cropMode, photo, scene.crop])
  function changeCropRect(rect: CropRect) { const draft = cropDraftRef.current; if (draft) setCropDraft({ ...draft, crop: { ...draft.crop, ...rect } }) }
  function chooseCropAspect(base: CropAspect) {
    const draft = cropDraftRef.current
    if (!draft) return
    const aspect = orient(base, cropPortrait)
    // A ratio starts as the largest centered box; 자유 keeps the box and only unlocks the ratio.
    setCropDraft({ ...draft, crop: aspect === 'free' ? { ...draft.crop, aspect } : centeredCrop(draft, aspect) })
  }
  function chooseCropOrientation(portrait: boolean) {
    setCropPortrait(portrait)
    const draft = cropDraftRef.current
    if (draft && hasOrientation(draft.crop.aspect) && isPortraitAspect(draft.crop.aspect) !== portrait) setCropDraft({ ...draft, crop: centeredCrop(draft, orient(draft.crop.aspect, portrait)) })
  }
  function resetCrop() { const draft = cropDraftRef.current; if (draft) setCropDraft({ ...draft, crop: fullCrop(draft) }) }
  function finishCrop() { commitCrop(); openTab('stickers') }
  /** Tilts the photo alone (0.1° steps within ±45°); a live slider drag becomes one undo step when it ends. */
  function changeStraighten(value: number, live = false) {
    if (!rawPhoto || rawPhoto.id === THUMB || !Number.isFinite(value)) return
    const current = currentHistory.current.present, straighten = normalizeStraighten(value)
    if (current.straighten === straighten) return
    const next: Scene = { ...current, straighten }
    if (straighten === undefined) delete next.straighten
    if (live) liveEdit(next); else { commitLive(); editScene(next) }
  }
  /** 자동: finds the lean of the photo's straight lines (on the turned photo, before any tilt) and cancels it. */
  const autoStraighten = () => run(async () => {
    if (!rawPhoto || rawPhoto.id === THUMB) return
    const present = currentHistory.current.present
    const found = estimateTilt(sampleOriented(rawPhoto.bitmap, present.turn))
    if (!found) { setStatus(`수평 기준이 될 직선(수평선·건물·테이블 모서리)을 찾지 못했습니다. 눈금자로 맞춰 주세요. (±${LEVEL_RANGE}° 안에서 찾습니다)`); return }
    const target = normalizeStraighten(-found.tilt)
    if (target === present.straighten) { setStatus(target ? `이미 자동 수평(${target}°)으로 맞춰져 있습니다.` : '이미 수평입니다.'); return }
    changeStraighten(target ?? 0)
    setStatus(target ? `자동으로 ${target}° 기울여 수평을 맞췄습니다. 눈금자로 더 다듬을 수 있습니다.` : '이미 수평이라 기울기를 0°로 두었습니다.')
  })
  function straightenKey(event: KeyboardEvent<HTMLInputElement>) {
    // Shift+arrow tilts 1° at a time (the slider's own arrows move 0.1°).
    const sign = ({ ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 } as Record<string, number>)[event.key]
    if (!event.shiftKey || !sign) return
    event.preventDefault()
    changeStraighten((currentHistory.current.present.straighten ?? 0) + sign, true)
  }
  /** Turns the photo a quarter turn with everything on it (one undo step); a crop being edited is kept first. */
  function turnPhoto(clockwise: boolean) {
    if (!rawPhoto || rawPhoto.id === THUMB) return
    commitLive(); commitCrop()
    const present = currentHistory.current.present
    editScene(turnScene(present, turnedSize(rawPhoto, present.turn), clockwise))
    setStatus(`사진을 ${clockwise ? '오른쪽' : '왼쪽'}으로 90° 돌렸습니다.`)
  }
  function cancelCrop() { cropDraftRef.current = null; setCropDraftState(null); openTab('stickers') }
  function applyCropToAll() {
    commitCrop()
    const aspect = cropDraftRef.current?.crop.aspect
    if (!aspect || aspect === 'free' || aspect === 'original') return
    let count = 0
    for (const item of photos) {
      const session = sessions.current.get(item.id)
      if (!session || item.id === activeId.current) continue
      // Same ratio, each photo in its own orientation (like the 가로/세로 사진 sizes in 저장 설정); a photo already cut to it keeps its own position.
      const present = session.history.present, frame = turnedSize(item, present.turn), own = orient(aspect, frame.height > frame.width)
      if (present.crop?.aspect === own) continue
      const crop = normalizeCrop(centeredCrop(frame, own), frame)
      if (sameCrop(present.crop, crop)) continue
      sessions.current.set(item.id, editPhotoSession(session, commitScene(session.history, { ...present, crop })))
      count++
    }
    const landscape = orient(aspect, false), portrait = orient(aspect, true)
    const ratio = landscape === portrait ? landscape : `가로 사진 ${landscape}, 세로 사진 ${portrait}`
    setStatus(count ? `다른 사진 ${count}장을 ${ratio} 비율로 가운데를 잘랐습니다. 사진마다 위치를 고치거나 실행 취소할 수 있습니다.` : `다른 사진이 이미 ${ratio} 비율로 잘려 있습니다.`)
  }
  function drawRegion(value: Placement) {
    if (!photo) return
    try {
      const styleProps = isColorRegionStyle(regionDefaults.style)
        ? { style: regionDefaults.style, strength: regionDefaults.strength, shape: regionDefaults.shape, color: regionColor(regionDefaults) }
        : { style: regionDefaults.style, strength: regionDefaults.strength, shape: regionDefaults.shape }
      editScene(addRegion(currentHistory.current.present, { id: crypto.randomUUID(), ...value, ...styleProps }))
      setStatus('')
    } catch (value) { setError(value instanceof Error ? value.message : '영역을 만들 수 없습니다.') }
  }
  function rememberAnnotation(patch: Partial<AnnotationDefaults>) {
    setAnnotationDefaults(current => {
      const next = { ...current, ...patch }
      savePref('pk.annotationDefaults', next)
      return next
    })
  }
  function selectAnnotationTool(tool: AnnotationKind) {
    rememberAnnotation({ tool })
    const current = currentHistory.current.present
    const active = (current.annotations ?? []).find(item => item.id === current.selectedId)
    if (active && active.kind !== tool) selectInstance(null)
  }
  function addAnnotationItem(item: AnnotationItem) {
    if (!photo) return
    try {
      editScene(addAnnotation(currentHistory.current.present, item))
      setStatus('')
    } catch (value) { setError(value instanceof Error ? value.message : '주석을 만들 수 없습니다.') }
  }
  function updateAnnotationItem(item: AnnotationItem, live = false) {
    try {
      if (live) {
        liveBase.current ??= currentHistory.current.present
        const next = updateAnnotation(currentHistory.current.present, item)
        const history: SceneHistory = { ...currentHistory.current, present: next }
        currentHistory.current = history
        setHistory(history)
        return
      }
      const base = liveBase.current ?? currentHistory.current.present
      liveBase.current = null
      editScene(updateAnnotation(base, item))
    } catch (value) { setError(value instanceof Error ? value.message : '주석을 수정할 수 없습니다.') }
  }
  function deleteAnnotationItem(id: string) {
    const current = currentHistory.current.present
    if (!(current.annotations ?? []).some(item => item.id === id)) return
    editScene(removeSelected({ ...current, selectedId: id }))
  }
  /** Switching tools drops a selection that belongs to the other layer. */
  function openTab(tab: SideTab) {
    const current = currentHistory.current.present
    const kind = selectedKind(current)
    // The adjust and frame tabs keep a sticker/text selection; the other tabs only keep their own kind.
    if (kind && (tab === 'adjust' || tab === 'frame' ? (kind === 'regions' || kind === 'annotations') : kind !== tab)) selectInstance(null)
    if (tab !== 'crop') commitCrop()
    setSideTab(tab)
  }
  const addEraserStroke = useCallback((stroke: BrushStroke) => {
    setEraserStrokes(current => [...current, stroke])
  }, [])
  async function downloadAiModel(id: AiModelId) {
    setError('')
    const info = aiModels.find(item => item.id === id)
    aiDownloadingRef.current.add(id)
    setAiProgress(current => ({ ...current, [id]: { id, received: 0, total: info?.bytes ?? 1, ratio: 0, phase: 'downloading' } }))
    try {
      const result = await window.photokkumi.downloadAiModel(id)
      if (!result.ok) { setError(result.error); return }
      setAiModels(result.value)
      setStatus(`${info?.featureLabel ?? 'AI'} 모델 설치를 완료했습니다. 이제 오프라인에서도 바로 사용할 수 있습니다.`)
    } finally {
      aiDownloadingRef.current.delete(id)
      setAiProgress(current => { const next = { ...current }; delete next[id]; return next })
    }
  }
  function cancelAiModelDownload(id: AiModelId) {
    void window.photokkumi.cancelAiModelDownload(id)
  }
  async function deleteAiModel(id: AiModelId) {
    setError('')
    await resetAiModelSession(id)
    const result = await window.photokkumi.deleteAiModel(id)
    if (!result.ok) { setError(result.error); return }
    setAiModels(result.value)
    setStatus('설치된 AI 모델 파일을 삭제해 저장 공간을 확보했습니다.')
  }
  function checkAiLayerMemory(addPixels: number) {
    const total = [...aiLayers.current.values()].reduce((sum, item) => sum + item.width * item.height, 0)
    if (total + addPixels > MAX_AI_LAYER_PIXELS) {
      throw new Error('AI 편집 메모리 한도에 도달했습니다. 불필요한 사진 편집을 저장·정리한 뒤 다시 시도하세요.')
    }
  }
  const runEraser = () => run(async () => {
    if (!photo || photo.id === THUMB || mode !== 'photo' || !eraserStrokes.length) return
    commitLive()
    const targetId = photo.id
    const strokes = [...eraserStrokes]
    setAiWorking(true)
    setStatus('AI 지우개로 선택한 영역을 자연스럽게 지우는 중…')
    const patchedCanvas = renderPhotoWithPatches(photo.bitmap, currentHistory.current.present.inpaintPatches, aiLayers.current, currentHistory.current.present.demoire)
    try {
      const { patch, layer } = await runAiInpaint(patchedCanvas ?? photo.bitmap, strokes)
      if (activeId.current !== targetId) { layer.bitmap.close(); return }
      checkAiLayerMemory(layer.width * layer.height)
      aiLayers.current.set(patch.layerId, layer)
      setAiLayerVersion(v => v + 1)
      editScene(addInpaintPatch(currentHistory.current.present, patch))
      setEraserStrokes([])
      setStatus('AI 지우개를 적용했습니다. Ctrl+Z로 되돌릴 수 있습니다.')
    } finally {
      if (patchedCanvas) { patchedCanvas.width = 0; patchedCanvas.height = 0 }
      setAiWorking(false)
    }
  })
  const runBgRemoval = () => run(async () => {
    if (!photo || photo.id === THUMB || mode !== 'photo') return
    commitLive()
    const targetId = photo.id
    setAiWorking(true)
    setStatus('AI가 피사체와 배경을 분리하는 중…')
    const patchedCanvas = renderPhotoWithPatches(photo.bitmap, currentHistory.current.present.inpaintPatches, aiLayers.current, currentHistory.current.present.demoire)
    try {
      const { matteId, layer } = await runAiBackgroundMatte(patchedCanvas ?? photo.bitmap)
      if (activeId.current !== targetId) { layer.bitmap.close(); return }
      checkAiLayerMemory(layer.width * layer.height)
      aiLayers.current.set(matteId, layer)
      setAiLayerVersion(v => v + 1)
      const prev = currentHistory.current.present.bgRemoval
      const nextBg: BgRemoval = {
        matteId,
        mode: prev?.mode ?? bgDefaults.mode,
        blur: prev?.blur ?? bgDefaults.blur,
        color: prev?.color ?? bgDefaults.color,
        rotation: 0
      }
      editScene(setBgRemoval(currentHistory.current.present, nextBg))
      setStatus('AI 배경 제거를 완료했습니다. 투명·흐리게·단색 배경을 바로 바꿀 수 있습니다.')
    } finally {
      if (patchedCanvas) { patchedCanvas.width = 0; patchedCanvas.height = 0 }
      setAiWorking(false)
    }
  })
  function updateBgRemovalOption(patch: Partial<Pick<BgRemoval, 'mode' | 'blur' | 'color'>>, live = false) {
    setBgDefaults(current => ({ ...current, ...patch }))
    const existing = currentHistory.current.present.bgRemoval
    if (!existing) return
    const next = setBgRemoval(currentHistory.current.present, { ...existing, ...patch })
    if (live) liveEdit(next)
    else editScene(next)
  }
  const cancelDemoire = () => {
    demoireAbortRef.current?.abort()
  }
  const runDemoire = () => run(async () => {
    if (!photo || photo.id === THUMB || mode !== 'photo') return
    commitLive()
    const targetId = photo.id
    const controller = new AbortController()
    demoireAbortRef.current = controller
    setAiWorking(true)
    setDemoireProgress({ done: 0, total: 1 })
    setStatus('AI가 사진의 모아레(물결 줄무늬)를 지우는 중…')
    try {
      const { layerId, layer } = await runAiDemoire(photo.bitmap, {
        maxLongSide: demoireMaxSide,
        signal: controller.signal,
        onProgress: (done, total) => {
          if (activeId.current !== targetId) return
          setDemoireProgress({ done, total })
          if (total > 1) setStatus(`AI 모아레 지우기 처리 중… (${done}/${total})`)
        }
      })
      if (activeId.current !== targetId || controller.signal.aborted) { layer.bitmap.close(); return }
      checkAiLayerMemory(layer.width * layer.height)
      aiLayers.current.set(layerId, layer)
      setAiLayerVersion(v => v + 1)
      editScene(setDemoire(currentHistory.current.present, { layerId, rotation: 0 }))
      setStatus('모아레 지우기를 적용했습니다. 원본은 유지되며 Ctrl+Z로 되돌릴 수 있습니다.')
    } catch (error) {
      if (error instanceof DemoireCancelledError || controller.signal.aborted) {
        setStatus('모아레 지우기를 취소했습니다.')
        return
      }
      throw error
    } finally {
      if (demoireAbortRef.current === controller) demoireAbortRef.current = null
      setDemoireProgress(null)
      setAiWorking(false)
    }
  })
  /** Selecting on the canvas brings up the tab that edits that item. */
  function selectFromCanvas(id: string | null) {
    selectInstance(id)
    const current = currentHistory.current.present
    if (mode === 'thumb') {
      if (id) {
        if (current.texts.some(item => item.id === id)) setThumbTab('text')
        else {
          setThumbTab('deco')
          if (current.shapes.some(item => item.id === id)) setDecoTab('shapes')
          else if (current.stickers.some(item => item.id === id)) setDecoTab('stickers')
        }
      }
      return
    }
    if (!id || sideTab === 'adjust' || sideTab === 'frame') return
    if (current.texts.some(item => item.id === id)) setSideTab('text')
    else if ((current.annotations ?? []).some(item => item.id === id)) setSideTab('annotations')
    else if (current.stickers.some(item => item.id === id)) setSideTab('stickers')
  }
  /** The part of the photo that is shown and saved (the crop, or all of it); new stickers and texts land in its middle. */
  const view = photo ? cropArea(scene.crop, photo) : null
  const shortEdge = view ? Math.min(view.width, view.height) : 1000
  const maxFontSize = Math.max(64, Math.round(shortEdge * 0.5))
  function rememberText(next: TextDefaults) { setTextDefaults(next); savePref('pk.textDefaults', next) }
  const addTextItem = () => run(async () => {
    if (!photo) return
    const current = currentHistory.current.present
    if (current.texts.length >= MAX_TEXTS) throw new Error('사진 한 장에는 글자를 최대 50개 넣을 수 있습니다.')
    await ensureFont(textDefaults.style.font, textDefaults.style.bold)
    const fontSize = Math.min(maxFontSize, Math.max(8, Math.round(textDefaults.relSize * shortEdge)))
    // Each new text lands a line below the previous one so they do not pile up.
    const offset = (current.texts.length % 4) * fontSize * 1.6
    const measured = withMeasuredSize({ text: DEFAULT_TEXT, fontSize, style: { ...textDefaults.style } })
    const area = cropArea(current.crop, photo)
    editScene(addText(currentHistory.current.present, { id: crypto.randomUUID(), ...measured, x: area.x + area.width / 2, y: Math.min(area.y + area.height, area.y + area.height / 2 + offset), rotation: 0 }))
    if (mode === 'thumb') setThumbTab('text'); else setSideTab('text')
    setStatus('글자를 추가했습니다. 오른쪽 입력칸에 내용을 쓰고, 사진 위에서 옮기거나 모서리로 크기를 바꾸세요.')
    focusNewText.current = true
  })
  /** Re-measures the selected text after a content/size/style change; live edits merge into one undo step. */
  function changeText(change: Partial<Pick<TextItem, 'text' | 'fontSize' | 'style'>>, live = false) {
    const current = currentHistory.current.present
    const item = current.texts.find(text => text.id === current.selectedId)
    if (!item) return
    const measured = withMeasuredSize({ text: item.text, fontSize: item.fontSize, style: item.style, ...change })
    const next = updateSelectedText(current, measured)
    if (live) liveEdit(next); else editScene(next)
  }
  function changeTextStyle(patch: Partial<TextStyle>, live = false) {
    const style = { ...(textItem?.style ?? textDefaults.style), ...patch }
    if (!validTextStyle(style)) return
    rememberText({ ...textDefaults, style })
    // Without a selection only the defaults change; load the face so the input preview shows it.
    if (!textItem) { void ensureFont(style.font, style.bold).catch(() => undefined); return }
    const id = textItem.id
    if (patch.font === undefined && patch.bold === undefined) { changeText({ style }, live); return }
    // A new face must be loaded before measuring, or the box would fit the fallback font.
    void run(async () => {
      await ensureFont(style.font, style.bold)
      if (currentHistory.current.present.selectedId === id) changeText({ style })
    })
  }
  /** Saves the look in the panel (selected text, else the defaults) as "내 스타일"; content is not part of it. */
  function saveMyPreset() {
    const preset = { style: { ...(textItem?.style ?? textDefaults.style) }, relSize: textItem ? Math.min(1, textItem.fontSize / shortEdge) : textDefaults.relSize }
    if (myPresets.some(item => samePreset(item, preset))) { setStatus('같은 스타일이 이미 내 스타일에 있습니다.'); return }
    if (myPresets.length >= MAX_MY_PRESETS) return
    storeMyPresets([{ id: crypto.randomUUID(), ...preset }, ...myPresets])
    setStatus('지금 스타일을 내 스타일에 저장했습니다. 다시 실행해도 남아 있습니다.')
  }
  /** Applies a saved look including font and size (size follows the photo's short edge). */
  function applyMyPreset(preset: MyPreset) {
    rememberText({ style: { ...preset.style }, relSize: preset.relSize })
    const id = textItem?.id
    void run(async () => {
      await ensureFont(preset.style.font, preset.style.bold)
      if (!id || currentHistory.current.present.selectedId !== id) return
      changeText({ style: { ...preset.style }, fontSize: Math.min(maxFontSize, Math.max(8, Math.round(preset.relSize * shortEdge))) })
    })
  }
  function changeFontSize(size: number, live = false) {
    if (!textItem || !validFontSize(size)) return
    rememberText({ ...textDefaults, relSize: Math.min(1, size / shortEdge) })
    changeText({ fontSize: size }, live)
  }
  function selectInstance(id: string | null) {
    if (operation.current || currentHistory.current.present.selectedId === id) return
    const next = { ...currentHistory.current, present: { ...currentHistory.current.present, selectedId: id } }
    if (activeId.current) sessions.current.get(activeId.current)!.history = next
    currentHistory.current = next; setHistory(next)
  }

  async function run(action: () => Promise<void>) {
    if (operation.current) return
    operation.current = true; setBusy(true); setError('')
    try { await action() }
    catch (value) { setError(value instanceof Error ? value.message : '작업에 실패했습니다.') }
    finally { operation.current = false; setBusy(false) }
  }
  useEffect(() => { void run(async () => {
    await refreshLibrary()
    const result = await window.photokkumi.getOutputSettings()
    if (!result.ok) throw new Error(result.error)
    setOutput(result.value); setOutputLoaded(true)
    const folder = await window.photokkumi.getOutputFolder()
    if (folder.ok) setOutputFolder(folder.value)
  }) }, [])
  useEffect(() => {
    if (!outputLoaded || !validOutput(output)) return
    const write = window.photokkumi.updateOutputSettings(output).then(result => { if (!result.ok) throw new Error(result.error) })
    outputWrite.current = write
    void write.catch(value => setError(String(value)))
  }, [output, outputLoaded])
  async function refreshLibrary() {
    const result = await window.photokkumi.listStickers()
    if (!result.ok) throw new Error(result.error)
    setLibraryItems(result.value)
  }
  async function libraryChange(action: () => Promise<import('../shared/model').Result<LibrarySticker[]>>): Promise<boolean> {
    let success = false
    await run(async () => {
      const result = await action()
      if (!result.ok) { await refreshLibrary(); throw new Error(result.error) }
      for (const item of result.value) { const cached = assets.current.get(item.id); if (cached) cached.name = item.name }
      setLibraryItems(result.value); success = true
    })
    return success
  }
  const updateSticker = (id: string, metadata: StickerMetadata) => libraryChange(() => window.photokkumi.updateSticker(id, metadata))
  const deleteSticker = (id: string) => libraryChange(() => window.photokkumi.deleteSticker(id))
  const importStickers = () => run(async () => {
    const result = await window.photokkumi.importStickers()
    if (!result.ok) throw new Error(result.error)
    if (result.value) { setLibraryItems(result.value.stickers); setStatus('스티커를 등록했습니다. 같은 PNG는 중복 등록하지 않습니다.') }
  })
  const importDroppedStickers = (files: File[]) => run(async () => {
    const result = await window.photokkumi.importDroppedStickers(files)
    if (!result.ok) throw new Error(result.error)
    const { stickers, importedIds, rejected } = result.value
    setLibraryItems(stickers)
    setStatus(`스티커 ${importedIds.length}개를 등록했습니다. 같은 PNG는 중복 등록하지 않습니다.${rejected.length ? ` PNG가 아닌 항목 ${rejected.length}개 제외: ${rejected.slice(0, 3).join(', ')}${rejected.length > 3 ? ' 외' : ''}` : ''}`)
  })
  const choosePicture = () => run(async () => {
    setLibraryNotice('')
    const opened = await openPicture()
    if (opened) setPicture(opened)
  })
  const backupLibrary = () => run(async () => {
    const result = await window.photokkumi.backupLibrary()
    if (!result.ok) throw new Error(result.error)
    if (result.value) setStatus(`백업 완료 · ${result.value}`)
  })
  const restoreLibrary = () => run(async () => {
    const result = await window.photokkumi.restoreLibrary()
    if (!result.ok) throw new Error(result.error)
    if (result.value) { setLibraryItems(result.value); setStatus('복원 완료 · 기존 라이브러리에 병합했습니다.') }
  })
  async function placeSticker(asset: ImageAsset) {
    if (!photo) return
    try {
      if (currentHistory.current.present.stickers.length >= MAX_INSTANCES) throw new Error('사진 한 장에는 스티커를 최대 200개 배치할 수 있습니다.')
      let decoded = assets.current.get(asset.id)
      if (!decoded) {
        const total = libraryPixels(assets.current)
        if (total + asset.width * asset.height > MAX_DECODED_STICKER_PIXELS) throw new Error('스티커 이미지 메모리 한도입니다. 배치·실행취소 이력을 비운 뒤 다시 시도하세요.')
        decoded = await decode(asset)
        assets.current.set(asset.id, decoded)
      }
      const area = cropArea(currentHistory.current.present.crop, photo)
      const width = Math.min(decoded.width, area.width / 3)
      const offset = Math.min((currentHistory.current.present.stickers.length % 10) * 20, area.width / 8, area.height / 8)
      editScene(addInstance(currentHistory.current.present, {
        id: crypto.randomUUID(), assetId: decoded.id, x: area.x + area.width / 2 + offset, y: area.y + area.height / 2 + offset,
        width, height: width * decoded.height / decoded.width, rotation: 0, zOrder: 0
      }))
      setStatus('스티커를 추가했습니다. 클릭해 선택하고 각각 이동·크기·회전을 조절하세요.')
    } finally { await syncReferences() }
  }
  /** A library sticker for the 동영상 mode: decoded once and shared with the photo editor's cache. */
  async function loadVideoSticker(id: string) {
    const cached = assets.current.get(id)
    if (cached) return cached
    const result = await window.photokkumi.useSticker(id)
    if (!result.ok) throw new Error(result.error)
    const total = libraryPixels(assets.current)
    if (total + result.value.width * result.value.height > MAX_DECODED_STICKER_PIXELS) throw new Error('스티커 이미지 메모리 한도입니다. 사진 편집의 배치·실행취소 이력을 비운 뒤 다시 시도하세요.')
    const decoded = await decode(result.value)
    assets.current.set(id, decoded)
    return decoded
  }
  const useSticker = (id: string) => run(async () => {
    const cached = assets.current.get(id)
    if (cached) { await placeSticker({ ...cached, bytes: new Uint8Array() }); return }
    const result = await window.photokkumi.useSticker(id)
    if (!result.ok) throw new Error(result.error)
    await placeSticker(result.value)
  })
  function change(value: Placement, id = selection ? scene.selectedId ?? undefined : undefined) {
    if (!id || !validPlacement(value)) return
    const current = currentHistory.current.present
    const next = updateSelected({ ...current, selectedId: id }, value)
    editScene(next)
    // A text resized with the handles makes its size the default for the next text (like the size field does).
    const before = current.texts.find(item => item.id === id), after = next.texts.find(item => item.id === id)
    if (before && after && after.fontSize !== before.fontSize) rememberText({ ...textDefaults, relSize: Math.min(1, after.fontSize / shortEdge) })
  }
  function handleEditorKey(event: KeyboardEvent<HTMLElement>) {
    const target = event.target
    if (mode === 'gif' || mode === 'maker' || mode === 'collage' || mode === 'illust') return
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey
      || operation.current || closeRequest || pendingPhoto || libraryOpen || (target instanceof HTMLElement
        && (target.isContentEditable || target.closest('input, textarea, select, dialog, [role="textbox"]')))) return
    if (cropMode) {
      const plain = !event.ctrlKey && !event.metaKey
      if (event.key === 'Escape') { event.preventDefault(); cancelCrop(); return }
      // Enter on a focused panel button presses that button instead.
      if (event.key === 'Enter' && plain && !(target instanceof HTMLElement && target.closest('button'))) { event.preventDefault(); finishCrop(); return }
      if (plain && !event.shiftKey && event.key.toLowerCase() === 'c' && !event.repeat) { event.preventDefault(); finishCrop(); return }
      const step = event.shiftKey ? 10 : 1
      const delta = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[event.key]
      const draft = cropDraftRef.current
      if (delta && plain && draft) { event.preventDefault(); changeCropRect(moveCrop(draft.crop, draft.crop.x + delta[0], draft.crop.y + delta[1], draft)); return }
      // Undo/redo first keeps the box as one step; other shortcuts (T, Delete, …) wait until the crop is done.
      if (plain) return
      commitCrop()
    }
    if (photo && mode === 'photo' && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'c' && !event.repeat) { event.preventDefault(); openTab('crop'); return }
    if (event.key === 'Escape' && drawMode) { event.preventDefault(); openTab('stickers'); return }
    if (event.key === 'Escape' && eraserMode) { event.preventDefault(); if (eraserStrokes.length) setEraserStrokes([]); else openTab('stickers'); return }
    if (event.key === 'Escape' && annotationMode) { event.preventDefault(); if (currentHistory.current.present.selectedId) selectInstance(null); else openTab('stickers'); return }
    if (photo && mode === 'photo' && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'b' && !event.repeat) { event.preventDefault(); openTab(sideTab === 'regions' ? 'stickers' : 'regions'); return }
    if (photo && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 't' && !event.repeat && !drawMode && !annotationMode) { event.preventDefault(); void addTextItem(); return }
    if (event.ctrlKey || event.metaKey) {
      const key = event.key.toLowerCase()
      if (!photo || !['z', 'y', 'd'].includes(key)) return
      event.preventDefault()
      const history = currentHistory.current
      if (key === 'd') { if (history.present.selectedId && !event.repeat) void duplicate(); return }
      const next = key === 'y' || event.shiftKey ? redoScene(history) : undoScene(history)
      if (next !== history) applyHistory(next)
      return
    }
    const current = currentHistory.current.present
    const selected = [...current.stickers, ...current.regions, ...current.shapes, ...current.texts].find(item => item.id === current.selectedId)
    const selectedAnnotation = (current.annotations ?? []).find(item => item.id === current.selectedId)
    if (!selected && !selectedAnnotation) {
      // Nothing selected on the thumbnail: Delete takes the photo out of the background (undoable).
      if (mode === 'thumb' && (event.key === 'Delete' || event.key === 'Backspace') && current.background?.photoId && !event.repeat
        && !(target instanceof HTMLElement && target.closest('aside'))) {
        event.preventDefault(); changeBackground({ photoId: null, hidePhoto: undefined }); setStatus('배경 사진을 뺐습니다. Ctrl+Z로 되돌릴 수 있습니다.')
      }
      return
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      if (!event.repeat) editScene(removeSelected(current))
      return
    }
    const step = event.shiftKey ? 10 : 1
    const offset: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step]
    }
    const delta = offset[event.key]
    if (!delta) return
    event.preventDefault()
    if (selectedAnnotation) {
      updateAnnotationItem(moveAnnotation(selectedAnnotation, delta[0], delta[1]))
      return
    }
    if (selected) change({ ...selected, x: selected.x + delta[0], y: selected.y + delta[1] }, selected.id)
  }
  const duplicate = () => run(async () => { editScene(duplicateSelected(currentHistory.current.present, crypto.randomUUID())) })
  const clearScene = () => {
    if (!window.confirm('사진의 모든 스티커·가림·글자·주석과 실행취소 이력을 비울까요? 이 작업은 실행 취소할 수 없습니다.')) return
    const next = emptyHistory()
    applyHistory(next)
  }
  async function activatePhoto(id: string, discard = false) {
    if (activeId.current === id) return
    const result = await window.photokkumi.readPhoto(id)
    if (!result.ok) throw new Error(result.error)
    const decoded = await decode(result.value)
    // Commit the switch only after a complete decode. A failed target keeps the current scene intact.
    if (discard && activeId.current) {
      const previous = activeId.current
      const original = sessions.current.get(previous)!
      sessions.current.set(previous, discardPhotoSession(original))
      try { await syncReferences(previous) }
      catch (error) { sessions.current.set(previous, original); decoded.bitmap.close(); throw error }
    }
    const session = sessions.current.get(id)!
    activeId.current = id
    currentHistory.current = session.history; setHistory(session.history); liveBase.current = null
    setPhoto(decoded); setDirty(session.dirty)
    setStatus(`${decoded.name} · 편집 중`)
  }
  const choosePhoto = () => run(async () => {
    const result = await importPhotos(() => window.photokkumi.choosePhotos())
    if (!result.ok) throw new Error(result.error)
    if (result.value) await acceptBatch(result.value, [])
  })
  async function acceptBatch(imported: PhotoInfo[], rejected: string[]) {
    const addedItems = imported.filter(item => !sessions.current.has(item.id))
    const added = addedItems.length
    const downscaled = addedItems.filter(item => item.downscaled).length
    for (const item of imported) if (!sessions.current.has(item.id)) sessions.current.set(item.id, createPhotoSession())
    setPhotos(current => {
      const byId = new Map(imported.map(item => [item.id, item]))
      const kept = current.filter(item => byId.has(item.id)).map(item => byId.get(item.id)!)
      const keptIds = new Set(kept.map(item => item.id))
      return [...kept, ...imported.filter(item => !keptIds.has(item.id))]
    })
    if (added) setSortMode(null)
    if (!activeId.current && imported[0]) await activatePhoto(imported[0].id)
    const resizedNote = downscaled ? ` (큰 사진 ${downscaled}장 1,600만 화소로 축소)` : ''
    setStatus(`사진 ${added}장 추가 · 전체 ${imported.length}장.${resizedNote}${rejected.length ? ` 지원하지 않거나 읽을 수 없는 파일 ${rejected.length}개 제외: ${rejected.slice(0, 3).join(', ')}${rejected.length > 3 ? ' 외' : ''}` : ''}`)
  }
  const handleExtractedFrame = (extracted: ExtractedFrameResult) => run(async () => {
    for (const item of extracted.photos) if (!sessions.current.has(item.id)) sessions.current.set(item.id, createPhotoSession())
    setPhotos(current => {
      const byId = new Map(extracted.photos.map(item => [item.id, item]))
      const kept = current.filter(item => byId.has(item.id)).map(item => byId.get(item.id)!)
      const keptIds = new Set(kept.map(item => item.id))
      return [...kept, ...extracted.photos.filter(item => !keptIds.has(item.id))]
    })
    setSortMode(null)
    photoModeId.current = extracted.photo.id
    await activatePhoto(extracted.photo.id)
    setMode('photo')
    setStatus(`동영상 장면을 사진 편집으로 가져왔습니다 · ${extracted.photo.name}`)
  })
  const pastePhotoFromClipboard = () => run(async () => {
    const result = await window.photokkumi.pastePhoto()
    if (!result.ok) throw new Error(result.error)
    const pasted = result.value
    for (const item of pasted.photos) if (!sessions.current.has(item.id)) sessions.current.set(item.id, createPhotoSession())
    setPhotos(current => {
      const byId = new Map(pasted.photos.map(item => [item.id, item]))
      const kept = current.filter(item => byId.has(item.id)).map(item => byId.get(item.id)!)
      const keptIds = new Set(kept.map(item => item.id))
      return [...kept, ...pasted.photos.filter(item => !keptIds.has(item.id))]
    })
    setSortMode(null)
    if (!activeId.current || (!dirty && !cropPending)) {
      photoModeId.current = pasted.photo.id
      await activatePhoto(pasted.photo.id)
      setStatus(`클립보드 이미지를 불러왔습니다 · ${pasted.photo.name} (${pasted.photo.width} × ${pasted.photo.height})`)
    } else {
      setStatus(`클립보드 이미지를 목록에 추가했습니다 · ${pasted.photo.name} (현재 사진에 미저장 편집이 있어 이동하지 않았습니다)`)
    }
  })
  const choosePhotoFolder = () => run(async () => {
    const result = await importPhotos(() => window.photokkumi.choosePhotoFolder())
    if (!result.ok) throw new Error(result.error)
    if (result.value) await acceptBatch(result.value.photos, result.value.rejected)
  })
  const importDropped = (files: File[]) => run(async () => {
    const result = await importPhotos(() => window.photokkumi.importDroppedFiles(files))
    if (!result.ok) throw new Error(result.error)
    const { photos: imported, rejected, videos } = result.value
    const before = new Set(photos.map(item => item.id))
    await acceptBatch(imported, rejected)
    // A dropped video opens the GIF maker; a photo dropped on the thumbnail becomes its background; other photo drops bring the editor forward.
    const added = imported.find(item => !before.has(item.id))
    if (videos[0]) { setMode('gif'); setIncomingVideo({ ref: videos[0], nonce: Date.now() }) }
    else if (mode === 'thumb') { if (added) changeBackground({ photoId: added.id, zoom: 100, focusX: 50, focusY: 50, hidePhoto: undefined }) }
    else if (mode === 'collage' || mode === 'illust') { /* new photos show up in the mode’s photo picker */ }
    else if (added || !rejected.length) {
      if (activeId.current === THUMB) await restorePhotoSession()
      setMode('photo')
    }
  })
  const removePhoto = (id: string) => run(async () => {
    const index = photos.findIndex(item => item.id === id)
    const target = photos[index], session = sessions.current.get(id)
    if (!target || !session) return
    if (session.dirty && !window.confirm(`${target.name}의 저장하지 않은 편집이 사라집니다. 목록에서 제거할까요?`)) return
    if (activeId.current === id) {
      const neighbor = photos[index + 1] ?? photos[index - 1]
      if (neighbor) await activatePhoto(neighbor.id)
    }
    const result = await window.photokkumi.removePhoto(id)
    if (!result.ok) throw new Error(result.error)
    sessions.current.delete(id)
    if (photoModeId.current === id) photoModeId.current = null
    if (activeId.current === id) {
      activeId.current = null
      const next = emptyHistory()
      currentHistory.current = next; setHistory(next); setPhoto(null); setDirty(false)
    }
    // The thumbnail must not keep (or be able to undo back to) a photo that left the list.
    const thumb = sessions.current.get(THUMB)
    const scrub = (item: Scene) => item.background?.photoId === id ? { ...item, background: { ...item.background, photoId: null, hidePhoto: undefined } } : item
    if (thumb && [thumb.history.present, ...thumb.history.past, ...thumb.history.future].some(item => item.background?.photoId === id)) {
      const scrubbed = { present: scrub(thumb.history.present), past: thumb.history.past.map(scrub), future: thumb.history.future.map(scrub) }
      if (activeId.current === THUMB) applyHistory(scrubbed)
      else sessions.current.set(THUMB, editPhotoSession(thumb, scrubbed))
    }
    const remainingIds = new Set(result.value.map(item => item.id))
    setPhotos(current => current.filter(item => remainingIds.has(item.id)))
    setStatus(`${target.name}을(를) 목록에서 제거했습니다. 원본 파일은 그대로입니다.`)
  })
  const chooseOutputFolder = () => run(async () => {
    const result = await window.photokkumi.chooseOutputFolder()
    if (!result.ok) throw new Error(result.error)
    if (result.value) { setOutputFolder(result.value); setStatus('출력 폴더를 지정했습니다. 다음 저장부터 이 폴더를 사용합니다.') }
  })
  const requestPhoto = (id: string) => {
    if (operation.current || pendingPhoto || closeRequest || id === activeId.current) return
    // A crop still being edited counts as an edit of this photo.
    commitCrop()
    if (activeId.current && sessions.current.get(activeId.current)?.dirty) { setPendingPhoto(id); switchDialog.current?.showModal() }
    else void run(() => activatePhoto(id))
  }
  const cancelSwitch = () => { switchDialog.current?.close(); setPendingPhoto(null) }
  const resolveSwitch = (action: 'save' | 'discard') => run(async () => {
    if (!pendingPhoto) return
    if (action === 'save' && !await saveCurrent()) { cancelSwitch(); return }
    await activatePhoto(pendingPhoto, action === 'discard')
    cancelSwitch()
  })
  async function saveCurrent(): Promise<boolean> {
    // A failed save must not leave "저장 중…" behind; the error itself is shown as an alert.
    try { return await writeCurrent() } catch (error) { setStatus(''); throw error }
  }
  async function writeCurrent(): Promise<boolean> {
    commitLive()
    const photo = turnedPhoto(livePhoto.current, currentHistory.current.present.turn, currentHistory.current.present.straighten)
    if (!photo || photo.id === THUMB) return false
    if (!outputLoaded) throw new Error('출력 설정을 불러온 뒤 저장할 수 있습니다.')
    // Typing, a slider drag or a crop still in progress becomes its undo step now, not after the save marks the photo clean.
    commitLive(); commitCrop()
    const area = cropArea(currentHistory.current.present.crop, photo)
    const resized = outputSize(area.width, area.height, output)
    frameLayout(resized.width, resized.height, currentHistory.current.present.frame)
    setStatus('저장 중…')
    const persisted = await window.photokkumi.updateOutputSettings(output)
    if (!persisted.ok) throw new Error(persisted.error)
    await ensureWatermarkSticker()
    const present = currentHistory.current.present
    const exif = photosRef.current.find(item => item.id === photo.id)?.exif
    const png = await composePng(photo.bitmap, present.stickers, assets.current, output, present.regions, present.adjust, present.texts, [], present.crop, present.annotations, present.frame, exif, { demoire: present.demoire, inpaintPatches: present.inpaintPatches, bgRemoval: present.bgRemoval, layers: aiLayers.current })
    const result = await window.photokkumi.saveImage({ photoId: photo.id, png, output, ...(present.crop ? { crop: cropArea(present.crop, photo) } : {}), ...(present.turn ? { turn: present.turn } : {}), ...(!isNoFrame(present.frame) ? { frame: present.frame } : {}) })
    if (!result.ok) throw new Error(result.error)
    if (!result.value) { setStatus('저장이 취소되었습니다. 편집 내용은 유지됩니다.'); return false }
    sessions.current.set(photo.id, savePhotoSession(sessions.current.get(photo.id)!, outputKey(output), result.value.folderLabel))
    setOutputFolder(result.value.folderLabel)
    setDirty(false); setStatus(`저장 완료 · ${result.value.name}`)
    await syncReferences(photo.id)
    return true
  }
  const save = () => run(async () => { await saveCurrent() })
  async function copyPhotoCurrent(): Promise<void> {
    commitLive()
    const currentPhoto = turnedPhoto(livePhoto.current, currentHistory.current.present.turn, currentHistory.current.present.straighten)
    if (!currentPhoto || currentPhoto.id === THUMB) return
    if (!outputLoaded) throw new Error('출력 설정을 불러온 뒤 복사할 수 있습니다.')
    commitLive(); commitCrop()
    const present = currentHistory.current.present
    const area = cropArea(present.crop, currentPhoto)
    const resized = outputSize(area.width, area.height, output)
    frameLayout(resized.width, resized.height, present.frame)
    setStatus('복사 중…')
    try {
      await ensureWatermarkSticker()
      const exif = photosRef.current.find(item => item.id === currentPhoto.id)?.exif
      const png = await composePng(currentPhoto.bitmap, present.stickers, assets.current, output, present.regions, present.adjust, present.texts, [], present.crop, present.annotations, present.frame, exif, { demoire: present.demoire, inpaintPatches: present.inpaintPatches, bgRemoval: present.bgRemoval, layers: aiLayers.current })
      const result = await window.photokkumi.copyImage(png)
      if (!result.ok) throw new Error(result.error)
      setStatus('클립보드에 복사했습니다 · 블로그 에디터에서 Ctrl+V로 붙여넣으세요.')
    } catch (error) { setStatus(''); throw error }
  }
  const copyPhoto = () => run(async () => { await copyPhotoCurrent() })
  async function updateAction(action: 'check' | 'download' | 'install') {
    setError('')
    const result = action === 'check' ? await window.photokkumi.checkForUpdate() : action === 'download' ? await window.photokkumi.downloadUpdate() : await window.photokkumi.installUpdate()
    if (!result.ok) { setError(result.error); return }
    if (action === 'install') return
    const state = result.value as UpdateState
    setUpdate(state)
    if (action === 'check') { setDismissedUpdate(null); setStatus(state.status === 'idle' ? `최신 버전입니다 (v${state.current}).` : state.status === 'available' ? `새 버전 ${state.version}이 있습니다.` : '') }
  }
  const photoIndex = photos.findIndex(item => item.id === photo?.id)
  const saveNext = () => run(async () => {
    if (!photo) return
    commitCrop()
    const session = sessions.current.get(photo.id)!
    if (!isPhotoSaved(session, outputKey(output), outputFolder) && !await saveCurrent()) return
    const next = photos[photoIndex + 1]
    if (next) await activatePhoto(next.id)
    else setStatus('마지막 사진까지 저장했습니다. 작업이 완료되었습니다.')
  })
  const saveAllUnsaved = () => run(async () => {
    if (!photos.length) return
    if (!outputLoaded) throw new Error('출력 설정을 불러온 뒤 저장할 수 있습니다.')
    if (!validOutput(output)) throw new Error('출력 길이는 1~8192 정수로 입력하세요. JPG 품질은 100입니다.')
    commitLive(); commitCrop()
    const currentKey = outputKey(output)
    let folder = outputFolder
    const initialTargets = photos.filter(item => !isPhotoSaved(sessions.current.get(item.id), currentKey, folder))
    if (!initialTargets.length) {
      setStatus('모든 사진이 이미 저장되어 있습니다.')
      return
    }
    if (!folder) {
      const chosen = await window.photokkumi.chooseOutputFolder()
      if (!chosen.ok) throw new Error(chosen.error)
      if (!chosen.value) {
        setStatus('저장이 취소되었습니다. 편집 내용은 유지됩니다.')
        return
      }
      folder = chosen.value
      setOutputFolder(folder)
    }
    const targets = photos.filter(item => !isPhotoSaved(sessions.current.get(item.id), currentKey, folder))
    if (!targets.length) {
      setStatus('모든 사진이 이미 저장되어 있습니다.')
      return
    }
    const persisted = await window.photokkumi.updateOutputSettings(output)
    if (!persisted.ok) throw new Error(persisted.error)
    await ensureWatermarkSticker()
    let savedCount = 0
    try {
      for (let index = 0; index < targets.length; index++) {
        const item = targets[index]
        const session = sessions.current.get(item.id)
        if (!session) continue
        const present = session.history.present
        setStatus(`모두 저장 중… (${index + 1} / ${targets.length})`)
        const read = await window.photokkumi.readPhoto(item.id)
        if (!read.ok) throw new Error(read.error)
        const raw = await decode(read.value)
        let oriented: ImageBitmap | null = null
        let png: Uint8Array
        let crop: CropRect | undefined
        try {
          const base = present.turn || present.straighten
            ? (oriented = renderOriented(raw.bitmap, present.turn, present.straighten))
            : raw.bitmap
          const logical = turnedSize(raw, present.turn)
          const area = cropArea(present.crop, logical)
          const resized = outputSize(area.width, area.height, output)
          frameLayout(resized.width, resized.height, present.frame)
          if (present.crop) crop = area
          png = await composePng(base, present.stickers, assets.current, output, present.regions, present.adjust, present.texts, [], present.crop, present.annotations, present.frame, item.exif, { demoire: present.demoire, inpaintPatches: present.inpaintPatches, bgRemoval: present.bgRemoval, layers: aiLayers.current })
        } finally {
          raw.bitmap.close()
          oriented?.close()
        }
        const saved = await window.photokkumi.saveImage({
          photoId: item.id,
          png,
          output,
          ...(crop ? { crop } : {}),
          ...(present.turn ? { turn: present.turn } : {}),
          ...(!isNoFrame(present.frame) ? { frame: present.frame } : {})
        })
        if (!saved.ok) throw new Error(saved.error)
        if (!saved.value) {
          setStatus(savedCount ? `${savedCount}장 저장 후 취소되었습니다.` : '저장이 취소되었습니다. 편집 내용은 유지됩니다.')
          return
        }
        folder = saved.value.folderLabel
        setOutputFolder(folder)
        sessions.current.set(item.id, savePhotoSession(sessions.current.get(item.id)!, currentKey, folder))
        if (item.id === activeId.current) setDirty(false)
        savedCount++
        setSessionTick(tick => tick + 1)
        await syncReferences(item.id)
      }
      setStatus(`${savedCount}장 모두 저장 완료`)
    } catch (error) {
      setStatus(savedCount ? `${savedCount}장 저장 후 중단되었습니다.` : '')
      throw error
    }
  })
  function applyPhotoSort(nextMode: PhotoSortMode) {
    if (busy || photos.length < 2) return
    const hasExifTime = photos.some(item => typeof item.exif?.takenAt === 'number' && Number.isFinite(item.exif.takenAt))
    setPhotos(current => sortPhotos(current, nextMode))
    setSortMode(nextMode)
    setStatus(nextMode === 'takenAt'
      ? (hasExifTime ? 'EXIF 촬영 시각순으로 정렬했습니다.' : 'EXIF 촬영 시각 정보가 없어 이름순으로 정렬했습니다.')
      : '이름순으로 정렬했습니다.')
  }
  function reorderPhotoList(fromId: string, targetId: string) {
    setPhotos(current => reorderPhotos(current, fromId, targetId))
    setSortMode(null)
  }
  async function resolveClose(action: 'close' | 'cancel') {
    if (!closeRequest) return
    // A failed preference write must not trap the user in the app. Image saves
    // still fail explicitly in saveCurrent; discarding edits can always close.
    if (action === 'close') await outputWrite.current.catch(() => undefined)
    const requestId = closeRequest
    const result = await window.photokkumi.resolveClose({ requestId, action })
    if (!result.ok) throw new Error(result.error)
    closeDialog.current?.close()
    setCloseRequest(current => current === requestId ? null : current)
  }
  const cancelClose = () => { void resolveClose('cancel').catch(value => setError(String(value))) }
  /** Close dialog "저장": the thumbnail and the editor's photo, whichever has unsaved edits. */
  async function saveAllDirty(): Promise<boolean> {
    commitCrop()
    const compositionTitle = illustTitles.composition
    if (illustDirty || dirtyIllustTitle(compositionTitle)) {
      const saved = compositionTitle && (hasBadgeText(compositionTitle.badge) || dirtyIllustTitle(compositionTitle))
        ? await deliverIllustTitle(undefined, compositionTitle.badge, 'save')
        : await deliverIllustComposition('save')
      if (!saved) return false
    }
    for (const version of illustVersions) {
      const title = illustTitles[version.id]
      if (version.saved && !dirtyIllustTitle(title)) continue
      const saved = title && (hasBadgeText(title.badge) || dirtyIllustTitle(title))
        ? await deliverIllustTitle(version, title.badge, 'save')
        : await saveIllustVersion(version)
      if (!saved) return false
    }
    if (sessions.current.get(THUMB)?.dirty && !await saveThumbCurrent()) return false
    const photoId = activeId.current === THUMB ? photoModeId.current : activeId.current
    if (!photoId || !sessions.current.get(photoId)?.dirty) return true
    if (activeId.current === THUMB) { await restorePhotoSession(); setMode('photo') }
    return saveCurrent()
  }
  const saveAndClose = () => run(async () => {
    try {
      if (await saveAllDirty()) await resolveClose('close')
      else await resolveClose('cancel')
    } catch (error) {
      await resolveClose('cancel')
      throw error
    }
  })
  // ---- 사진 합치기 ----
  /** A photo exactly as 저장 would write it at original size (turn, tilt, crop, adjustments, regions, stickers, texts), for the collage. */
  const renderEditedPhoto = useCallback(async (id: string): Promise<ImageBitmap> => {
    const session = sessions.current.get(id)
    if (!session) throw new Error('사진 목록에 없는 사진입니다.')
    const present = session.history.present
    const result = await window.photokkumi.readPhoto(id)
    if (!result.ok) throw new Error(result.error)
    const raw = await decode(result.value)
    let oriented: ImageBitmap | null = null
    try {
      if (present.turn || present.straighten) oriented = renderOriented(raw.bitmap, present.turn, present.straighten)
      const exif = photosRef.current.find(item => item.id === id)?.exif
      return await composeBitmap(oriented ?? raw.bitmap, present.stickers, assets.current, DEFAULT_OUTPUT, present.regions, present.adjust, present.texts, [], present.crop, present.annotations, present.frame, exif, { demoire: present.demoire, inpaintPatches: present.inpaintPatches, bgRemoval: present.bgRemoval, layers: aiLayers.current })
    } finally { raw.bitmap.close(); oriented?.close() }
  }, [])
  const editsOf = useCallback((id: string) => sessions.current.get(id)?.history.present, [])
  const turnOf = useCallback((id: string) => sessions.current.get(id)?.history.present.turn, [])
  // ---- 썸네일 만들기 ----
  async function thumbPhotoSource(id: string | null): Promise<ImageBitmap | null> {
    if (!id) return null
    if (thumbSource.current?.id === id) return thumbSource.current.bitmap
    const result = await window.photokkumi.readPhoto(id)
    if (!result.ok) throw new Error(result.error)
    const decoded = await decode(result.value)
    if (thumbSource.current?.id === id) { decoded.bitmap.close(); return thumbSource.current.bitmap }
    const old = thumbSource.current
    thumbSource.current = { id, bitmap: decoded.bitmap }
    setThumbPhoto(decoded.bitmap)
    // Previews still drawing the old photo finish first.
    if (old) setTimeout(() => old.bitmap.close(), 1000)
    return decoded.bitmap
  }
  // The background (color, cover-cropped photo, dim) is the thumbnail's "photo": the canvas and the export draw everything else on it.
  const background = mode === 'thumb' ? scene.background : undefined
  /** Canvas ratio of the thumbnail (thumb-ratio.ts); the background bitmap, editor, save and copy all use its size. */
  const thumbRatio: ThumbRatio = scene.ratio ?? '1:1'
  const thumbSize = thumbCanvasSize(thumbRatio)
  useEffect(() => {
    if (!background || activeId.current !== THUMB) return
    let alive = true
    const size = thumbCanvasSize(thumbRatio)
    void thumbPhotoSource(background.photoId).catch(value => { if (alive) setError(value instanceof Error ? value.message : '배경 사진을 읽을 수 없습니다.'); return null }).then(source => {
      if (!alive) return
      setPhoto({ id: THUMB, name: '썸네일', width: size.width, height: size.height, mime: 'image/png', bitmap: renderBackground(background, source, size) })
    })
    return () => { alive = false }
    // thumbPhotoSource only reads refs and state setters.
  }, [background, thumbRatio])
  async function openThumbSession() {
    if (activeId.current && activeId.current !== THUMB) photoModeId.current = activeId.current
    let session = sessions.current.get(THUMB)
    if (!session) {
      // The first thumbnail starts from the first template, with the photo open in the editor as its background.
      const layout = await layoutTemplate(THUMB_TEMPLATES[0], undefined, { ...DEFAULT_BACKGROUND, photoId: photoModeId.current }, [])
      const created = createPhotoSession(), present = applyLayout(created.history.present, layout)
      session = { ...created, history: { present, past: [], future: [] }, checkpoint: present }
      sessions.current.set(THUMB, session)
    }
    activeId.current = THUMB
    currentHistory.current = session.history; setHistory(session.history); liveBase.current = null
    setPhoto(null); setDirty(session.dirty)
    setStatus('템플릿을 고르고, 사진을 넣고, 글자를 눌러 바꾸세요. 캔버스 비율은 배경 탭에서 바꿉니다.')
  }
  async function restorePhotoSession() {
    activeId.current = null
    const id = photoModeId.current && sessions.current.has(photoModeId.current) ? photoModeId.current : photos[0]?.id
    setPhoto(null)
    if (id) { await activatePhoto(id); return }
    const next = emptyHistory()
    currentHistory.current = next; setHistory(next); setDirty(false); setStatus('사진을 열어 시작하세요.')
  }
  const modeDisabled = (id: Mode) => id === 'photo' ? (gifBusy || makerBusy || emoticonBusy || collageBusy || cardBusy)
    : id === 'collage' ? (busy || gifBusy || makerBusy || emoticonBusy || cardBusy)
    : id === 'gif' ? (busy || makerBusy || emoticonBusy || collageBusy || cardBusy)
    : id === 'maker' ? (busy || gifBusy || emoticonBusy || collageBusy || cardBusy)
    : id === 'emoticon' ? (busy || gifBusy || makerBusy || collageBusy || cardBusy)
    : id === 'card' ? (busy || gifBusy || makerBusy || emoticonBusy || collageBusy)
    : (busy || gifBusy || makerBusy || emoticonBusy || collageBusy || cardBusy)
  const switchMode = (next: Mode) => {
    if (next === mode) return
    setSettingsOpen(false)
    // The collage uses each photo as it would be saved, so a crop still being edited becomes its undo step first.
    if (next === 'collage') commitCrop()
    if (next === 'gif' || next === 'maker' || next === 'emoticon' || next === 'collage' || next === 'card' || next === 'illust' || (next === 'photo' && activeId.current !== THUMB)) { commitLive(); setMode(next); return }
    void run(async () => {
      commitLive()
      if (next === 'thumb') await openThumbSession(); else await restorePhotoSession()
      setMode(next)
    })
  }
  function changeBackground(patch: Partial<ThumbBackground>, live = false) {
    const current = currentHistory.current.present
    if (!current.background) return
    const next = { ...current.background, ...patch }
    if (!validBackground(next)) return
    const scene = setBackground(current, next)
    if (live) liveEdit(scene); else editScene(scene)
  }
  const openThumbPhoto = () => run(async () => {
    const before = new Set(photos.map(item => item.id))
    const result = await importPhotos(() => window.photokkumi.choosePhotos())
    if (!result.ok) throw new Error(result.error)
    if (!result.value) return
    await acceptBatch(result.value, [])
    const added = result.value.find(item => !before.has(item.id))
    if (added) { changeBackground({ photoId: added.id, zoom: 100, focusX: 50, focusY: 50, hidePhoto: undefined }); setStatus(`${added.name}을(를) 배경에 넣었습니다. 배경 탭에서 확대·위치·어둡게를 조절하세요.`) }
    else setStatus('이미 열린 사진입니다. 배경 탭의 사진 목록에서 고르세요.')
  })
  // ---- 사진 누끼 넣기 ----
  /** A photo from the list decoded as opened (EXIF applied, no editor turn), the same pixels the background uses. */
  const readCutoutPhoto = useCallback(async (id: string) => {
    const result = await window.photokkumi.readPhoto(id)
    if (!result.ok) throw new Error(result.error)
    return (await decode(result.value)).bitmap
  }, [])
  async function openCutoutPhotos(): Promise<string[]> {
    const before = new Set(photosRef.current.map(item => item.id))
    const result = await importPhotos(() => window.photokkumi.choosePhotos())
    if (!result.ok) throw new Error(result.error)
    if (!result.value) return []
    await acceptBatch(result.value, [])
    return result.value.filter(item => !before.has(item.id)).map(item => item.id)
  }
  async function insertIllust(items: CutoutItem[], empty: number) {
    if (!items.length) return
    if (illustLayers.length + items.length > 8) throw new Error('콜라주에는 누끼를 최대 8개까지 넣을 수 있습니다.')
    const used = illustLayers.reduce((sum, { bitmap }) => sum + bitmap.width * bitmap.height, 0)
    const added = items.reduce((sum, { image }) => sum + image.width * image.height, 0)
    // Reserve room for a feathered copy of every cutout.
    if ((used + added) * 2 > CUTOUT_SESSION_PIXELS) {
      throw new Error('누끼 메모리 한도를 넘었습니다. 대상 영역을 좁히거나 기존 누끼를 줄이세요.')
    }
    const created: IllustCutout[] = []
    let adopted = false
    try {
      for (const item of items) {
        // Preserve the same soft-mask colors in the Konva preview and the export canvas.
        const bitmap = await rgbaBitmap(item.image, 'premultiply')
        created.push({
          id: crypto.randomUUID(), sourceName: item.photoName.replaceAll('\\', '_'), bitmap, feather: 0, flipped: false,
          placement: initialIllustPlacement(bitmap, illustSize, illustLayers.length + created.length)
        })
        if (!cutoutDialog.current?.open) return
      }
      if (!illustLayers.length) setIllustName(created[0].sourceName)
      setIllustLayers(current => [...current, ...created])
      setIllustSelection(created.at(-1)!.id)
      setIllustDirty(true)
      setCutoutOpen(false)
      setError('')
      setStatus(`누끼 ${created.length}개를 배치했습니다.${empty ? ` 피사체를 찾지 못한 사진 ${empty}장은 뺐습니다.` : ''}`)
      adopted = true
    } finally {
      if (!adopted) for (const { bitmap } of created) bitmap.close()
    }
  }

  function changeIllustLayer(id: string, patch: Partial<Pick<IllustCutout, 'placement' | 'flipped' | 'feather' | 'feathered'>>) {
    setIllustLayers(current => current.map(layer => layer.id === id ? { ...layer, ...patch } : layer))
    setIllustDirty(true)
  }

  function moveIllustLayer(direction: -1 | 1) {
    const index = illustLayers.findIndex(layer => layer.id === illustSelection)
    const nextIndex = index + direction
    if (index < 0 || nextIndex < 0 || nextIndex >= illustLayers.length) return
    const next = illustLayers.slice()
    const moved = next[index]
    next[index] = next[nextIndex]
    next[nextIndex] = moved
    setIllustLayers(next)
    setIllustDirty(true)
  }

  function removeIllustLayer() {
    const next = illustLayers.filter(layer => layer.id !== illustSelection)
    setIllustLayers(next)
    setIllustSelection(next.at(-1)?.id ?? null)
    setIllustDirty(next.length > 0)
    if (!next.length) {
      setIllustName('')
      setIllustExport(null)
      removeIllustTitle('composition')
    }
  }

  function changeIllustRatio(ratio: IllustRatio) {
    setIllustRatio(ratio)
    setIllustLayers(current => current.map(layer => ({
      ...layer, placement: resizeIllustPlacement(layer.placement, illustSize, ILLUST_SIZES[ratio])
    })))
    if (illustLayers.length) setIllustDirty(true)
  }

  const changeIllustFeather = (feather: number) => {
    if (!illustSelected || feather === illustSelected.feather) return
    const { id, bitmap } = illustSelected
    void run(async () => changeIllustLayer(id, { feather, feathered: await featherIllust(bitmap, feather) }))
  }

  async function deliverIllustComposition(action: 'save' | 'copy'): Promise<boolean> {
    if (!illustLayers.length) return false
    const snapshot: IllustSnapshot = {
      bitmap: composeIllustBitmap(illustLayers, illustSize), name: illustName, origin: 'export'
    }
    let adopted = false
    try {
      const png = await encodePng(await createImageBitmap(snapshot.bitmap))
      if (action === 'copy') {
        const result = await window.photokkumi.copyImage(png)
        if (!result.ok) throw new Error(result.error)
        setStatus('합성 이미지를 클립보드에 복사했습니다.')
      } else {
        const result = await window.photokkumi.saveIllust({ sourceName: snapshot.name, png })
        if (!result.ok) throw new Error(result.error)
        if (!result.value) { setStatus('저장을 취소했습니다.'); return false }
        setOutputFolder(result.value.folderLabel)
        setIllustDirty(false)
        setStatus(`일러스트 콜라주 저장 완료 · ${result.value.name}`)
      }
      setIllustExport(snapshot)
      adopted = true
      return true
    } finally {
      if (!adopted) snapshot.bitmap.close()
    }
  }
  const saveIllustFromToolbar = () => run(async () => { await deliverIllustComposition('save') })
  const copyIllustComposition = () => run(async () => { await deliverIllustComposition('copy') })
  const copyIllustPrompt = (styleId: IllustStyleId, additional: string) => run(async () => {
    const result = await window.photokkumi.copyIllustPrompt({ styleId, additional })
    if (!result.ok) throw new Error(result.error)
    setStatus('스타일 프롬프트를 복사했습니다.')
  })

  const importIllustResult = (method: 'file' | 'clipboard') => run(async () => {
    if (!canImportIllust) return
    let picture: OpenedPicture | null
    if (method === 'file') {
      picture = await openPicture()
    } else {
      const result = await window.photokkumi.pasteIllustResult()
      if (!result.ok) throw new Error(result.error)
      picture = await decodePicture(result.value)
    }
    if (!picture) return
    let ownedBefore: ImageBitmap | undefined
    try {
      let before = illustExport
      if (!before) {
        ownedBefore = composeIllustBitmap(illustLayers, illustSize)
        before = { bitmap: ownedBefore, name: illustName, origin: 'import' }
      }
      const after = containIllustResult(picture.bitmap, before.bitmap)
      const version = { id: crypto.randomUUID(), before, after, name: picture.name, saved: false }
      setIllustVersions(current => [...current, version])
      setIllustVersionId(version.id)
      ownedBefore = undefined
      setStatus('변환 결과를 불러왔습니다.')
    } finally {
      picture.bitmap.close()
      ownedBefore?.close()
    }
  })

  async function saveIllustVersion(version: IllustVersion): Promise<boolean> {
    const png = await encodePng(await createImageBitmap(version.after))
    const result = await window.photokkumi.saveIllust({ sourceName: version.before.name, kind: 'result', png })
    if (!result.ok) throw new Error(result.error)
    if (!result.value) { setStatus('저장을 취소했습니다.'); return false }
    setOutputFolder(result.value.folderLabel)
    setIllustVersions(current => current.map(item => item.id === version.id ? { ...item, saved: true } : item))
    setStatus(`변환 결과 저장 완료 · ${result.value.name}`)
    return true
  }

  const removeIllustVersion = (id: string) => {
    const remaining = illustVersions.filter(version => version.id !== id)
    setIllustVersions(remaining)
    if (illustVersionId === id) setIllustVersionId(remaining.at(-1)?.id ?? null)
    if (illustTitleSource === id) setIllustTitleSource('composition')
    removeIllustTitle(id)
  }

  function removeIllustTitle(key: string) {
    setIllustTitles(current => {
      if (!current[key]) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function updateIllustTitle(badge: BadgeConfig) {
    setIllustTitles(current => ({ ...current, [illustTitleKey]: { ...current[illustTitleKey], badge } }))
  }

  function openIllustTitle() {
    if (illustStage === 'bridge' && illustVersion) setIllustTitleSource(illustVersion.id)
    else if (illustStage === 'layout' && illustLayers.length) setIllustTitleSource('composition')
    setIllustStage('title')
  }

  async function deliverIllustTitle(version: IllustVersion | undefined, badge: BadgeConfig, action: 'save' | 'copy'): Promise<boolean> {
    const ownedSource = !version && illustLayers.length ? composeIllustBitmap(illustLayers, illustSize) : null
    const source = version?.after ?? ownedSource
    if (!source) return false
    try {
      const png = await encodePng(await composeIllustTitle(source, badge))
      if (action === 'copy') {
        const copied = await window.photokkumi.copyImage(png)
        if (!copied.ok) throw new Error(copied.error)
        setStatus('타이틀이 적용된 이미지를 클립보드에 복사했습니다.')
        return true
      }
      const result = await window.photokkumi.saveIllust({
        sourceName: version?.before.name ?? illustName,
        kind: version ? 'result-title' : 'title',
        format: illustFinalFormat,
        png
      })
      if (!result.ok) throw new Error(result.error)
      if (!result.value) { setStatus('저장을 취소했습니다.'); return false }
      setOutputFolder(result.value.folderLabel)
      if (version) setIllustVersions(current => current.map(item => item.id === version.id ? { ...item, saved: true } : item))
      else setIllustDirty(false)
      const key = version?.id ?? 'composition'
      setIllustTitles(current => current[key] ? { ...current, [key]: { badge, savedBadge: badge } } : current)
      setStatus(`최종 이미지 저장 완료 · ${result.value.name}`)
      return true
    } finally {
      ownedSource?.close()
    }
  }

  const saveIllustFinal = () => run(async () => { await deliverIllustTitle(illustTitleVersion, illustTitleBadge, 'save') })
  const copyIllustFinal = () => run(async () => { await deliverIllustTitle(illustTitleVersion, illustTitleBadge, 'copy') })

  /** Adds the cutouts as session-only sticker assets and places them in one undo step. */
  async function insertCutouts(items: CutoutItem[], empty: number) {
    if (activeId.current !== THUMB) throw new Error('썸네일 만들기에서만 누끼를 넣을 수 있습니다.')
    const current = currentHistory.current.present
    if (current.stickers.length + items.length > MAX_INSTANCES) throw new Error(`스티커·누끼는 최대 ${MAX_INSTANCES}개까지 넣을 수 있습니다.`)
    if (!fitsCutoutBudget(assets.current.values(), items.map(item => item.image))) {
      throw new Error(`누끼 메모리 한도(${(CUTOUT_SESSION_PIXELS / 10_000).toLocaleString('ko-KR')}만 화소)를 넘습니다. 지운 누끼도 실행 취소 기록에 남아 있는 동안은 메모리를 씁니다. 썸네일을 저장하고 앱을 다시 시작해 주세요.`)
    }
    // The scene is built first (it may refuse); bitmaps are made only for a scene that will be committed.
    const ids = items.map(() => `${CUTOUT_ASSET_PREFIX}${crypto.randomUUID()}`)
    // Laid out in the 1080 square around the canvas center, whatever the ratio.
    const canvas = thumbCanvasSize(current.ratio), dx = (canvas.width - THUMB_SIZE) / 2, dy = (canvas.height - THUMB_SIZE) / 2
    // A template with 누끼 자리 (1:1 only): the first cutouts fill its empty slots in order, the rest are staggered as usual.
    const slots = (current.ratio ?? '1:1') === '1:1' ? templateById(current.template)?.slots : undefined
    const slotted = cutoutSlotPlaces(items.map(item => item.image), current.stickers, slots)
    const loose = items.filter((_, index) => !slotted[index])
    const staggered = cutoutPlacements(loose.map(item => item.image), THUMB_SIZE, current.stickers.length).map(place => ({ ...place, x: place.x + dx, y: place.y + dy }))
    let next = current, looseIndex = 0
    ids.forEach((assetId, index) => {
      const spot = slotted[index]
      next = addInstance(next, spot ? { id: crypto.randomUUID(), assetId, ...spot.placement, zOrder: 0, slot: spot.slot, ...(spot.effect ? { effect: spot.effect } : {}) }
        : { id: crypto.randomUUID(), assetId, ...staggered[looseIndex++], zOrder: 0 })
    })
    next = orderSceneSlots(next, slots)
    const created: DecodedAsset[] = []
    try {
      for (const [index, item] of items.entries()) created.push({ id: ids[index], name: cutoutName(item.photoName), width: item.image.width, height: item.image.height, mime: 'image/png', bitmap: await rgbaBitmap(item.image) })
      if (currentHistory.current.present !== current || activeId.current !== THUMB) throw new Error('썸네일이 바뀌어 누끼를 넣지 않았습니다. 다시 시도하세요.')
    } catch (value) { for (const item of created) item.bitmap.close(); throw value }
    for (const asset of created) assets.current.set(asset.id, asset)
    editScene(next)
    setCutoutOpen(false)
    setThumbTab('deco')
    setDecoTab('stickers')
    const filled = slotted.filter(spot => spot).length
    setStatus(`누끼 ${created.length}개를 넣었습니다.${filled ? ` ${filled}개는 누끼 자리에 맞췄습니다.` : ''}${empty ? ` 피사체를 찾지 못한 사진 ${empty}장은 뺐습니다.` : ''} 스티커처럼 옮기고 크기·회전을 바꿀 수 있습니다.`)
  }
  /** 라이브러리에 저장: the selected cutout goes through the same registration as 그림 가져오기 (category 누끼). */
  const saveCutoutToLibrary = () => run(async () => {
    const selected = currentHistory.current.present.stickers.find(item => item.id === currentHistory.current.present.selectedId)
    const asset = selected && isCutoutAssetId(selected.assetId) ? assets.current.get(selected.assetId) : undefined
    if (!asset) return
    const before = libraryItemsRef.current.length
    if (before >= 100) throw new Error('스티커 라이브러리는 최대 100개입니다. 쓰지 않는 스티커를 지운 뒤 다시 저장하세요.')
    const result = await window.photokkumi.addMakerStickers({ items: [{ name: asset.name, png: await bitmapPng(asset.bitmap) }], category: '누끼' })
    if (!result.ok) throw new Error(result.error)
    setLibraryItems(result.value.stickers)
    setStatus(result.value.stickers.length > before ? `'${asset.name}'을(를) 스티커 라이브러리 '누끼' 분류에 저장했습니다.` : '같은 그림이 이미 스티커 라이브러리에 있습니다.')
  })
  const applyThumbTemplate = (template: ThumbTemplate) => run(async () => {
    commitLive()
    const current = currentHistory.current.present
    // Built-in templates are laid out for 1:1 only; the gallery is disabled in other ratios.
    if ((current.ratio ?? '1:1') !== '1:1') throw new Error('템플릿은 1:1에서 쓸 수 있습니다. 배경 탭에서 캔버스를 1:1로 바꾸세요.')
    const layout = await layoutTemplate(template, current.theme, current.background ?? DEFAULT_BACKGROUND, current.texts)
    const present = currentHistory.current.present
    // Layout and 누끼 자리 in one undo step: slotted cutouts follow to the slot of the same index, loose cutouts fill empty slots.
    const next = fitSceneToSlots(applyLayout(present, layout), templateById(present.template)?.slots, template.slots)
    editScene(next)
    const fitted = next.stickers.filter(item => item.slot !== undefined).length, free = (template.slots?.length ?? 0) - fitted
    setStatus(`'${template.name}' 템플릿을 적용했습니다.${fitted ? ` 누끼 ${fitted}개를 자리에 맞췄습니다.` : ''}${free > 0 ? ` 빈 누끼 자리 ${free}곳은 저장되지 않으며, 사진 누끼 넣기로 채울 수 있습니다.` : ' 글자를 눌러 내용을 바꾸세요.'} 실행 취소(Ctrl+Z)로 되돌릴 수 있습니다.`)
  })
  /** 캔버스 비율: one undoable scene change; items keep their size and their place relative to the canvas center. */
  function changeRatio(ratio: ThumbRatio) {
    commitLive()
    const current = currentHistory.current.present
    if ((current.ratio ?? '1:1') === ratio) return
    editScene(setThumbRatio(current, ratio))
    const size = thumbCanvasSize(ratio)
    setStatus(`캔버스 ${ratio} · ${size.width} × ${size.height}${ratio === '1:1' ? '' : ' · 템플릿은 1:1에서만'} · 되돌리기 Ctrl+Z`)
  }
  function chooseTheme(id: string | undefined) {
    commitLive()
    const current = currentHistory.current.present
    if (current.theme === id) return
    const template = templateById(current.template)
    const colors = id ? palette(id) : template ? templateColors(template, undefined) : undefined
    editScene({ ...(colors ? applyTheme(current, colors) : current), theme: id })
  }
  function addShapeItem(preset: ShapePreset) {
    const current = currentHistory.current.present
    const accent = (palette(current.theme) ?? templateColors(templateById(current.template) ?? THUMB_TEMPLATES[0], undefined)).accent
    const offset = (current.shapes.length % 5) * 24, canvas = thumbCanvasSize(current.ratio)
    const base: ShapeItem = { id: crypto.randomUUID(), kind: 'rect', x: canvas.width / 2 + offset, y: canvas.height / 2 + offset, width: 420, height: 300, rotation: 0,
      fill: accent, fillOpacity: 100, stroke: '#ffffff', strokeWidth: 0, radius: 0, shadow: false }
    const shape: ShapeItem = preset === 'round' ? { ...base, radius: 15 } : preset === 'ellipse' ? { ...base, kind: 'ellipse', width: 360, height: 360 }
      : preset === 'frame' ? { ...base, width: 640, height: 640, fillOpacity: 0, strokeWidth: 10 } : preset === 'line' ? { ...base, width: 400, height: 8, fill: '#ffffff' } : base
    try { editScene(addShape(current, shape)); setThumbTab('deco'); setDecoTab('shapes') }
    catch (value) { setError(value instanceof Error ? value.message : '도형을 넣을 수 없습니다.') }
  }
  function changeShapeStyle(patch: Partial<ShapeStyle>, live = false) {
    const current = currentHistory.current.present
    const shape = current.shapes.find(item => item.id === current.selectedId)
    if (!shape) return
    const style = { ...Object.fromEntries(SHAPE_STYLE_KEYS.map(key => [key, shape[key]])), ...patch } as ShapeStyle
    try { const next = updateSelectedShape(current, style); if (live) liveEdit(next); else editScene(next) } catch { /* out-of-range input: keep the shape */ }
  }
  /** 스티커 효과 of the selected sticker; slider/color drags are `live` and become one undo step on commitLive. */
  function changeStickerEffect(effect: StickerEffect | undefined, live = false) {
    const current = currentHistory.current.present
    try {
      const next = setStickerEffect(current, effect)
      if (next === current) return
      if (live) liveEdit(next); else { commitLive(); editScene(setStickerEffect(currentHistory.current.present, effect)) }
    } catch (error) { setError(error instanceof Error ? error.message : String(error)) }
  }
  // Empty 누끼 자리 of the current template, drawn only in the editor (1:1 canvas only, like templates).
  const slotTemplate = mode === 'thumb' && thumbRatio === '1:1' ? templateById(scene.template) : undefined
  const slotHints: SlotHint[] | undefined = slotTemplate?.slots && emptySlots(scene.stickers, slotTemplate.slots).map(index => ({ index, ...slotTemplate.slots![index] }))
  const thumbAccent = mode === 'thumb' ? (palette(scene.theme) ?? templateColors(templateById(scene.template) ?? THUMB_TEMPLATES[0], undefined)).accent : undefined
  const effectPanel = placement ? <StickerEffectPanel effect={placement.effect} accent={thumbAccent} busy={busy} onChange={changeStickerEffect} onCommit={commitLive} /> : null
  function storeMyTemplates(next: MyTemplate[]): boolean {
    try { localStorage.setItem('pk.thumbTemplates', JSON.stringify(next)) }
    catch { setError('내 템플릿을 저장할 공간이 부족합니다. 쓰지 않는 내 템플릿을 지운 뒤 다시 저장하세요.'); return false }
    setMyTemplates(next); return true
  }
  const saveMyTemplate = () => run(async () => {
    commitLive()
    const current = currentHistory.current.present
    if (!current.background || myTemplates.length >= MAX_MY_TEMPLATES) return
    const layout: ThumbLayout = { background: { ...current.background, photoId: null }, shapes: current.shapes, texts: current.texts, template: current.template }
    await ensureTextFonts(current.texts)
    const canvas = new OffscreenCanvas(208, 208), context = canvas.getContext('2d')
    if (!context) throw new Error('미리보기를 만들 수 없습니다.')
    drawLayout(context, layout, await thumbPhotoSource(current.background.photoId).catch(() => null), 208, thumbCanvasSize(current.ratio))
    const preview = await blobUrl(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 }))
    const number = Math.max(0, ...myTemplates.map(item => Number(/^내 템플릿 (\d+)$/.exec(item.name)?.[1] ?? 0))) + 1
    const name = `내 템플릿 ${number}`
    if (storeMyTemplates([{ id: crypto.randomUUID(), name, layout, theme: current.theme, ...(current.ratio ? { ratio: current.ratio } : {}), preview }, ...myTemplates])) {
      setTemplateFilter('mine'); setThumbTab('template')
      setStatus(`${name}에 지금 배치·글자·색을 저장했습니다. 사진과 스티커는 저장하지 않습니다.`)
    }
  })
  const applyMyTemplate = (template: MyTemplate) => run(async () => {
    commitLive()
    const current = currentHistory.current.present, keep = current.background ?? DEFAULT_BACKGROUND
    await ensureTextFonts(template.layout.texts)
    const fresh = <T extends { id: string }>(item: T): T => ({ ...item, id: crypto.randomUUID() })
    const layout = { ...template.layout, background: { ...template.layout.background, photoId: keep.photoId, zoom: keep.zoom, focusX: keep.focusX, focusY: keep.focusY },
      shapes: template.layout.shapes.map(fresh), texts: template.layout.texts.map(fresh) }
    const present = currentHistory.current.present, applied = applySavedLayout(present, layout, template.ratio, template.theme)
    // A saved slot template (1:1) brings its 누끼 자리 back like the built-in one.
    editScene((applied.ratio ?? '1:1') === '1:1' ? fitSceneToSlots(applied, templateById(present.template)?.slots, templateById(applied.template)?.slots) : applied)
    setStatus(`${template.name}을(를) 적용했습니다.`)
  })
  async function saveThumbCurrent(): Promise<boolean> {
    try { return await writeThumb() } catch (error) { setStatus(''); throw error }
  }
  async function writeThumb(): Promise<boolean> {
    if (activeId.current === THUMB) commitLive()
    const session = sessions.current.get(THUMB)
    if (!session) return false
    const present = session.history.present, back = present.background ?? DEFAULT_BACKGROUND
    setStatus('저장 중…')
    const size = thumbCanvasSize(present.ratio)
    const base = renderBackground(back, await thumbPhotoSource(back.photoId), size)
    let png: Uint8Array
    try { png = await composePng(base, present.stickers, assets.current, { ...DEFAULT_OUTPUT, format: thumbFormat }, [], NEUTRAL_ADJUSTMENTS, present.texts, present.shapes) }
    finally { base.close() }
    // Named after the background photo while it is still in the photo list.
    const photoId = back.photoId && photos.some(item => item.id === back.photoId) ? back.photoId : null
    const result = await window.photokkumi.saveThumbnail({ photoId, png, format: thumbFormat })
    if (!result.ok) throw new Error(result.error)
    if (!result.value) { setStatus('저장이 취소되었습니다. 만든 썸네일은 유지됩니다.'); return false }
    sessions.current.set(THUMB, savePhotoSession(sessions.current.get(THUMB)!, null, result.value.folderLabel))
    if (activeId.current === THUMB) setDirty(false)
    setOutputFolder(result.value.folderLabel)
    setStatus(`썸네일 저장 완료 · ${result.value.name} (${size.width} × ${size.height})`)
    await syncReferences(THUMB)
    return true
  }
  const saveThumb = () => run(async () => { await saveThumbCurrent() })
  async function copyThumbCurrent(): Promise<void> {
    if (activeId.current === THUMB) commitLive()
    const session = sessions.current.get(THUMB)
    if (!session) return
    const present = session.history.present, back = present.background ?? DEFAULT_BACKGROUND
    setStatus('복사 중…')
    try {
      const base = renderBackground(back, await thumbPhotoSource(back.photoId), thumbCanvasSize(present.ratio))
      let png: Uint8Array
      try { png = await composePng(base, present.stickers, assets.current, { ...DEFAULT_OUTPUT, format: 'png' }, [], NEUTRAL_ADJUSTMENTS, present.texts, present.shapes) }
      finally { base.close() }
      const result = await window.photokkumi.copyImage(png)
      if (!result.ok) throw new Error(result.error)
      setStatus('클립보드에 복사했습니다 · 블로그 에디터에서 Ctrl+V로 붙여넣으세요.')
    } catch (error) { setStatus(''); throw error }
  }
  const copyThumb = () => run(async () => { await copyThumbCurrent() })

  let outputError = '', outputLabel = ''
  try {
    if (!validOutput(output)) throw new Error('출력 길이는 1~8192 정수로 입력하세요. JPG 품질은 100입니다.')
    if (photo) {
      const area = cropArea(cropMode && cropDraft ? cropDraft.crop : scene.crop, photo)
      const resized = outputSize(area.width, area.height, output)
      const finalSize = mode === 'photo' ? frameLayout(resized.width, resized.height, scene.frame) : resized
      outputLabel = `${finalSize.width} × ${finalSize.height} px`
    }
  } catch (value) { outputError = value instanceof Error ? value.message : '출력 설정을 확인하세요.' }
  const libraryProps = { items: libraryItems, disabled: busy, canUse: !!photo, activeIds: referencedIds,
    onUse: useSticker, onImport: importStickers, onBackup: backupLibrary, onRestore: restoreLibrary,
    onUpdate: updateSticker, onDelete: deleteSticker }
  const outputSummary = `${output.format === 'jpg' ? 'JPG' : 'PNG'} · ${output.resizeEnabled ? `${output.resizeBasis === 'width' ? '가로' : '긴 축'} ${output.landscapeSize}/${output.portraitSize}px` : '원본 크기'}${output.watermark?.enabled ? ' · WM' : ''}`
  const currentOutputKey = outputKey(output)
  const photoState = (session: PhotoSession) => session.dirty ? (session.saved ? '저장 후 수정' : '수정됨') : session.saved ? (session.outputKey !== currentOutputKey ? '출력 설정 변경' : session.savedFolder !== outputFolder ? '출력 폴더 변경' : '저장 완료') : '미작업'
  const unsavedCount = photos.filter(item => !isPhotoSaved(sessions.current.get(item.id), currentOutputKey, outputFolder) || (item.id === photo?.id && cropPending)).length
  const canSave = !busy && !!photo && outputLoaded && !outputError
  // Ctrl/Cmd+S saves the current photo in place (no move); Ctrl/Cmd+Shift+C copies the active mode's image.
  const saveShortcut = useRef(() => {})
  // Any open modal (close/switch confirmation, sticker manager) blocks it; state flags clear a tick later than the dialog closes.
  saveShortcut.current = () => {
    if (document.querySelector('dialog[open]')) return
    if (mode === 'thumb' && !busy) void saveThumb()
    else if (mode === 'photo' && canSave) void save()
    else if (mode === 'illust' && !busy) {
      if (illustTitle && illustHasSource) void saveIllustFinal()
      else if (illustLayers.length) void saveIllustFromToolbar()
    }
  }
  const copyShortcut = useRef((_repeat: boolean): boolean => false)
  copyShortcut.current = (repeat: boolean) => {
    if (document.querySelector('dialog[open]') || mode === 'gif') return false
    if (!repeat) {
      if (mode === 'photo' && canSave) void copyPhoto()
      else if (mode === 'thumb' && !busy && photo) void copyThumb()
      else if (mode === 'collage') collageActions.current.copy()
      else if (mode === 'maker') makerActions.current.copy()
      else if (mode === 'emoticon') emoticonActions.current.copy()
      else if (mode === 'card') cardActions.current.copy()
      else if (mode === 'illust' && !busy) {
        if (illustTitle && illustHasSource) void copyIllustFinal()
        else if (illustLayers.length) void copyIllustComposition()
      }
    }
    return true
  }
  const pasteShortcut = useRef((_repeat: boolean): boolean => false)
  pasteShortcut.current = (repeat: boolean) => {
    if (document.querySelector('dialog[open]') || busy || !!pendingPhoto) return false
    if (mode === 'illust' && illustBridge && canImportIllust) {
      if (!repeat) void importIllustResult('clipboard')
      return true
    }
    if (mode !== 'photo') return false
    if (!repeat) void pastePhotoFromClipboard()
    return true
  }
  const shortcutsToggle = useRef(() => {})
  shortcutsToggle.current = () => {
    if (shortcutsOpen) { setShortcutsOpen(false); return }
    if (document.querySelector('dialog[open]')) return
    setShortcutsOpen(true)
  }
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target
      const inEditable = target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]'))
      if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing) {
        if (event.key === 'F1' || (event.key === '?' && !inEditable)) {
          event.preventDefault()
          if (!event.repeat) shortcutsToggle.current()
          return
        }
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (!event.shiftKey && key === 's') {
        event.preventDefault()
        if (!event.repeat) saveShortcut.current()
        return
      }
      if (event.shiftKey && key === 'c') {
        if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')
          || (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, dialog, [role="textbox"]')))) return
        if (copyShortcut.current(event.repeat)) event.preventDefault()
        return
      }
      if (!event.shiftKey && key === 'v') {
        if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]') || inEditable) return
        if (pasteShortcut.current(event.repeat)) event.preventDefault()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const hasFiles = (event: DragEvent) => !draggingPhotoId.current && !Array.from(event.dataTransfer.types).includes(PHOTO_DRAG_MIME) && Array.from(event.dataTransfer.types).includes('Files')
  const dropBlocked = busy || gifBusy || makerBusy || emoticonBusy || collageBusy || cardBusy || !!pendingPhoto || !!closeRequest || libraryOpen
  const effect: RegionEffect = region
    ? { style: region.style, strength: region.strength, shape: region.shape ?? 'ellipse', color: isColorRegionStyle(region.style) ? regionColor(region) : (region.color ?? regionDefaults.color) }
    : regionDefaults
  const activeRegionColor = regionColor(effect)
  const numericFields = selection ? <div className="placement-detail">
    <button className="disclosure" aria-expanded={fieldsOpen} onClick={toggleFields}><span className="chevron" aria-hidden="true">▸</span>위치·크기 숫자로 조정</button>
    {fieldsOpen && <fieldset className="placement-fields" disabled={busy} title="원본 픽셀 기준">
              <label>X<input aria-label="중심 X" type="number" value={Math.round(selection.x)} onChange={e => change({ ...selection, x: e.target.valueAsNumber })} /></label>
              <label>Y<input aria-label="중심 Y" type="number" value={Math.round(selection.y)} onChange={e => change({ ...selection, y: e.target.valueAsNumber })} /></label>
              {shapeItem ? <>
                <label>너비<input aria-label="도형 너비" type="number" min="1" max="32768" value={Math.round(shapeItem.width)} onChange={e => change({ ...shapeItem, width: e.target.valueAsNumber })} /></label>
                <label>높이<input aria-label="도형 높이" type="number" min="1" max="32768" value={Math.round(shapeItem.height)} onChange={e => change({ ...shapeItem, height: e.target.valueAsNumber })} /></label>
              </> : region ? <>
                <label>너비<input aria-label="영역 너비" type="number" min="1" max="32768" value={Math.round(region.width)} onChange={e => change({ ...region, width: e.target.valueAsNumber })} /></label>
                <label>높이<input aria-label="영역 높이" type="number" min="1" max="32768" value={Math.round(region.height)} onChange={e => change({ ...region, height: e.target.valueAsNumber })} /></label>
              </> : textItem ? null : <label>너비<input aria-label="스티커 너비" type="number" min="1" max="32768" value={Math.round(selection.width)} onChange={e => change({ ...selection, width: e.target.valueAsNumber, height: e.target.valueAsNumber * selection.height / selection.width })} /></label>}
              <label>회전<input aria-label="회전" type="number" value={Math.round(selection.rotation)} onChange={e => change({ ...selection, rotation: e.target.valueAsNumber })} /></label>
            </fieldset>}
  </div> : null
  // Files dropped on the sticker library register as stickers; anywhere else they open as photos/videos.
  const dropZone = (event: DragEvent): 'photos' | 'stickers' => mode === 'photo' && sideTab === 'stickers' && (event.target as Element).closest?.('.library-pane') ? 'stickers' : 'photos'
  const editTools = (selection || annotationItem) ? <>
    <button className="icon" aria-label="선택 복제" title="복제 (Ctrl+D)" onClick={duplicate}><svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5"/></svg></button>
    {placement && isCutoutAssetId(placement.assetId) && <button className="icon" aria-label="라이브러리에 저장" title="이 누끼를 스티커 라이브러리('누끼' 분류)에 저장" onClick={() => void saveCutoutToLibrary()}><svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 2.5h9v11.5L8 11l-4.5 3z"/><path d="M8 5v4M6 7h4"/></svg></button>}
    {placement && <>
      <button className="icon" aria-label="위로" title="한 단계 위로 (다른 스티커 위에 겹치기)" disabled={placement.zOrder === scene.stickers.length - 1} onClick={() => editScene(reorderSelected(currentHistory.current.present, 1))}><svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="2.5" y="6.5" width="7" height="7" rx="1" strokeDasharray="2 1.6"/><rect x="6.5" y="2.5" width="7" height="7" rx="1" fill="currentColor" fillOpacity=".25"/></svg></button>
      <button className="icon" aria-label="아래로" title="한 단계 아래로 (다른 스티커 밑으로)" disabled={placement.zOrder === 0} onClick={() => editScene(reorderSelected(currentHistory.current.present, -1))}><svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="6.5" y="2.5" width="7" height="7" rx="1"/><rect x="2.5" y="6.5" width="7" height="7" rx="1" fill="currentColor" fillOpacity=".25" strokeDasharray="2 1.6"/></svg></button>
    </>}
    {shapeItem && <>
      <button className="icon" aria-label="위로" title="한 단계 앞으로 (다른 도형 위에 겹치기)" disabled={scene.shapes.at(-1)?.id === shapeItem.id} onClick={() => editScene(reorderSelected(currentHistory.current.present, 1))}><svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="2.5" y="6.5" width="7" height="7" rx="1" strokeDasharray="2 1.6"/><rect x="6.5" y="2.5" width="7" height="7" rx="1" fill="currentColor" fillOpacity=".25"/></svg></button>
      <button className="icon" aria-label="아래로" title="한 단계 뒤로 (다른 도형 밑으로)" disabled={scene.shapes[0]?.id === shapeItem.id} onClick={() => editScene(reorderSelected(currentHistory.current.present, -1))}><svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="6.5" y="2.5" width="7" height="7" rx="1"/><rect x="2.5" y="6.5" width="7" height="7" rx="1" fill="currentColor" fillOpacity=".25" strokeDasharray="2 1.6"/></svg></button>
    </>}
    <button className="icon danger" aria-label="선택 삭제" title="삭제 (Delete)" onClick={() => editScene(removeSelected(currentHistory.current.present))}><svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 4.5h11M6.5 4.5V3a.5.5 0 0 1 .5-.5h2a.5.5 0 0 1 .5.5v1.5M4 4.5l.7 8.6a1 1 0 0 0 1 .9h4.6a1 1 0 0 0 1-.9l.7-8.6"/></svg></button>
  </> : null
  const textPanel = <TextPanel photoOpen={!!photo} busy={busy} texts={scene.texts} selected={textItem}
          style={textItem?.style ?? textDefaults.style} fontSize={textItem?.fontSize ?? null} maxFontSize={maxFontSize} systemFonts={systemFonts} textArea={textArea}
          myPresets={myPresets} onSaveMine={saveMyPreset} onApplyMine={applyMyPreset} onDeleteMine={id => storeMyPresets(myPresets.filter(item => item.id !== id))}
          onAdd={() => void addTextItem()} onSelect={selectInstance} onText={text => changeText({ text }, true)} onStyle={changeTextStyle} onFontSize={changeFontSize}
          onCommit={commitLive} onClear={() => editScene(clearTexts(currentHistory.current.present))}>
          {textItem ? numericFields : <p className="hint">{photo ? '글자를 누르면 선택됩니다. 모서리를 끌면 크기, 위쪽 핸들로 회전합니다. 방향키 1px, Shift+방향키 10px 이동.' : ''}</p>}
        </TextPanel>
  return <main onKeyDown={handleEditorKey}
    onDragEnter={event => { if (!hasFiles(event)) return; event.preventDefault(); dragDepth.current++; setDragging(dropZone(event)) }}
    onDragOver={event => { if (!hasFiles(event)) return; event.preventDefault(); event.dataTransfer.dropEffect = dropBlocked ? 'none' : 'copy'; const zone = dropZone(event); if (dragging !== zone) setDragging(zone) }}
    onDragLeave={event => { if (!hasFiles(event)) return; dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false) }}
    onDrop={event => {
      if (!hasFiles(event)) return
      event.preventDefault(); dragDepth.current = 0; setDragging(false)
      if (dropBlocked) { setStatus('진행 중인 작업이나 열린 창을 닫은 뒤 다시 끌어 놓으세요.'); return }
      const files = Array.from(event.dataTransfer.files)
      if (files.length) void (dropZone(event) === 'stickers' ? importDroppedStickers(files) : importDropped(files))
    }}>
    {dragging && <div className={`drop-overlay ${dragging}`} aria-hidden="true">{dragging === 'stickers'
      ? <div><strong>놓으면 스티커로 등록합니다</strong><span>투명 배경 PNG 파일</span></div>
      : <div><strong>여기에 놓으면 불러옵니다</strong><span>JPG·PNG·HEIC 사진, 사진이 든 폴더, MOV·MP4 동영상 · 스티커 목록 위에 놓으면 스티커로 등록</span></div>}</div>}
    <dialog ref={libraryDialog} className="library-dialog" aria-label="스티커 관리" onCancel={event => { event.preventDefault(); closeLibrary() }}>
      {libraryOpen && <>
        <div className="manager-heading"><h2>스티커 관리</h2><button disabled={busy} onClick={closeLibrary}>관리 닫기</button></div>
        {picture ? <PictureImport picture={picture} items={libraryItems} busy={busy} run={run} onOpenAnother={choosePicture} onClose={() => setPicture(null)}
          onAdded={(stickers, text) => { setLibraryItems(stickers); setStatus(text); setLibraryNotice(text); setPicture(null) }} />
          : <LibraryPanel {...libraryProps} mode="manage" onPicture={choosePicture} />}
        {libraryNotice && !picture && <p className="library-notice" aria-live="polite">{libraryNotice}</p>}
        {error && <p role="alert">{error}</p>}
      </>}
    </dialog>
    <dialog ref={cutoutDialog} className="cutout-dialog" aria-labelledby="cutout-title" onCancel={event => { event.preventDefault(); setCutoutOpen(false) }} onClose={() => setCutoutOpen(false)}>
      {cutoutOpen && <CutoutImport photos={photos} disabled={busy} readPhoto={readCutoutPhoto} openPhotos={openCutoutPhotos} destination={mode === 'illust' ? 'illust' : 'thumb'} onInsert={mode === 'illust' ? insertIllust : insertCutouts} onClose={() => setCutoutOpen(false)} />}
    </dialog>
    <dialog ref={switchDialog} aria-labelledby="switch-title" onCancel={event => { event.preventDefault(); if (!busy) cancelSwitch() }}>
      <h2 id="switch-title">사진을 바꾸기 전 저장</h2>
      <p>현재 사진의 수정 내용을 저장할까요? 버리기를 선택하면 마지막 저장 상태로 돌아갑니다.</p>
      <div className="close-actions">
        <button disabled={busy} onClick={() => resolveSwitch('save')}>저장</button>
        <button disabled={busy} onClick={() => resolveSwitch('discard')}>버리기</button>
        <button disabled={busy} autoFocus onClick={cancelSwitch}>취소</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </dialog>
    <dialog ref={closeDialog} aria-labelledby="close-title" onCancel={event => { event.preventDefault(); if (!busy) cancelClose() }}>
      <h2 id="close-title">저장하지 않은 편집</h2>
      <p>편집 내용을 저장하고 닫을까요?</p>
      <div className="close-actions">
        <button disabled={busy} onClick={saveAndClose}>저장</button>
        <button disabled={busy} onClick={() => { void resolveClose('close').catch(value => setError(String(value))) }}>버리기</button>
        <button disabled={busy} autoFocus onClick={cancelClose}>취소</button>
      </div>
    </dialog>
    <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    <div className="app-body">
    <ModeRail mode={mode} isDisabled={modeDisabled} onSelect={switchMode} />
    <div className="app-content">
    <header className="toolbar">
      <div className="photo-tools" hidden={mode !== 'gif'}>
        <span className="toolbar-mode">동영상</span>
        <div className="toolbar-spacer" />
        <button className="toolbar-extract-frame" aria-label={gifFrameState.extracting ? '장면 추출 중…' : '현재 장면 사진으로'}
          disabled={gifBusy || busy || !gifFrameState.canExtract}
          onClick={() => gifActions.current.extractFrame()}
          title="지금 보이는 동영상 장면을 PNG 사진으로 추출해 사진 편집으로 가져옵니다">
          {gifFrameState.extracting ? '추출 중…' : '현재 장면 사진으로'}
        </button>
      </div>
      <div className="photo-tools" hidden={mode !== 'collage'}>
        <span className="toolbar-mode">사진 합치기</span>
        <div className="toolbar-spacer" />
        <button className="toolbar-copy" aria-label={collageOutput.copying ? '복사 중…' : '클립보드 복사'} disabled={!collageOutput.canCopy} onClick={() => collageActions.current.copy()} title={collageOutput.saveLabel === 'GIF로 저장' ? 'GIF는 파일로 저장해 사용하세요' : '합친 사진을 클립보드에 복사 (Ctrl+Shift+C · Ctrl+V로 붙여넣기)'}>{collageOutput.copying ? '복사 중…' : <><span className="label">클립보드 복사</span><span className="label-short">복사</span></>}</button>
        <button className="primary" aria-label={collageOutput.saving ? '저장 중…' : collageOutput.loading ? '사진 준비 중…' : collageOutput.saveLabel} disabled={!collageOutput.canSave} onClick={() => collageActions.current.save()} title="출력 폴더에 저장 (Ctrl+S)">{collageOutput.saving ? '저장 중…' : collageOutput.loading ? '사진 준비 중…' : collageOutput.saveLabel}</button>
      </div>
      <div className="photo-tools" hidden={mode !== 'illust'}>
        <button hidden={illustStage !== 'layout'} disabled={busy} onClick={() => setCutoutOpen(true)}>사진 누끼 넣기</button>
        <div className="toolbar-group" role="group" aria-label="일러스트 작업 단계">
          <button disabled={busy} aria-pressed={illustStage === 'layout'} onClick={() => setIllustStage('layout')}>배치</button>
          <button disabled={busy || !illustHasSource} aria-pressed={illustBridge} onClick={() => setIllustStage('bridge')}>변환</button>
          <button disabled={busy || !illustHasSource} aria-pressed={illustTitle} onClick={openIllustTitle}>타이틀</button>
        </div>
        <div className="toolbar-spacer" />
        {illustTitle ? <>
          <button className="toolbar-copy" disabled={busy || !illustHasSource} onClick={copyIllustFinal}>클립보드 복사</button>
          <button className="primary" disabled={busy || !illustHasSource} onClick={saveIllustFinal}>{busy ? '처리 중…' : `최종 ${illustFinalFormat.toUpperCase()} 저장`}</button>
        </> : <>
          <button className="toolbar-copy" disabled={busy || !illustLayers.length} onClick={copyIllustComposition}>합성 이미지 복사</button>
          <button className="primary" disabled={busy || !illustLayers.length} onClick={saveIllustFromToolbar}>{busy ? '처리 중…' : illustBridge ? '합성 PNG 저장' : 'PNG로 저장'}</button>
        </>}
      </div>
      <div className="photo-tools" hidden={mode !== 'maker'}>
        <span className="toolbar-mode">스티커 만들기</span>
        <div className="toolbar-spacer" />
        <button className="toolbar-copy" aria-label={makerOutput.copying ? '복사 중…' : '클립보드 복사'} disabled={!makerOutput.canCopy} onClick={() => makerActions.current.copy()} title="투명 PNG를 클립보드에 복사 (Ctrl+Shift+C · Ctrl+V로 붙여넣기)">{makerOutput.copying ? '복사 중…' : <><span className="label">클립보드 복사</span><span className="label-short">복사</span></>}</button>
        <button className="primary" aria-label={makerOutput.saving ? '저장 중…' : 'PNG로 저장'} disabled={!makerOutput.canSave} onClick={() => makerActions.current.save()} title="투명 PNG로 출력 폴더에 저장 (Ctrl+S)">{makerOutput.saving ? '저장 중…' : 'PNG로 저장'}</button>
      </div>
      <div className="photo-tools" hidden={mode !== 'emoticon'}>
        <div className="toolbar-group emoticon-size-bar" role="group" aria-label="이모티콘 출력 크기">
          <span className="emoticon-size-label"><span className="label">출력 크기</span><span className="label-short">크기</span></span>
          <div className="emoticon-size-presets" role="radiogroup" aria-label="출력 크기 프리셋">
            {EMOTICON_OUTPUT_PRESETS.map(preset => (
              <button key={preset} role="radio" aria-checked={emoticonOutputSize === preset} disabled={emoticonBusy}
                onClick={() => applyEmoticonOutputSize(preset)}>{preset}</button>
            ))}
          </div>
          <label className="emoticon-size-custom">
            <input type="number" aria-label="직접 입력 크기" min={EMOTICON_OUTPUT_MIN} max={EMOTICON_OUTPUT_MAX} step={1}
              disabled={emoticonBusy} value={emoticonSizeText}
              onChange={e => handleEmoticonSizeInput(e.target.value)}
              onBlur={commitEmoticonSizeInput}
              onKeyDown={e => { if (e.key === 'Enter') { commitEmoticonSizeInput(); e.currentTarget.blur() } }} />
            <span>px</span>
          </label>
        </div>
        <div className="toolbar-spacer" />
        <button className="toolbar-copy" aria-label={emoticonOutput.copying ? '복사 중…' : '클립보드 복사'} disabled={!emoticonOutput.canCopy} onClick={() => emoticonActions.current.copy()} title="투명 PNG를 클립보드에 복사 (Ctrl+Shift+C · Ctrl+V로 붙여넣기)">{emoticonOutput.copying ? '복사 중…' : <><span className="label">클립보드 복사</span><span className="label-short">복사</span></>}</button>
        <button className="primary toolbar-save-png" aria-label={emoticonOutput.saving ? '저장 중…' : 'PNG로 저장'} disabled={!emoticonOutput.canSave} onClick={() => emoticonActions.current.save()} title="투명 PNG로 출력 폴더에 저장 (Ctrl+S)">{emoticonOutput.saving ? '저장 중…' : <><span className="label">PNG로 저장</span><span className="label-short">저장</span></>}</button>
      </div>
      <div className="photo-tools" hidden={mode !== 'card'}>
        <span className="toolbar-mode"><span className="label">요약 카드 만들기</span><span className="label-short">요약 카드</span></span>
        <div className="toolbar-group emoticon-size-bar" role="group" aria-label="카드 너비">
          <span className="emoticon-size-label"><span className="label">너비</span><span className="label-short">폭</span></span>
          <div className="emoticon-size-presets" role="radiogroup" aria-label="카드 너비 프리셋">
            {INFO_CARD_WIDTHS.map(preset => (
              <button key={preset} role="radio" aria-checked={cardOutput.width === preset} disabled={cardBusy}
                onClick={() => cardActions.current.setWidth(preset)}>{preset}</button>
            ))}
          </div>
        </div>
        <div className="toolbar-spacer" />
        <button className="toolbar-copy" aria-label={cardOutput.copying ? '복사 중…' : '클립보드 복사'} disabled={!cardOutput.canCopy} onClick={() => cardActions.current.copy()} title="요약 카드 PNG를 클립보드에 복사 (Ctrl+Shift+C · Ctrl+V로 붙여넣기)">{cardOutput.copying ? '복사 중…' : <><span className="label">클립보드 복사</span><span className="label-short">복사</span></>}</button>
        <button className="primary toolbar-save-png" aria-label={cardOutput.saving ? '저장 중…' : 'PNG로 저장'} disabled={!cardOutput.canSave} onClick={() => cardActions.current.save()} title="PNG로 출력 폴더에 저장 (Ctrl+S)">{cardOutput.saving ? '저장 중…' : <><span className="label">PNG로 저장</span><span className="label-short">저장</span></>}</button>
      </div>
      <div className="photo-tools" hidden={mode !== 'thumb'}>
        <nav aria-label="썸네일 사진" className="toolbar-group">
          <button onClick={openThumbPhoto} disabled={busy} title="배경에 넣을 사진을 고릅니다">사진 넣기</button>
        </nav>
        <div className="toolbar-group" aria-label="썸네일 편집 이력">
          <button className="icon" aria-label="실행 취소" title="실행 취소 (Ctrl+Z)" disabled={busy || !history.past.length} onClick={() => applyHistory(undoScene(currentHistory.current))}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5.5 3.5 2.5 6.5l3 3"/><path d="M2.5 6.5h7a4 4 0 0 1 0 8H7"/></svg></button>
          <button className="icon" aria-label="다시 실행" title="다시 실행 (Ctrl+Shift+Z)" disabled={busy || !history.future.length} onClick={() => applyHistory(redoScene(currentHistory.current))}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="m10.5 3.5 3 3-3 3"/><path d="M13.5 6.5h-7a4 4 0 0 0 0 8H9"/></svg></button>
        </div>
        <div className="toolbar-group">
          <button className="text-toggle" aria-label="글자 넣기" disabled={busy || !photo} title="글자 넣기 (T)" onClick={() => void addTextItem()}>
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M3 3.5h10M8 3.5v10"/></svg><span className="label"> 글자</span>
          </button>
          <button className="cutout-toggle" aria-label="사진 누끼" disabled={busy || !scene.background} title="다른 사진의 피사체만 잘라 썸네일에 넣습니다 (내 PC의 AI로 처리)" onClick={() => { commitLive(); setCutoutOpen(true) }}>
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="8" cy="5.2" r="2.4" /><path d="M3.5 13.5c.6-2.6 2.3-4 4.5-4s3.9 1.4 4.5 4" /><path d="M1.5 4V1.5H4M12 1.5h2.5V4M14.5 12v2.5H12M4 14.5H1.5V12" /></svg><span className="label"> 사진 누끼</span><span className="label-short"> 누끼</span>
          </button>
        </div>
        <div className="toolbar-spacer" />
        <label className="thumb-format" title="블로그에는 JPG가 가볍습니다">형식
          <select aria-label="썸네일 형식" value={thumbFormat} disabled={busy} onChange={e => { const value = e.target.value as 'jpg' | 'png'; setThumbFormat(value); savePref('pk.thumbFormat', value) }}>
            <option value="jpg">JPG</option><option value="png">PNG</option>
          </select>
        </label>
        <button className="toolbar-copy thumb-copy" aria-label="클립보드 복사" onClick={copyThumb} disabled={busy || !photo} title={`${thumbSize.width}×${thumbSize.height} 이미지를 클립보드에 복사 (Ctrl+Shift+C · Ctrl+V로 붙여넣기)`}><span className="label">클립보드 복사</span><span className="label-short">복사</span></button>
        <button className="primary thumb-save" aria-label={busy ? '처리 중…' : '썸네일 저장'} onClick={saveThumb} disabled={busy || !photo} title={`${thumbSize.width}×${thumbSize.height}으로 출력 폴더에 저장 (Ctrl+S)`}>{busy ? '처리 중…' : <><span className="label">썸네일 저장</span><span className="label-short">저장</span></>}</button>
      </div>
      <div className="photo-tools" hidden={mode !== 'photo'}>
      <nav aria-label="파일 작업" className="toolbar-group">
        <button className="photo-open" aria-label="사진 열기" onClick={choosePhoto} disabled={busy || !!pendingPhoto}><span className="label">사진 열기</span><span className="label-short">열기</span></button>
        <button className="folder-open" aria-label="폴더 열기" onClick={choosePhotoFolder} disabled={busy || !!pendingPhoto}><span className="label">폴더 열기</span><span className="label-short">폴더</span></button>
      </nav>
      <div className="toolbar-group" aria-label="편집 이력">
        <button className="icon" aria-label="실행 취소" title="실행 취소 (Ctrl+Z)" disabled={busy || !history.past.length} onClick={() => { commitCrop(); applyHistory(undoScene(currentHistory.current)) }}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5.5 3.5 2.5 6.5l3 3"/><path d="M2.5 6.5h7a4 4 0 0 1 0 8H7"/></svg></button>
        <button className="icon" aria-label="다시 실행" title="다시 실행 (Ctrl+Shift+Z)" disabled={busy || !history.future.length} onClick={() => { commitCrop(); applyHistory(redoScene(currentHistory.current)) }}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="m10.5 3.5 3 3-3 3"/><path d="M13.5 6.5h-7a4 4 0 0 0 0 8H9"/></svg></button>
      </div>
      <div className="toolbar-group">
        <button className="draw-toggle" aria-label="블러·모자이크" aria-pressed={drawMode} disabled={busy || !photo} title="블러·모자이크 도구 (B) — 켜 둔 채로 여러 곳을 연속으로 가릴 수 있습니다" onClick={() => openTab(sideTab === 'regions' ? 'stickers' : 'regions')}>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.4 1.8"><ellipse cx="8" cy="8" rx="6.5" ry="5.5" /></svg><span className="label"> 블러·모자이크</span><span className="label-short"> 블러</span>
        </button>
        <button className="text-toggle" aria-label="글자 넣기" disabled={busy || !photo} title="글자 넣기 (T) — 사진 가운데에 글자를 추가합니다" onClick={() => void addTextItem()}>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M3 3.5h10M8 3.5v10"/></svg><span className="label"> 글자</span>
        </button>
      </div>
      <div className="toolbar-spacer" />
      <div className="settings-anchor" ref={settingsAnchor}>
        <button className={`settings-toggle${outputError ? ' invalid' : ''}`} aria-label="저장 설정" title={`저장 설정 · ${outputSummary}`} aria-expanded={settingsOpen} aria-controls="output-settings" onClick={() => setSettingsOpen(open => !open)}>
          <span className="label">저장 설정 </span><svg className="label-short" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/></svg><span className="summary">{outputSummary}</span> ▾
        </button>
        <div id="output-settings" className="settings-popover" hidden={!settingsOpen} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setSettingsOpen(false) } }}>
          <div className="settings-tabs" role="tablist" aria-label="저장 설정 탭">
            <button type="button" role="tab" aria-selected={settingsTab === 'format'} onClick={() => setSettingsTab('format')}>크기·형식</button>
            <button type="button" role="tab" aria-selected={settingsTab === 'watermark'} onClick={() => setSettingsTab('watermark')}>
              워터마크{output.watermark?.enabled && <span className="tab-dot" aria-label="(켜짐)" />}
            </button>
          </div>
          {settingsTab === 'format' ? <>
          <div className="settings-row folder">
            <span>출력 폴더</span>
            <span className="folder-name" data-testid="output-folder" title={outputFolder ?? undefined}>{outputFolder ?? '미지정 · 첫 저장 시 선택'}</span>
            <button onClick={chooseOutputFolder} disabled={busy}>출력 폴더 선택</button>
          </div>
          <fieldset className="output-settings" disabled={busy || !outputLoaded} aria-label="출력 설정">
            <label>형식<select aria-label="출력 형식" value={output.format} onChange={e => setOutput({ ...output, format: e.target.value as 'png' | 'jpg' })}>
              <option value="png">PNG</option><option value="jpg">JPG</option>
            </select></label>
            <label>JPG 품질<input aria-label="JPG 품질" type="number" min="100" max="100" step="1" disabled value={Number.isFinite(output.quality) ? output.quality : ''} readOnly /></label>
            <label className="check"><input type="checkbox" checked={output.resizeEnabled} onChange={e => setOutput({ ...output, resizeEnabled: e.target.checked })} />블로그 크기로 리사이즈</label>
            <label>기준<select aria-label="리사이즈 기준" disabled={!output.resizeEnabled} value={output.resizeBasis} onChange={e => setOutput({ ...output, resizeBasis: e.target.value as 'width' | 'longEdge' })}>
              <option value="width">가로 너비</option><option value="longEdge">긴 축</option>
            </select></label>
            <label>가로 사진<span><input aria-label="가로 사진 길이" type="number" min="1" max="8192" disabled={!output.resizeEnabled} value={Number.isFinite(output.landscapeSize) ? output.landscapeSize : ''} onChange={e => setOutput({ ...output, landscapeSize: e.target.valueAsNumber })} /> px</span></label>
            <label>세로 사진<span><input aria-label="세로 사진 길이" type="number" min="1" max="8192" disabled={!output.resizeEnabled} value={Number.isFinite(output.portraitSize) ? output.portraitSize : ''} onChange={e => setOutput({ ...output, portraitSize: e.target.valueAsNumber })} /> px</span></label>
            <label className="check"><input type="checkbox" checked={output.preventUpscale} onChange={e => setOutput({ ...output, preventUpscale: e.target.checked })} />확대 방지</label>
            <div className="settings-result">결과 크기 <strong data-testid="output-size">{outputLabel}</strong></div>
            {outputError && <p role="alert">{outputError}</p>}
          </fieldset>
          </> : <fieldset className="watermark-settings" disabled={busy || !outputLoaded} aria-label="워터마크 설정">
            <label className="check">
              <input type="checkbox" checked={watermark.enabled} onChange={e => updateWatermark({ enabled: e.target.checked })} />
              모든 사진에 워터마크 자동 넣기
            </label>
            <div className="wm-row">
              <span>종류</span>
              <div className="segmented" role="radiogroup" aria-label="워터마크 종류">
                <button type="button" role="radio" aria-checked={watermark.kind === 'text'} disabled={!watermark.enabled} onClick={() => updateWatermark({ kind: 'text' })}>글자</button>
                <button type="button" role="radio" aria-checked={watermark.kind === 'sticker'} disabled={!watermark.enabled} onClick={() => updateWatermark({
                  kind: 'sticker',
                  stickerId: watermark.stickerId && libraryItems.some(item => item.id === watermark.stickerId)
                    ? watermark.stickerId
                    : (libraryItems[0]?.id ?? null)
                })}>스티커</button>
              </div>
            </div>
            {watermark.kind === 'text' ? <>
              <label className="wm-text-field">문구
                <input type="text" aria-label="워터마크 문구" maxLength={60} placeholder="@myblog" disabled={!watermark.enabled} value={watermark.text}
                  onChange={e => updateWatermark({ text: [...e.target.value].map(ch => ch.charCodeAt(0) < 32 ? ' ' : ch).join('').slice(0, 60) })} />
              </label>
              <label className="wm-font-field">글꼴
                <select aria-label="워터마크 글꼴" disabled={!watermark.enabled} value={watermark.fontId} onChange={e => updateWatermark({ fontId: e.target.value })}>
                  {BUNDLED_FONTS.map(font => <option key={font.id} value={font.id}>{font.name}</option>)}
                </select>
              </label>
              <div className="wm-row">
                <span>색상</span>
                <div className="wm-color-row">
                  <div className="wm-swatches" role="radiogroup" aria-label="워터마크 색상">
                    {WATERMARK_COLORS.map(preset => (
                      <button key={preset.color} type="button" className="swatch" role="radio"
                        aria-label={preset.name} title={preset.name}
                        aria-checked={watermark.color.toLowerCase() === preset.color} disabled={!watermark.enabled}
                        style={{ background: preset.color }}
                        onClick={() => updateWatermark({ color: preset.color })} />
                    ))}
                  </div>
                  <input type="color" className="wm-color-input" aria-label="워터마크 직접 색" disabled={!watermark.enabled} value={watermark.color}
                    onChange={e => updateWatermark({ color: e.target.value.toLowerCase() })} />
                  <label className="check wm-shadow">
                    <input type="checkbox" disabled={!watermark.enabled} checked={watermark.shadow} onChange={e => updateWatermark({ shadow: e.target.checked })} />
                    그림자
                  </label>
                </div>
              </div>
            </> : <div className="wm-sticker-section">
              {!libraryItems.length ? (
                <p className="hint">등록된 스티커가 없습니다. 스티커 관리에서 투명 PNG를 등록해 주세요.</p>
              ) : <>
                {watermark.stickerId && !libraryItems.some(item => item.id === watermark.stickerId) && (
                  <p className="hint">이전 워터마크 스티커를 찾을 수 없습니다. 아래에서 다시 선택하세요.</p>
                )}
                <div className="wm-sticker-grid" role="radiogroup" aria-label="워터마크 스티커">
                  {libraryItems.map(item => (
                    <button key={item.id} type="button" className="wm-sticker-btn" role="radio"
                      aria-label={item.name} title={item.name}
                      aria-checked={watermark.stickerId === item.id} disabled={!watermark.enabled}
                      onClick={() => updateWatermark({ stickerId: item.id })}>
                      <img src={`app://bundle/stickers/${item.id}.png`} alt={item.name} width="32" height="32" loading="lazy" />
                    </button>
                  ))}
                </div>
              </>}
            </div>}
            <div className="wm-placement">
              <div className="wm-pos-col">
                <span>위치</span>
                <div className="wm-pos-grid" role="radiogroup" aria-label="워터마크 위치">
                  {WATERMARK_POSITIONS.map(pos => (
                    <button key={pos} type="button" role="radio" aria-label={WATERMARK_POSITION_LABELS[pos]} title={WATERMARK_POSITION_LABELS[pos]}
                      aria-checked={watermark.position === pos} disabled={!watermark.enabled}
                      onClick={() => updateWatermark({ position: pos })}>
                      <span className="wm-pos-dot" aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </div>
              <div className="wm-sliders">
                <label><span>크기</span>
                  <input type="range" aria-label="워터마크 크기" min="5" max="40" step="1" disabled={!watermark.enabled} value={watermark.scale}
                    onChange={e => updateWatermark({ scale: e.target.valueAsNumber })} />
                  <span className="wm-val">{watermark.scale}%</span>
                </label>
                <label><span>여백</span>
                  <input type="range" aria-label="워터마크 여백" min="1" max="15" step="1" disabled={!watermark.enabled} value={watermark.margin}
                    onChange={e => updateWatermark({ margin: e.target.valueAsNumber })} />
                  <span className="wm-val">{watermark.margin}%</span>
                </label>
                <label><span>투명도</span>
                  <input type="range" aria-label="워터마크 투명도" min="10" max="100" step="1" disabled={!watermark.enabled} value={watermark.opacity}
                    onChange={e => updateWatermark({ opacity: e.target.valueAsNumber })} />
                  <span className="wm-val">{watermark.opacity}%</span>
                </label>
              </div>
            </div>
          </fieldset>}
        </div>
      </div>
      <button className="toolbar-copy" aria-label="클립보드 복사" onClick={copyPhoto} disabled={!canSave} title="편집한 사진을 클립보드에 복사 (Ctrl+Shift+C · Ctrl+V로 붙여넣기)"><span className="label">클립보드 복사</span><span className="label-short">복사</span></button>
      <button className="primary toolbar-save-next" aria-label={busy ? '처리 중…' : '저장하고 다음'} onClick={saveNext} disabled={!canSave} title={`${output.format === 'jpg' ? 'JPG' : 'PNG'}로 저장하고 다음 사진으로 · 이동 없이 저장은 Ctrl+S`}>{busy ? '처리 중…' : <><span className="label">저장하고 다음</span><span className="label-short">저장·다음</span></>}</button>
      </div>
    </header>
    <div className="gif-host" hidden={mode !== 'gif'}>
      <GifMaker incoming={incomingVideo} outputFolder={outputFolder} active={mode === 'gif'} onBusyChange={setGifBusy}
        actionsRef={gifActions} onFrameStateChange={setGifFrameState} onFrameExtracted={handleExtractedFrame}
        library={libraryProps} loadSticker={loadVideoSticker}
        onSaved={receipt => setOutputFolder(receipt.folderLabel)} onStatus={showStatus} onError={showError} />
    </div>
    <div className="gif-host" hidden={mode !== 'maker'}>
      <StickerMaker active={mode === 'maker'} outputFolder={outputFolder} actionsRef={makerActions} onOutputChange={setMakerOutput} onBusyChange={setMakerBusy} onSaved={setOutputFolder}
        onLibrary={setLibraryItems} onStatus={showStatus} onError={showError} />
    </div>
    <div className="gif-host" hidden={mode !== 'emoticon'}>
      <EmoticonMaker active={mode === 'emoticon'} outputFolder={outputFolder} outputSize={emoticonOutputSize} actionsRef={emoticonActions} onOutputChange={setEmoticonOutput} onBusyChange={setEmoticonBusy} onSaved={setOutputFolder}
        onStatus={showStatus} onError={showError} />
    </div>
    <div className="gif-host" hidden={mode !== 'collage'}>
      <CollageMaker active={mode === 'collage'} photos={photos} outputFolder={outputFolder} editsOf={editsOf} turnOf={turnOf} renderPhoto={renderEditedPhoto}
        actionsRef={collageActions} onOutputChange={setCollageOutput} onBusyChange={setCollageBusy} onSaved={setOutputFolder} onStatus={showStatus} onError={showError} />
    </div>
    <div className="gif-host" hidden={mode !== 'card'}>
      <InfoCardMaker active={mode === 'card'} outputFolder={outputFolder} actionsRef={cardActions} onOutputChange={setCardOutput} onBusyChange={setCardBusy} onSaved={setOutputFolder}
        onStatus={showStatus} onError={showError} />
    </div>
    <section className="illust-workspace" hidden={mode !== 'illust'} aria-label="일러스트 만들기">
      <div className="illust-layout" hidden={illustStage !== 'layout'}>
        <IllustCanvas layers={illustLayers} selectedId={illustSelection} size={illustSize} showTitleArea={illustTitleArea}
          disabled={busy} onSelect={setIllustSelection} onChange={(id, placement) => changeIllustLayer(id, { placement })} />
        <fieldset className="illust-tools" disabled={busy}>
          <label>캔버스 비율 <select value={illustRatio} onChange={event => changeIllustRatio(event.target.value as IllustRatio)}>
            {ILLUST_RATIOS.map(ratio => <option key={ratio}>{ratio}</option>)}
          </select></label>
          <label className="illust-guide"><input type="checkbox" checked={illustTitleArea} onChange={event => setIllustTitleArea(event.target.checked)} /> 타이틀 안전 영역</label>
          {illustSelected && <>
            <label>누끼 레이어 <select value={illustSelection ?? ''} onChange={event => setIllustSelection(event.target.value)}>
              {illustLayers.map(({ id, sourceName }, index) => <option key={id} value={id}>{index + 1}. {sourceName}</option>)}
            </select></label>
            <div className="illust-layer-order">
              <button disabled={illustSelection === illustLayers.at(-1)?.id} onClick={() => moveIllustLayer(1)}>앞으로</button>
              <button disabled={illustSelection === illustLayers[0]?.id} onClick={() => moveIllustLayer(-1)}>뒤로</button>
            </div>
            <button aria-pressed={illustSelected.flipped}
              onClick={() => changeIllustLayer(illustSelected.id, { flipped: !illustSelected.flipped })}>좌우 반전</button>
            <label>가장자리 페더링 <select value={illustSelected.feather} onChange={event => changeIllustFeather(Number(event.target.value))}>
              <option value={0}>없음</option><option value={2}>약하게</option><option value={4}>중간</option><option value={8}>강하게</option>
            </select></label>
            <button onClick={removeIllustLayer}>선택 누끼 삭제</button>
          </>}
        </fieldset>
      </div>
      <div className="illust-bridge-host" hidden={!illustBridge}>
        <IllustBridge busy={busy} canImport={canImportIllust} versions={illustVersions} selected={illustVersion}
          onSelect={setIllustVersionId} onCopyPrompt={copyIllustPrompt} onOpen={() => void importIllustResult('file')}
          onPaste={() => void importIllustResult('clipboard')} onSave={version => void run(async () => { await saveIllustVersion(version) })}
          onRemove={removeIllustVersion} />
      </div>
      {illustTitle && mode === 'illust' && <div className="illust-title-host">
        <IllustTitleEditor layers={illustLayers} size={illustSize} versions={illustVersions} selected={illustTitleVersion}
          badge={illustTitleBadge} format={illustFinalFormat} disabled={busy} onSourceChange={setIllustTitleSource}
          onChange={updateIllustTitle} onFormatChange={setIllustFinalFormat} onError={showError} />
      </div>}
      <div className="illust-details" hidden={illustStage !== 'layout'}>{illustRatio} · {illustSize.width} × {illustSize.height} px
        {illustLayers.length > 0 && (illustDirty ? ' · 수정됨' : ' · 저장됨')}</div>
    </section>
    <section className="workspace" hidden={mode === 'gif' || mode === 'maker' || mode === 'emoticon' || mode === 'collage' || mode === 'card' || mode === 'illust'}>
      <div className="canvas-column">
        {mode === 'thumb' ? (photo ? <EditorCanvas key={photo.id} photo={photo} assets={assets.current} scene={scene} disabled={busy} onChange={(id, value) => change(value, id)} selectionTools={editTools}
          slotHints={slotHints} onSlotClick={() => { if (!busy && scene.background) { commitLive(); setCutoutOpen(true) } }}
          onSelect={selectFromCanvas} info={<>썸네일 · {thumbSize.width} × {thumbSize.height} px · {thumbFormat === 'jpg' ? 'JPG' : 'PNG'} · <b className={dirty ? 'dirty' : ''}>{dirty ? '수정됨' : sessions.current.get(THUMB)?.saved ? '저장됨' : '새 썸네일'}</b></>} />
          : <div className="empty"><span>썸네일을 준비하는 중…</span></div>)
        : photo ? <EditorCanvas key={photo.id} photo={photo} assets={assets.current} scene={scene} disabled={busy} onChange={(id, value) => change(value, id)} selectionTools={editTools}
          drawMode={drawMode} drawShape={regionDefaults.shape} onDraw={drawRegion} onSelect={selectFromCanvas}
          annotationTool={annotationMode ? annotationDefaults : null} onAddAnnotation={addAnnotationItem} onUpdateAnnotation={item => updateAnnotationItem(item, false)}
          aiLayers={aiLayers.current} aiLayerVersion={aiLayerVersion}
          eraserMode={eraserMode} eraserRadius={eraserRadius} eraserStrokes={eraserStrokes} onAddEraserStroke={addEraserStroke}
          crop={scene.crop} cropEdit={cropMode && cropDraft?.photoId === photo.id ? { rect: cropDraft.crop, ratio: aspectRatio(cropDraft.crop.aspect, photo), onChange: changeCropRect } : undefined}
          watermark={output.watermark} watermarkBitmap={watermarkBitmap}
          exif={photos.find(item => item.id === photo.id)?.exif}
          allowCompare
          info={(() => {
            const area = cropArea(cropMode && cropDraft ? cropDraft.crop : scene.crop, photo), cut = area.width !== photo.width || area.height !== photo.height
            return <>{photo.name} · {photo.width} × {photo.height} px{cut ? ` → 자르기 ${area.width} × ${area.height}` : ''}{outputLabel && outputLabel !== `${area.width} × ${area.height} px` ? ` → ${outputLabel}` : ''} · <b className={dirty || cropPending ? 'dirty' : ''}>{dirty || cropPending ? '수정됨' : '원본 / 저장됨'}</b></>
          })()} />
          : <div className="empty"><div className="drop-target"><strong>사진을 이 창으로 끌어다 놓으세요</strong><span>탐색기에서 JPG·PNG·HEIC 사진 여러 장이나 폴더를 한 번에 끌어 놓으면 바로 불러옵니다.</span><span>또는 위의 <b>사진 열기</b> · <b>폴더 열기</b> · <b>Ctrl+V</b>로 클립보드 이미지 붙여넣기</span></div></div>}
      </div>
      <aside>
        {mode === 'thumb' ? <>
        <div className="side-tabs" role="tablist" aria-label="썸네일 패널">
          <button role="tab" aria-selected={thumbTab === 'template'} onClick={() => setThumbTab('template')}>템플릿</button>
          <button role="tab" aria-selected={thumbTab === 'background'} onClick={() => setThumbTab('background')}>배경</button>
          <button role="tab" aria-selected={thumbTab === 'text'} onClick={() => setThumbTab('text')}>글자{!!scene.texts.length && <span className="tab-count">{scene.texts.length}</span>}</button>
          <button role="tab" aria-selected={thumbTab === 'deco'} onClick={() => setThumbTab('deco')}>꾸미기{!!(scene.shapes.length + scene.stickers.length) && <span className="tab-count">{scene.shapes.length + scene.stickers.length}</span>}</button>
        </div>
        {thumbTab === 'template' ? <TemplateGallery filter={templateFilter} onFilter={setTemplateFilter} theme={scene.theme} current={scene.template} ratio={thumbRatio} photo={thumbPhoto && scene.background?.photoId ? thumbPhoto : null}
          busy={busy} mine={myTemplates} maxMine={MAX_MY_TEMPLATES} onApply={template => void applyThumbTemplate(template)} onTheme={chooseTheme}
          onSaveMine={() => void saveMyTemplate()} onApplyMine={template => void applyMyTemplate(template)} onDeleteMine={id => storeMyTemplates(myTemplates.filter(item => item.id !== id))} />
        : thumbTab === 'background' ? <BackgroundPanel background={scene.background ?? DEFAULT_BACKGROUND} ratio={thumbRatio} onRatio={changeRatio} photos={photos} busy={busy} onChange={changeBackground} onCommit={commitLive} onOpenPhoto={() => void openThumbPhoto()} onRemovePhoto={removePhoto} />
        : thumbTab === 'text' ? textPanel
        : <>
          <div className="deco-subtabs">
            <div className="segmented" role="radiogroup" aria-label="꾸미기 종류">
              <button role="radio" aria-checked={decoTab === 'stickers'} onClick={() => setDecoTab('stickers')}>누끼·스티커{!!scene.stickers.length && ` ${scene.stickers.length}`}</button>
              <button role="radio" aria-checked={decoTab === 'shapes'} onClick={() => setDecoTab('shapes')}>도형{!!scene.shapes.length && ` ${scene.shapes.length}`}</button>
            </div>
          </div>
          {decoTab === 'stickers' ? <>
            <div className="cutout-row" role="group" aria-label="사진 누끼">
              <button className="cutout-open" aria-label="사진 누끼 넣기" disabled={busy || !scene.background} onClick={() => { commitLive(); setCutoutOpen(true) }} title="다른 사진의 피사체만 잘라 썸네일에 넣습니다 (내 PC의 AI로 처리)">
                <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="8" cy="5.2" r="2.4" /><path d="M3.5 13.5c.6-2.6 2.3-4 4.5-4s3.9 1.4 4.5 4" /><path d="M1.5 4V1.5H4M12 1.5h2.5V4M14.5 12v2.5H12M4 14.5H1.5V12" /></svg>
                ＋ 사진 누끼 넣기</button>
            </div>
            <div className={`library-pane${dragging === 'stickers' ? ' drop-here' : ''}`} hidden={libraryOpen}><LibraryPanel {...libraryProps} mode="pick" onManage={() => setLibraryOpen(true)} /></div>
            <section className="placed thumb-placed" aria-label="올린 누끼·스티커">
              <div className="pane-heading">
                <h2>올린 누끼·스티커 <small><span data-testid="thumb-sticker-count">{scene.stickers.length}</span>/{MAX_INSTANCES}</small></h2>
                <button className="link" disabled={busy || !scene.stickers.length} onClick={() => editScene(clearStickers(currentHistory.current.present))}>모두 지우기</button>
              </div>
              {!!scene.stickers.length && <div className="instance-list" aria-label="올린 누끼·스티커 목록">
                {scene.stickers.map((item, index) => {
                  const cutout = isCutoutAssetId(item.assetId)
                  const name = assets.current.get(item.assetId)?.name ?? (cutout ? '누끼' : '스티커')
                  return <button key={item.id} className={cutout ? 'cutout-chip' : undefined} disabled={busy}
                    aria-label={`${cutout ? '누끼' : '스티커'} ${index + 1}: ${name}`} aria-pressed={scene.selectedId === item.id}
                    onClick={() => selectInstance(item.id)}>
                    {cutout && <span className="chip-badge" aria-hidden="true">누끼</span>}
                    <span>{cutout ? name.replace(/_누끼$/, '') : `${index + 1}. ${name}`}</span>
                  </button>
                })}
              </div>}
              {placement ? <>{effectPanel}{numericFields}</> : <p className="hint">누끼나 스티커를 선택하면 흰 테두리·그림자 효과를 줄 수 있습니다. Delete로 삭제, 방향키 1px 이동.</p>}
            </section>
          </> : <ShapePanel shapes={scene.shapes} shape={shapeItem} busy={busy} onAdd={addShapeItem} onSelect={selectInstance} onStyle={changeShapeStyle} onCommit={commitLive}
            onClear={() => editScene(clearShapes(currentHistory.current.present))}>
            {shapeItem ? numericFields : <p className="hint">도형을 넣거나 위 목록·캔버스에서 상자·테두리를 누르면 색과 모양을 바꿀 수 있습니다. Delete로 삭제.</p>}
          </ShapePanel>}
        </>}
        </> : <>
        <div className="side-tabs" role="tablist" aria-label="편집 패널">
          <button role="tab" aria-selected={sideTab === 'stickers'} onClick={() => openTab('stickers')}>스티커</button>
          <button role="tab" aria-selected={sideTab === 'regions'} onClick={() => openTab('regions')}>가림{!!scene.regions.length && <span className="tab-count">{scene.regions.length}</span>}</button>
          <button role="tab" aria-selected={sideTab === 'ai'} title="AI 지우개 · 배경 제거 · 모아레" onClick={() => openTab('ai')}>AI{(!!scene.inpaintPatches?.length || !!scene.bgRemoval || !!scene.demoire) && <span className="tab-dot" aria-label="(적용됨)" />}</button>
          <button role="tab" aria-selected={sideTab === 'text'} onClick={() => openTab('text')}>글자{!!scene.texts.length && <span className="tab-count">{scene.texts.length}</span>}</button>
          <button role="tab" aria-selected={sideTab === 'annotations'} onClick={() => openTab('annotations')}>주석{!!(scene.annotations?.length) && <span className="tab-count">{scene.annotations.length}</span>}</button>
          <button role="tab" aria-selected={sideTab === 'adjust'} onClick={() => openTab('adjust')}>보정{!isNeutral(scene.adjust) && <span className="tab-dot" aria-label="(적용됨)" />}</button>
          <button role="tab" aria-selected={sideTab === 'crop'} title="자르기·회전 (C)" onClick={() => openTab('crop')}>자르기{(!!scene.crop || !!scene.turn || !!scene.straighten) && <span className="tab-dot" aria-label="(적용됨)" />}</button>
          <button role="tab" aria-selected={sideTab === 'frame'} onClick={() => openTab('frame')}>프레임{!isNoFrame(scene.frame) && <span className="tab-dot" aria-label="(적용됨)" />}</button>
        </div>
        {sideTab === 'ai' ? <AiPanel
          subTab={aiSubTab}
          onSubTabChange={setAiSubTab}
          photoOpen={!!photo}
          busy={busy}
          aiWorking={aiWorking}
          models={aiModels}
          progress={aiProgress}
          onDownloadModel={id => void downloadAiModel(id)}
          onCancelDownload={cancelAiModelDownload}
          onDeleteModel={id => void deleteAiModel(id)}
          eraserRadius={eraserRadius}
          onEraserRadiusChange={setEraserRadius}
          strokeCount={eraserStrokes.length}
          patchCount={scene.inpaintPatches?.length ?? 0}
          onRunEraser={() => void runEraser()}
          onClearStrokes={() => setEraserStrokes([])}
          onClearPatches={() => editScene(clearInpaintPatches(currentHistory.current.present))}
          bgRemoval={scene.bgRemoval}
          bgMode={bgDefaults.mode}
          bgBlur={bgDefaults.blur}
          bgColor={bgDefaults.color}
          outputFormat={output.format}
          onRunBgRemoval={() => void runBgRemoval()}
          onUpdateBgRemoval={updateBgRemovalOption}
          onCommitBgRemoval={commitLive}
          onClearBgRemoval={() => editScene(setBgRemoval(currentHistory.current.present, undefined))}
          onSwitchOutputPng={() => { setOutput(current => ({ ...current, format: 'png' })); setStatus('출력 형식을 PNG(투명 배경 유지)로 바꿨습니다.') }}
          demoireApplied={!!scene.demoire}
          demoireMaxSide={demoireMaxSide}
          onDemoireMaxSideChange={setDemoireMaxSide}
          demoireProgress={demoireProgress}
          onRunDemoire={() => void runDemoire()}
          onCancelDemoire={cancelDemoire}
          onClearDemoire={() => editScene(setDemoire(currentHistory.current.present, undefined))}
        /> : sideTab === 'regions' ? <section className="region-panel" aria-label="블러·모자이크">
          <button className="face-auto" disabled={busy || !photo} onClick={autoBlurFaces}
            title="사진 속 사람 얼굴을 찾아 아래 방식·강도로 가립니다. 사진은 PC 밖으로 나가지 않습니다. 작거나 옆을 본 얼굴은 놓칠 수 있습니다.">☺ 얼굴 자동 가리기</button>
          <div className="region-fields" role="group" aria-label="가림 효과">
            <div className="field-row"><span>모양</span><div className="segmented" role="radiogroup" aria-label="가림 모양">
              {(['ellipse', 'rect'] as RegionShape[]).map(shape => <button key={shape} role="radio" aria-checked={effect.shape === shape} disabled={busy}
                onClick={() => changeRegionEffect({ ...effect, shape })}>{shape === 'ellipse' ? '◯ 원형' : '▭ 사각형'}</button>)}
            </div></div>
            <div className="field-row"><span>방식</span><div className="segmented region-styles" role="radiogroup" aria-label="가림 방식">
              {REGION_STYLES.map(style => <button key={style} role="radio" aria-checked={effect.style === style} disabled={busy}
                onClick={() => changeRegionEffect({ ...effect, style, shape: style === 'tape' ? 'rect' : effect.shape })}>{REGION_STYLE_LABELS[style]}</button>)}
            </div></div>
            {isColorRegionStyle(effect.style) ? <div className="field-row"><span>색상</span><div className="region-colors">
              <div className="region-swatches" role="radiogroup" aria-label="가림 색상">
                {REGION_COLORS.map(preset => <button key={preset.color} type="button" className="swatch" role="radio"
                  aria-label={preset.name} title={preset.name} aria-checked={activeRegionColor === preset.color} disabled={busy}
                  style={{ background: preset.color }} onClick={() => changeRegionEffect({ ...effect, color: preset.color })} />)}
              </div>
              <ColorField label="직접 색 고르기" value={activeRegionColor} disabled={busy}
                onLive={color => changeRegionEffect({ ...effect, color }, true)} onCommit={commitLive} />
            </div></div> : <label>강도
              <input type="range" aria-label="가림 강도 슬라이더" min="1" max="100" step="1" disabled={busy} value={effect.strength}
                onChange={e => changeRegionEffect({ ...effect, strength: e.target.valueAsNumber }, true)}
                onPointerUp={commitLive} onKeyUp={commitLive} onBlur={commitLive} />
              <input type="number" aria-label="가림 강도" min="1" max="100" step="1" disabled={busy} value={effect.strength}
                onChange={e => changeRegionEffect({ ...effect, strength: e.target.valueAsNumber })} />
            </label>}
            <p className="hint" data-testid="region-target">{region ? '선택한 영역에 적용됩니다.' : '다음에 그릴 영역에 적용됩니다.'}</p>
          </div>
          <div className="pane-heading">
            <h2>이 사진의 가림 <small><span data-testid="region-count">{scene.regions.length}</span>/50</small></h2>
            <button className="link" disabled={busy || !scene.regions.length} onClick={() => editScene(clearRegions(currentHistory.current.present))}>모두 지우기</button>
          </div>
          {!!scene.regions.length && <div className="instance-list" aria-label="가림 목록">
            {scene.regions.map((item, index) => {
              const label = REGION_STYLE_LABELS[item.style]
              return <button key={item.id} className="region-chip" disabled={busy}
                aria-label={`가림 ${index + 1}: ${label}`} aria-pressed={scene.selectedId === item.id}
                onClick={() => selectInstance(item.id)}>
                {isColorRegionStyle(item.style) && <span className="region-chip-dot" style={{ background: regionColor(item) }} aria-hidden="true" />}
                {item.shape === 'rect' ? '▭' : '◯'} {label} {index + 1}
              </button>
            })}
          </div>}
          {region ? numericFields : <p className="hint">{photo ? '켜 둔 채로 여러 곳을 연속으로 가릴 수 있습니다. 빈 곳을 드래그하면 새 영역, 영역을 누르면 선택됩니다. Shift는 정원·정사각형, 사진 밖에서 드래그를 시작하면 사진 끝에 딱 맞춰집니다. Esc나 B로 도구를 끕니다.' : '사진을 열면 블러·모자이크로 가릴 수 있습니다.'}</p>}
        </section> : sideTab === 'crop' ? (() => {
          const aspect = cropDraft?.crop.aspect, orientable = !!aspect && hasOrientation(aspect)
          return <section className="crop-panel" aria-label="자르기·회전">
            <div className="field-row"><span>회전</span><div className="crop-turn">
              <button disabled={busy || !cropDraft} title="왼쪽으로 90° 돌리기" aria-label="왼쪽으로 90° 회전" onClick={() => turnPhoto(false)}>↺ 왼쪽</button>
              <button disabled={busy || !cropDraft} title="오른쪽으로 90° 돌리기" aria-label="오른쪽으로 90° 회전" onClick={() => turnPhoto(true)}>↻ 오른쪽</button>
            </div></div>
            <div className="field-row"><span>기울기</span><div className="straighten-head">
              <input type="number" aria-label="기울기" min={-MAX_STRAIGHTEN} max={MAX_STRAIGHTEN} step="0.1" disabled={busy || !cropDraft} value={scene.straighten ?? 0}
                onChange={e => changeStraighten(e.target.valueAsNumber)} />
              <button disabled={busy || !cropDraft} title={`사진 속 직선(수평선·건물·테이블 모서리)을 찾아 ±${LEVEL_RANGE}° 안에서 수평을 맞춥니다`} aria-label="자동 수평" onClick={autoStraighten}>자동</button>
            </div></div>
            <div className="straighten-row">
              <input type="range" className="ruler" aria-label="기울기 슬라이더" min={-MAX_STRAIGHTEN} max={MAX_STRAIGHTEN} step="0.1" disabled={busy || !cropDraft} value={scene.straighten ?? 0}
                title="끌어서 수평을 맞춥니다 · 방향키 0.1°, Shift+방향키 1° · 두 번 클릭하면 0°" onDoubleClick={() => changeStraighten(0)} onKeyDown={straightenKey}
                onChange={e => changeStraighten(e.target.valueAsNumber, true)} onPointerUp={commitLive} onKeyUp={commitLive} onBlur={commitLive} />
            </div>
            <div className="crop-presets" role="radiogroup" aria-label="자르기 비율">
              {CROP_PRESETS.map(base => {
                const label = CROP_LABELS[orient(base, cropPortrait)]
                return <button key={base} role="radio" aria-checked={!!aspect && orient(aspect, false) === base} disabled={busy || !cropDraft} title={`${label.name} · ${label.use}`}
                  onClick={() => chooseCropAspect(base)}><b>{label.name}</b><small>{label.use}</small></button>
              })}
            </div>
            <div className="field-row"><span>방향</span><div className="segmented" role="radiogroup" aria-label="자르기 방향">
              <button role="radio" aria-checked={!cropPortrait} disabled={busy || !orientable} onClick={() => chooseCropOrientation(false)}>▭ 가로</button>
              <button role="radio" aria-checked={cropPortrait} disabled={busy || !orientable} onClick={() => chooseCropOrientation(true)}>▯ 세로</button>
            </div></div>
            <p className="crop-size">자를 크기 <strong data-testid="crop-size" data-x={cropDraft?.crop.x} data-y={cropDraft?.crop.y}>{cropDraft ? `${cropDraft.crop.width} × ${cropDraft.crop.height} px` : '-'}</strong></p>
            <div className="crop-actions">
              <button className="primary" disabled={busy || !cropDraft} title="Enter · 방향키로 자를 상자 1px, Shift+방향키 10px 이동" onClick={finishCrop}>완료</button>
              <button disabled={busy || !cropDraft} title="Esc — 이 탭을 열기 전 범위로" onClick={cancelCrop}>취소</button>
              <button disabled={busy || !cropDraft || (cropDraft.crop.width === cropDraft.width && cropDraft.crop.height === cropDraft.height)} title="자르지 않은 원본 전체로 (잘린 부분은 원본에 남아 언제든 다시 넓힐 수 있습니다)" onClick={resetCrop}>원래대로</button>
              <button disabled={busy || !cropDraft || photos.length < 2 || !aspect || aspect === 'free' || aspect === 'original'}
                title="다른 사진을 같은 비율로 가운데를 자릅니다 (세로 사진은 세로 비율로)" onClick={applyCropToAll}>모든 사진에 이 비율</button>
            </div>
            {!photo && <p className="hint">사진을 열면 자르고 돌릴 수 있습니다.</p>}
          </section>
        })() : sideTab === 'frame' ? <FramePanel
          frame={scene.frame ?? DEFAULT_FRAME}
          exif={photo ? photos.find(item => item.id === photo.id)?.exif : undefined}
          photoOpen={!!photo}
          photoCount={photos.length}
          busy={busy}
          onChange={changeFrame}
          onCommit={commitLive}
          onReset={resetFrame}
          onApplyAll={applyFrameToAll}
        /> : sideTab === 'text' ? textPanel : sideTab === 'annotations' ? (
          <AnnotationPanel
            photoOpen={!!photo}
            busy={busy}
            annotations={scene.annotations ?? []}
            selected={annotationItem}
            defaults={annotationDefaults}
            shortEdge={shortEdge}
            onSelectTool={selectAnnotationTool}
            onChangeDefaults={rememberAnnotation}
            onUpdateSelected={updateAnnotationItem}
            onCommit={commitLive}
            onSelect={selectInstance}
            onDelete={deleteAnnotationItem}
            onClear={() => editScene(clearAnnotations(currentHistory.current.present))}
          />
        ) : sideTab === 'adjust' ? <AdjustPanel
          adjust={scene.adjust}
          photoOpen={!!photo}
          photoCount={photos.length}
          busy={busy}
          userPresets={userAdjustPresets}
          onChange={changeAdjust}
          onApplyPreset={applyAdjustPreset}
          onSaveUserPreset={saveUserAdjustPreset}
          onDeleteUserPreset={deleteUserAdjustPreset}
          onCommit={commitLive}
          onReset={resetAdjust}
          onApplyAll={applyAdjustToAll}
        /> : <>
        <div className={`library-pane${dragging === 'stickers' ? ' drop-here' : ''}`} hidden={libraryOpen}><LibraryPanel {...libraryProps} mode="pick" onManage={() => setLibraryOpen(true)} /></div>
        {photo && <section className="placed" aria-label="올린 항목">
          <div className="pane-heading">
            <h2>올린 스티커 <small><span data-testid="instance-count">{scene.stickers.length}</span></small></h2>
            <button className="link" disabled={busy || !(referencedAssetsForCurrent.length || scene.regions.length || scene.texts.length || (scene.annotations?.length ?? 0) || history.past.length || history.future.length)} onClick={clearScene}>배치·이력 비우기</button>
          </div>
          {!!scene.stickers.length && <div className="instance-list" aria-label="사진의 스티커 목록">
            {scene.stickers.map((item, index) => <button key={item.id} disabled={busy}
              aria-label={`배치 ${index + 1}: ${assets.current.get(item.assetId)?.name ?? '스티커'}`} aria-pressed={scene.selectedId === item.id}
              onClick={() => selectInstance(item.id)}>{index + 1}. {assets.current.get(item.assetId)?.name ?? '스티커'}</button>)}
          </div>}
          {placement ? <>{numericFields}<StickerEffectPanel effect={placement.effect} busy={busy} onChange={changeStickerEffect} onCommit={commitLive} compact /></> : <p className="hint">스티커를 클릭하면 사진 위에 복제·순서·삭제 버튼이 나타납니다. 방향키 1px, Shift+방향키 10px 이동.</p>}
        </section>}
        </>}
        </>}
      </aside>
    </section>
    {!!photos.length && mode === 'photo' && <PhotoFilmstrip
      photos={photos}
      currentPhotoId={photo?.id ?? null}
      photoIndex={photoIndex}
      busy={busy}
      pendingPhoto={!!pendingPhoto}
      outputLoaded={outputLoaded}
      outputError={outputError}
      unsavedCount={unsavedCount}
      sortMode={sortMode}
      draggingPhotoIdRef={draggingPhotoId}
      getSession={id => sessions.current.get(id)!}
      getPhotoState={photoState}
      onSelectPhoto={requestPhoto}
      onRemovePhoto={removePhoto}
      onSort={applyPhotoSort}
      onReorder={reorderPhotoList}
      onSaveAll={saveAllUnsaved}
    />}
    </div>
    </div>
    <StatusBar
      mode={mode}
      hasPhoto={!!photo}
      status={status}
      error={error}
      suppressError={libraryOpen || !!pendingPhoto}
      update={update}
      dismissedUpdate={dismissedUpdate}
      onDismissUpdate={setDismissedUpdate}
      onUpdateAction={action => void updateAction(action)}
      onOpenShortcuts={() => setShortcutsOpen(true)}
    />
  </main>
}
createRoot(document.getElementById('root')!).render(<App />)
