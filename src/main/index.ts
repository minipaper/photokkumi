import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, nativeImage, protocol, screen, session } from 'electron'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { chmod, mkdtemp, open, readFile, realpath, rm, stat, lstat, unlink, writeFile } from 'node:fs/promises'
import { basename, delimiter, dirname, extname, join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ExtractedFrameResult, ImageAsset, PictureFile, Result, SaveRequest, SaveReceipt } from '../shared/model'
import { imageSize } from 'image-size'
import { orientThumbnail } from '../shared/thumbnail'
import { extractIccProfile, inspectImage, inspectPhotoInput, MAX_FILE_BYTES, MAX_OUTPUT_BYTES, MAX_PIXELS, MAX_SIDE, orientBitmap } from './images'
import { extractJpegThumbnail, resolveEmbeddedThumbnailOrientation } from './exif'
import { fitPixels, HeicWorkerPool, withIccProfile } from './heic'
import heicWorker from './heic-worker?modulePath'
import { publishUnique, saveUnique, SaveCleanupError } from './files'
import { SCRIPT_CSP, allowedPermission, bundleFileType, trustedSender, validCopyImageRequest, validSaveRequest } from './security'
import { StickerLibrary, readBounded } from './library'
import { UserEmoticonStore } from './emoticons'
import {
  validUserEmoticonAddRequest, validUserEmoticonMetadata,
  type UserEmoticonAddRequest, type UserEmoticonMetadata
} from '../shared/emoticon'
import { seedDefaultStickers } from './defaults'
import { OutputStore } from './settings'
import { outputSize, validOutput } from '../shared/output'
import { validCropRect } from '../shared/crop'
import { turnedSize } from '../shared/turn'
import { frameLayout } from '../shared/frame'
import { PhotoStore, validDroppedPaths } from './photos'
import { THUMB_SESSION_ID, validThumbSaveRequest, type ThumbSaveRequest } from '../shared/shapes'
import { THUMB_SIZES_LABEL, validThumbOutputSize } from '../shared/thumb-ratio'
import { MAX_GIF_BYTES, ToolStore, VideoStore, encodeGifWithCap, extractVideoFrameBytes, runTool } from './ffmpeg'
import { VIDEO_EXTENSIONS, cropFits, validCropShape, validGifOptions, previewArgs, previewFps, parseProbe, splitJpegs, parseProgress, trackArgs, validTrackRange, type GifOptions, type GifReceipt, type TrackFrames, type VideoCrop, type VideoInfo, type VideoRef } from '../shared/gif'
import { ffmpegMajor, graphFromFile, hasMotion, maskSize, pngSize, validOverlayRequest, type OverlayFiles, type VideoOverlayRequest } from '../shared/video-overlay'
import { motionImageSize } from '../shared/motion'
import { trackFps } from '../shared/face-track'
import { isMp4, mp4Args, pickH264Encoder, validMp4Options, type H264Encoder, type Mp4Options } from '../shared/video'
import type { ChildProcess } from 'node:child_process'
import { autoUpdater } from 'electron-updater'
import { UpdateController } from './updater'
import { PrefsStore, type WindowBounds } from './prefs'
import { MAX_BACKUP_BYTES, validAssetId, validMetadata } from '../shared/library'
import { validMakerLibraryRequest, validMakerRequest, type MakerRequest, type MakerSaveReceipt } from '../shared/sticker-maker'
import { COLLAGE_JPEG_QUALITY, validCollageSaveRequest, type CollageSaveRequest } from '../shared/collage'
import { photoGifArgs, validPhotoGifRequest, type PhotoGifSaveRequest } from '../shared/photo-gif'
import { safeInfoCardName, validInfoCardSaveRequest, type InfoCardSaveRequest } from '../shared/info-card'
import { validAiModelId, type AiModelId } from '../shared/ai-models'
import { AiModelStore, type AiModelSpecOverrides } from './ai-models'

const profile = app.commandLine.getSwitchValue('user-data-dir')
if (profile) { mkdirSync(resolve(profile), { recursive: true }); app.setPath('userData', resolve(profile)) }
const primaryInstance = app.requestSingleInstanceLock()
let activeStickerIds = new Set<string>()
const permittedStickerIds = new Set<string>()
const normalizePng = (bytes: Uint8Array) => {
  const image = nativeImage.createFromBuffer(Buffer.from(bytes))
  if (image.isEmpty()) throw new Error('PNG를 디코딩할 수 없습니다.')
  return image.toPNG()
}
const library = new StickerLibrary(app.getPath('userData'), normalizePng)
const userEmoticons = new UserEmoticonStore(app.getPath('userData'), normalizePng)
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }])
app.enableSandbox()
let win: BrowserWindow | null = null
/** Working copies (HEIC and downscaled >16MP JPG/PNG) live here only while the app runs (cleared at start and quit; single-instance lock). */
const convertedDirectory = join(app.getPath('userData'), 'converted')
const heicPool = new HeicWorkerPool(heicWorker)

/** Downscales a decoded nativeImage to ≤120px and applies EXIF orientation when needed (fast 'good' filter for thumbnails). */
function thumbnailFromImage(image: Electron.NativeImage, orientation: number): string {
  const size = image.getSize()
  if (!size.width || !size.height) throw new Error('이미지를 디코딩할 수 없습니다.')
  const scale = Math.min(1, 120 / size.width, 120 / size.height)
  const small = scale < 1
    ? image.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)), quality: 'good' })
    : image
  if (orientation === 1) return small.toDataURL()
  const dimensions = small.getSize()
  const oriented = orientThumbnail(small.toBitmap(), dimensions.width, dimensions.height, orientation)
  return nativeImage.createFromBitmap(Buffer.from(oriented.bytes), { width: oriented.width, height: oriented.height }).toDataURL()
}

/** Builds a ≤120px filmstrip thumbnail; uses the EXIF embedded JPEG thumbnail first so 24–50MP phone JPEGs skip full decoding. */
function thumbnailFromBytes(bytes: Buffer): string {
  const meta = imageSize(bytes)
  const rawOrientation = meta.orientation && Number.isInteger(meta.orientation) && meta.orientation >= 1 && meta.orientation <= 8 ? meta.orientation : 1
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && meta.width && meta.height) {
    const embedded = extractJpegThumbnail(bytes)
    if (embedded) {
      const thumbImg = nativeImage.createFromBuffer(embedded.bytes)
      if (!thumbImg.isEmpty()) {
        const { width: tw, height: th } = thumbImg.getSize()
        const applyOrientation = resolveEmbeddedThumbnailOrientation(embedded, meta.width, meta.height, rawOrientation, tw, th)
        if (applyOrientation !== null) return thumbnailFromImage(thumbImg, applyOrientation)
      }
    }
  }
  const image = nativeImage.createFromBuffer(bytes)
  if (image.isEmpty()) throw new Error('이미지를 디코딩할 수 없습니다.')
  return thumbnailFromImage(image, rawOrientation)
}

/** Fast HEIC header + embedded thumbnail inspection via the reusable worker pool (avoids full 24–48MP HEVC decode on import). */
async function inspectHeicPhoto(bytes: Uint8Array) {
  const inspected = await heicPool.inspect(bytes)
  let thumbnail: string | undefined
  if (inspected.thumbnail) {
    const t = inspected.thumbnail
    const thumbImg = nativeImage.createFromBitmap(Buffer.from(t.pixels.buffer, t.pixels.byteOffset, t.pixels.byteLength), { width: t.width, height: t.height })
    if (!thumbImg.isEmpty()) thumbnail = thumbnailFromImage(thumbImg, 1)
  }
  return { width: inspected.width, height: inspected.height, alpha: inspected.alpha, ...(thumbnail ? { thumbnail } : {}) }
}

/** HEIC → JPEG (quality 95, ICC kept) shrunk to the photo pixel limit; PNG when the HEIC has transparency. */
async function convertHeic(bytes: Uint8Array): Promise<{ bytes: Buffer; downscaled: boolean; thumbnail: string }> {
  const decoded = await heicPool.decode(bytes)
  let image = nativeImage.createFromBitmap(Buffer.from(decoded.pixels.buffer, decoded.pixels.byteOffset, decoded.pixels.byteLength), { width: decoded.width, height: decoded.height })
  const size = fitPixels(decoded.width, decoded.height, MAX_PIXELS, MAX_SIDE)
  const downscaled = size.width !== decoded.width || size.height !== decoded.height
  if (downscaled) image = image.resize({ ...size, quality: 'best' })
  if (image.isEmpty()) throw new Error('HEIC 사진을 읽지 못했습니다.')
  const thumbnail = thumbnailFromImage(image, 1)
  return { bytes: decoded.alpha ? image.toPNG() : withIccProfile(image.toJPEG(95), decoded.icc), downscaled, thumbnail }
}
/** Oversized (>16MP or >8192px) JPG/PNG → ≤16MP working copy with EXIF orientation baked in once, ICC kept, alpha PNG preserved. */
function downscalePhoto(bytes: Uint8Array): Buffer {
  const input = inspectPhotoInput(bytes)
  let image = nativeImage.createFromBuffer(Buffer.from(bytes))
  if (image.isEmpty()) throw new Error('사진을 읽지 못했습니다.')
  const raw = image.getSize()
  if (!raw.width || !raw.height) throw new Error('사진을 읽지 못했습니다.')
  const size = fitPixels(raw.width, raw.height, MAX_PIXELS, MAX_SIDE)
  if (size.width !== raw.width || size.height !== raw.height) image = image.resize({ ...size, quality: 'best' })
  if (image.isEmpty()) throw new Error('사진을 축소하지 못했습니다.')
  const resized = image.getSize()
  let alpha = false
  if (input.orientation !== 1 || input.mime === 'image/png') {
    const bitmap = image.toBitmap()
    if (input.mime === 'image/png') {
      for (let i = 3; i < bitmap.length; i += 4) if (bitmap[i] < 255) { alpha = true; break }
    }
    if (input.orientation !== 1) {
      const oriented = orientBitmap(bitmap, resized.width, resized.height, input.orientation)
      image = nativeImage.createFromBitmap(Buffer.from(oriented.bytes), { width: oriented.width, height: oriented.height })
      if (image.isEmpty()) throw new Error('사진 방향을 적용하지 못했습니다.')
    }
  }
  if (alpha) return image.toPNG()
  return withIccProfile(image.toJPEG(95), extractIccProfile(bytes))
}
const photos = new PhotoStore(thumbnailFromBytes, {
  directory: convertedDirectory,
  inspect: inspectHeicPhoto,
  convert: convertHeic,
  downscale: downscalePhoto
})
photos.onProgress = (done, total) => win?.webContents.send('photo:progress', { done, total })
const outputStore = new OutputStore(app.getPath('userData'))
// Output folder, last photo folder and window placement survive restarts (userData/prefs.json).
const prefs = new PrefsStore(app.getPath('userData'))
const remember = (patch: Parameters<PrefsStore['update']>[0]) => { void prefs.update(patch).catch(() => undefined) }
// Tests may replace the search list (unpackaged builds only) to exercise the "not installed" flow.
// Dev/E2E may point elsewhere or pass "none"; packaged builds always use the shipped resources.
const defaultStickerOverride = !app.isPackaged ? process.env.PHOTOKKUMI_DEFAULT_STICKERS : undefined
const defaultStickerRoot = app.isPackaged ? join(process.resourcesPath, 'default-stickers')
  : defaultStickerOverride === 'none' ? null : defaultStickerOverride ? resolve(defaultStickerOverride) : join(__dirname, '../../resources/default-stickers')
const candidateOverride = !app.isPackaged ? process.env.PHOTOKKUMI_FFMPEG_CANDIDATES : undefined
const tools = new ToolStore(app.getPath('userData'), candidateOverride === undefined ? undefined : async () => candidateOverride.split(delimiter).filter(Boolean))
const aiModelManifestPath = !app.isPackaged ? process.env.PHOTOKKUMI_AI_MODEL_MANIFEST : undefined
const aiModelOverrides: AiModelSpecOverrides | undefined = (() => {
  if (!aiModelManifestPath) return undefined
  try { return JSON.parse(readFileSync(resolve(aiModelManifestPath), 'utf8')) as AiModelSpecOverrides }
  catch { return undefined }
})()
const aiModels = new AiModelStore(app.getPath('userData'), aiModelOverrides ? { overrides: aiModelOverrides, allowLoopback: true } : undefined)
const videos = new VideoStore()
let gifJob: { child?: ChildProcess; temporary?: string; cancelled?: boolean } | null = null
const photoReferences = new Map<string, string[]>()
let outputDirectory: string | null = null
let busy = false
let settingsPending = 0
let pendingClose: string | null = null
// Auto-update: packaged Windows builds only (unsigned macOS builds cannot self-update).
// Unpackaged runs started from out/main report Electron's own version, so read the project version instead.
const appVersion = app.isPackaged ? app.getVersion() : (JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')) as { version: string }).version
const updates = new UpdateController(app.isPackaged && process.platform === 'win32' ? autoUpdater : null, appVersion, state => win?.webContents.send('update:state', state))
/** "다시 시작해서 설치" closes the window through the normal unsaved-edit flow first; the installer runs only once it has closed. */
let installOnClose = false
let allowClose = false
let quitRequested = false
const developmentUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined
const pageUrl = developmentUrl ? new URL(developmentUrl).href : 'app://bundle/index.html'

async function choosePhotos() {
  const result = await dialog.showOpenDialog(win!, { title: '사진 열기', defaultPath: await photoDefault(), properties: ['openFile', 'multiSelections'], filters: [{ name: '사진 (JPG·PNG·HEIC)', extensions: ['jpg', 'jpeg', 'png', 'heic', 'heif'] }] })
  if (result.canceled || !result.filePaths.length) return null
  remember({ photoFolder: dirname(result.filePaths[0]) })
  return photos.add(result.filePaths)
}

async function choosePhotoFolder() {
  const selected = await dialog.showOpenDialog(win!, { title: '입력 폴더 선택', defaultPath: await photoDefault(), properties: ['openDirectory'] })
  if (selected.canceled || !selected.filePaths[0]) return null
  remember({ photoFolder: selected.filePaths[0] })
  return photos.addFolder(selected.filePaths[0])
}
/** Last photo folder as the dialog's starting point, if it still exists. */
async function photoDefault(): Promise<string | undefined> {
  const folder = (await prefs.get()).photoFolder
  return folder && await isDirectory(folder) ? folder : undefined
}
async function isDirectory(path: string) { try { return (await stat(path)).isDirectory() } catch { return false } }
function setOutputDirectory(path: string) {
  if (outputDirectory === path) return
  outputDirectory = path
  remember({ outputFolder: path })
}
async function chooseOutputFolder(): Promise<string | null> {
  const selected = await dialog.showOpenDialog(win!, { title: '출력 폴더 선택', defaultPath: outputDirectory ?? undefined, properties: ['openDirectory', 'createDirectory'] })
  if (selected.canceled || !selected.filePaths[0]) return null
  const path = await realpath(selected.filePaths[0])
  if (!(await stat(path)).isDirectory()) throw new Error('출력 폴더를 확인하세요.')
  setOutputDirectory(path)
  return path
}

async function dropFiles(paths: string[]) {
  const videoPaths: string[] = [], photoPaths: string[] = [], rejected: string[] = []
  for (const path of paths) (VIDEO_EXTENSIONS.includes(extname(path).toLowerCase()) ? videoPaths : photoPaths).push(path)
  const refs: VideoRef[] = []
  for (const path of videoPaths) {
    // One video is edited at a time; additional ones are reported instead of silently queued.
    if (refs.length) { rejected.push(basename(path)); continue }
    try { if ((await lstat(path)).isSymbolicLink()) throw new Error('symlink'); refs.push(await videos.add(path)) } catch { rejected.push(basename(path)) }
  }
  const batch = photoPaths.length ? await photos.addDropped(photoPaths) : { photos: photos.list(), rejected: [] }
  return { photos: batch.photos, rejected: [...batch.rejected, ...rejected], videos: refs }
}
async function openVideo(): Promise<VideoRef | null> {
  const selected = await dialog.showOpenDialog(win!, { title: '동영상 열기', properties: ['openFile'], filters: [{ name: 'MOV / MP4', extensions: VIDEO_EXTENSIONS.map(item => item.slice(1)) }] })
  return selected.canceled || !selected.filePaths[0] ? null : videos.add(selected.filePaths[0])
}
async function chooseTool() {
  const selected = await dialog.showOpenDialog(win!, { title: 'ffmpeg 실행 파일 선택', properties: ['openFile'], filters: process.platform === 'win32' ? [{ name: 'ffmpeg.exe', extensions: ['exe'] }] : [] })
  return selected.canceled || !selected.filePaths[0] ? null : tools.choose(selected.filePaths[0])
}
async function loadVideo(id: string): Promise<VideoInfo> {
  const ffmpeg = tools.require(), record = videos.get(id)
  const probe = await runTool(ffmpeg, ['-hide_banner', '-nostdin', '-i', record.path], { timeoutMs: 30_000, maxStdout: 1 << 20 })
  const info = parseProbe(probe.stderr)
  const fps = previewFps(info.duration)
  const preview = await runTool(ffmpeg, previewArgs(record.path, fps, info.color), { timeoutMs: 180_000, maxStdout: 96 * 1024 * 1024, signal: gifJob = {} })
  gifJob = null
  const frames = splitJpegs(preview.stdout)
  if (preview.code !== 0 || !frames.length) throw new Error('동영상을 읽지 못했습니다. 손상되었거나 ffmpeg가 지원하지 않는 형식입니다.')
  Object.assign(record, { width: info.width, height: info.height, duration: info.duration, hasAudio: info.hasAudio, color: info.color })
  return { ...record.ref, ...info, previewFps: fps, frames }
}
/** Analysis frames of the chosen range for 얼굴 따라가기 (640px wide like the preview, at most 1200). */
async function trackFrames(id: string, start: number, end: number): Promise<TrackFrames> {
  const ffmpeg = tools.require(), record = videos.get(id)
  if (!record.duration || !validTrackRange(start, end, record.duration)) throw new Error('분석할 구간을 확인하세요.')
  const fps = trackFps(end - start)
  const result = await runTool(ffmpeg, trackArgs(record.path, start, end, fps, record.color ?? 'sdr'), { timeoutMs: 600_000, maxStdout: 160 * 1024 * 1024, signal: gifJob = {} })
  gifJob = null
  const frames = splitJpegs(result.stdout)
  if (result.code !== 0 || !frames.length) throw new Error('분석할 프레임을 읽지 못했습니다.')
  return { start, fps, frames }
}
/**
 * Checks the renderer's overlay PNGs against the video and writes them, and the filter graph when items move, to
 * a private temp folder for ffmpeg. Sizes come from main's own math (mask = region bounds or a moving region's
 * largest size, layer = whole frame, moving sticker = its largest size); `release` removes the folder.
 */
async function overlayFiles(record: { width?: number; height?: number; duration?: number }, request: VideoOverlayRequest | null, start: number): Promise<{ files?: OverlayFiles; folder?: string; release(): Promise<void> }> {
  if (!request) return { release: async () => undefined }
  const video = { width: record.width!, height: record.height! }
  if (!validOverlayRequest(request, { ...video, duration: record.duration! })) throw new Error('가림·스티커 설정을 확인하세요.')
  const same = (bytes: Uint8Array, size: { width: number; height: number }) => { const found = pngSize(bytes); return !!found && found.width === size.width && found.height === size.height }
  if (request.layer && !same(request.layer, video)) throw new Error('스티커 이미지 크기가 동영상과 맞지 않습니다.')
  if (!request.masks.every((mask, i) => same(mask, maskSize(request.regions[i], video)))) throw new Error('가림 영역 모양을 확인하세요.')
  if (!request.stickers.every(item => same(item.image, motionImageSize(item.motion)))) throw new Error('움직이는 스티커 이미지를 확인하세요.')
  const folder = await mkdtemp(join(app.getPath('temp'), 'photokkumi-overlay-'))
  const release = () => rm(folder, { recursive: true, force: true }).catch(() => undefined)
  const write = async (name: string, bytes: Uint8Array) => { const path = join(folder, name); await writeFile(path, bytes, { flag: 'wx', mode: 0o600 }); return path }
  try {
    const layer = request.layer ? await write('layer.png', request.layer) : null
    const masks = await Promise.all(request.masks.map((mask, i) => write(`mask-${i}.png`, mask)))
    const stickers = await Promise.all(request.stickers.map(async (item, j) => ({ path: await write(`sticker-${j}.png`, item.image), motion: item.motion })))
    return { files: { regions: request.regions, layer, masks, stickers, start }, folder, release }
  } catch (error) { await release(); throw error }
}
/**
 * Moving items: their expressions go to a graph file next to the overlay images (Windows' command line is
 * limited). Frame-time sizes need ffmpeg 5 or later.
 */
async function withGraphFile(args: string[], extra: { files?: OverlayFiles; folder?: string }, name = 'graph.txt') {
  if (!hasMotion(extra.files)) return args
  const version = tools.status().version
  const major = ffmpegMajor(version)
  if (major !== null && major < 5) throw new Error('움직이는 가림·스티커는 ffmpeg 5 이상에서 저장할 수 있습니다. ffmpeg를 업데이트하세요.')
  const moved = graphFromFile(args, join(extra.folder!, name), version)
  await writeFile(join(extra.folder!, name), moved.graph, { flag: 'wx', mode: 0o600 })
  return moved.args
}
async function createGif(id: string, options: GifOptions, overlays: VideoOverlayRequest | null = null): Promise<GifReceipt | null> {
  const ffmpeg = tools.require(), record = videos.get(id)
  if (!record.duration || !record.width || !record.height || !validGifOptions(options, record.duration) || !cropFits(options.crop, record as { width: number; height: number })) throw new Error('GIF 구간·크기 설정을 확인하세요.')
  const directory = await videoOutputDirectory('GIF를 저장할 폴더')
  if (!directory) return null
  const job: { child?: ChildProcess; temporary?: string; cancelled?: boolean } = {}
  const extra = await overlayFiles(record, overlays, options.start)
  gifJob = job
  try {
    const encoded = await encodeGifWithCap(
      ffmpeg,
      record.path,
      options,
      { width: record.width, height: record.height, color: record.color ?? 'sdr' },
      {
        tempDir: app.getPath('temp'),
        overlays: extra.files,
        prepareArgs: (args, index) => withGraphFile(args, extra, index === 0 ? 'graph.txt' : `graph-${index}.txt`),
        onProgress: ratio => win?.webContents.send('gif:progress', ratio),
        signal: job
      }
    )
    try {
      const target = await realpath(directory)
      const name = basename(await saveUnique(target, record.path, encoded.bytes, '.gif'))
      setOutputDirectory(target)
      return { name, folderLabel: target, bytes: encoded.bytes.length, ...(encoded.adjusted ? { adjusted: encoded.adjusted } : {}) }
    } catch (error) {
      if (error instanceof SaveCleanupError) throw error
      throw new Error('GIF를 저장하지 못했습니다. 폴더 권한·여유 공간을 확인하세요.', { cause: error })
    }
  } finally {
    if (gifJob === job) gifJob = null
    await extra.release()
  }
}
async function extractVideoFrame(id: string, timeSec: number, crop?: VideoCrop): Promise<ExtractedFrameResult> {
  if (busy) throw new Error('현재 작업이 끝난 뒤 다시 시도하세요.')
  const ffmpeg = tools.require(), record = videos.get(id)
  if (!record.duration || !record.width || !record.height) throw new Error('동영상을 먼저 불러오세요.')
  if (!Number.isFinite(timeSec) || timeSec < 0 || timeSec > record.duration) throw new Error('추출할 시점이 동영상 범위를 벗어났습니다.')
  if (crop && (!validCropShape(crop) || !cropFits(crop, { width: record.width, height: record.height }))) throw new Error('자르기 범위가 동영상을 벗어났습니다.')
  const job: { child?: ChildProcess; cancelled?: boolean } = {}
  gifJob = job
  try {
    const pngBytes = await extractVideoFrameBytes(
      ffmpeg,
      record.path,
      timeSec,
      { width: record.width, height: record.height, color: record.color ?? 'sdr' },
      crop,
      { signal: job }
    )
    const stem = basename(record.ref.name, extname(record.ref.name))
    const name = `${stem}_${timeSec.toFixed(1)}s.png`
    const list = await photos.addGenerated(name, pngBytes)
    return { photo: list.at(-1)!, photos: list }
  } finally {
    if (gifJob === job) gifJob = null
  }
}
async function videoOutputDirectory(title: string) {
  if (outputDirectory) return outputDirectory
  const selected = await dialog.showOpenDialog(win!, { title, properties: ['openDirectory', 'createDirectory'] })
  return selected.canceled || !selected.filePaths[0] ? null : selected.filePaths[0]
}
/** The H.264 encoder of each ffmpeg found so far (`ffmpeg -encoders` takes about 0.1 s). */
const encoders = new Map<string, H264Encoder | null>()
async function h264Encoder(ffmpeg: string) {
  if (!encoders.has(ffmpeg)) {
    const result = await runTool(ffmpeg, ['-hide_banner', '-nostdin', '-encoders'], { timeoutMs: 15_000, maxStdout: 1 << 20 })
    encoders.set(ffmpeg, result.code === 0 ? pickH264Encoder(result.stdout.toString('utf8')) : null)
  }
  const encoder = encoders.get(ffmpeg)
  if (!encoder) throw new Error('이 ffmpeg로는 MP4(H.264)를 만들 수 없습니다. 안내의 정식 빌드(gyan.dev·BtbN·Homebrew)를 설치하세요.')
  return encoder
}
async function exportMp4(id: string, options: Mp4Options, overlays: VideoOverlayRequest | null = null): Promise<GifReceipt | null> {
  const ffmpeg = tools.require(), record = videos.get(id)
  if (!record.duration || !record.width || !record.height || !validMp4Options(options, record.duration) || !cropFits(options.crop, record as { width: number; height: number })) throw new Error('MP4 구간·크기 설정을 확인하세요.')
  const encoder = await h264Encoder(ffmpeg)
  const chosen = await videoOutputDirectory('MP4를 저장할 폴더')
  if (!chosen) return null
  let directory: string
  try { directory = await realpath(chosen) } catch (error) { throw new Error('출력 폴더를 확인하세요.', { cause: error }) }
  // Written next to the result so the final name is a hard link, not a copy of a large file. Hidden until then.
  const temporary = join(directory, `.${randomUUID()}.tmp`)
  const job: { child?: ChildProcess; temporary?: string } = { temporary }
  const extra = await overlayFiles(record, overlays, options.start)
  gifJob = job
  try {
    const length = options.end - options.start
    const args = await withGraphFile(mp4Args(record.path, temporary, { ...options, audio: options.audio && !!record.hasAudio }, { width: record.width, height: record.height, color: record.color ?? 'sdr' }, encoder, extra.files), extra)
    const result = await runTool(ffmpeg, args, {
      timeoutMs: 30 * 60_000, maxStdout: 16 << 20, signal: job,
      onStdout: chunk => { const time = parseProgress(chunk.toString('utf8')); if (time !== null) win?.webContents.send('gif:progress', Math.min(1, time / length)) }
    })
    if (result.code !== 0) throw new Error('MP4를 만들지 못했습니다. ' + (result.stderr.split(/\r?\n/).filter(Boolean).at(-1)?.slice(0, 160) ?? '폴더 권한·여유 공간을 확인하세요.'))
    const info = await stat(temporary)
    const head = new Uint8Array(8)
    const handle = await open(temporary, 'r')
    try { await handle.read(head, 0, 8, 0) } finally { await handle.close() }
    if (!isMp4(head) || info.size < 64 || info.size > MAX_MP4_BYTES) throw new Error('MP4 파일을 확인할 수 없습니다.')
    try {
      const name = basename(await publishUnique(directory, record.path, temporary, '.mp4'))
      setOutputDirectory(directory)
      return { name, folderLabel: directory, bytes: info.size }
    } catch (error) {
      if (error instanceof SaveCleanupError) throw error
      throw new Error('MP4를 저장하지 못했습니다. 폴더 권한·여유 공간을 확인하세요.', { cause: error })
    }
  } finally {
    if (gifJob === job) gifJob = null
    await unlink(temporary).catch(() => undefined)
    await extra.release()
  }
}
const MAX_MP4_BYTES = 4 * 1024 ** 3
function cancelGif() { if (gifJob) { gifJob.cancelled = true; gifJob.child?.kill('SIGKILL') } return null }

async function removePhoto(id: string) {
  const remaining = photos.remove(id)
  photoReferences.delete(id)
  activeStickerIds = new Set([...photoReferences.values()].flat())
  return remaining
}

async function save(request: SaveRequest): Promise<SaveReceipt | null> {
  if (!validSaveRequest(request)) throw new Error('유효하지 않은 저장 요청입니다.')
  const record = photos.get(request.photoId), photo = turnedSize(record.info, request.turn)
  if (request.png.byteLength > MAX_OUTPUT_BYTES) throw new Error('저장 이미지가 너무 큽니다.')
  const info = inspectImage(request.png, 'photo', true)
  if (request.crop && !validCropRect(request.crop, photo)) throw new Error('자르기 범위가 사진을 벗어났습니다.')
  const area = request.crop ?? photo
  const resized = outputSize(area.width, area.height, request.output)
  const expected = frameLayout(resized.width, resized.height, request.frame)
  if (info.width !== expected.width || info.height !== expected.height) throw new Error('출력 크기가 설정과 다릅니다.')
  const decoded = nativeImage.createFromBuffer(Buffer.from(request.png))
  if (decoded.isEmpty()) throw new Error('저장 이미지가 손상되었습니다.')
  const size = decoded.getSize()
  if (size.width !== expected.width || size.height !== expected.height) throw new Error('출력 이미지 크기를 확인할 수 없습니다.')
  if (request.output.format === 'jpg') {
    const pixels = decoded.toBitmap()
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 255) throw new Error('JPG는 흰색 배경에 합성해야 합니다.')
  }
  // Re-encode decoded pixels; do not copy any incoming PNG/EXIF/GPS metadata.
  const encoded = request.output.format === 'jpg' ? decoded.toJPEG(request.output.quality) : decoded.toPNG()
  if (!encoded.length || encoded.length > MAX_OUTPUT_BYTES) throw new Error('저장 이미지가 너무 큽니다.')
  let directory = outputDirectory
  if (!directory) {
    const selected = await dialog.showOpenDialog(win!, { title: '결과를 저장할 폴더', properties: ['openDirectory', 'createDirectory'] })
    if (selected.canceled || !selected.filePaths[0]) return null
    directory = selected.filePaths[0]
  }
  try {
    const target = await realpath(directory)
    const name = basename(await saveUnique(target, record.info.name, encoded, request.output.format === 'jpg' ? '.jpg' : '.png'))
    setOutputDirectory(target)
    return { name, folderLabel: target }
  }
  catch (error) {
    if (error instanceof SaveCleanupError) throw error
    throw new Error('저장하지 못했습니다. 폴더 권한·여유 공간을 확인하세요. 편집 내용은 유지됩니다.', { cause: error })
  }
}

/** A finished thumbnail (one of the thumb-ratio.ts sizes): named after its background photo (or 썸네일), saved next to the other results, never overwriting. */
async function saveThumbnail(request: ThumbSaveRequest): Promise<SaveReceipt | null> {
  if (!validThumbSaveRequest(request)) throw new Error('유효하지 않은 저장 요청입니다.')
  const source = request.photoId ? photos.get(request.photoId).info.name : '썸네일.png'
  if (request.png.byteLength > MAX_OUTPUT_BYTES) throw new Error('저장 이미지가 너무 큽니다.')
  const info = inspectImage(request.png, 'photo', true)
  // Only the canvas sizes of thumb-ratio.ts (1080×1080 · 1440×1080 · 1920×1080 · 1080×1350).
  if (!validThumbOutputSize(info.width, info.height)) throw new Error(`썸네일 크기는 ${THUMB_SIZES_LABEL} 중 하나여야 합니다.`)
  const decoded = nativeImage.createFromBuffer(Buffer.from(request.png))
  const size = decoded.getSize()
  if (decoded.isEmpty() || size.width !== info.width || size.height !== info.height) throw new Error('저장 이미지가 손상되었습니다.')
  // Re-encode decoded pixels; nothing from the incoming file is copied.
  const encoded = request.format === 'jpg' ? decoded.toJPEG(100) : decoded.toPNG()
  if (!encoded.length || encoded.length > MAX_OUTPUT_BYTES) throw new Error('저장 이미지가 너무 큽니다.')
  let directory = outputDirectory
  if (!directory) {
    const selected = await dialog.showOpenDialog(win!, { title: '결과를 저장할 폴더', properties: ['openDirectory', 'createDirectory'] })
    if (selected.canceled || !selected.filePaths[0]) return null
    directory = selected.filePaths[0]
  }
  try {
    const target = await realpath(directory)
    const name = basename(await saveUnique(target, source, encoded, request.format === 'jpg' ? '.jpg' : '.png', '_thumb'))
    setOutputDirectory(target)
    return { name, folderLabel: target }
  } catch (error) {
    if (error instanceof SaveCleanupError) throw error
    throw new Error('저장하지 못했습니다. 폴더 권한·여유 공간을 확인하세요. 만든 썸네일은 유지됩니다.', { cause: error })
  }
}

/** 사진 합치기: a finished collage named after its first photo (<stem>_collage.jpg|png), saved next to the other results, never overwriting. */
async function saveCollage(request: CollageSaveRequest): Promise<SaveReceipt | null> {
  if (!validCollageSaveRequest(request)) throw new Error('유효하지 않은 저장 요청입니다.')
  const source = photos.get(request.photoId).info.name
  if (request.png.byteLength > MAX_OUTPUT_BYTES) throw new Error('저장 이미지가 너무 큽니다.')
  // PNG signature, at most 16 MP and 8,192 px a side (the limits of every saved image).
  const info = inspectImage(request.png, 'photo', true)
  if (info.width !== request.width || info.height !== request.height) throw new Error('합친 사진의 크기가 요청과 다릅니다.')
  const decoded = nativeImage.createFromBuffer(Buffer.from(request.png))
  const size = decoded.getSize()
  if (decoded.isEmpty() || size.width !== request.width || size.height !== request.height) throw new Error('저장 이미지가 손상되었습니다.')
  if (request.format === 'jpg') {
    const pixels = decoded.toBitmap()
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 255) throw new Error('JPG는 배경색 위에 합성해야 합니다.')
  }
  // Re-encode decoded pixels; nothing from the incoming file is copied.
  const encoded = request.format === 'jpg' ? decoded.toJPEG(COLLAGE_JPEG_QUALITY) : decoded.toPNG()
  if (!encoded.length || encoded.length > MAX_OUTPUT_BYTES) throw new Error('저장 이미지가 너무 큽니다.')
  let directory = outputDirectory
  if (!directory) {
    const selected = await dialog.showOpenDialog(win!, { title: '결과를 저장할 폴더', properties: ['openDirectory', 'createDirectory'] })
    if (selected.canceled || !selected.filePaths[0]) return null
    directory = selected.filePaths[0]
  }
  try {
    const target = await realpath(directory)
    const name = basename(await saveUnique(target, source, encoded, request.format === 'jpg' ? '.jpg' : '.png', '_collage'))
    setOutputDirectory(target)
    return { name, folderLabel: target }
  } catch (error) {
    if (error instanceof SaveCleanupError) throw error
    throw new Error('저장하지 못했습니다. 폴더 권한·여유 공간을 확인하세요. 합친 사진 설정은 유지됩니다.', { cause: error })
  }
}

/** 사진 합치기 → 움짤 GIF: writes verified PNG frames to a private temp dir, encodes with user-installed ffmpeg (shell: false), and saves uniquely. */
async function savePhotoGif(request: PhotoGifSaveRequest): Promise<GifReceipt | null> {
  if (!validPhotoGifRequest(request)) throw new Error('유효하지 않은 GIF 저장 요청입니다.')
  const source = photos.get(request.firstPhotoId).info.name
  let frameSize: { width: number; height: number } | null = null
  for (const frame of request.frames) {
    const info = inspectImage(frame, 'photo', true)
    if (!frameSize) frameSize = { width: info.width, height: info.height }
    else if (info.width !== frameSize.width || info.height !== frameSize.height) throw new Error('GIF 프레임 크기가 서로 다릅니다.')
    const decoded = nativeImage.createFromBuffer(Buffer.from(frame))
    const decodedSize = decoded.getSize()
    if (decoded.isEmpty() || decodedSize.width !== frameSize.width || decodedSize.height !== frameSize.height) throw new Error('GIF 프레임 이미지가 손상되었습니다.')
  }
  if (!tools.status().found) await tools.locate()
  const ffmpeg = tools.require()
  const directory = await videoOutputDirectory('GIF를 저장할 폴더')
  if (!directory) return null
  const folder = await mkdtemp(join(app.getPath('temp'), 'photokkumi-photogif-'))
  await chmod(folder, 0o700).catch(() => undefined)
  const outPath = join(folder, 'out.gif')
  const job: { child?: ChildProcess; temporary?: string } = { temporary: outPath }
  gifJob = job
  try {
    for (let i = 0; i < request.frames.length; i++) {
      const name = `frame_${String(i + 1).padStart(4, '0')}.png`
      await writeFile(join(folder, name), request.frames[i], { flag: 'wx', mode: 0o600 })
    }
    const args = photoGifArgs(join(folder, 'frame_%04d.png'), outPath, request.fps)
    const result = await runTool(ffmpeg, args, { timeoutMs: 180_000, maxStdout: 16 << 20, signal: job })
    if (result.code !== 0) throw new Error('GIF를 만들지 못했습니다. ' + (result.stderr.split(/\r?\n/).filter(Boolean).at(-1)?.slice(0, 160) ?? ''))
    const bytes = await readBounded(outPath, MAX_GIF_BYTES)
    if (bytes.subarray(0, 6).toString('latin1') !== 'GIF89a') throw new Error('GIF 파일을 확인할 수 없습니다.')
    try {
      const target = await realpath(directory)
      const suffix = request.mode === 'wipe' ? '_compare' : '_motion'
      const name = basename(await saveUnique(target, source, bytes, '.gif', suffix))
      setOutputDirectory(target)
      return { name, folderLabel: target, bytes: bytes.length }
    } catch (error) {
      if (error instanceof SaveCleanupError) throw error
      throw new Error('GIF를 저장하지 못했습니다. 폴더 권한·여유 공간을 확인하세요.', { cause: error })
    }
  } finally {
    if (gifJob === job) gifJob = null
    await rm(folder, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Sticker maker PNGs: decoded and re-encoded (nothing from the incoming bytes is copied), then validated like a sticker import. */
function encodeMakerItems(request: MakerRequest) {
  return request.items.map(item => {
    inspectImage(item.png, 'sticker')
    const image = nativeImage.createFromBuffer(Buffer.from(item.png))
    if (image.isEmpty()) throw new Error('스티커 이미지가 손상되었습니다.')
    const bytes = image.toPNG()
    inspectImage(bytes, 'sticker')
    return { name: item.name.trim(), bytes }
  })
}
/** Saves each sticker as <name>.png in the output folder (asks for one first if none); existing files get _1, _2…. */
async function saveMakerStickers(request: MakerRequest): Promise<MakerSaveReceipt | null> {
  const items = encodeMakerItems(request)
  let directory = outputDirectory
  if (!directory) {
    const selected = await dialog.showOpenDialog(win!, { title: '스티커를 저장할 폴더', properties: ['openDirectory', 'createDirectory'] })
    if (selected.canceled || !selected.filePaths[0]) return null
    directory = selected.filePaths[0]
  }
  const target = await realpath(directory)
  const names: string[] = []
  try {
    for (const item of items) names.push(basename(await saveUnique(target, `${item.name}.png`, item.bytes, '.png', '')))
  } catch (error) {
    if (error instanceof SaveCleanupError) throw error
    throw new Error(`${names.length ? `${names.length}개를 저장한 뒤 ` : ''}저장하지 못했습니다. 폴더 권한·여유 공간을 확인하세요.`, { cause: error })
  }
  setOutputDirectory(target)
  return { names, folderLabel: target }
}

/** Info card PNG: decoded and re-encoded (no incoming metadata copied), saved as <name>.png without overwriting. */
async function saveInfoCard(request: InfoCardSaveRequest): Promise<SaveReceipt | null> {
  if (!validInfoCardSaveRequest(request)) throw new Error('유효하지 않은 요약 카드 저장 요청입니다.')
  if (request.png.byteLength > MAX_OUTPUT_BYTES) throw new Error('저장 이미지가 너무 큽니다.')
  const info = inspectImage(request.png, 'photo', true)
  const decoded = nativeImage.createFromBuffer(Buffer.from(request.png))
  const size = decoded.getSize()
  if (decoded.isEmpty() || size.width !== info.width || size.height !== info.height) throw new Error('요약 카드 이미지가 손상되었습니다.')
  // Re-encode decoded pixels; nothing from the incoming PNG chunks is copied.
  const encoded = decoded.toPNG()
  if (!encoded.length || encoded.length > MAX_OUTPUT_BYTES) throw new Error('저장 이미지가 너무 큽니다.')
  inspectImage(encoded, 'photo', true)
  let directory = outputDirectory
  if (!directory) {
    const selected = await dialog.showOpenDialog(win!, { title: '요약 카드를 저장할 폴더', properties: ['openDirectory', 'createDirectory'] })
    if (selected.canceled || !selected.filePaths[0]) return null
    directory = selected.filePaths[0]
  }
  try {
    const target = await realpath(directory)
    const safeName = safeInfoCardName(request.name)
    const name = basename(await saveUnique(target, `${safeName}.png`, encoded, '.png', ''))
    setOutputDirectory(target)
    return { name, folderLabel: target }
  } catch (error) {
    if (error instanceof SaveCleanupError) throw error
    throw new Error('요약 카드를 저장하지 못했습니다. 폴더 권한·여유 공간을 확인하세요.', { cause: error })
  }
}

/** Validates, decodes, re-encodes, and writes a PNG image to the system clipboard. */
async function copyImage(png: Uint8Array): Promise<null> {
  if (!validCopyImageRequest(png)) throw new Error('유효하지 않은 클립보드 이미지입니다.')
  const info = inspectImage(png, 'photo', true)
  const decoded = nativeImage.createFromBuffer(Buffer.from(png))
  const size = decoded.getSize()
  if (decoded.isEmpty() || size.width !== info.width || size.height !== info.height) throw new Error('복사할 이미지가 손상되었습니다.')
  // Re-encode decoded pixels so no incoming PNG chunks/metadata are copied.
  const clean = decoded.toPNG()
  if (!clean.length || clean.length > MAX_OUTPUT_BYTES) throw new Error('복사할 이미지가 너무 큽니다.')
  const bytes = new Uint8Array(clean)
  const entry: Record<string, Blob> = { 'image/png': new Blob([bytes], { type: 'image/png' }) }
  // On Windows, also provide the registered "PNG" clipboard format atomically alongside 'image/png'
  // so Chromium-based paste targets (e.g. Naver blog editor) preserve transparency.
  if (process.platform === 'win32') {
    entry['electron application/osclipboard;format="PNG"'] = new Blob([bytes], { type: 'application/octet-stream' })
  }
  await clipboard.write([new ClipboardItem(entry)])
  return null
}

/** Restore the last window placement only while it is still mostly on a connected display. */
function visibleBounds(bounds: WindowBounds | null): WindowBounds | null {
  if (!bounds) return null
  const onScreen = screen.getAllDisplays().some(({ workArea: a }) =>
    Math.min(bounds.x + bounds.width, a.x + a.width) - Math.max(bounds.x, a.x) >= 120 && Math.min(bounds.y + bounds.height, a.y + a.height) - Math.max(bounds.y, a.y) >= 80)
  return onScreen ? bounds : null
}
function createWindow(saved: WindowBounds | null = null) {
  if (!app.isPackaged && process.platform === 'darwin') app.dock?.setIcon(join(__dirname, '../../build/icon.png'))
  const bounds = visibleBounds(saved)
  win = new BrowserWindow({
    ...(bounds ? { x: bounds.x, y: bounds.y, width: Math.max(760, bounds.width), height: Math.max(580, bounds.height) } : { width: 1180, height: 820 }),
    minWidth: 760, minHeight: 580, title: '포토꾸미',
    // Packaged builds take the icon from the exe (electron-builder win.icon); dev runs point at the same file.
    ...(app.isPackaged ? {} : { icon: join(__dirname, '../../build/icon.png') }),
    webPreferences: { preload: join(__dirname, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      // Saves and GIF encoding must not slow to a crawl when the window is behind another one.
      backgroundThrottling: false }
  })
  if (bounds?.maximized) win.maximize()
  allowClose = false; pendingClose = null; quitRequested = false
  win.on('close', event => {
    if (win && !win.isMinimized()) { const b = win.getNormalBounds(); prefs.updateSync({ window: { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() } }) }
    if (allowClose || (!photos.list().length && !busy && !settingsPending)) return
    event.preventDefault()
    if (!pendingClose) {
      pendingClose = randomUUID()
      win?.webContents.send('window:close-requested', pendingClose)
    }
  })
  win.removeMenu()
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('will-attach-webview', event => event.preventDefault())
  win.on('closed', () => { if (installOnClose) { installOnClose = false; updates.install() }
    cancelGif(); aiModels.cancelAll(); videos.clear(); win = null; photos.clear(); photoReferences.clear(); pendingClose = null; activeStickerIds.clear(); permittedStickerIds.clear() })
  void win.loadURL(pageUrl)
}

app.whenReady().then(() => {
  if (!primaryInstance) { app.quit(); return }
  clearConverted()
  // Keep a rejected load promise so a damaged manifest can never become an empty overwrite.
  // Default stickers are added once per pack after the library loads; list requests wait for it.
  // A failure here only skips the defaults (retried next start) and never blocks the user's library.
  const loadedLibrary = library.load().then(async () => {
    try {
      const pack = await seedDefaultStickers(library, defaultStickerRoot, (await prefs.get()).defaultStickers)
      if (pack) await prefs.update({ defaultStickers: pack })
    } catch { /* defaults are optional */ }
  })
  void loadedLibrary.catch(() => undefined)
  const loadedEmoticons = userEmoticons.load()
  void loadedEmoticons.catch(() => undefined)
  const bundleRoot = resolve(__dirname, '../renderer')
  const thumbnails = new Map<string, Buffer>()
  const emoticonThumbs = new Map<string, Buffer>()
  let thumbnailWork = Promise.resolve()
  protocol.handle('app', async request => {
    const url = new URL(request.url)
    const thumbnail = /^\/stickers\/([0-9a-f-]+)\.png$/.exec(url.pathname)
    if (url.host === 'bundle' && thumbnail && validAssetId(thumbnail[1])) {
      const task = thumbnailWork.then(async () => {
        try {
          await loadedLibrary
          const id = thumbnail[1]
          if (!library.list().some(item => item.id === id)) return new Response(null, { status: 404 })
          let png = thumbnails.get(id)
          if (!png) {
            const bytes = await library.read(id)
            const image = nativeImage.createFromBuffer(bytes)
            if (image.isEmpty()) throw new Error('PNG decode failed')
            const size = image.getSize(), factor = Math.min(1, 160 / size.width, 160 / size.height)
            png = image.resize({ width: Math.max(1, Math.round(size.width * factor)), height: Math.max(1, Math.round(size.height * factor)) }).toPNG()
            if (thumbnails.size >= 100) thumbnails.delete(thumbnails.keys().next().value!)
            thumbnails.set(id, png)
          }
          return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' } })
        } catch { return new Response(null, { status: 404 }) }
      })
      thumbnailWork = task.then(() => undefined, () => undefined)
      return task
    }
    const userEmoticonThumb = /^\/emoticons-user\/([0-9a-f-]+)\.png$/.exec(url.pathname)
    if (url.host === 'bundle' && userEmoticonThumb && validAssetId(userEmoticonThumb[1])) {
      const task = thumbnailWork.then(async () => {
        try {
          await loadedEmoticons
          const id = userEmoticonThumb[1]
          if (!userEmoticons.list().some(item => item.id === id)) return new Response(null, { status: 404 })
          let png = emoticonThumbs.get(id)
          if (!png) {
            const bytes = await userEmoticons.read(id)
            const image = nativeImage.createFromBuffer(bytes)
            if (image.isEmpty()) throw new Error('PNG decode failed')
            const size = image.getSize(), factor = Math.min(1, 160 / size.width, 160 / size.height)
            png = image.resize({ width: Math.max(1, Math.round(size.width * factor)), height: Math.max(1, Math.round(size.height * factor)) }).toPNG()
            if (emoticonThumbs.size >= 100) emoticonThumbs.delete(emoticonThumbs.keys().next().value!)
            emoticonThumbs.set(id, png)
          }
          return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' } })
        } catch { return new Response(null, { status: 404 }) }
      })
      thumbnailWork = task.then(() => undefined, () => undefined)
      return task
    }
    const aiModelRoute = /^\/ai-models\/([a-z0-9-]+)\.onnx$/.exec(url.pathname)
    if (url.host === 'bundle' && aiModelRoute && validAiModelId(aiModelRoute[1])) {
      const bytes = await aiModels.readModelBytes(aiModelRoute[1])
      if (!bytes) return new Response(null, { status: 404 })
      return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' } })
    }
    const file = resolve(bundleRoot, '.' + decodeURIComponent(url.pathname))
    const mime = bundleFileType(url.pathname, extname(file))
    if (url.host !== 'bundle' || !file.startsWith(bundleRoot + sep) || !mime) return new Response(null, { status: 403 })
    try {
      return new Response(await readFile(file), { headers: { 'Content-Type': mime, ...(mime === 'text/javascript' ? { 'Content-Security-Policy': SCRIPT_CSP } : {}) } })
    } catch { return new Response(null, { status: 404 }) }
  })
  // Everything is denied except reading the installed font list for the text tool.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) =>
    callback(!!win && webContents.id === win.webContents.id && details.isMainFrame && allowedPermission(permission, details.requestingUrl, pageUrl)))
  session.defaultSession.setPermissionCheckHandler((webContents, permission, origin) =>
    !!win && webContents?.id === win.webContents.id && allowedPermission(permission, origin, pageUrl))
  for (const [channel, action] of [
    ['photo:choose', choosePhotos], ['photo:folder', choosePhotoFolder], ['output:folder', chooseOutputFolder], ['photo:save', save], ['photo:read', (id: string) => photos.read(id)],
    ['photo:drop', dropFiles], ['photo:remove', removePhoto], ['thumb:save', saveThumbnail], ['collage:save', saveCollage], ['card:save', saveInfoCard], ['clipboard:copy-image', copyImage]
  ] as const) {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<Result<unknown>> => {
      if (!win || !trustedSender(event.sender.id, win.webContents.id, event.senderFrame === win.webContents.mainFrame, event.senderFrame?.url ?? '', pageUrl)) {
        return { ok: false, error: '허용되지 않은 요청입니다.' }
      }
      if (busy) return { ok: false, error: '현재 작업이 끝난 뒤 다시 시도하세요.' }
      if (!['photo:save', 'photo:read', 'photo:drop', 'photo:remove', 'thumb:save', 'collage:save', 'card:save', 'clipboard:copy-image'].includes(channel) && args.length) return { ok: false, error: '유효하지 않은 요청입니다.' }
      if (channel === 'clipboard:copy-image' && (args.length !== 1 || !validCopyImageRequest(args[0]))) return { ok: false, error: '유효하지 않은 클립보드 이미지입니다.' }
      if (channel === 'thumb:save' && (args.length !== 1 || !validThumbSaveRequest(args[0]))) return { ok: false, error: '유효하지 않은 저장 요청입니다.' }
      if (channel === 'collage:save' && (args.length !== 1 || !validCollageSaveRequest(args[0]))) return { ok: false, error: '유효하지 않은 저장 요청입니다.' }
      if (channel === 'card:save' && (args.length !== 1 || !validInfoCardSaveRequest(args[0]))) return { ok: false, error: '유효하지 않은 요약 카드 저장 요청입니다.' }
      if (channel === 'photo:save' && (args.length !== 1 || !validSaveRequest(args[0]))) return { ok: false, error: '유효하지 않은 저장 요청입니다.' }
      if (channel === 'photo:drop' && (args.length !== 1 || !validDroppedPaths(args[0]))) return { ok: false, error: '끌어 놓은 항목을 확인할 수 없습니다.' }
      if ((channel === 'photo:read' || channel === 'photo:remove') && (args.length !== 1 || !validAssetId(args[0]))) return { ok: false, error: '유효하지 않은 사진 요청입니다.' }
      busy = true
      try { return { ok: true, value: await (action as (value: unknown) => Promise<unknown>)(args[0]) } }
      catch (error) { return { ok: false, error: error instanceof Error ? error.message : '작업에 실패했습니다.' } }
      finally { busy = false }
    })
  }
  // Background prefetch runs without acquiring the foreground busy lock so editing/saving stays responsive.
  ipcMain.handle('photo:prefetch', (event, ...args: unknown[]): Result<null> => {
    if (!win || !trustedSender(event.sender.id, win.webContents.id, event.senderFrame === win.webContents.mainFrame, event.senderFrame?.url ?? '', pageUrl)) {
      return { ok: false, error: '허용되지 않은 요청입니다.' }
    }
    const ids = args[0]
    if (args.length !== 1 || !Array.isArray(ids) || ids.length > 3 || !ids.every(validAssetId)) {
      return { ok: false, error: '유효하지 않은 미리 불러오기 요청입니다.' }
    }
    photos.prefetch(ids as string[])
    return { ok: true, value: null }
  })
  // GIF work has its own lock so photo editing IPC is not blocked by a long encode.
  let gifBusy = false
  const gifActions: Record<string, { count: number; valid?(args: unknown[]): boolean; run(...args: unknown[]): Promise<unknown> | unknown; lock?: boolean }> = {
    'gif:tool-status': { count: 0, run: async () => tools.status().found ? tools.status() : tools.locate() },
    'gif:tool-locate': { count: 0, lock: true, run: () => tools.locate() },
    'gif:tool-choose': { count: 0, lock: true, run: chooseTool },
    'gif:open-video': { count: 0, lock: true, run: openVideo },
    'gif:load-video': { count: 1, lock: true, valid: args => validAssetId(args[0]), run: id => loadVideo(id as string) },
    'video:track-frames': { count: 3, lock: true, valid: args => validAssetId(args[0]) && validTrackRange(args[1], args[2]), run: (id, start, end) => trackFrames(id as string, start as number, end as number) },
    // The third argument is null or the 가리기·스티커 overlays; their sizes are checked against the video in overlayFiles.
    'gif:create': { count: 3, lock: true, valid: args => validAssetId(args[0]) && validGifOptions(args[1]) && (args[2] === null || validOverlayRequest(args[2])), run: (id, options, overlays) => createGif(id as string, options as GifOptions, overlays as VideoOverlayRequest | null) },
    'video:export-mp4': { count: 3, lock: true, valid: args => validAssetId(args[0]) && validMp4Options(args[1]) && (args[2] === null || validOverlayRequest(args[2])), run: (id, options, overlays) => exportMp4(id as string, options as Mp4Options, overlays as VideoOverlayRequest | null) },
    'video:extract-frame': {
      count: 3, lock: true,
      valid: args => validAssetId(args[0]) && typeof args[1] === 'number' && Number.isFinite(args[1]) && args[1] >= 0
        && (args[2] === null || args[2] === undefined || validCropShape(args[2])),
      run: (id, timeSec, crop) => extractVideoFrame(id as string, timeSec as number, (crop ?? undefined) as VideoCrop | undefined)
    },
    'collage:save-gif': { count: 1, lock: true, valid: args => validPhotoGifRequest(args[0]), run: request => savePhotoGif(request as PhotoGifSaveRequest) },
    'gif:cancel': { count: 0, run: cancelGif }
  }
  for (const [channel, action] of Object.entries(gifActions)) {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<Result<unknown>> => {
      if (!win || !trustedSender(event.sender.id, win.webContents.id, event.senderFrame === win.webContents.mainFrame, event.senderFrame?.url ?? '', pageUrl)) return { ok: false, error: '허용되지 않은 요청입니다.' }
      if (args.length !== action.count || (action.valid && !action.valid(args))) return { ok: false, error: '유효하지 않은 GIF 요청입니다.' }
      if (action.lock && gifBusy) return { ok: false, error: 'GIF 작업이 끝난 뒤 다시 시도하세요.' }
      if (action.lock) gifBusy = true
      try { return { ok: true, value: await action.run(...args) } }
      catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'GIF 작업에 실패했습니다.' } }
      finally { if (action.lock) gifBusy = false }
    })
  }
  for (const channel of ['output:get', 'output:update']) {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<Result<unknown>> => {
      if (!win || !trustedSender(event.sender.id, win.webContents.id, event.senderFrame === win.webContents.mainFrame, event.senderFrame?.url ?? '', pageUrl)) return { ok: false, error: '허용되지 않은 요청입니다.' }
      if ((channel === 'output:get' && args.length) || (channel === 'output:update' && (args.length !== 1 || !validOutput(args[0])))) return { ok: false, error: '잘못된 출력 설정입니다.' }
      settingsPending++
      try { return { ok: true, value: channel === 'output:get' ? await outputStore.get() : await outputStore.set(args[0] as import('../shared/output').OutputSettings) } }
      catch { return { ok: false, error: '출력 설정을 읽거나 저장하지 못했습니다. 기존 설정 파일은 보존합니다.' } }
      finally { settingsPending-- }
    })
  }
  const libraryActions: Record<string, (...args: unknown[]) => Promise<unknown>> = {
    'library:list': async () => library.list(),
    'library:import': async () => {
      const selected = await dialog.showOpenDialog(win!, { title: 'PNG 스티커 등록', properties: ['openFile', 'multiSelections'], filters: [{ name: 'PNG', extensions: ['png'] }] })
      return selected.canceled ? null : library.importFiles(selected.filePaths)
    },
    // Dropped PNGs: only plain regular files; the library decodes and validates each one like a dialog import.
    'library:drop': async paths => {
      const pngs: string[] = [], rejected: string[] = []
      for (const path of paths as string[]) {
        try { const info = await lstat(path); if (!info.isFile() || extname(path).toLowerCase() !== '.png') throw new Error('not png'); pngs.push(path) }
        catch { rejected.push(basename(path)) }
      }
      if (!pngs.length) throw new Error('끌어 놓은 항목에 PNG 파일이 없습니다. 스티커는 투명 배경 PNG만 등록할 수 있습니다.')
      return { ...(await library.importFiles(pngs)), rejected }
    },
    'library:use': async id => {
      // Stickers go on an open photo or, in the 동영상 mode, on an opened video.
      if (!photos.list().length && !videos.size) throw new Error('사진이나 동영상을 먼저 열어주세요.')
      const bytes = await library.read(id as string)
      const asset = library.list().find(item => item.id === id)!
      const result: ImageAsset = { id: asset.id, name: asset.name, width: asset.width, height: asset.height, mime: 'image/png', bytes }
      activeStickerIds.add(asset.id); permittedStickerIds.add(asset.id)
      return result
    },
    'library:update': async (id, metadata) => library.update(id as string, metadata as import('../shared/library').StickerMetadata),
    'library:delete': async id => {
      const currentOutput = await outputStore.get().catch(() => null)
      const watermarkId = currentOutput?.watermark?.enabled && currentOutput.watermark.kind === 'sticker' ? currentOutput.watermark.stickerId : null
      const protectedIds = [...new Set([...activeStickerIds, ...(watermarkId ? [watermarkId] : [])])]
      const items = await library.remove(id as string, protectedIds)
      permittedStickerIds.delete(id as string)
      return items
    },
    'library:backup': async () => {
      const bytes = await library.backup()
      const selected = await dialog.showOpenDialog(win!, { title: '라이브러리 백업 폴더', properties: ['openDirectory', 'createDirectory'] })
      if (selected.canceled || !selected.filePaths[0]) return null
      return basename(await saveUnique(selected.filePaths[0], 'PhotoKkumi-library', bytes, '.zip'))
    },
    // 그림 가져오기: the chosen JPG/PNG goes to the renderer as bytes only (no path), after the photo input checks.
    'library:picture': async () => {
      const selected = await dialog.showOpenDialog(win!, { title: '그림 가져오기 (흰 배경 JPG·PNG)', properties: ['openFile'], filters: [{ name: 'JPG·PNG', extensions: ['jpg', 'jpeg', 'png'] }] })
      if (selected.canceled || !selected.filePaths[0]) return null
      const path = selected.filePaths[0]
      if (!['.jpg', '.jpeg', '.png'].includes(extname(path).toLowerCase())) throw new Error('JPG 또는 PNG 그림만 가져올 수 있습니다.')
      const bytes = await readBounded(path, MAX_FILE_BYTES)
      const info = inspectImage(bytes, 'photo')
      if (nativeImage.createFromBuffer(bytes).isEmpty()) throw new Error('그림을 읽을 수 없습니다. 손상되었거나 지원하지 않는 형식입니다.')
      const picture: PictureFile = { name: basename(path, extname(path)).slice(0, 80), width: info.width, height: info.height, mime: info.mime, bytes }
      return picture
    },
    'library:restore': async () => {
      const selected = await dialog.showOpenDialog(win!, { title: '라이브러리 ZIP 복원', properties: ['openFile'], filters: [{ name: 'ZIP', extensions: ['zip'] }] })
      if (selected.canceled || !selected.filePaths[0]) return null
      return library.restore(await readBounded(selected.filePaths[0], MAX_BACKUP_BYTES))
    }
  }
  for (const [channel, action] of Object.entries(libraryActions)) {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<Result<unknown>> => {
      if (!win || !trustedSender(event.sender.id, win.webContents.id, event.senderFrame === win.webContents.mainFrame, event.senderFrame?.url ?? '', pageUrl)) return { ok: false, error: '허용되지 않은 요청입니다.' }
      const count = channel === 'library:update' ? 2 : ['library:use', 'library:delete', 'library:drop'].includes(channel) ? 1 : 0
      const validArgs = channel === 'library:drop' ? validDroppedPaths(args[0]) : (count === 0 || validAssetId(args[0])) && (count !== 2 || validMetadata(args[1]))
      if (args.length !== count || !validArgs) return { ok: false, error: '유효하지 않은 라이브러리 요청입니다.' }
      if (busy) return { ok: false, error: '현재 작업이 끝난 뒤 다시 시도하세요.' }
      busy = true
      try { await loadedLibrary; return { ok: true, value: await action(...args) } }
      catch (error) { return { ok: false, error: error instanceof Error ? error.message : '라이브러리 작업에 실패했습니다.' } }
      finally { busy = false }
    })
  }
  const makerActions: Record<string, (request: MakerRequest) => Promise<unknown>> = {
    'maker:save': saveMakerStickers,
    'maker:library': async request => { await loadedLibrary; return library.importImages(encodeMakerItems(request), request.category) }
  }
  for (const [channel, action] of Object.entries(makerActions)) {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<Result<unknown>> => {
      if (!win || !trustedSender(event.sender.id, win.webContents.id, event.senderFrame === win.webContents.mainFrame, event.senderFrame?.url ?? '', pageUrl)) return { ok: false, error: '허용되지 않은 요청입니다.' }
      const validator = channel === 'maker:library' ? validMakerLibraryRequest : validMakerRequest
      if (args.length !== 1 || !validator(args[0])) return { ok: false, error: '유효하지 않은 스티커 요청입니다.' }
      if (busy) return { ok: false, error: '현재 작업이 끝난 뒤 다시 시도하세요.' }
      busy = true
      try { return { ok: true, value: await action(args[0]) } }
      catch (error) { return { ok: false, error: error instanceof Error ? error.message : '스티커를 저장하지 못했습니다.' } }
      finally { busy = false }
    })
  }
  // Emoticon maker ("내 캐릭터"): isolated userData store with narrow typed IPC (no paths from renderer).
  const emoticonActions: Record<string, { count: number; valid?(args: unknown[]): boolean; run(...args: unknown[]): Promise<unknown>; lock?: boolean }> = {
    'emoticons:list': { count: 0, run: async () => { await loadedEmoticons; return userEmoticons.list() } },
    'emoticons:add': {
      count: 1, lock: true, valid: args => validUserEmoticonAddRequest(args[0]),
      run: async request => {
        await loadedEmoticons
        const { items, character, theme } = request as UserEmoticonAddRequest
        return userEmoticons.importImages(encodeMakerItems({ items, category: '이모티콘' }), { character, theme })
      }
    },
    'emoticons:update': {
      count: 2, lock: true, valid: args => validAssetId(args[0]) && validUserEmoticonMetadata(args[1]),
      run: async (id, metadata) => {
        await loadedEmoticons
        return userEmoticons.update(id as string, metadata as UserEmoticonMetadata)
      }
    },
    'emoticons:read': {
      count: 1, valid: args => validAssetId(args[0]),
      run: async id => {
        await loadedEmoticons
        const asset = userEmoticons.list().find(item => item.id === id)
        if (!asset) throw new Error('내 캐릭터를 찾지 못했습니다. 지워졌다면 다른 캐릭터를 고르세요.')
        const result: ImageAsset = { id: asset.id, name: asset.name, width: asset.width, height: asset.height, mime: 'image/png', bytes: await userEmoticons.read(asset.id) }
        return result
      }
    },
    'emoticons:delete': {
      count: 1, lock: true, valid: args => validAssetId(args[0]),
      run: async id => {
        await loadedEmoticons
        const list = await userEmoticons.remove(id as string)
        emoticonThumbs.delete(id as string)
        return list
      }
    }
  }
  for (const [channel, action] of Object.entries(emoticonActions)) {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<Result<unknown>> => {
      if (!win || !trustedSender(event.sender.id, win.webContents.id, event.senderFrame === win.webContents.mainFrame, event.senderFrame?.url ?? '', pageUrl)) return { ok: false, error: '허용되지 않은 요청입니다.' }
      if (args.length !== action.count || (action.valid && !action.valid(args))) return { ok: false, error: '유효하지 않은 캐릭터 요청입니다.' }
      if (action.lock && busy) return { ok: false, error: '현재 작업이 끝난 뒤 다시 시도하세요.' }
      if (action.lock) busy = true
      try { return { ok: true, value: await action.run(...args) } }
      catch (error) { return { ok: false, error: error instanceof Error ? error.message : '내 캐릭터 작업에 실패했습니다.' } }
      finally { if (action.lock) busy = false }
    })
  }
  ipcMain.handle('editor:references', (event, photoId: unknown, ids: unknown): Result<null> => {
    if (!win || !trustedSender(event.sender.id, win.webContents.id, event.senderFrame === win.webContents.mainFrame, event.senderFrame?.url ?? '', pageUrl)) return { ok: false, error: '허용되지 않은 요청입니다.' }
    if (typeof photoId !== 'string' || (photoId !== THUMB_SESSION_ID && !photos.list().some(item => item.id === photoId)) || !Array.isArray(ids) || ids.length > 100 || new Set(ids).size !== ids.length
      || !ids.every(id => validAssetId(id) && permittedStickerIds.has(id))) return { ok: false, error: '잘못된 스티커 참조입니다.' }
    photoReferences.set(photoId, ids)
    activeStickerIds = new Set([...photoReferences.values()].flat())
    return { ok: true, value: null }
  })
  ipcMain.handle('window:resolve-close', (event, request: unknown): Result<null> => {
    if (!win || !trustedSender(event.sender.id, win.webContents.id, event.senderFrame === win.webContents.mainFrame, event.senderFrame?.url ?? '', pageUrl)) {
      return { ok: false, error: '허용되지 않은 요청입니다.' }
    }
    if (!request || typeof request !== 'object') return { ok: false, error: '유효하지 않은 종료 요청입니다.' }
    const value = request as Record<string, unknown>
    if (Object.keys(value).length !== 2 || !pendingClose || value.requestId !== pendingClose || !['close', 'cancel'].includes(value.action as string)) {
      return { ok: false, error: '유효하지 않은 종료 요청입니다.' }
    }
    if (value.action === 'cancel') {
      pendingClose = null; quitRequested = false; installOnClose = false
      return { ok: true, value: null }
    }
    if (busy || settingsPending) return { ok: false, error: '작업이 끝난 뒤 닫을 수 있습니다.' }
    pendingClose = null; allowClose = true
    setImmediate(() => { if (quitRequested) app.quit(); else win?.close() })
    return { ok: true, value: null }
  })
  const updateActions: Record<string, () => Promise<unknown>> = {
    'update:get': async () => updates.get(),
    'update:check': async () => updates.check(),
    'update:download': async () => updates.download(),
    'update:install': async () => {
      if (!updates.ready) throw new Error('설치할 업데이트가 없습니다.')
      installOnClose = true
      win?.close()
      return null
    }
  }
  for (const [channel, action] of Object.entries(updateActions)) {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<Result<unknown>> => {
      if (!win || !trustedSender(event.sender.id, win.webContents.id, event.senderFrame === win.webContents.mainFrame, event.senderFrame?.url ?? '', pageUrl)) return { ok: false, error: '허용되지 않은 요청입니다.' }
      if (args.length) return { ok: false, error: '유효하지 않은 요청입니다.' }
      try { return { ok: true, value: await action() } }
      catch (error) { return { ok: false, error: error instanceof Error ? error.message : '업데이트 작업에 실패했습니다.' } }
    })
  }
  ipcMain.handle('output:current', (event, ...args: unknown[]): Result<string | null> => {
    if (!win || !trustedSender(event.sender.id, win.webContents.id, event.senderFrame === win.webContents.mainFrame, event.senderFrame?.url ?? '', pageUrl)) return { ok: false, error: '허용되지 않은 요청입니다.' }
    if (args.length) return { ok: false, error: '유효하지 않은 요청입니다.' }
    return { ok: true, value: outputDirectory }
  })
  const aiModelActions: Record<string, { count: number; valid?(args: unknown[]): boolean; run(...args: unknown[]): Promise<unknown> | unknown }> = {
    'ai:model-status': { count: 0, run: () => aiModels.status() },
    'ai:model-download': {
      count: 1,
      valid: args => validAiModelId(args[0]),
      run: id => aiModels.download(id as AiModelId, progress => win?.webContents.send('ai:model-progress', progress))
    },
    'ai:model-cancel': {
      count: 1,
      valid: args => validAiModelId(args[0]),
      run: id => { aiModels.cancel(id as AiModelId); return null }
    },
    'ai:model-delete': {
      count: 1,
      valid: args => validAiModelId(args[0]),
      run: id => aiModels.remove(id as AiModelId)
    }
  }
  for (const [channel, action] of Object.entries(aiModelActions)) {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<Result<unknown>> => {
      if (!win || !trustedSender(event.sender.id, win.webContents.id, event.senderFrame === win.webContents.mainFrame, event.senderFrame?.url ?? '', pageUrl)) return { ok: false, error: '허용되지 않은 요청입니다.' }
      if (args.length !== action.count || (action.valid && !action.valid(args))) return { ok: false, error: '유효하지 않은 AI 모델 요청입니다.' }
      try { return { ok: true, value: await action.run(...args) } }
      catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'AI 모델 작업에 실패했습니다.' } }
    })
  }
  // The saved output folder is used again only if it still exists; otherwise the first save asks as before.
  void prefs.get().then(async saved => {
    if (saved.outputFolder && await isDirectory(saved.outputFolder)) outputDirectory = await realpath(saved.outputFolder).catch(() => null)
    createWindow(saved.window)
  })
  app.on('activate', () => { if (!win) void prefs.get().then(saved => createWindow(saved.window)) })
  // Quiet check shortly after start, then every 6 hours while the app stays open.
  setTimeout(() => { void updates.check() }, 5_000)
  setInterval(() => { void updates.check() }, 6 * 60 * 60 * 1000)
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })

app.on('before-quit', event => {
  if (win && !allowClose && (photos.list().length || busy || settingsPending)) {
    event.preventDefault()
    quitRequested = true
    win.close()
  }
})

function clearConverted() { try { rmSync(convertedDirectory, { recursive: true, force: true }) } catch { /* retried next start */ } }
app.on('will-quit', () => {
  void heicPool.close()
  if (primaryInstance) clearConverted()
})

app.on('second-instance', () => { win?.restore(); win?.focus() })
