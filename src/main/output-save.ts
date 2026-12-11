import { nativeImage } from 'electron'
import { realpath } from 'node:fs/promises'
import { basename } from 'node:path'
import type { SaveReceipt, SaveRequest } from '../shared/model'
import { inspectImage, MAX_OUTPUT_BYTES } from './images'
import { saveUnique, SaveCleanupError } from './files'
import { validSaveRequest } from './security'
import { outputSize } from '../shared/output'
import { validCropRect } from '../shared/crop'
import { turnedSize } from '../shared/turn'
import { frameLayout } from '../shared/frame'
import { validThumbSaveRequest, type ThumbSaveRequest } from '../shared/shapes'
import { THUMB_SIZES_LABEL, validThumbOutputSize } from '../shared/thumb-ratio'
import { COLLAGE_JPEG_QUALITY, validCollageSaveRequest, type CollageSaveRequest } from '../shared/collage'
import { safeInfoCardName, validInfoCardSaveRequest, type InfoCardSaveRequest } from '../shared/info-card'
import type { MakerRequest, MakerSaveReceipt } from '../shared/sticker-maker'
import type { PhotoStore } from './photos'
import { validIllustOutputSize, type IllustSaveRequest } from '../shared/illust-compose'

export interface OutputSaveContext {
  photos: PhotoStore
  getOutputDirectory(): string | null
  setOutputDirectory(path: string): void
  pickOutputDirectory(title: string): Promise<string | null>
}

async function resolveTargetDirectory(ctx: OutputSaveContext, title: string): Promise<string | null> {
  const existing = ctx.getOutputDirectory()
  if (existing) return existing
  return ctx.pickOutputDirectory(title)
}

export async function savePhotoOutput(ctx: OutputSaveContext, request: SaveRequest): Promise<SaveReceipt | null> {
  if (!validSaveRequest(request)) throw new Error('유효하지 않은 저장 요청입니다.')
  const record = ctx.photos.get(request.photoId), photo = turnedSize(record.info, request.turn)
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
  const directory = await resolveTargetDirectory(ctx, '결과를 저장할 폴더')
  if (!directory) return null
  try {
    const target = await realpath(directory)
    const name = basename(await saveUnique(target, record.info.name, encoded, request.output.format === 'jpg' ? '.jpg' : '.png'))
    ctx.setOutputDirectory(target)
    return { name, folderLabel: target }
  } catch (error) {
    if (error instanceof SaveCleanupError) throw error
    throw new Error('저장하지 못했습니다. 폴더 권한·여유 공간을 확인하세요. 편집 내용은 유지됩니다.', { cause: error })
  }
}

/** A finished thumbnail (one of the thumb-ratio.ts sizes): named after its background photo (or 썸네일), saved next to the other results, never overwriting. */
export async function saveThumbnailOutput(ctx: OutputSaveContext, request: ThumbSaveRequest): Promise<SaveReceipt | null> {
  if (!validThumbSaveRequest(request)) throw new Error('유효하지 않은 저장 요청입니다.')
  const source = request.photoId ? ctx.photos.get(request.photoId).info.name : '썸네일.png'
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
  const directory = await resolveTargetDirectory(ctx, '결과를 저장할 폴더')
  if (!directory) return null
  try {
    const target = await realpath(directory)
    const name = basename(await saveUnique(target, source, encoded, request.format === 'jpg' ? '.jpg' : '.png', '_thumb'))
    ctx.setOutputDirectory(target)
    return { name, folderLabel: target }
  } catch (error) {
    if (error instanceof SaveCleanupError) throw error
    throw new Error('저장하지 못했습니다. 폴더 권한·여유 공간을 확인하세요. 만든 썸네일은 유지됩니다.', { cause: error })
  }
}

/** 사진 합치기: a finished collage named after its first photo (<stem>_collage.jpg|png), saved next to the other results, never overwriting. */
export async function saveCollageOutput(ctx: OutputSaveContext, request: CollageSaveRequest): Promise<SaveReceipt | null> {
  if (!validCollageSaveRequest(request)) throw new Error('유효하지 않은 저장 요청입니다.')
  const source = ctx.photos.get(request.photoId).info.name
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
  const directory = await resolveTargetDirectory(ctx, '결과를 저장할 폴더')
  if (!directory) return null
  try {
    const target = await realpath(directory)
    const name = basename(await saveUnique(target, source, encoded, request.format === 'jpg' ? '.jpg' : '.png', '_collage'))
    ctx.setOutputDirectory(target)
    return { name, folderLabel: target }
  } catch (error) {
    if (error instanceof SaveCleanupError) throw error
    throw new Error('저장하지 못했습니다. 폴더 권한·여유 공간을 확인하세요. 합친 사진 설정은 유지됩니다.', { cause: error })
  }
}

export async function saveIllustOutput(ctx: OutputSaveContext, request: IllustSaveRequest): Promise<SaveReceipt | null> {
  const info = inspectImage(request.png, 'photo', true)
  if (!validIllustOutputSize(info.width, info.height)) {
    throw new Error('일러스트 콜라주 크기는 1200 × 1600, 1600 × 1600, 1600 × 1200 중 하나여야 합니다.')
  }
  const decoded = nativeImage.createFromBuffer(Buffer.from(request.png))
  const size = decoded.getSize()
  if (decoded.isEmpty() || size.width !== info.width || size.height !== info.height) throw new Error('일러스트 이미지가 손상되었습니다.')
  const extension = request.format === 'jpg' ? '.jpg' : '.png'
  const encoded = extension === '.jpg' ? decoded.toJPEG(100) : decoded.toPNG()
  if (!encoded.length || encoded.length > MAX_OUTPUT_BYTES) throw new Error('저장 이미지가 너무 큽니다.')
  const directory = await resolveTargetDirectory(ctx, '일러스트 콜라주를 저장할 폴더')
  if (!directory) return null
  try {
    const target = await realpath(directory)
    const suffix = request.kind === 'result-title' ? '_illust_result_title'
      : request.kind === 'title' ? '_illust_title'
        : request.kind === 'result' ? '_illust_result' : '_illust'
    const name = basename(await saveUnique(target, request.sourceName, encoded, extension, suffix))
    ctx.setOutputDirectory(target)
    return { name, folderLabel: target }
  } catch (error) {
    if (error instanceof SaveCleanupError) throw error
    throw new Error('일러스트 콜라주를 저장하지 못했습니다. 폴더 권한·여유 공간을 확인하세요.', { cause: error })
  }
}

/** Sticker maker PNGs: decoded and re-encoded (nothing from the incoming bytes is copied), then validated like a sticker import. */
export function encodeMakerItems(request: MakerRequest) {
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
export async function saveMakerStickersOutput(ctx: OutputSaveContext, request: MakerRequest): Promise<MakerSaveReceipt | null> {
  const items = encodeMakerItems(request)
  const directory = await resolveTargetDirectory(ctx, '스티커를 저장할 폴더')
  if (!directory) return null
  const target = await realpath(directory)
  const names: string[] = []
  try {
    for (const item of items) names.push(basename(await saveUnique(target, `${item.name}.png`, item.bytes, '.png', '')))
  } catch (error) {
    if (error instanceof SaveCleanupError) throw error
    throw new Error(`${names.length ? `${names.length}개를 저장한 뒤 ` : ''}저장하지 못했습니다. 폴더 권한·여유 공간을 확인하세요.`, { cause: error })
  }
  ctx.setOutputDirectory(target)
  return { names, folderLabel: target }
}

/** Info card PNG: decoded and re-encoded (no incoming metadata copied), saved as <name>.png without overwriting. */
export async function saveInfoCardOutput(ctx: OutputSaveContext, request: InfoCardSaveRequest): Promise<SaveReceipt | null> {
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
  const directory = await resolveTargetDirectory(ctx, '요약 카드를 저장할 폴더')
  if (!directory) return null
  try {
    const target = await realpath(directory)
    const safeName = safeInfoCardName(request.name)
    const name = basename(await saveUnique(target, `${safeName}.png`, encoded, '.png', ''))
    ctx.setOutputDirectory(target)
    return { name, folderLabel: target }
  } catch (error) {
    if (error instanceof SaveCleanupError) throw error
    throw new Error('요약 카드를 저장하지 못했습니다. 폴더 권한·여유 공간을 확인하세요.', { cause: error })
  }
}
