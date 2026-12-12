import { encodePng } from './export'
import type { StudioColor, StudioSceneId } from '../shared/ai-studio'
import { flattenedSize, type Quad } from '../shared/homography'
import type { IllustSize } from '../shared/illust-compose'
import { cropWindow, type StudioCrop } from '../shared/studio-crop'
import { COUNTERS, COUNTER_LINE, SCENE_BASE, SKETCH, backdrop, hasPodium, podiumFor, productRect, type StudioSubject } from '../shared/studio-scene'
import type { StudioWorkerReply, StudioWorkerRequest } from './studio-worker'

/** Photos are used at canvas size (1600 px) at most, so a large photo is kept smaller to save memory. */
const PHOTO_MAX_SIDE = 2400

export interface StudioProduct { name: string; bitmap: ImageBitmap }
export interface ProductSetup { sceneId: StudioSceneId; color: StudioColor; scale: number }
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

function paint(size: IllustSize, draw: (context: OffscreenCanvasRenderingContext2D) => void): ImageBitmap {
  const canvas = new OffscreenCanvas(size.width, size.height)
  const context = canvas.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  draw(context)
  return canvas.transferToImageBitmap()
}

/** Takes over `bitmap`: returns it, or a smaller copy. */
export function boundedPhoto(bitmap: ImageBitmap): ImageBitmap {
  const scale = PHOTO_MAX_SIDE / Math.max(bitmap.width, bitmap.height)
  if (scale >= 1) return bitmap
  try { return resized(bitmap, { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) }) } finally { bitmap.close() }
}
/** `trim`: share of every side left out. */
export const resized = (bitmap: ImageBitmap, size: IllustSize, trim = 0) => paint(size, context =>
  context.drawImage(bitmap, bitmap.width * trim, bitmap.height * trim, bitmap.width * (1 - trim * 2), bitmap.height * (1 - trim * 2), 0, 0, size.width, size.height))

export function drawPhoto(context: Context, photo: ImageBitmap, crop: StudioCrop, size: IllustSize) {
  const from = cropWindow(photo, size, crop)
  // JPG photos are opaque; a transparent PNG gets paper white, as in every other JPG path.
  context.fillStyle = '#fff'
  context.fillRect(0, 0, size.width, size.height)
  context.imageSmoothingQuality = 'high'
  context.drawImage(photo, from.x, from.y, from.width, from.height, 0, 0, size.width, size.height)
}
export const photoInput = (photo: ImageBitmap, crop: StudioCrop, size: IllustSize) => paint(size, context => drawPhoto(context, photo, crop, size))

/** The rough set the AI turns into a real one, with the product standing in its place. */
export function drawProduct(context: Context, product: ImageBitmap, { sceneId, scale }: ProductSetup, subject: StudioSubject, size: IllustSize) {
  const { width, height } = size, rect = productRect(product, size, sceneId, subject, scale)
  context.fillStyle = backdrop(sceneId)
  context.fillRect(0, 0, width, height)
  const counter = COUNTERS[sceneId]
  if (counter) {
    context.fillStyle = counter.top
    context.fillRect(0, height * COUNTER_LINE, width, height * (1 - COUNTER_LINE))
  }
  if (hasPodium(sceneId)) {
    const floor = height * (SCENE_BASE + SKETCH.floorLine), { cx, top, rx, ry, depth } = podiumFor(rect, size)
    const ellipse = (y: number) => { context.beginPath(); context.ellipse(cx, y, rx, ry, 0, 0, Math.PI * 2); context.fill() }
    context.fillStyle = SKETCH.floor
    context.fillRect(0, floor, width, height - floor)
    context.fillStyle = SKETCH.podiumSide
    ellipse(top + depth)
    context.fillRect(cx - rx, top, rx * 2, depth)
    context.fillStyle = SKETCH.podiumTop
    ellipse(top)
  }
  context.imageSmoothingQuality = 'high'
  context.drawImage(product, rect.x, rect.y, rect.width, rect.height)
}
export const productInput = (product: ImageBitmap, setup: ProductSetup, subject: StudioSubject, size: IllustSize) =>
  paint(size, context => drawProduct(context, product, setup, subject, size))

/** A finished picture kept as PNG: only the one on screen is unpacked, so any number of results fits in memory. */
export interface PackedPicture { blob: Blob; width: number; height: number }
export async function packPicture(bitmap: ImageBitmap): Promise<PackedPicture> {
  const { width, height } = bitmap, png = await encodePng(await createImageBitmap(bitmap))
  return { blob: new Blob([png.buffer as ArrayBuffer], { type: 'image/png' }), width, height }
}
export const unpackPicture = ({ blob }: PackedPicture) => createImageBitmap(blob)

/** Runs one job in its own worker; aborting ends the worker. */
function work(request: StudioWorkerRequest, transfer: Transferable[], signal?: AbortSignal): Promise<ImageBitmap | null> {
  const worker = new Worker(new URL('./studio-worker.ts', import.meta.url), { type: 'module' })
  return new Promise<ImageBitmap | null>((resolve, reject) => {
    const fail = () => reject(new Error('이미지를 처리하지 못했습니다. 사진 크기를 줄여 다시 시도하세요.'))
    worker.onmessage = ({ data }: MessageEvent<StudioWorkerReply>) => { if (data.ok) resolve(data.bitmap ?? null); else fail() }
    worker.onerror = fail
    signal?.addEventListener('abort', () => resolve(null), { once: true })
    worker.postMessage(request, transfer)
  }).finally(() => worker.terminate())
}

/** Flattened book cover; takes over `photo`. Quad corners are photo pixels. */
export async function flattenPhoto(photo: ImageBitmap, quad: Quad): Promise<ImageBitmap> {
  const bitmap = await work({ kind: 'flatten', photo, quad, size: flattenedSize(quad) }, [photo])
  if (!bitmap) throw new Error('이미지를 처리하지 못했습니다.')
  return bitmap
}

/** The finished picture, or null when the AI moved the product (or the job was aborted). Takes over `scene`. */
export function composeProduct(scene: ImageBitmap, product: ImageBitmap, setup: ProductSetup, subject: StudioSubject, size: IllustSize, signal: AbortSignal) {
  const rect = productRect(product, scene, setup.sceneId, subject, setup.scale)
  return work({ kind: 'compose', scene, product, rect, subject, size }, [scene], signal)
}

/** The edited picture at the size of `photo`, or null when the AI changed nothing (or the job was aborted). Takes over `scene`. */
export const composeEdit = (scene: ImageBitmap, photo: ImageBitmap, signal: AbortSignal) => work({ kind: 'patch', scene, photo }, [scene], signal)
