/** GIF export options and ffmpeg argument building. Times are seconds in the source video. */
import { parseColor, toneMapFilter, type VideoColor } from './hdr'
import { overlayGraph, overlayInputs, type OverlayFiles } from './video-overlay'
import { buildSpeedPieces, speedFilterGraph, speedOutputDuration, validSpeedSegments, validVideoSpeed, type SpeedSegment, type VideoSpeed } from './video-speed'
/** Part of the video to keep, in display pixels (rotation applied); see video.ts. */
export interface VideoCrop { x: number; y: number; width: number; height: number }
export const GIF_MAX_SIZES = [5, 10, 20] as const
export type GifMaxSizeMB = typeof GIF_MAX_SIZES[number]
export interface GifOptions { start: number; end: number; width: number; fps: number; crop?: VideoCrop; maxSizeMB?: number; speed?: VideoSpeed; speedSegments?: SpeedSegment[] }
export interface GifCapAttempt { width: number; fps: number; maxColors: number }
export interface GifAdjusted { width: number; fps: number; maxColors: number; bytes: number; withinLimit: boolean }
export interface VideoRef { id: string; name: string }
export interface VideoInfo extends VideoRef { duration: number; width: number; height: number; hasAudio: boolean; color: VideoColor; previewFps: number; frames: Uint8Array[] }
export interface GifReceipt { name: string; folderLabel: string; bytes: number; adjusted?: GifAdjusted }
export interface ToolStatus { found: boolean; path: string | null; version: string | null }
export const GIF_WIDTHS = [320, 480, 640, 800] as const
export const GIF_FPS = [8, 10, 12, 15, 20, 24] as const
export const DEFAULT_GIF = { width: 480, fps: 12 }
export const MAX_GIF_SECONDS = 30
export const MAX_GIF_FRAMES = 600
export const MAX_PREVIEW_FRAMES = 300
export const MAX_FRAME_PIXELS = 16_000_000
export const MAX_FRAME_SIDE = 8192
export const VIDEO_EXTENSIONS = ['.mov', '.mp4', '.m4v']

export function gifFrameCount(options: Pick<GifOptions, 'start' | 'end' | 'fps' | 'speed' | 'speedSegments'>) {
  const outDuration = speedOutputDuration(options.start, options.end, options.speed, options.speedSegments)
  return Math.max(1, Math.ceil(outDuration * options.fps - 1e-9))
}
export function validGifOptions(value: unknown, duration = Infinity): value is GifOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  const keys = Object.keys(item)
  if (!keys.every(key => key === 'start' || key === 'end' || key === 'width' || key === 'fps' || key === 'crop' || key === 'maxSizeMB' || key === 'speed' || key === 'speedSegments')) return false
  if ('crop' in item && !validCropShape(item.crop)) return false
  if ('maxSizeMB' in item && item.maxSizeMB !== undefined && !(typeof item.maxSizeMB === 'number' && (GIF_MAX_SIZES as readonly number[]).includes(item.maxSizeMB))) return false
  if ('speed' in item && item.speed !== undefined && !validVideoSpeed(item.speed)) return false
  if (![item.start, item.end, item.width, item.fps].every(v => typeof v === 'number' && Number.isFinite(v))) return false
  const options = item as unknown as GifOptions
  if ('speedSegments' in item && item.speedSegments !== undefined && !validSpeedSegments(item.speedSegments, options.start, options.end)) return false
  const rawSpan = options.end - options.start
  const outSpan = speedOutputDuration(options.start, options.end, options.speed, options.speedSegments)
  return options.start >= 0 && options.end <= duration + 0.05 && rawSpan >= 0.1 && rawSpan <= MAX_GIF_SECONDS * 4
    && outSpan >= 0.1 - 1e-6 && outSpan <= MAX_GIF_SECONDS + 1e-6
    && (GIF_WIDTHS as readonly number[]).includes(options.width) && (GIF_FPS as readonly number[]).includes(options.fps)
    && gifFrameCount(options) <= MAX_GIF_FRAMES
}
/** Progressive quality/size steps when fitting a GIF under a target MB limit (first is always the user's choice, up to 6 fallbacks). */
export function gifCapAttempts(width: number, fps: number, maxSizeMB?: number): GifCapAttempt[] {
  const initial: GifCapAttempt = { width, fps, maxColors: 256 }
  if (maxSizeMB === undefined) return [initial]
  const minWidth = Math.min(width, 240)
  const minFps = Math.min(fps, 5)
  const shrinkW = (ratio: number) => Math.min(width, Math.max(minWidth, Math.floor((width * ratio) / 2) * 2))
  const shrinkFps = (ratio: number) => Math.min(fps, Math.max(minFps, Math.floor(fps * ratio)))
  // Size and frame rate go first: below 256 colours small areas such as faces lose their colour (docs/gif.md).
  const smallest = { width: shrinkW(0.5), fps: shrinkFps(0.4) }
  const candidates: GifCapAttempt[] = [
    initial,
    { width, fps: shrinkFps(0.8), maxColors: 256 },
    { width: shrinkW(0.8), fps: shrinkFps(0.7), maxColors: 256 },
    { width: shrinkW(0.65), fps: shrinkFps(0.55), maxColors: 256 },
    { ...smallest, maxColors: 256 },
    { ...smallest, maxColors: 128 },
    { ...smallest, maxColors: 64 }
  ]
  const unique: GifCapAttempt[] = []
  for (const step of candidates) {
    if (!unique.some(item => item.width === step.width && item.fps === step.fps && item.maxColors === step.maxColors)) unique.push(step)
  }
  return unique
}
/** Crop shape only (four non-negative integers, at least 16px); main checks it against the video size. */
export function validCropShape(value: unknown): value is VideoCrop {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 4) return false
  const crop = value as Record<string, unknown>
  return ['x', 'y', 'width', 'height'].every(key => Number.isInteger(crop[key]) && (crop[key] as number) >= 0)
    && (crop.width as number) >= 16 && (crop.height as number) >= 16
}
/** The crop fits the video (display pixels). */
export function cropFits(crop: VideoCrop | undefined, video: { width: number; height: number }) {
  return !crop || (crop.x + crop.width <= video.width && crop.y + crop.height <= video.height)
}
/** ffmpeg crop filter with even numbers (H.264's 4:2:0 needs them; GIF does not care). */
export function cropFilter(crop: VideoCrop | undefined): string[] {
  if (!crop) return []
  const even = (value: number) => Math.floor(value / 2) * 2
  return [`crop=${even(crop.width)}:${even(crop.height)}:${even(crop.x)}:${even(crop.y)}`]
}
/** Width after cropping (display pixels): the crop, or the whole video. */
export const croppedWidth = (crop: VideoCrop | undefined, videoWidth: number) => crop ? Math.floor(crop.width / 2) * 2 : videoWidth
/** Preview sampling rate: up to 10 fps, fewer for long clips so at most MAX_PREVIEW_FRAMES are decoded. */
export function previewFps(duration: number) { return Math.max(0.2, Math.min(10, Math.floor(MAX_PREVIEW_FRAMES / Math.max(duration, 0.1) * 10) / 10)) }

const seconds = (value: number) => value.toFixed(3)
/** The video as the app sees it: display size (rotation applied) and colour curve. */
export interface VideoSource { width: number; height: number; color: VideoColor }
/** Joins filters, skipping empty ones (no tone mapping for SDR). */
export const chain = (...filters: string[]) => filters.filter(Boolean).join(',')
export function previewArgs(input: string, fps: number, color: VideoColor = 'sdr'): string[] {
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', input, '-an', '-sn', '-dn',
    '-vf', chain(`fps=${fps},scale=640:-2`, toneMapFilter(color)), '-frames:v', String(MAX_PREVIEW_FRAMES), '-q:v', '6', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1']
}
/** Frames of the chosen range for 얼굴 따라가기 (SDR, larger than the preview so small faces are found) from `start`. */
export interface TrackFrames { start: number; fps: number; frames: Uint8Array[] }
export function validTrackRange(start: unknown, end: unknown, duration = Infinity): boolean {
  return typeof start === 'number' && typeof end === 'number' && Number.isFinite(start) && Number.isFinite(end)
    && start >= 0 && end - start >= 0.1 && end - start <= 600 && end <= duration + 0.05
}
/** Frame k is the source at start + k / fps (`-ss` before `-i` starts the clip at 0). */
export function trackArgs(input: string, start: number, end: number, fps: number, color: VideoColor = 'sdr', side = 640): string[] {
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', '-ss', seconds(start), '-t', seconds(end - start), '-i', input, '-an', '-sn', '-dn',
    '-vf', chain(`fps=${fps}`, `scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease`, toneMapFilter(color)), '-frames:v', String(Math.ceil((end - start) * fps) + 1), '-q:v', '4', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1']
}
/**
 * The frame part of the filter graph, from [0:v] to the end of a chain the caller continues (`…,split` or `…[vout]`).
 * Without overlays: crop → frame rate → scale → HDR→SDR → tail (cheapest: tone mapping runs on the small frames).
 * With overlays they are placed in full-size display pixels, after tone mapping (stickers are SDR), before the crop.
 */
export function frameGraph(source: VideoSource, crop: VideoCrop | undefined, rate: string[], scale: string, tail: string[], overlays?: OverlayFiles) {
  if (!overlays) return { graph: `[0:v]${chain(...cropFilter(crop), ...rate, scale, toneMapFilter(source.color), ...tail)}`, inputs: [] as string[] }
  const inputs = overlayInputs(overlays)
  return {
    graph: `[0:v]${chain(...rate, toneMapFilter(source.color), 'format=rgb24')}[ov_0];${overlayGraph(overlays.regions, source, inputs, 'ov_0', 'ov_out', { start: overlays.start ?? 0, stickers: (overlays.stickers ?? []).map(item => item.motion) })};[ov_out]${chain(...cropFilter(crop), scale, ...tail)}`,
    inputs: inputs.args
  }
}
/** Luma/chroma gains and offset of the space the palette is chosen in: colour differences count 3x brightness, nothing clips. */
const PALETTE_LUMA = 0.23, PALETTE_CHROMA = 0.7, PALETTE_OFFSET = 0.36
const RGB = ['r', 'g', 'b'] as const, LUMA_601 = [0.299, 0.587, 0.114]
/**
 * RGB frames → GIF colours. One palette for the whole clip gave nearly all 256 entries to large grass/wall/ceiling
 * areas, so small faces turned grey. Each frame gets its own palette, chosen with brightness compressed
 * (colorchannelmixer; the opaque alpha carries the offset) and mapped back to real colours (geq, 256 pixels only).
 */
export function paletteGraph(maxColors = 256): string {
  const emphasize = RGB.map((out, i) => RGB.map((from, j) => `${out}${from}=${((PALETTE_LUMA - PALETTE_CHROMA) * LUMA_601[j] + (i === j ? PALETTE_CHROMA : 0)).toFixed(5)}`).join(':') + `:${out}a=${PALETTE_OFFSET}`).join(':')
  const value = (channel: string) => `(${channel}(X,Y)-${(PALETTE_OFFSET * 255).toFixed(2)})`
  const luma = `(${RGB.map((channel, i) => `${LUMA_601[i]}*${value(channel)}`).join('+')})`
  const restore = RGB.map(channel => `${channel}='clip(${value(channel)}/${PALETTE_CHROMA}+${luma}*${(1 / PALETTE_LUMA - 1 / PALETTE_CHROMA).toFixed(5)},0,255)'`).join(':')
  return `split[a][b];[a]format=rgba,colorchannelmixer=${emphasize},palettegen=${maxColors < 256 ? `max_colors=${maxColors}:` : ''}stats_mode=single,`
    + `format=gbrap,geq=${restore}:a='alpha(X,Y)',format=bgra[p];[b][p]paletteuse=new=1:dither=bayer:bayer_scale=5:diff_mode=rectangle`
}
export function gifFilterGraph(
  source: VideoSource,
  options: Pick<GifOptions, 'width' | 'fps' | 'crop' | 'speed' | 'speedSegments'> & Partial<Pick<GifOptions, 'start' | 'end'>>,
  overlays?: OverlayFiles,
  maxColors = 256
): { graph: string; inputs: string[] } {
  const colors = Math.min(256, Math.max(32, Math.round(Number.isFinite(maxColors) ? maxColors : 256)))
  const width = Math.min(options.width, croppedWidth(options.crop, source.width))
  const pieces = options.start !== undefined && options.end !== undefined
    ? buildSpeedPieces(options.start, options.end, options.speed, options.speedSegments)
    : options.speed && options.speed !== 1 ? [{ from: 0, to: 1, speed: options.speed }] : []
  const speedGraph = speedFilterGraph('sp_in', 'sp_out', pieces)
  if (speedGraph) {
    // Apply speed ramp BEFORE target fps sampling so output GIF keeps exact requested fps and frame count.
    const frames = frameGraph(source, options.crop, [], `scale=${width}:-1:flags=lanczos`, [], overlays)
    return {
      graph: `${frames.graph}[sp_in];${speedGraph};[sp_out]fps=${options.fps},format=rgb24,${paletteGraph(colors)}`,
      inputs: frames.inputs
    }
  }
  const frames = frameGraph(source, options.crop, [`fps=${options.fps}`], `scale=${width}:-1:flags=lanczos`, ['format=rgb24'], overlays)
  return {
    graph: `${frames.graph},${paletteGraph(colors)}`,
    inputs: frames.inputs
  }
}
export function gifArgs(input: string, output: string, options: GifOptions, source: VideoSource, overlays?: OverlayFiles, maxColors = 256): string[] {
  const { graph, inputs } = gifFilterGraph(source, options, overlays, maxColors)
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', '-progress', 'pipe:1', '-ss', seconds(options.start), '-t', seconds(options.end - options.start),
    '-i', input, ...inputs, '-an', '-sn', '-dn', '-filter_complex', graph, '-frames:v', String(gifFrameCount(options)), '-loop', '0', '-f', 'gif', '-y', output]
}
/** Shrinks dimensions proportionally only if they exceed the photo editor's 16 MP or 8,192 px side limits. */
export function fitFrameSize(width: number, height: number, maxPixels = MAX_FRAME_PIXELS, maxSide = MAX_FRAME_SIDE) {
  const scale = Math.min(1, Math.sqrt(maxPixels / (width * height)), maxSide / width, maxSide / height)
  if (scale === 1) return { width, height }
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) }
}
/** Single-frame PNG extraction at `timeSec`: applies crop, HDR→SDR tone mapping, photo pixel cap, and strips metadata. */
export function extractFrameArgs(input: string, timeSec: number, source: VideoSource, crop?: VideoCrop): string[] {
  const even = (value: number) => Math.floor(value / 2) * 2
  const baseW = crop ? even(crop.width) : source.width
  const baseH = crop ? even(crop.height) : source.height
  const fitted = fitFrameSize(baseW, baseH)
  const scale = fitted.width !== baseW || fitted.height !== baseH ? [`scale=${fitted.width}:${fitted.height}:flags=lanczos`] : []
  const vf = chain(...cropFilter(crop), ...scale, toneMapFilter(source.color), 'format=rgb24')
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', '-ss', seconds(timeSec), '-i', input,
    '-an', '-sn', '-dn', '-frames:v', '1', '-vf', vf, '-map_metadata', '-1', '-map_chapters', '-1',
    '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1']
}
/** Reads duration, display size (rotation applied) from `ffmpeg -i` stderr. */
export function parseProbe(stderr: string): { duration: number; width: number; height: number; hasAudio: boolean; color: VideoColor } {
  const duration = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr)
  const video = /Stream #[^\n]*Video:[^\n]*?\b(\d{2,5})x(\d{2,5})\b/.exec(stderr)
  if (!duration || !video) throw new Error('동영상 길이나 화면 크기를 읽을 수 없습니다.')
  const total = Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3])
  if (!(total > 0)) throw new Error('동영상 길이를 확인할 수 없습니다.')
  const rotation = /rotation of (-?\d+(?:\.\d+)?) degrees|rotate\s*:\s*(-?\d+)/.exec(stderr)
  const turned = rotation ? Math.abs(Math.round(Number(rotation[1] ?? rotation[2]) / 90)) % 2 === 1 : false
  const width = Number(video[1]), height = Number(video[2])
  return { duration: total, width: turned ? height : width, height: turned ? width : height, hasAudio: /Stream #[^\n]*Audio:/.test(stderr), color: parseColor(stderr) }
}
/** Splits ffmpeg's concatenated MJPEG output into separate JPEG files. Entropy data byte-stuffs 0xFF, so FFD9 only marks an end. */
export function splitJpegs(bytes: Uint8Array): Uint8Array[] {
  const frames: Uint8Array[] = []
  let start = -1
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] !== 0xff) continue
    if (start < 0 && bytes[i + 1] === 0xd8) start = i
    else if (start >= 0 && bytes[i + 1] === 0xd9) { frames.push(bytes.slice(start, i + 2)); start = -1; i++ }
  }
  return frames
}
export function parseProgress(chunk: string): number | null {
  const matches = [...chunk.matchAll(/out_time_us=(\d+)/g)]
  return matches.length ? Number(matches.at(-1)![1]) / 1e6 : null
}
