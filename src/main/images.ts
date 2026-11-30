import { inflateSync } from 'node:zlib'
import { imageSize } from 'image-size'
import type { AssetKind } from '../shared/model'

export const MAX_FILE_BYTES = 32 * 1024 * 1024
export const MAX_OUTPUT_BYTES = 80 * 1024 * 1024
export const MAX_PIXELS = 16_000_000
export const MAX_SIDE = 8192
/** Input photo decode limits shared with HEIC (e.g. 48–50MP phone JPG/PNG; shrunk to ≤16MP working copy). */
export const MAX_INPUT_PIXELS = 50_000_000
export const MAX_INPUT_SIDE = 16384
export const MAX_STICKER_PIXELS = 4_000_000

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const MAX_ICC_BYTES = 4 * 1024 * 1024

function detectFormat(bytes: Uint8Array, kind: AssetKind, output: boolean): 'image/png' | 'image/jpeg' {
  if (!bytes.length || bytes.length > (output ? MAX_OUTPUT_BYTES : MAX_FILE_BYTES)) {
    throw new Error('이미지 파일 크기 제한을 초과했습니다.')
  }
  const png = bytes.length >= 8 && Buffer.from(bytes.subarray(0, 8)).equals(PNG_SIGNATURE)
  const jpeg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  if (!png && (!jpeg || kind === 'sticker' || output)) throw new Error('사진은 JPG/PNG/HEIC, 스티커는 PNG만 지원합니다.')
  return png ? 'image/png' : 'image/jpeg'
}

export function inspectImage(bytes: Uint8Array, kind: AssetKind, output = false) {
  const mime = detectFormat(bytes, kind, output)
  let dimensions: ReturnType<typeof imageSize>
  try { dimensions = imageSize(bytes) } catch { throw new Error('이미지 헤더가 손상되었습니다.') }
  let { width, height } = dimensions
  if (!width || !height || width * height > (kind === 'sticker' ? MAX_STICKER_PIXELS : MAX_PIXELS)
    || width > MAX_SIDE || height > MAX_SIDE) throw new Error('이미지 해상도 제한을 초과했습니다.')
  if (dimensions.orientation && dimensions.orientation >= 5) [width, height] = [height, width]
  return { width, height, mime }
}

/**
 * Inspects an input JPG/PNG photo against the 50MP / 16,384px decode limit before full decoding.
 * Reports raw (unrotated) header dimensions, EXIF orientation, and whether a ≤16MP working copy is needed.
 */
export function inspectPhotoInput(bytes: Uint8Array) {
  const mime = detectFormat(bytes, 'photo', false)
  let dimensions: ReturnType<typeof imageSize>
  try { dimensions = imageSize(bytes) } catch { throw new Error('이미지 헤더가 손상되었습니다.') }
  const { width, height } = dimensions
  if (!width || !height || width * height > MAX_INPUT_PIXELS || width > MAX_INPUT_SIDE || height > MAX_INPUT_SIDE) {
    throw new Error('이미지 해상도 제한을 초과했습니다.')
  }
  const rawOrientation = dimensions.orientation
  const orientation = rawOrientation && Number.isInteger(rawOrientation) && rawOrientation >= 1 && rawOrientation <= 8 ? rawOrientation : 1
  const needsResize = width * height > MAX_PIXELS || width > MAX_SIDE || height > MAX_SIDE
  return { width, height, orientation, mime, needsResize }
}

/** Applies EXIF orientation (1–8) to a 4-byte-per-pixel bitmap (BGRA/RGBA) within the working-copy pixel limit. */
export function orientBitmap(bytes: Uint8Array, width: number, height: number, orientation: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS
    || bytes.length !== width * height * 4 || !Number.isInteger(orientation) || orientation < 1 || orientation > 8) {
    throw new Error('잘못된 비트맵입니다.')
  }
  if (orientation === 1) return { bytes, width, height }
  const rotated = orientation >= 5
  const outputWidth = rotated ? height : width
  const outputHeight = rotated ? width : height
  const output = new Uint8Array(bytes.length)
  const aligned = bytes.byteOffset % 4 === 0
  if (aligned) {
    const src = new Uint32Array(bytes.buffer, bytes.byteOffset, width * height)
    const dst = new Uint32Array(output.buffer, output.byteOffset, width * height)
    for (let y = 0; y < height; y++) {
      const rowOffset = y * width
      for (let x = 0; x < width; x++) {
        let tx = x, ty = y
        switch (orientation) {
          case 2: tx = width - 1 - x; break
          case 3: tx = width - 1 - x; ty = height - 1 - y; break
          case 4: ty = height - 1 - y; break
          case 5: tx = y; ty = x; break
          case 6: tx = height - 1 - y; ty = x; break
          case 7: tx = height - 1 - y; ty = width - 1 - x; break
          case 8: tx = y; ty = width - 1 - x; break
        }
        dst[ty * outputWidth + tx] = src[rowOffset + x]
      }
    }
  } else {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let tx = x, ty = y
      switch (orientation) {
        case 2: tx = width - 1 - x; break
        case 3: tx = width - 1 - x; ty = height - 1 - y; break
        case 4: ty = height - 1 - y; break
        case 5: tx = y; ty = x; break
        case 6: tx = height - 1 - y; ty = x; break
        case 7: tx = height - 1 - y; ty = width - 1 - x; break
        case 8: tx = y; ty = width - 1 - x; break
      }
      const from = (y * width + x) * 4
      const to = (ty * outputWidth + tx) * 4
      output[to] = bytes[from]; output[to + 1] = bytes[from + 1]; output[to + 2] = bytes[from + 2]; output[to + 3] = bytes[from + 3]
    }
  }
  return { bytes: output, width: outputWidth, height: outputHeight }
}

/** Extracts an embedded ICC profile from JPEG APP2 (ICC_PROFILE) segments or a PNG iCCP chunk; returns undefined if absent or malformed. */
export function extractIccProfile(bytes: Uint8Array): Uint8Array | undefined {
  try {
    if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return extractJpegIcc(bytes)
    if (bytes.length >= 16 && Buffer.from(bytes.subarray(0, 8)).equals(PNG_SIGNATURE)) return extractPngIcc(bytes)
    return undefined
  } catch {
    return undefined
  }
}

const ICC_SIG = Buffer.from('ICC_PROFILE\0', 'latin1')

function extractJpegIcc(bytes: Uint8Array): Uint8Array | undefined {
  let offset = 2
  let segments = 0
  let totalCount = 0
  let totalBytes = 0
  const chunks = new Map<number, Uint8Array>()
  while (offset + 1 < bytes.length && segments < 512) {
    if (bytes[offset] !== 0xff) break
    while (offset < bytes.length && bytes[offset] === 0xff) offset++
    if (offset >= bytes.length) break
    const marker = bytes[offset++]
    if (marker === 0xd9 || marker === 0xda) break
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
    if (offset + 2 > bytes.length) break
    const length = (bytes[offset] << 8) | bytes[offset + 1]
    if (length < 2 || offset + length > bytes.length) break
    segments++
    if (marker === 0xe2 && length >= 16) {
      const start = offset + 2
      if (Buffer.from(bytes.subarray(start, start + 12)).equals(ICC_SIG)) {
        const seq = bytes[start + 12]
        const count = bytes[start + 13]
        if (seq >= 1 && count >= 1 && seq <= count && (totalCount === 0 || totalCount === count)) {
          totalCount = count
          const data = bytes.subarray(start + 14, offset + length)
          if (!chunks.has(seq)) {
            totalBytes += data.length
            if (totalBytes > MAX_ICC_BYTES) return undefined
            chunks.set(seq, data)
          }
        }
      }
    }
    offset += length
  }
  if (!totalCount || chunks.size !== totalCount) return undefined
  const ordered: Uint8Array[] = []
  for (let i = 1; i <= totalCount; i++) {
    const part = chunks.get(i)
    if (!part) return undefined
    ordered.push(part)
  }
  return Buffer.concat(ordered)
}

function extractPngIcc(bytes: Uint8Array): Uint8Array | undefined {
  let offset = 8
  let chunks = 0
  while (offset + 12 <= bytes.length && chunks < 256) {
    const length = ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7])
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > bytes.length) break
    chunks++
    if (type === 'IDAT' || type === 'IEND') break
    if (type === 'iCCP' && length > 2) {
      let nul = dataStart
      const maxName = Math.min(dataStart + 80, dataEnd)
      while (nul < maxName && bytes[nul] !== 0) nul++
      if (nul < dataEnd - 2 && bytes[nul] === 0 && bytes[nul + 1] === 0) {
        const inflated = inflateSync(bytes.subarray(nul + 2, dataEnd), { maxOutputLength: MAX_ICC_BYTES })
        return inflated.length ? inflated : undefined
      }
    }
    offset = dataEnd + 4
  }
  return undefined
}
