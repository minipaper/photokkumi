/**
 * 동영상 가리기·스티커 in the renderer. Items are edited on the preview frame (preview pixels, the same Scene model
 * as photos) and turned into video display pixels only when saving: region numbers, one mask PNG per region and
 * one transparent sticker layer at the full video size (src/shared/video-overlay.ts explains what ffmpeg does).
 */
import type { Scene } from '../shared/scene'
import type { BlurRegion } from '../shared/model'
import { MAX_MOVING_STICKERS, maskBounds, validVideoRegion, type MovingSticker, type VideoOverlayRequest, type VideoRegion } from '../shared/video-overlay'
import { largestSize, motionImageSize, sceneAt, scaleMotion, type Motion } from '../shared/motion'
import { buildRegionPatch, regionPath } from './regions'

interface Size { width: number; height: number }
type Assets = ReadonlyMap<string, { bitmap: ImageBitmap }>

/** Keys in video pixels, shown span inside the clip. */
function videoMotion(motion: Motion, frame: Size, video: Size & { duration: number }): Motion {
  const scaled = scaleMotion(motion, video.width / frame.width, video.height / frame.height)
  return { ...scaled, from: Math.max(0, Math.min(motion.from, video.duration)), to: Math.max(0, Math.min(motion.to, video.duration)) }
}
/** Preview → video pixels. The preview is the video scaled to 640px wide (height rounded to even), so x and y scale apart. */
export function toVideoRegion(region: BlurRegion, frame: Size, video: Size & { duration?: number }): VideoRegion {
  const kx = video.width / frame.width, ky = video.height / frame.height
  const still: VideoRegion = { x: region.x * kx, y: region.y * ky, width: region.width * kx, height: region.height * ky, rotation: region.rotation, style: region.style, strength: region.strength, shape: region.shape ?? 'ellipse' }
  return region.motion && video.duration !== undefined ? { ...still, motion: videoMotion(region.motion, frame, { ...video, duration: video.duration }) } : still
}
async function pngBytes(canvas: OffscreenCanvas) {
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
}
/** Still stickers first, then moving ones: the export lays the moving stickers over the still layer. */
const drawOrder = (scene: Scene) => [...scene.stickers].sort((a, b) => Number(!!a.motion) - Number(!!b.motion) || a.zOrder - b.zOrder)
function drawStickers(context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, scene: Scene, assets: Assets) {
  for (const placement of drawOrder(scene)) {
    const sticker = assets.get(placement.assetId)?.bitmap
    if (!sticker) throw new Error('스티커 이미지가 없습니다.')
    context.save()
    context.translate(placement.x, placement.y)
    context.rotate(placement.rotation * Math.PI / 180)
    context.drawImage(sticker, -placement.width / 2, -placement.height / 2, placement.width, placement.height)
    context.restore()
  }
}
/**
 * What to send with the export, or null when nothing is placed. Still regions entirely outside the video are
 * skipped. A moving item sends its bare shape/image at its largest size and its keys in video pixels.
 */
export async function overlayRequest(scene: Scene, frame: Size, video: Size & { duration: number }, assets: Assets): Promise<VideoOverlayRequest | null> {
  const regions = scene.regions.map(region => toVideoRegion(region, frame, video)).filter(region => validVideoRegion(region, video))
  const still = scene.stickers.filter(item => !item.motion), moving = drawOrder(scene).filter(item => item.motion)
  if (!regions.length && !scene.stickers.length) return null
  if (moving.length > MAX_MOVING_STICKERS) throw new Error(`움직이는 스티커는 ${MAX_MOVING_STICKERS}개까지 넣을 수 있습니다.`)
  const masks: Uint8Array[] = []
  for (const region of regions) {
    if (region.motion) {
      const size = motionImageSize(region.motion)
      const canvas = new OffscreenCanvas(size.width, size.height)
      const context = canvas.getContext('2d')
      if (!context) throw new Error('가림 모양을 만들 수 없습니다.')
      context.fillStyle = '#000'; context.fillRect(0, 0, size.width, size.height)
      regionPath(context, { id: '', x: size.width / 2, y: size.height / 2, width: size.width, height: size.height, rotation: 0, style: region.style, strength: region.strength, shape: region.shape })
      context.fillStyle = '#fff'; context.fill()
      masks.push(await pngBytes(canvas))
      continue
    }
    // White = hidden. Drawn with the same path as the photo editor, so edges are anti-aliased the same way.
    const bounds = maskBounds(region, video)
    const canvas = new OffscreenCanvas(bounds.width, bounds.height)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('가림 모양을 만들 수 없습니다.')
    context.fillStyle = '#000'; context.fillRect(0, 0, bounds.width, bounds.height)
    context.translate(-bounds.x, -bounds.y)
    regionPath(context, { ...region, id: '' })
    context.fillStyle = '#fff'; context.fill()
    masks.push(await pngBytes(canvas))
  }
  const stickers: MovingSticker[] = []
  for (const item of moving) {
    const motion = videoMotion(item.motion!, frame, video), size = motionImageSize(motion)
    const bitmap = assets.get(item.assetId)?.bitmap
    if (!bitmap) throw new Error('스티커 이미지가 없습니다.')
    const canvas = new OffscreenCanvas(size.width, size.height)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('스티커 이미지를 만들 수 없습니다.')
    context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, size.width, size.height)
    stickers.push({ image: await pngBytes(canvas), motion })
  }
  let layer: Uint8Array | null = null
  if (still.length) {
    const canvas = new OffscreenCanvas(video.width, video.height)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('스티커 층을 만들 수 없습니다.')
    context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high'
    context.scale(video.width / frame.width, video.height / frame.height)
    drawStickers(context, { ...scene, stickers: still }, assets)
    layer = await pngBytes(canvas)
    canvas.width = 0; canvas.height = 0
  }
  return { regions, masks, layer, stickers }
}
/**
 * The items as shown on the frame at time t (moving ones at their interpolated place, hidden outside their span).
 * A moving region's strength is scaled so its blocks/blur match the export, which uses its largest size throughout.
 */
export function sceneForFrame(scene: Scene, t: number): Scene {
  const at = sceneAt(scene, t)
  return { ...at, regions: at.regions.map(region => {
    if (!region.motion) return region
    const big = largestSize(region.motion)
    return { ...region, strength: region.strength * Math.min(big.width, big.height) / Math.max(1e-6, Math.min(region.width, region.height)) }
  }) }
}
/** Read-only preview of the placed items over the current frame (the 저장 tab), drawn into a frame-sized canvas. */
export function drawOverlayPreview(canvas: HTMLCanvasElement, frame: ImageBitmap, scene: Scene, assets: Assets) {
  if (canvas.width !== frame.width || canvas.height !== frame.height) { canvas.width = frame.width; canvas.height = frame.height }
  const context = canvas.getContext('2d')
  if (!context) return
  context.clearRect(0, 0, canvas.width, canvas.height)
  for (const region of scene.regions) {
    const patch = buildRegionPatch(frame, region)
    if (!patch) continue
    context.save()
    regionPath(context, region); context.clip()
    context.drawImage(patch.canvas, patch.bounds.x, patch.bounds.y)
    context.restore()
    patch.canvas.width = 0; patch.canvas.height = 0
  }
  drawStickers(context, scene, assets)
}
