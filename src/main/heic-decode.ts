import libheif from 'libheif-js/wasm-bundle'
import { MAX_HEIC_PIXELS, MAX_HEIC_SIDE, type DecodedHeic, type InspectedHeic } from './heic'

const fourcc = (text: string) => (text.charCodeAt(0) << 24 | text.charCodeAt(1) << 16 | text.charCodeAt(2) << 8 | text.charCodeAt(3)) >>> 0
const HEIF_COLORSPACE_RGB = 1
const HEIF_CHROMA_INTERLEAVED_RGBA = 11
const HEIF_CHANNEL_INTERLEAVED = 10
const MIN_THUMB_SIDE = 16
const MAX_THUMB_SIDE = 2048
const MAX_THUMB_PIXELS = 2_000_000

/** The ICC profile ('prof'/'rICC') of the primary image, read through libheif's C API; undefined when absent or unreadable. */
function iccProfile(image: libheif.HeifImage): Uint8Array | undefined {
  try {
    const handle = (image.handle as { $$?: { ptr?: number } }).$$?.ptr
    if (!handle) return undefined
    const type = libheif._heif_image_handle_get_color_profile_type(handle) >>> 0
    if (type !== fourcc('prof') && type !== fourcc('rICC')) return undefined
    const size = libheif._heif_image_handle_get_raw_color_profile_size(handle)
    if (size <= 0 || size > 4 * 1024 * 1024) return undefined
    const error = libheif._malloc(16), data = libheif._malloc(size)
    try {
      libheif._heif_image_handle_get_raw_color_profile(error, handle, data) // heif_error is returned through the first pointer
      if (libheif.HEAP32[error >> 2] !== 0) return undefined
      return libheif.HEAPU8.slice(data, data + size)
    } finally { libheif._free(error); libheif._free(data) }
  } catch { return undefined }
}

/**
 * Decodes an embedded HEIF thumbnail (e.g. iPhone 320×240 preview) via libheif's C API without decoding the full primary image.
 * Returns undefined when the file has no suitable embedded thumbnail (caller then falls back to full decode).
 */
function embeddedThumbnail(image: libheif.HeifImage, primaryWidth: number, primaryHeight: number): InspectedHeic['thumbnail'] {
  try {
    const handle = (image.handle as { $$?: { ptr?: number } }).$$?.ptr
    if (!handle) return undefined
    const count = libheif._heif_image_handle_get_number_of_thumbnails(handle)
    if (count <= 0) return undefined
    const limit = Math.min(count, 16)
    const idsPtr = libheif._malloc(limit * 4)
    const thumbIds: number[] = []
    try {
      const got = libheif._heif_image_handle_get_list_of_thumbnail_IDs(handle, idsPtr, limit)
      for (let i = 0; i < Math.min(got, limit); i++) thumbIds.push(libheif.HEAPU32[(idsPtr >> 2) + i])
    } finally {
      libheif._free(idsPtr)
    }
    if (!thumbIds.length) return undefined

    const primaryRatio = primaryWidth / primaryHeight
    const errPtr = libheif._malloc(16)
    const outHandlePtr = libheif._malloc(4)
    const outImgPtr = libheif._malloc(4)
    const stridePtr = libheif._malloc(4)
    try {
      for (const thumbId of thumbIds) {
        libheif.HEAPU32[outHandlePtr >> 2] = 0
        libheif._heif_image_handle_get_thumbnail(errPtr, handle, thumbId, outHandlePtr)
        if (libheif.HEAP32[errPtr >> 2] !== 0) continue
        const thumbHandle = libheif.HEAPU32[outHandlePtr >> 2]
        if (!thumbHandle) continue
        try {
          const tw = libheif._heif_image_handle_get_width(thumbHandle)
          const th = libheif._heif_image_handle_get_height(thumbHandle)
          if (tw < MIN_THUMB_SIDE || th < MIN_THUMB_SIDE || tw > MAX_THUMB_SIDE || th > MAX_THUMB_SIDE || tw * th > MAX_THUMB_PIXELS) continue
          if (primaryWidth !== primaryHeight && (primaryWidth > primaryHeight) !== (tw > th)) continue
          const ratioDiff = Math.abs((tw / th) - primaryRatio) / Math.max(primaryRatio, tw / th)
          if (ratioDiff > 0.15) continue

          libheif.HEAPU32[outImgPtr >> 2] = 0
          libheif._heif_decode_image(errPtr, thumbHandle, outImgPtr, HEIF_COLORSPACE_RGB, HEIF_CHROMA_INTERLEAVED_RGBA, 0)
          if (libheif.HEAP32[errPtr >> 2] !== 0) continue
          const thumbImg = libheif.HEAPU32[outImgPtr >> 2]
          if (!thumbImg) continue
          try {
            const dw = libheif._heif_image_get_width(thumbImg, HEIF_CHANNEL_INTERLEAVED)
            const dh = libheif._heif_image_get_height(thumbImg, HEIF_CHANNEL_INTERLEAVED)
            if (dw < MIN_THUMB_SIDE || dh < MIN_THUMB_SIDE || dw > MAX_THUMB_SIDE || dh > MAX_THUMB_SIDE || dw * dh > MAX_THUMB_PIXELS) continue
            const planePtr = libheif._heif_image_get_plane_readonly(thumbImg, HEIF_CHANNEL_INTERLEAVED, stridePtr)
            const stride = libheif.HEAP32[stridePtr >> 2]
            if (!planePtr || stride < dw * 4) continue
            const hasAlpha = libheif._heif_image_handle_has_alpha_channel(thumbHandle) !== 0
            const pixels = new Uint8Array(dw * dh * 4)
            const heap = libheif.HEAPU8
            for (let y = 0; y < dh; y++) {
              const srcRow = planePtr + y * stride
              const dstRow = y * dw * 4
              for (let x = 0; x < dw; x++) {
                const s = srcRow + x * 4
                const d = dstRow + x * 4
                const r = heap[s], g = heap[s + 1], b = heap[s + 2], a = heap[s + 3]
                if (hasAlpha && a < 255) {
                  pixels[d] = Math.round(b * a / 255)
                  pixels[d + 1] = Math.round(g * a / 255)
                  pixels[d + 2] = Math.round(r * a / 255)
                  pixels[d + 3] = a
                } else {
                  pixels[d] = b
                  pixels[d + 1] = g
                  pixels[d + 2] = r
                  pixels[d + 3] = a
                }
              }
            }
            return { width: dw, height: dh, pixels }
          } finally {
            libheif._heif_image_release(thumbImg)
          }
        } finally {
          libheif._heif_image_handle_release(thumbHandle)
        }
      }
      return undefined
    } finally {
      libheif._free(stridePtr)
      libheif._free(outImgPtr)
      libheif._free(outHandlePtr)
      libheif._free(errPtr)
    }
  } catch {
    return undefined
  }
}

/**
 * Parses HEIC container headers (oriented width/height, alpha) and decodes only its embedded thumbnail when present.
 * Much faster than full HEVC decoding for large batches of iPhone HEIC photos.
 */
export async function inspectHeic(bytes: Uint8Array): Promise<InspectedHeic> {
  const decoder = new libheif.HeifDecoder()
  const images = decoder.decode(bytes)
  try {
    const image = images.find(item => item.is_primary()) ?? images[0]
    if (!image) throw new Error('HEIC 사진을 읽지 못했습니다. 손상되었거나 지원하지 않는 형식입니다.')
    const width = image.get_width(), height = image.get_height()
    if (!width || !height || width * height > MAX_HEIC_PIXELS || width > MAX_HEIC_SIDE || height > MAX_HEIC_SIDE) {
      throw new Error('이미지 해상도 제한을 초과했습니다.')
    }
    const alpha = image.has_alpha_channel()
    const thumbnail = embeddedThumbnail(image, width, height)
    return { width, height, alpha, ...(thumbnail ? { thumbnail } : {}) }
  } finally {
    for (const item of images) item.free()
    if (decoder.decoder) libheif.heif_context_free(decoder.decoder)
  }
}

/** Decodes the primary image (rotation/mirroring applied by libheif) into BGRA pixels for nativeImage. */
export async function decodeHeic(bytes: Uint8Array): Promise<DecodedHeic> {
  const decoder = new libheif.HeifDecoder()
  const images = decoder.decode(bytes)
  try {
    const image = images.find(item => item.is_primary()) ?? images[0]
    if (!image) throw new Error('HEIC 사진을 읽지 못했습니다. 손상되었거나 지원하지 않는 형식입니다.')
    const width = image.get_width(), height = image.get_height()
    if (!width || !height || width * height > MAX_HEIC_PIXELS || width > MAX_HEIC_SIDE || height > MAX_HEIC_SIDE) throw new Error('이미지 해상도 제한을 초과했습니다.')
    const icc = iccProfile(image)
    const data = new Uint8ClampedArray(width * height * 4)
    const done = await new Promise<unknown>(resolve => image.display({ data, width, height }, resolve))
    if (!done) throw new Error('HEIC 사진을 읽지 못했습니다. 손상되었거나 지원하지 않는 형식입니다.')
    const alpha = image.has_alpha_channel()
    // RGBA → BGRA; premultiply only when there is real transparency.
    for (let at = 0; at < data.length; at += 4) {
      const red = data[at], a = data[at + 3]
      if (alpha && a < 255) { data[at] = Math.round(data[at + 2] * a / 255); data[at + 1] = Math.round(data[at + 1] * a / 255); data[at + 2] = Math.round(red * a / 255) }
      else { data[at] = data[at + 2]; data[at + 2] = red }
    }
    return { width, height, pixels: new Uint8Array(data.buffer), alpha, icc }
  } finally {
    for (const item of images) item.free()
    if (decoder.decoder) libheif.heif_context_free(decoder.decoder)
  }
}
