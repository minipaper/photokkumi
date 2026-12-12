import type { OutputSettings } from './output'
import type { GifOptions, GifReceipt, ToolStatus, TrackFrames, VideoCrop, VideoInfo, VideoRef } from './gif'
import type { Mp4Options } from './video'
import type { VideoOverlayRequest } from './video-overlay'
import type { LibrarySticker, StickerMetadata, LibraryImportResult } from './library'
import type { UpdateState } from './update'
import type { ThumbSaveRequest } from './shapes'
import type { CropRect } from './crop'
import type { Turn } from './turn'
import type { PhotoFrame } from './frame'
import type { MakerItem, MakerRequest, MakerSaveReceipt } from './sticker-maker'
import type { EmoticonTheme, UserEmoticon, UserEmoticonAddResult, UserEmoticonCharacter, UserEmoticonMetadata } from './emoticon'
import type { CollageSaveRequest } from './collage'
import type { IllustSaveRequest } from './illust-compose'
import type { StudioDownloadProgress, StudioDraft, StudioRunProgress, StudioRunRequest, StudioRunResult, StudioStatus } from './ai-studio'
import type { IllustPromptRequest } from './illust-prompts'
import type { PhotoGifSaveRequest } from './photo-gif'
import type { InfoCardSaveRequest } from './info-card'
import type { Motion } from './motion'
import type { AiModelId, AiModelInfo, AiModelProgress } from './ai-models'
import type { StickerEffect } from './sticker-effects'
export type AssetKind = 'photo' | 'sticker'
export interface ImageAsset {
  id: string
  name: string
  width: number
  height: number
  mime: 'image/png' | 'image/jpeg'
  bytes: Uint8Array
}
/** 그림 가져오기: a drawing chosen in the main-process dialog (checked like a photo input), sent without its path. */
export interface PictureFile { name: string; width: number; height: number; mime: 'image/png' | 'image/jpeg'; bytes: Uint8Array }
export interface PhotoExif {
  takenAt?: number
  takenAtText?: string
  make?: string
  model?: string
  lens?: string
  focalLength?: string
  fNumber?: string
  exposureTime?: string
  iso?: number
}
export interface PhotoInfo extends Omit<ImageAsset, 'bytes'> { thumbnail: string; exif?: PhotoExif; downscaled?: boolean }
export interface Placement {
  x: number
  y: number
  width: number
  height: number
  rotation: number
}
/**
 * `motion` is used only on a video (따라가기·움직이기): the item then moves by its keys (shared/motion.ts).
 * `effect` (outline / shadow, shared/sticker-effects.ts) is drawn under the sticker; width/height stay the sticker's own size.
 * `slot` (thumbnail only): index of the current template's 누끼 자리 this sticker fills (shared/thumb-slots.ts); kept when moved by hand.
 */
export interface StickerInstance extends Placement { id: string; assetId: string; zOrder: number; motion?: Motion; effect?: StickerEffect; slot?: number }
export type RegionStyle = 'blur' | 'mosaic' | 'solid' | 'tape'
/** Elliptical or rectangular hidden area in logical photo pixels; (x, y) is the center, rotation in degrees. */
export type RegionShape = 'ellipse' | 'rect'
export interface RegionColorPreset { color: string; name: string }
/** Clean opaque presets for receipt/invoice solid cover and masking tape styles. */
export const REGION_COLORS: readonly RegionColorPreset[] = [
  { color: '#ffffff', name: '흰색' },
  { color: '#1f2937', name: '검정' },
  { color: '#fef08a', name: '노랑' },
  { color: '#fbcfe8', name: '연분홍' },
  { color: '#bae6fd', name: '하늘' },
  { color: '#bbf7d0', name: '민트' },
  { color: '#e7d3b0', name: '크라프트' }
]
export const REGION_STYLES: readonly RegionStyle[] = ['blur', 'mosaic', 'solid', 'tape']
export const REGION_STYLE_LABELS: Record<RegionStyle, string> = { blur: '블러', mosaic: '모자이크', solid: '단색', tape: '테이프' }
export const DEFAULT_REGION_COLOR = '#ffffff'
export const DEFAULT_TAPE_COLOR = '#e7d3b0'
const HEX_COLOR = /^#[0-9a-f]{6}$/i
export const validRegionColor = (value: unknown): value is string => typeof value === 'string' && HEX_COLOR.test(value)
export const isColorRegionStyle = (style: RegionStyle): style is 'solid' | 'tape' => style === 'solid' || style === 'tape'
export const regionColor = (region: Pick<BlurRegion, 'style' | 'color'>): string =>
  validRegionColor(region.color) ? region.color.toLowerCase() : (region.style === 'tape' ? DEFAULT_TAPE_COLOR : DEFAULT_REGION_COLOR)
/** A hidden area of the photo. `shape` defaults to 'ellipse'; `color` (#rrggbb) is used by 'solid' and 'tape'. */
export interface BlurRegion extends Placement { id: string; style: RegionStyle; strength: number; shape?: RegionShape; color?: string; motion?: Motion }
export type Result<T> = { ok: true; value: T } | { ok: false; error: string }
export interface PhotoBatch { photos: PhotoInfo[]; rejected: string[] }
export interface DropBatch extends PhotoBatch { videos: VideoRef[] }
export interface ExtractedFrameResult { photo: PhotoInfo; photos: PhotoInfo[] }
export interface SaveReceipt { name: string; folderLabel: string }
/** `turn` is the photo's quarter turns clockwise; `crop` (turned photo pixels) is the saved part, without it the whole photo is saved. */
export interface SaveRequest { photoId: string; png: Uint8Array; output: OutputSettings; crop?: CropRect; turn?: Turn; frame?: PhotoFrame }
export interface CloseResolution { requestId: string; action: 'close' | 'cancel' }
export interface PhotoApi {
  onCloseRequested(callback: (requestId: string) => void): () => void
  resolveClose(request: CloseResolution): Promise<Result<null>>
  listStickers(): Promise<Result<LibrarySticker[]>>
  importStickers(): Promise<Result<LibraryImportResult | null>>
  setStickerReferences(photoId: string, assetIds: string[]): Promise<Result<null>>
  useSticker(id: string): Promise<Result<ImageAsset>>
  updateSticker(id: string, metadata: StickerMetadata): Promise<Result<LibrarySticker[]>>
  deleteSticker(id: string): Promise<Result<LibrarySticker[]>>
  backupLibrary(): Promise<Result<string | null>>
  restoreLibrary(): Promise<Result<LibrarySticker[] | null>>
  /** 그림 가져오기: opens a JPG/PNG (≤32 MiB, ≤16 MP); null when cancelled. Pieces are added with addMakerStickers. */
  choosePicture(): Promise<Result<PictureFile | null>>
  choosePhotos(): Promise<Result<PhotoInfo[] | null>>
  /** Reads an image from the OS clipboard and adds it as an app-owned session photo. */
  pastePhoto(): Promise<Result<ExtractedFrameResult>>
  readPhoto(id: string): Promise<Result<ImageAsset>>
  /** Best-effort background conversion of the next 1–2 photos while the user edits the current one. */
  prefetchPhotos(ids: string[]): Promise<Result<null>>
  choosePhotoFolder(): Promise<Result<PhotoBatch | null>>
  importDroppedFiles(files: File[]): Promise<Result<DropBatch>>
  /** Files finished so far while a batch is being opened (HEIC conversion takes about a second per photo). */
  onPhotoProgress(callback: (done: number, total: number) => void): () => void
  getUpdateState(): Promise<Result<UpdateState>>
  checkForUpdate(): Promise<Result<UpdateState>>
  downloadUpdate(): Promise<Result<UpdateState>>
  /** Closes the window (unsaved-edit prompt first), then installs and restarts. */
  installUpdate(): Promise<Result<null>>
  onUpdateState(callback: (state: UpdateState) => void): () => void
  /** Registers PNGs dropped on the sticker library; non-PNG items come back in `rejected`. */
  importDroppedStickers(files: File[]): Promise<Result<LibraryImportResult & { rejected: string[] }>>
  gifToolStatus(): Promise<Result<ToolStatus>>
  locateGifTool(): Promise<Result<ToolStatus>>
  chooseGifTool(): Promise<Result<ToolStatus | null>>
  openVideo(): Promise<Result<VideoRef | null>>
  loadVideo(id: string): Promise<Result<VideoInfo>>
  /** 얼굴 따라가기: frames of start–end (seconds) sampled for face finding; main picks the rate (at most 1200 frames). */
  trackFrames(id: string, start: number, end: number): Promise<Result<TrackFrames>>
  createGif(id: string, options: GifOptions, overlays: VideoOverlayRequest | null): Promise<Result<GifReceipt | null>>
  exportMp4(id: string, options: Mp4Options, overlays: VideoOverlayRequest | null): Promise<Result<GifReceipt | null>>
  /** Extracts a single PNG frame at `timeSec` from an opened video and adds it to the photo list. */
  extractVideoFrame(videoId: string, timeSec: number, crop?: VideoCrop | null): Promise<Result<ExtractedFrameResult>>
  cancelGif(): Promise<Result<null>>
  onGifProgress(callback: (ratio: number) => void): () => void
  removePhoto(id: string): Promise<Result<PhotoInfo[]>>
  chooseOutputFolder(): Promise<Result<string | null>>
  /** Output folder remembered from earlier runs (null until one is chosen). */
  getOutputFolder(): Promise<Result<string | null>>
  getOutputSettings(): Promise<Result<OutputSettings>>
  updateOutputSettings(output: OutputSettings): Promise<Result<OutputSettings>>
  saveImage(request: SaveRequest): Promise<Result<SaveReceipt | null>>
  /** Saves a 1080×1080 thumbnail as <photo>_thumb.jpg/png in the output folder. */
  saveThumbnail(request: ThumbSaveRequest): Promise<Result<SaveReceipt | null>>
  /** 사진 합치기: saves the collage as <first photo>_collage.jpg/png in the output folder (null when the folder choice is cancelled). */
  saveCollage(request: CollageSaveRequest): Promise<Result<SaveReceipt | null>>
  saveIllust(request: IllustSaveRequest): Promise<Result<SaveReceipt | null>>
  copyIllustPrompt(request: IllustPromptRequest): Promise<Result<null>>
  pasteIllustResult(): Promise<Result<PictureFile>>
  /** 사진 합치기 움짤 GIF: encodes stopmotion/wipe PNG frames into a GIF via user-installed ffmpeg (<first photo>_motion.gif or _compare.gif). */
  savePhotoGif(request: PhotoGifSaveRequest): Promise<Result<GifReceipt | null>>
  /** Sticker maker: saves each PNG as <name>.png in the output folder (null when the folder choice is cancelled). */
  saveMakerStickers(request: MakerRequest): Promise<Result<MakerSaveReceipt | null>>
  /** Sticker maker: adds the PNGs to the sticker library under `category`. */
  addMakerStickers(request: MakerRequest): Promise<Result<LibraryImportResult>>
  /** Info card maker: saves a blog info card PNG as <name>.png in the output folder (null when cancelled). */
  saveInfoCard(request: InfoCardSaveRequest): Promise<Result<SaveReceipt | null>>
  /** Copies a PNG image to the system clipboard. */
  copyImage(png: Uint8Array): Promise<Result<null>>
  /** Emoticon maker ("내 캐릭터"): separate userData pool isolated from the photo sticker library. */
  listEmoticons(): Promise<Result<UserEmoticon[]>>
  addEmoticons(items: MakerItem[], meta?: { character?: UserEmoticonCharacter; theme?: EmoticonTheme }): Promise<Result<UserEmoticonAddResult>>
  updateEmoticon(id: string, metadata: UserEmoticonMetadata): Promise<Result<UserEmoticon[]>>
  readEmoticon(id: string): Promise<Result<ImageAsset>>
  deleteEmoticon(id: string): Promise<Result<UserEmoticon[]>>
  /** On-demand local AI models stored under userData/models/ with SHA-256 verification. */
  aiModelStatus(): Promise<Result<AiModelInfo[]>>
  downloadAiModel(id: AiModelId): Promise<Result<AiModelInfo[]>>
  cancelAiModelDownload(id: AiModelId): Promise<Result<null>>
  deleteAiModel(id: AiModelId): Promise<Result<AiModelInfo[]>>
  onAiModelProgress(callback: (progress: AiModelProgress) => void): () => void
  /** Local image engine (docs/ai-studio.md). Files download only on request; pictures are made on this PC. */
  studioStatus(): Promise<Result<StudioStatus>>
  downloadStudio(): Promise<Result<StudioStatus>>
  /** Stops the download but keeps partial data so it can resume. */
  cancelStudioDownload(): Promise<Result<null>>
  deleteStudio(): Promise<Result<StudioStatus>>
  onStudioDownloadProgress(callback: (progress: StudioDownloadProgress) => void): () => void
  runStudio(request: StudioRunRequest): Promise<Result<StudioRunResult>>
  cancelStudioRun(): Promise<Result<null>>
  onStudioRunProgress(callback: (progress: StudioRunProgress) => void): () => void
  loadStudioDraft(): Promise<Result<StudioDraft | null>>
  saveStudioDraft(draft: StudioDraft): Promise<Result<null>>
  clearStudioDraft(): Promise<Result<null>>
}
export function fitScale(width: number, height: number, availableWidth: number, availableHeight: number): number {
  return Math.min(1, Math.max(1, availableWidth) / width, Math.max(1, availableHeight) / height)
}
export function validPlacement(value: Placement): boolean {
  return [value.x, value.y, value.width, value.height, value.rotation].every(Number.isFinite)
    && value.width > 0 && value.height > 0 && value.width <= 32768 && value.height <= 32768
    && Math.abs(value.x) <= 65536 && Math.abs(value.y) <= 65536 && Math.abs(value.rotation) <= 36000
}
