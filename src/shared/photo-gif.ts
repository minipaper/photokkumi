import {
  DEFAULT_AFTER_LABEL, DEFAULT_BEFORE_LABEL, DEFAULT_LABEL_BACKGROUND, DEFAULT_LABEL_COLOR, DEFAULT_LABEL_FONT, MAX_COMPARE_LABEL,
  validHexColor, validLabelFont, type Size
} from './collage'
import { validAssetId } from './library'

/**
 * 사진 합치기 → 움짤 GIF: pure options, wipe progress math, ffmpeg argument builder, and IPC request validation.
 */
export type PhotoGifMode = 'stopmotion' | 'wipe'
export const PHOTO_GIF_MODES: readonly PhotoGifMode[] = ['stopmotion', 'wipe']
export const PHOTO_GIF_DELAYS = [300, 500, 800, 1000, 1500] as const
export type PhotoGifDelay = typeof PHOTO_GIF_DELAYS[number]
export const PHOTO_GIF_WIDTHS = [480, 600, 720, 800] as const
export type PhotoGifWidth = typeof PHOTO_GIF_WIDTHS[number]
export const PHOTO_GIF_ASPECTS = ['1:1', '4:3', '3:4', '16:9'] as const
export type PhotoGifAspect = typeof PHOTO_GIF_ASPECTS[number]

export const PHOTO_GIF_MIN_PHOTOS = 2
export const PHOTO_GIF_MAX_PHOTOS = 10
export const PHOTO_GIF_MIN_FRAMES = 2
export const PHOTO_GIF_MAX_FRAMES = 40
export const PHOTO_GIF_MIN_FPS = 1
export const PHOTO_GIF_MAX_FPS = 20
export const PHOTO_GIF_MAX_TOTAL_BYTES = 80 * 1024 * 1024
export const PHOTO_GIF_MAX_FRAME_BYTES = 20 * 1024 * 1024

/** Smooth 24-frame loop for Before & After wipe GIFs; at the normal speed (12 fps) one full sweep takes 2.0 s. */
export const WIPE_FRAME_COUNT = 24
export const WIPE_FPS = 12
/**
 * Divider speed. Only the frame rate changes — the frame count stays WIPE_FRAME_COUNT — so every speed sends the same
 * number of equally sized frames and stays inside the PHOTO_GIF_MAX_FRAMES / byte limits (and 1–20 fps).
 */
export type WipeSpeed = 'slow' | 'normal' | 'fast'
export const WIPE_SPEEDS: readonly { id: WipeSpeed; name: string; fps: number }[] = [
  { id: 'slow', name: '느리게', fps: 8 },
  { id: 'normal', name: '보통', fps: WIPE_FPS },
  { id: 'fast', name: '빠르게', fps: 20 }
]
export const wipeFps = (speed: WipeSpeed) => WIPE_SPEEDS.find(item => item.id === speed)?.fps ?? WIPE_FPS
const WIPE_AMPLITUDE = 0.42

export interface PhotoGifOptions {
  mode: PhotoGifMode
  delayMs: PhotoGifDelay
  width: PhotoGifWidth
  aspect: PhotoGifAspect
  showLabels: boolean
  beforeLabel: string
  afterLabel: string
  wipeSpeed: WipeSpeed
  /** Bundled font id for the labels (drawn bold). */
  labelFont: string
  labelColor: string
  labelBackground: string
}

export const DEFAULT_PHOTO_GIF: PhotoGifOptions = {
  mode: 'stopmotion',
  delayMs: 500,
  width: 600,
  aspect: '4:3',
  showLabels: true,
  beforeLabel: DEFAULT_BEFORE_LABEL,
  afterLabel: DEFAULT_AFTER_LABEL,
  wipeSpeed: 'normal',
  labelFont: DEFAULT_LABEL_FONT,
  labelColor: DEFAULT_LABEL_COLOR,
  labelBackground: DEFAULT_LABEL_BACKGROUND
}

const ASPECT_RATIO: Record<PhotoGifAspect, [number, number]> = {
  '1:1': [1, 1],
  '4:3': [4, 3],
  '3:4': [3, 4],
  '16:9': [16, 9]
}

export function photoGifSize(width: PhotoGifWidth, aspect: PhotoGifAspect): Size {
  const [w, h] = ASPECT_RATIO[aspect]
  return { width, height: Math.max(1, Math.round(width * h / w)) }
}

/**
 * Converts a per-photo delay (ms) into an ffmpeg framerate inside [1, 20] and a frame repeat count.
 * Delays <= 1000 ms map directly (repeat = 1); 1500 ms repeats each photo 3x at 2 fps (30 frames max for 10 photos <= 40).
 */
export function stopmotionSchedule(delayMs: PhotoGifDelay): { fps: number; repeat: number } {
  const raw = 1000 / delayMs
  if (raw >= PHOTO_GIF_MIN_FPS) {
    return { fps: Math.round(raw * 1000) / 1000, repeat: 1 }
  }
  // 1500 ms → 3 frames × 500 ms at 2 fps
  const repeat = Math.ceil(delayMs / 500)
  const fps = Math.round((repeat * 1000 / delayMs) * 1000) / 1000
  return { fps, repeat }
}

/**
 * Divider position in [0.08, 0.92] for frame `index` of a `totalFrames` Before/After wipe loop.
 * Frame 0 and the middle frame (`totalFrames / 2`) sit right at 0.50 (50/50 split) for a clean thumbnail and seamless loop.
 */
export function wipeProgress(index: number, totalFrames = WIPE_FRAME_COUNT): number {
  const count = Math.max(2, Math.round(totalFrames))
  const normalized = ((index % count) + count) % count
  const t = normalized / count
  const value = 0.5 + WIPE_AMPLITUDE * Math.sin(2 * Math.PI * t)
  return Math.round(value * 10000) / 10000
}

const GIF_OPTION_BASE_KEYS = ['mode', 'delayMs', 'width', 'aspect', 'showLabels', 'beforeLabel', 'afterLabel']
const GIF_OPTION_KEYS = new Set([...GIF_OPTION_BASE_KEYS, 'wipeSpeed', 'labelFont', 'labelColor', 'labelBackground'])
/** Saved preferences: the keys of older versions are required; speed and label look are optional (filled by withGifDefaults). */
export function validPhotoGifOptions(value: unknown): value is PhotoGifOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  return Object.keys(v).every(key => GIF_OPTION_KEYS.has(key)) && GIF_OPTION_BASE_KEYS.every(key => key in v)
    && (PHOTO_GIF_MODES as readonly unknown[]).includes(v.mode)
    && (PHOTO_GIF_DELAYS as readonly unknown[]).includes(v.delayMs)
    && (PHOTO_GIF_WIDTHS as readonly unknown[]).includes(v.width)
    && (PHOTO_GIF_ASPECTS as readonly unknown[]).includes(v.aspect)
    && typeof v.showLabels === 'boolean'
    && typeof v.beforeLabel === 'string' && v.beforeLabel.length <= MAX_COMPARE_LABEL
    && typeof v.afterLabel === 'string' && v.afterLabel.length <= MAX_COMPARE_LABEL
    && (!('wipeSpeed' in v) || WIPE_SPEEDS.some(item => item.id === v.wipeSpeed))
    && (!('labelFont' in v) || validLabelFont(v.labelFont))
    && (!('labelColor' in v) || validHexColor(v.labelColor))
    && (!('labelBackground' in v) || validHexColor(v.labelBackground))
}
/** Fills settings missing from preferences saved by an older version. */
export const withGifDefaults = (options: PhotoGifOptions): PhotoGifOptions => ({ ...DEFAULT_PHOTO_GIF, ...options })

export interface PhotoGifSaveRequest {
  firstPhotoId: string
  mode: PhotoGifMode
  fps: number
  frames: Uint8Array[]
}

/** Strict IPC shape/bounds check for `collage:save-gif`; main still inspects every PNG frame and checks equal dimensions. */
export function validPhotoGifRequest(value: unknown): value is PhotoGifSaveRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  if (Object.keys(v).length !== 4) return false
  if (!validAssetId(v.firstPhotoId)) return false
  if (v.mode !== 'stopmotion' && v.mode !== 'wipe') return false
  if (typeof v.fps !== 'number' || !Number.isFinite(v.fps) || v.fps < PHOTO_GIF_MIN_FPS || v.fps > PHOTO_GIF_MAX_FPS) return false
  if (!Array.isArray(v.frames) || v.frames.length < PHOTO_GIF_MIN_FRAMES || v.frames.length > PHOTO_GIF_MAX_FRAMES) return false
  let totalBytes = 0
  for (const frame of v.frames) {
    if (!(frame instanceof Uint8Array)) return false
    if (frame.byteLength === 0 || frame.byteLength > PHOTO_GIF_MAX_FRAME_BYTES) return false
    totalBytes += frame.byteLength
    if (totalBytes > PHOTO_GIF_MAX_TOTAL_BYTES) return false
  }
  return true
}

/** Fixed ffmpeg argument array (executed with shell: false) for encoding sequential PNG frames into a high-quality looped GIF. */
export function photoGifArgs(inputPattern: string, outputPath: string, fps: number): string[] {
  const rate = String(Math.round(fps * 1000) / 1000)
  return [
    '-hide_banner', '-nostdin', '-y',
    '-framerate', rate,
    '-i', inputPattern,
    '-filter_complex', '[0:v]split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3',
    '-loop', '0',
    outputPath
  ]
}
