/**
 * Blur/mosaic areas and stickers fixed on a video (동영상 → 가리기·스티커, docs/video.md). The renderer edits them like
 * on a photo and sends, in video display pixels: the regions as numbers, one grey mask PNG per region (its exact
 * shape inside its bounds) and one transparent PNG with every sticker at the full video size. main checks all of it
 * and ffmpeg applies them to every frame: crop the area, blur or pixelate it, cut it to the mask, lay it back.
 */
import { blurSigma, mosaicBlock, regionBounds, sourceRect, type Rect } from './effects'
import type { RegionShape, RegionStyle } from './model'
import { largestSize, motionExpression, motionImageSize, rotates, simplifyKeys, validMotion, type Motion } from './motion'

export const MAX_VIDEO_REGIONS = 16
export const MAX_LAYER_BYTES = 64 * 1024 * 1024
export const MAX_MASK_BYTES = 16 * 1024 * 1024
export const MAX_MOVING_STICKERS = 16
export const MAX_STICKER_IMAGE_BYTES = 32 * 1024 * 1024
/** Frame rate of the looped mask/sticker image of a moving item (its size is recomputed on each of these frames). */
export const MOTION_RATE = 60
/**
 * A blur area in video display pixels. With `motion` (video pixels, source seconds) it follows the keys and its
 * own x/y/size are ignored; its mask is then the bare shape at motionImageSize, which ffmpeg scales every frame.
 */
export interface VideoRegion { x: number; y: number; width: number; height: number; rotation: number; style: RegionStyle; strength: number; shape: RegionShape; motion?: Motion }
/** A sticker that moves: its image at motionImageSize (unrotated) and its keys in video pixels. */
export interface MovingSticker { image: Uint8Array; motion: Motion }
/** What the renderer sends with a GIF/MP4 request. Masks follow the order of the regions; still stickers share `layer`. */
export interface VideoOverlayRequest { regions: VideoRegion[]; masks: Uint8Array[]; layer: Uint8Array | null; stickers: MovingSticker[] }
interface Size { width: number; height: number }
/** The video for checks; without `duration` (renderer side before saving) moving items are not accepted. */
type VideoLimits = Size & { duration?: number }

const REGION_KEYS = ['height', 'rotation', 'shape', 'strength', 'style', 'width', 'x', 'y']
export function validVideoRegion(value: unknown, video: VideoLimits): value is VideoRegion {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  const keys = Object.keys(item).filter(key => key !== 'motion' || item.motion !== undefined).sort()
  if (keys.join() !== (('motion' in item && item.motion !== undefined) ? [...REGION_KEYS, 'motion'].sort() : REGION_KEYS).join()) return false
  if (item.motion !== undefined && (video.duration === undefined || !validMotion(item.motion, { ...video, duration: video.duration }))) return false
  if (![item.x, item.y, item.width, item.height, item.rotation].every(v => typeof v === 'number' && Number.isFinite(v))) return false
  const region = item as unknown as VideoRegion
  return region.width >= 1 && region.height >= 1 && region.width <= video.width * 4 && region.height <= video.height * 4
    && Math.abs(region.x) <= video.width * 4 && Math.abs(region.y) <= video.height * 4 && Math.abs(region.rotation) <= 36000
    && (region.style === 'blur' || region.style === 'mosaic') && (region.shape === 'ellipse' || region.shape === 'rect')
    && Number.isInteger(region.strength) && region.strength >= 1 && region.strength <= 100
    && (!!region.motion || !!regionBounds(region, video.width, video.height))
}
/** Shape check of the request before main reads the PNGs (sizes are checked against the decoded headers). */
export function validOverlayRequest(value: unknown, video?: VideoLimits): value is VideoOverlayRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  if (Object.keys(item).sort().join() !== 'layer,masks,regions,stickers' || !Array.isArray(item.regions) || !Array.isArray(item.masks) || !Array.isArray(item.stickers)) return false
  if (item.regions.length > MAX_VIDEO_REGIONS || item.masks.length !== item.regions.length || item.stickers.length > MAX_MOVING_STICKERS) return false
  if (!item.masks.every(mask => mask instanceof Uint8Array && mask.byteLength <= MAX_MASK_BYTES)) return false
  if (item.layer !== null && !(item.layer instanceof Uint8Array && item.layer.byteLength <= MAX_LAYER_BYTES)) return false
  if (!item.stickers.every(sticker => !!sticker && typeof sticker === 'object' && !Array.isArray(sticker) && Object.keys(sticker).sort().join() === 'image,motion'
    && (sticker as MovingSticker).image instanceof Uint8Array && (sticker as MovingSticker).image.byteLength <= MAX_STICKER_IMAGE_BYTES)) return false
  if (!item.regions.length && item.layer === null && !item.stickers.length) return false
  if (!video) return true
  return item.regions.every(region => validVideoRegion(region, video))
    && (item.stickers as MovingSticker[]).every(sticker => video.duration !== undefined && validMotion(sticker.motion, { ...video, duration: video.duration }))
}
/** Width and height from a PNG's IHDR, or null when the bytes are not a PNG. */
export function pngSize(bytes: Uint8Array): Size | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (bytes.length < 33 || signature.some((value, i) => bytes[i] !== value) || String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}
/** The mask PNG of a still region covers exactly its bounds (whole pixels, clipped to the video). */
export const maskBounds = (region: VideoRegion, video: Size): Rect => regionBounds(region, video.width, video.height)!
/** Size of the mask PNG main expects for a region: its bounds, or for a moving region the bare shape. */
export const maskSize = (region: VideoRegion, video: Size): Size => region.motion ? motionImageSize(region.motion) : maskBounds(region, video)

/** The blur/mosaic of one area, as ffmpeg filters on the crop of its source rectangle. Strength follows the photo editor. */
function effect(region: VideoRegion, source: Rect) {
  if (region.style === 'blur') return `gblur=sigma=${blurSigma(region).toFixed(2)}`
  // Block grid anchored at the video origin like the photo editor: the source rectangle starts on a block edge.
  const block = mosaicBlock(region)
  return `scale=${Math.ceil(source.width / block)}:${Math.ceil(source.height / block)}:flags=area,scale=${source.width}:${source.height}:flags=neighbor`
}
const quote = (expression: string) => `'${expression}'`
const shownBetween = (motion: Motion, start: number) => `enable='between(t,${(motion.from - start).toFixed(3)},${(motion.to - start).toFixed(3)})'`
/** Expressions of a motion over the clip time t (keys thinned to half-pixel accuracy first). */
function expressions(motion: Motion, start: number) {
  const keys = simplifyKeys(motion.keys)
  const field = (name: 'x' | 'y' | 'width' | 'height' | 'rotation') => motionExpression(keys, name, start)
  return { x: field('x'), y: field('y'), width: field('width'), height: field('height'), rotation: field('rotation') }
}
/** The image of a moving item scaled (and turned) to its size at each frame of its looped input. */
function sizeChain(motion: Motion, e: ReturnType<typeof expressions>, fill: string) {
  const size = largestSize(motion), side = Math.ceil(Math.hypot(size.width, size.height))
  return `scale=w=${quote(`max(1,${e.width})`)}:h=${quote(`max(1,${e.height})`)}:eval=frame`
    + (rotates(motion) ? `,rotate=a=${quote(`(${e.rotation})*PI/180`)}:ow=${side}:oh=${side}:c=${fill}` : '')
}
/**
 * Box that a moving region's effect is computed in: its largest (turned) extent plus what the effect needs around
 * it, at most the video. Strength follows its largest size, so the blur/mosaic stays the same while it moves.
 */
export function movingBox(region: VideoRegion & { motion: Motion }, video: Size) {
  const size = largestSize(region.motion), side = Math.hypot(size.width, size.height)
  const extent = rotates(region.motion) ? { width: side, height: side } : size
  const effect = { ...size, strength: region.strength }
  if (region.style === 'blur') {
    const pad = Math.ceil(blurSigma(effect) * 3)
    return { width: Math.min(video.width, Math.ceil(extent.width) + 2 * pad), height: Math.min(video.height, Math.ceil(extent.height) + 2 * pad), filter: `gblur=sigma=${blurSigma(effect).toFixed(2)}` }
  }
  const block = mosaicBlock(effect)
  const width = Math.min(video.width, Math.ceil(extent.width / block) * block), height = Math.min(video.height, Math.ceil(extent.height / block) * block)
  return { width, height, filter: `scale=${Math.ceil(width / block)}:${Math.ceil(height / block)}:flags=area,scale=${width}:${height}:flags=neighbor` }
}
/**
 * One moving region: the box around it is cropped where the region is on each frame (kept inside the video),
 * blurred or pixelated, cut to the shape (the looped mask scaled to the region's size, placed at the region's
 * centre inside the box) and laid back, only while the region is shown.
 */
function movingRegion(region: VideoRegion & { motion: Motion }, video: Size, mask: number, start: number, i: number, from: string, to: string) {
  const e = expressions(region.motion, start), box = movingBox(region, video)
  const left = `clip(${e.x}-${box.width / 2},0,${video.width - box.width})`, top = `clip(${e.y}-${box.height / 2},0,${video.height - box.height})`
  return [`[${from}]split[ov_b${i}][ov_r${i}]`,
    `[ov_r${i}]crop=w=${box.width}:h=${box.height}:x=${quote(left)}:y=${quote(top)},split[ov_c${i}][ov_g${i}]`,
    `[ov_c${i}]${box.filter},format=rgba[ov_e${i}]`,
    `[ov_g${i}]drawbox=c=black:t=fill[ov_k${i}]`,
    `[${mask}:v]format=gray,${sizeChain(region.motion, e, 'black')}[ov_s${i}]`,
    `[ov_k${i}][ov_s${i}]overlay=x=${quote(`${e.x}-${left}-overlay_w/2`)}:y=${quote(`${e.y}-${top}-overlay_h/2`)}:format=rgb:shortest=1,format=gray[ov_m${i}]`,
    `[ov_e${i}][ov_m${i}]alphamerge[ov_a${i}]`,
    `[ov_b${i}][ov_a${i}]overlay=x=${quote(left)}:y=${quote(top)}:format=rgb:${shownBetween(region.motion, start)}[${to}]`]
}
/** One moving sticker: its looped image scaled and turned per frame, centred on the keys while shown. */
function movingSticker(motion: Motion, input: number, start: number, j: number, from: string, to: string) {
  const e = expressions(motion, start)
  return [`[${input}:v]format=rgba,${sizeChain(motion, e, 'none')}[ov_t${j}]`,
    `[${from}][ov_t${j}]overlay=x=${quote(`${e.x}-overlay_w/2`)}:y=${quote(`${e.y}-overlay_h/2`)}:format=rgb:shortest=1:${shownBetween(motion, start)}[${to}]`]
}
/**
 * Filter-graph text from label [from] to [to] (RGB frames at the full video size): each region in order, then the
 * still-sticker layer, then the moving stickers. Inputs are ffmpeg input numbers; `start` is where the clip begins
 * in the source (moving items' keys are in source seconds). Labels start with ov_ and are unique.
 */
export function overlayGraph(regions: VideoRegion[], video: Size, inputs: { layer: number | null; masks: number[]; stickers?: number[] }, from: string, to: string, moving: { start: number; stickers: Motion[] } = { start: 0, stickers: [] }): string {
  const parts: string[] = []
  let current = from
  regions.forEach((region, i) => {
    if (region.motion) {
      parts.push(...movingRegion(region as VideoRegion & { motion: Motion }, video, inputs.masks[i], moving.start, i, current, `ov_${i + 1}`))
      current = `ov_${i + 1}`
      return
    }
    const bounds = maskBounds(region, video)
    const source = sourceRect({ ...region, id: '' }, bounds, video.width, video.height)
    const next = `ov_${i + 1}`
    parts.push(`[${current}]split[ov_b${i}][ov_r${i}]`,
      `[ov_r${i}]crop=${source.width}:${source.height}:${source.x}:${source.y},${effect(region, source)},crop=${bounds.width}:${bounds.height}:${bounds.x - source.x}:${bounds.y - source.y},format=rgba[ov_e${i}]`,
      `[${inputs.masks[i]}:v]format=gray[ov_m${i}]`,
      `[ov_e${i}][ov_m${i}]alphamerge[ov_a${i}]`,
      `[ov_b${i}][ov_a${i}]overlay=${bounds.x}:${bounds.y}:format=rgb[${next}]`)
    current = next
  })
  if (inputs.layer !== null) { parts.push(`[${inputs.layer}:v]format=rgba[ov_l]`, `[${current}][ov_l]overlay=0:0:format=rgb[ov_ls]`); current = 'ov_ls' }
  moving.stickers.forEach((motion, j) => { parts.push(...movingSticker(motion, inputs.stickers![j], moving.start, j, current, `ov_m_${j + 1}`)); current = `ov_m_${j + 1}` })
  parts.push(`[${current}]null[${to}]`)
  return parts.join(';')
}
/** Files written by main for one export, in ffmpeg input order after the video (layer, masks, moving stickers). */
export interface OverlayFiles { regions: VideoRegion[]; layer: string | null; masks: string[]; stickers?: { path: string; motion: Motion }[]; start?: number }
export const hasMotion = (files: OverlayFiles | undefined) => !!files && (files.regions.some(region => region.motion) || !!files.stickers?.length)
/**
 * `-f png_pipe` reads the file as one PNG (the image2 demuxer would treat % in a path as a frame pattern).
 * The image of a moving item repeats forever at MOTION_RATE so its size can change every frame; the overlays
 * that use it end with the video (shortest=1).
 */
export function overlayInputs(files: OverlayFiles | undefined): { args: string[]; layer: number | null; masks: number[]; stickers: number[] } {
  if (!files) return { args: [], layer: null, masks: [], stickers: [] }
  const still = (path: string) => ['-f', 'png_pipe', '-i', path]
  const looped = (path: string) => ['-stream_loop', '-1', '-framerate', String(MOTION_RATE), '-f', 'png_pipe', '-i', path]
  const first = files.layer ? 2 : 1, stickers = files.stickers ?? []
  return {
    args: [...(files.layer ? still(files.layer) : []), ...files.masks.flatMap((path, i) => files.regions[i].motion ? looped(path) : still(path)), ...stickers.flatMap(item => looped(item.path))],
    layer: files.layer ? 1 : null,
    masks: files.masks.map((_, i) => first + i),
    stickers: stickers.map((_, j) => first + files.masks.length + j)
  }
}
/** ffmpeg major version from `ffmpeg -version`'s first line; null for git builds (dated or N-…), which are recent. */
export function ffmpegMajor(version: string | null): number | null {
  const found = /^ffmpeg version n?(\d+)\.\d/.exec(version ?? '')
  return found ? Number(found[1]) : null
}
/**
 * Moves the -filter_complex text into a file: moving items' expressions can pass Windows' 32,767-character command
 * line. ffmpeg 7+ reads it with `-/filter_complex`; older ones with `-filter_complex_script`.
 */
export function graphFromFile(args: string[], path: string, version: string | null): { args: string[]; graph: string } {
  const i = args.indexOf('-filter_complex')
  if (i < 0) throw new Error('filter graph missing')
  const major = ffmpegMajor(version)
  return { args: [...args.slice(0, i), major !== null && major < 7 ? '-filter_complex_script' : '-/filter_complex', path, ...args.slice(i + 2)], graph: args[i + 1] }
}
