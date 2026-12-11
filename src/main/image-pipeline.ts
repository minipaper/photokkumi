import { clipboard, ClipboardItem, nativeImage } from 'electron'
import { imageSize } from 'image-size'
import { orientThumbnail } from '../shared/thumbnail'
import { extractIccProfile, inspectImage, inspectPhotoInput, MAX_FILE_BYTES, MAX_INPUT_PIXELS, MAX_INPUT_SIDE, MAX_OUTPUT_BYTES, MAX_PIXELS, MAX_SIDE, orientBitmap } from './images'
import { extractJpegThumbnail, resolveEmbeddedThumbnailOrientation } from './exif'
import { fitPixels, type HeicWorkerPool, withIccProfile } from './heic'
import { validCopyImageRequest } from './security'

/** Re-encodes an incoming PNG buffer through nativeImage so only verified decoded pixels survive. */
export function normalizePng(bytes: Uint8Array): Buffer {
  const image = nativeImage.createFromBuffer(Buffer.from(bytes))
  if (image.isEmpty()) throw new Error('PNG를 디코딩할 수 없습니다.')
  return image.toPNG()
}

/** Downscales a decoded nativeImage to ≤120px and applies EXIF orientation when needed (fast 'good' filter for thumbnails). */
export function thumbnailFromImage(image: Electron.NativeImage, orientation: number): string {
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
export function thumbnailFromBytes(bytes: Buffer): string {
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
export async function inspectHeicPhoto(heicPool: HeicWorkerPool, bytes: Uint8Array) {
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
export async function convertHeic(heicPool: HeicWorkerPool, bytes: Uint8Array): Promise<{ bytes: Buffer; downscaled: boolean; thumbnail: string }> {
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
export function downscalePhoto(bytes: Uint8Array): Buffer {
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

/** Validates, decodes, re-encodes, and writes a PNG image to the system clipboard. */
export async function copyImageToClipboard(png: Uint8Array): Promise<null> {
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

/** Builds a sortable filename for a pasted clipboard image (e.g. 클립보드_20261206_171500.png). */
export function clipboardPhotoName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `클립보드_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.png`
}

const CLIPBOARD_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/bmp'] as const

/** Reads an image from the OS clipboard, validates pixel/byte bounds, downscales >16MP to ≤16MP, and returns clean PNG bytes. */
export async function readClipboardPhotoBytes(limitToOutputSize = false): Promise<{ name: string; bytes: Buffer }> {
  const items = await clipboard.read()
  let raw: Buffer | null = null
  for (const item of items) {
    const matched = CLIPBOARD_IMAGE_TYPES.find(type => item.types.includes(type))
    if (!matched) continue
    const blob = await item.getType(matched)
    if (blob.size <= 0) continue
    if (blob.size > MAX_OUTPUT_BYTES) throw new Error('클립보드 이미지 파일 크기 제한을 초과했습니다.')
    raw = Buffer.from(await blob.arrayBuffer())
    break
  }
  if (!raw || !raw.length) throw new Error('클립보드에 이미지가 없습니다. 스크린샷이나 이미지를 복사한 뒤 Ctrl+V를 누르세요.')
  if (limitToOutputSize) {
    let info: ReturnType<typeof imageSize>
    try { info = imageSize(raw) }
    catch { throw new Error('클립보드 이미지를 읽지 못했습니다.') }
    if (!info.type || !['png', 'jpg', 'bmp'].includes(info.type)) throw new Error('지원하지 않는 클립보드 이미지 형식입니다.')
    if (!info.width || !info.height || info.width > MAX_SIDE || info.height > MAX_SIDE || info.width * info.height > MAX_PIXELS) {
      throw new Error('클립보드 이미지 해상도가 지원 한도를 초과했습니다.')
    }
  }
  const image = nativeImage.createFromBuffer(raw)
  if (image.isEmpty()) throw new Error('클립보드 이미지를 읽지 못했습니다.')
  const size = image.getSize()
  if (!size.width || !size.height || size.width > MAX_INPUT_SIDE || size.height > MAX_INPUT_SIDE || size.width * size.height > MAX_INPUT_PIXELS) {
    throw new Error('클립보드 이미지 해상도가 지원 한도를 초과했습니다.')
  }
  const fitted = fitPixels(size.width, size.height, MAX_PIXELS, MAX_SIDE)
  if (limitToOutputSize && (fitted.width !== size.width || fitted.height !== size.height)) {
    throw new Error('클립보드 이미지 해상도가 지원 한도를 초과했습니다.')
  }
  const target = fitted.width !== size.width || fitted.height !== size.height ? image.resize({ ...fitted, quality: 'best' }) : image
  if (target.isEmpty()) throw new Error('클립보드 이미지를 읽지 못했습니다.')
  const bytes = target.toPNG()
  if (!bytes.length || bytes.length > MAX_FILE_BYTES) throw new Error('클립보드 이미지 파일 크기 제한을 초과했습니다.')
  return { name: clipboardPhotoName(), bytes }
}
