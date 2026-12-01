import type { PhotoExif } from '../shared/model'
import { isHeic } from './heic'

const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00] as const // "Exif\0\0"
const TYPE_SIZES: Readonly<Record<number, number>> = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  7: 1, // UNDEFINED
  9: 4, // SLONG
  10: 8 // SRATIONAL
}
const MAX_JPEG_SEGMENTS = 512
const MAX_IFD_ENTRIES = 256
const MAX_VALUE_BYTES = 65536
const MAX_BOXES = 64
const MAX_HEIC_ITEMS = 512
const MAX_SCAN_HITS = 8

interface IfdEntry {
  type: number
  count: number
  dataOffset: number
  byteLen: number
}

export interface EmbeddedJpegThumbnail {
  bytes: Buffer
  orientation: number
  hasOwnOrientation: boolean
}

/**
 * Decides which EXIF orientation (1–8) to apply to an embedded JPEG thumbnail, or returns null
 * if the thumbnail's aspect ratio / orientation is ambiguous and the caller should fall back to the main image.
 */
export function resolveEmbeddedThumbnailOrientation(
  embedded: Pick<EmbeddedJpegThumbnail, 'orientation' | 'hasOwnOrientation'>,
  rawWidth: number,
  rawHeight: number,
  rawOrientation: number,
  thumbWidth: number,
  thumbHeight: number
): number | null {
  if (rawWidth < 1 || rawHeight < 1 || thumbWidth < 16 || thumbHeight < 16) return null
  const expectedW = rawOrientation >= 5 ? rawHeight : rawWidth
  const expectedH = rawOrientation >= 5 ? rawWidth : rawHeight

  let applyOrientation: number
  if (embedded.hasOwnOrientation) {
    applyOrientation = embedded.orientation
  } else if (rawOrientation === 1) {
    applyOrientation = 1
  } else if ((rawOrientation === 6 || rawOrientation === 8) && rawWidth !== rawHeight && thumbWidth !== thumbHeight) {
    const alreadyRotated = (thumbWidth > thumbHeight) === (expectedW > expectedH)
    applyOrientation = alreadyRotated ? 1 : rawOrientation
  } else {
    return null
  }

  const finalW = applyOrientation >= 5 ? thumbHeight : thumbWidth
  const finalH = applyOrientation >= 5 ? thumbWidth : thumbHeight
  const expectedRatio = expectedW / expectedH
  const thumbRatio = finalW / finalH
  const ratioDiff = Math.abs(thumbRatio - expectedRatio) / Math.max(expectedRatio, thumbRatio)
  if (ratioDiff > 0.15) return null
  return applyOrientation
}

const MIN_EMBEDDED_THUMB_BYTES = 128
const MAX_EMBEDDED_THUMB_BYTES = 512 * 1024

/**
 * Extracts an embedded JPEG thumbnail from a JPEG file's EXIF APP1 IFD1, when present.
 * Allows building filmstrip thumbnails for 24–50MP phone JPEGs without full-resolution decoding.
 */
export function extractJpegThumbnail(bytes: Uint8Array): EmbeddedJpegThumbnail | undefined {
  try {
    if (bytes.length < 24 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined
    let offset = 2
    let segments = 0
    while (offset + 1 < bytes.length && segments < MAX_JPEG_SEGMENTS) {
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
      if (marker === 0xe1 && length >= 16) {
        const payloadStart = offset + 2
        if (matchesBytes(bytes, payloadStart, EXIF_HEADER)) {
          const thumb = parseTiffThumbnail(bytes.subarray(payloadStart + EXIF_HEADER.length, offset + length))
          if (thumb) return thumb
        }
      }
      offset += length
    }
    return undefined
  } catch {
    return undefined
  }
}

function parseTiffThumbnail(tiff: Uint8Array): EmbeddedJpegThumbnail | undefined {
  if (tiff.length < 16) return undefined
  let littleEndian: boolean
  if (tiff[0] === 0x49 && tiff[1] === 0x49) littleEndian = true
  else if (tiff[0] === 0x4d && tiff[1] === 0x4d) littleEndian = false
  else return undefined

  const u16 = (at: number): number => littleEndian
    ? tiff[at] | (tiff[at + 1] << 8)
    : (tiff[at] << 8) | tiff[at + 1]
  const u32 = (at: number): number => (littleEndian
    ? tiff[at] | (tiff[at + 1] << 8) | (tiff[at + 2] << 16) | (tiff[at + 3] << 24)
    : (tiff[at] << 24) | (tiff[at + 1] << 16) | (tiff[at + 2] << 8) | tiff[at + 3]) >>> 0

  if (u16(2) !== 0x002a) return undefined
  const ifd0Offset = u32(4)
  if (ifd0Offset < 8 || ifd0Offset + 2 > tiff.length) return undefined

  const readUintEntry = (entryOffset: number): number | undefined => {
    const type = u16(entryOffset + 2)
    const count = u32(entryOffset + 4)
    if (count < 1) return undefined
    if (type === 3) return u16(entryOffset + 8)
    if (type === 4) return u32(entryOffset + 8)
    return undefined
  }

  const ifd0Count = u16(ifd0Offset)
  if (ifd0Count > MAX_IFD_ENTRIES) return undefined
  const ifd0NextPtr = ifd0Offset + 2 + ifd0Count * 12
  if (ifd0NextPtr + 4 > tiff.length) return undefined

  let ifd0Orientation = 1
  for (let i = 0; i < ifd0Count; i++) {
    const at = ifd0Offset + 2 + i * 12
    if (u16(at) === 0x0112) {
      const value = readUintEntry(at)
      if (value !== undefined && value >= 1 && value <= 8) ifd0Orientation = value
      break
    }
  }

  const ifd1Offset = u32(ifd0NextPtr)
  if (ifd1Offset < 8 || ifd1Offset === ifd0Offset || ifd1Offset + 2 > tiff.length) return undefined
  const ifd1Count = Math.min(u16(ifd1Offset), MAX_IFD_ENTRIES)

  let compression: number | undefined
  let thumbOffset: number | undefined
  let thumbLength: number | undefined
  let ifd1Orientation: number | undefined
  for (let i = 0; i < ifd1Count; i++) {
    const at = ifd1Offset + 2 + i * 12
    if (at + 12 > tiff.length) break
    const tag = u16(at)
    if (tag === 0x0103) compression = readUintEntry(at)
    else if (tag === 0x0201) thumbOffset = readUintEntry(at)
    else if (tag === 0x0202) thumbLength = readUintEntry(at)
    else if (tag === 0x0112) {
      const value = readUintEntry(at)
      if (value !== undefined && value >= 1 && value <= 8) ifd1Orientation = value
    }
  }

  if (compression !== undefined && compression !== 6) return undefined
  if (thumbOffset === undefined || thumbLength === undefined) return undefined
  if (thumbLength < MIN_EMBEDDED_THUMB_BYTES || thumbLength > MAX_EMBEDDED_THUMB_BYTES) return undefined
  if (thumbOffset < 8 || thumbOffset + thumbLength > tiff.length) return undefined
  if (tiff[thumbOffset] !== 0xff || tiff[thumbOffset + 1] !== 0xd8) return undefined

  return {
    bytes: Buffer.from(tiff.subarray(thumbOffset, thumbOffset + thumbLength)),
    orientation: ifd1Orientation ?? ifd0Orientation,
    hasOwnOrientation: ifd1Orientation !== undefined
  }
}

/**
 * Reads EXIF camera/capture metadata from a JPEG or HEIC buffer without external dependencies.
 * Never throws: malformed, truncated, or unsupported input returns `undefined`.
 */
export function readExif(bytes: Uint8Array): PhotoExif | undefined {
  try {
    if (bytes.length < 12) return undefined
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return readJpegExif(bytes)
    if (isHeic(bytes)) return readHeicExif(bytes)
    return undefined
  } catch {
    return undefined
  }
}

function readJpegExif(bytes: Uint8Array): PhotoExif | undefined {
  let offset = 2
  let segments = 0
  while (offset + 1 < bytes.length && segments < MAX_JPEG_SEGMENTS) {
    if (bytes[offset] !== 0xff) break
    while (offset < bytes.length && bytes[offset] === 0xff) offset++
    if (offset >= bytes.length) break
    const marker = bytes[offset++]
    // EOI (0xD9) or SOS (0xDA): metadata segments always appear before image scan data.
    if (marker === 0xd9 || marker === 0xda) break
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
    if (offset + 2 > bytes.length) break
    const length = (bytes[offset] << 8) | bytes[offset + 1]
    if (length < 2 || offset + length > bytes.length) break
    segments++
    if (marker === 0xe1 && length >= 16) {
      const payloadStart = offset + 2
      if (matchesBytes(bytes, payloadStart, EXIF_HEADER)) {
        const parsed = parseTiffExif(bytes.subarray(payloadStart + EXIF_HEADER.length, offset + length))
        if (parsed) return parsed
      }
    }
    offset += length
  }
  return undefined
}

function readHeicExif(bytes: Uint8Array): PhotoExif | undefined {
  const fromBoxes = readHeicIsobmffExif(bytes)
  if (fromBoxes) return fromBoxes
  return scanExifSignature(bytes)
}

function readHeicIsobmffExif(bytes: Uint8Array): PhotoExif | undefined {
  const meta = findBox(bytes, 0, bytes.length, 'meta')
  if (!meta || meta.contentStart + 4 > meta.end) return undefined
  // meta is a FullBox: 4 bytes version + flags before child boxes.
  const childrenStart = meta.contentStart + 4
  const iinf = findBox(bytes, childrenStart, meta.end, 'iinf')
  const iloc = findBox(bytes, childrenStart, meta.end, 'iloc')
  if (!iinf || !iloc) return undefined
  const exifIds = parseIinfExifIds(bytes, iinf.contentStart, iinf.end)
  if (!exifIds.size) return undefined
  for (const range of parseIlocRanges(bytes, iloc.contentStart, iloc.end, exifIds)) {
    if (range.start < 0 || range.end > bytes.length || range.end - range.start < 12) continue
    // ISO/IEC 23008-12: Exif item starts with 4-byte unsigned exif_tiff_header_offset.
    const tiffHeaderOffset = readU32BE(bytes, range.start)
    const tiffStart = range.start + 4 + tiffHeaderOffset
    if (tiffStart >= range.start + 4 && tiffStart + 8 <= range.end) {
      const parsed = parseTiffExif(bytes.subarray(tiffStart, range.end))
      if (parsed) return parsed
    }
  }
  return undefined
}

function findBox(bytes: Uint8Array, start: number, end: number, target: string): { contentStart: number; end: number } | null {
  let pos = start
  let count = 0
  while (pos + 8 <= end && count < MAX_BOXES) {
    count++
    let size = readU32BE(bytes, pos)
    let headerSize = 8
    const type = ascii4(bytes, pos + 4)
    if (size === 1) {
      if (pos + 16 > end) break
      const high = readU32BE(bytes, pos + 8)
      const low = readU32BE(bytes, pos + 12)
      if (high > 0) break
      size = low
      headerSize = 16
    } else if (size === 0) {
      size = end - pos
    }
    if (size < headerSize || pos + size > end) break
    if (type === target) return { contentStart: pos + headerSize, end: pos + size }
    pos += size
  }
  return null
}

function parseIinfExifIds(bytes: Uint8Array, start: number, end: number): Set<number> {
  const ids = new Set<number>()
  if (start + 6 > end) return ids
  const version = bytes[start]
  let pos = start + 4
  let entryCount: number
  if (version === 0) {
    if (pos + 2 > end) return ids
    entryCount = (bytes[pos] << 8) | bytes[pos + 1]
    pos += 2
  } else {
    if (pos + 4 > end) return ids
    entryCount = readU32BE(bytes, pos)
    pos += 4
  }
  const limit = Math.min(entryCount, MAX_HEIC_ITEMS)
  for (let i = 0; i < limit && pos + 8 <= end; i++) {
    const size = readU32BE(bytes, pos)
    const type = ascii4(bytes, pos + 4)
    if (size < 8 || pos + size > end) break
    if (type === 'infe' && size >= 20) {
      const infeVersion = bytes[pos + 8]
      if (infeVersion === 2 && pos + 20 <= pos + size) {
        const itemId = (bytes[pos + 12] << 8) | bytes[pos + 13]
        const itemType = ascii4(bytes, pos + 16)
        if (itemType === 'Exif') ids.add(itemId)
      } else if (infeVersion === 3 && pos + 22 <= pos + size) {
        const itemId = readU32BE(bytes, pos + 12)
        const itemType = ascii4(bytes, pos + 18)
        if (itemType === 'Exif') ids.add(itemId)
      }
    }
    pos += size
  }
  return ids
}

function parseIlocRanges(bytes: Uint8Array, start: number, end: number, targetIds: ReadonlySet<number>): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = []
  if (start + 8 > end) return ranges
  const version = bytes[start]
  const offsetSize = bytes[start + 4] >> 4
  const lengthSize = bytes[start + 4] & 0x0f
  const baseOffsetSize = bytes[start + 5] >> 4
  const indexSize = version === 1 || version === 2 ? bytes[start + 5] & 0x0f : 0
  if (![0, 4, 8].includes(offsetSize) || ![0, 4, 8].includes(lengthSize) || ![0, 4, 8].includes(baseOffsetSize) || ![0, 4, 8].includes(indexSize)) {
    return ranges
  }
  let pos = start + 6
  let itemCount: number
  if (version < 2) {
    if (pos + 2 > end) return ranges
    itemCount = (bytes[pos] << 8) | bytes[pos + 1]
    pos += 2
  } else {
    if (pos + 4 > end) return ranges
    itemCount = readU32BE(bytes, pos)
    pos += 4
  }
  const limit = Math.min(itemCount, MAX_HEIC_ITEMS)
  for (let i = 0; i < limit; i++) {
    let itemId: number
    if (version < 2) {
      if (pos + 2 > end) break
      itemId = (bytes[pos] << 8) | bytes[pos + 1]
      pos += 2
    } else {
      if (pos + 4 > end) break
      itemId = readU32BE(bytes, pos)
      pos += 4
    }
    let constructionMethod = 0
    if (version === 1 || version === 2) {
      if (pos + 2 > end) break
      constructionMethod = bytes[pos + 1] & 0x0f
      pos += 2
    }
    if (pos + 2 + baseOffsetSize + 2 > end) break
    pos += 2 // data_reference_index
    const baseOffset = readSizedUintBE(bytes, pos, baseOffsetSize)
    pos += baseOffsetSize
    const extentCount = (bytes[pos] << 8) | bytes[pos + 1]
    pos += 2
    if (baseOffset === null || extentCount > 64) break
    const extentStride = (version === 1 || version === 2 ? indexSize : 0) + offsetSize + lengthSize
    if (pos + extentCount * extentStride > end) break
    for (let j = 0; j < extentCount; j++) {
      if (version === 1 || version === 2) pos += indexSize
      const extentOffset = readSizedUintBE(bytes, pos, offsetSize)
      pos += offsetSize
      const extentLength = readSizedUintBE(bytes, pos, lengthSize)
      pos += lengthSize
      if (targetIds.has(itemId) && constructionMethod === 0 && extentCount === 1 && extentOffset !== null && extentLength !== null && extentLength > 0) {
        ranges.push({ start: baseOffset + extentOffset, end: baseOffset + extentOffset + extentLength })
      }
    }
  }
  return ranges
}

function scanExifSignature(bytes: Uint8Array): PhotoExif | undefined {
  let hits = 0
  const maxPos = bytes.length - 14
  for (let pos = 0; pos <= maxPos && hits < MAX_SCAN_HITS; pos++) {
    if (bytes[pos] !== 0x45 || !matchesBytes(bytes, pos, EXIF_HEADER)) continue
    const tiffStart = pos + EXIF_HEADER.length
    const isLE = bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49 && bytes[tiffStart + 2] === 0x2a && bytes[tiffStart + 3] === 0x00
    const isBE = bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d && bytes[tiffStart + 2] === 0x00 && bytes[tiffStart + 3] === 0x2a
    if (!isLE && !isBE) continue
    hits++
    const parsed = parseTiffExif(bytes.subarray(tiffStart))
    if (parsed) return parsed
  }
  return undefined
}

function parseTiffExif(tiff: Uint8Array): PhotoExif | undefined {
  if (tiff.length < 8) return undefined
  let littleEndian: boolean
  if (tiff[0] === 0x49 && tiff[1] === 0x49) littleEndian = true
  else if (tiff[0] === 0x4d && tiff[1] === 0x4d) littleEndian = false
  else return undefined

  const u16 = (at: number): number => littleEndian
    ? tiff[at] | (tiff[at + 1] << 8)
    : (tiff[at] << 8) | tiff[at + 1]
  const u32 = (at: number): number => (littleEndian
    ? tiff[at] | (tiff[at + 1] << 8) | (tiff[at + 2] << 16) | (tiff[at + 3] << 24)
    : (tiff[at] << 24) | (tiff[at + 1] << 16) | (tiff[at + 2] << 8) | tiff[at + 3]) >>> 0
  const i32 = (at: number): number => u32(at) | 0

  if (u16(2) !== 0x002a) return undefined
  const ifd0Offset = u32(4)

  const readIfd = (ifdOffset: number): Map<number, IfdEntry> => {
    const entries = new Map<number, IfdEntry>()
    if (ifdOffset < 8 || ifdOffset + 2 > tiff.length) return entries
    const count = Math.min(u16(ifdOffset), MAX_IFD_ENTRIES)
    for (let i = 0; i < count; i++) {
      const entryOffset = ifdOffset + 2 + i * 12
      if (entryOffset + 12 > tiff.length) break
      const tag = u16(entryOffset)
      const type = u16(entryOffset + 2)
      const numValues = u32(entryOffset + 4)
      const unitSize = TYPE_SIZES[type]
      if (!unitSize || numValues === 0) continue
      const byteLen = unitSize * numValues
      if (!Number.isSafeInteger(byteLen) || byteLen <= 0 || byteLen > MAX_VALUE_BYTES) continue
      const dataOffset = byteLen <= 4 ? entryOffset + 8 : u32(entryOffset + 8)
      if (dataOffset + byteLen > tiff.length) continue
      if (!entries.has(tag)) entries.set(tag, { type, count: numValues, dataOffset, byteLen })
    }
    return entries
  }

  const readAscii = (entry: IfdEntry | undefined): string | undefined => {
    if (!entry || entry.type !== 2) return undefined
    let end = entry.dataOffset
    const maxEnd = entry.dataOffset + entry.byteLen
    while (end < maxEnd && tiff[end] !== 0) end++
    if (end === entry.dataOffset) return undefined
    const raw = Buffer.from(tiff.subarray(entry.dataOffset, end)).toString('utf8')
    const cleaned = stripControlChars(raw).trim()
    return cleaned.length > 0 ? cleaned : undefined
  }

  const readUint = (entry: IfdEntry | undefined): number | undefined => {
    if (!entry) return undefined
    if (entry.type === 3 && entry.byteLen >= 2) return u16(entry.dataOffset)
    if (entry.type === 4 && entry.byteLen >= 4) return u32(entry.dataOffset)
    return undefined
  }

  const readRational = (entry: IfdEntry | undefined): { num: number; den: number } | undefined => {
    if (!entry || entry.byteLen < 8) return undefined
    if (entry.type === 5) {
      const num = u32(entry.dataOffset)
      const den = u32(entry.dataOffset + 4)
      return den > 0 ? { num, den } : undefined
    }
    if (entry.type === 10) {
      const num = i32(entry.dataOffset)
      const den = i32(entry.dataOffset + 4)
      return den !== 0 ? { num, den } : undefined
    }
    return undefined
  }

  const ifd0 = readIfd(ifd0Offset)
  if (!ifd0.size) return undefined

  const make = readAscii(ifd0.get(0x010f))
  const model = readAscii(ifd0.get(0x0110))
  const dateTime = readAscii(ifd0.get(0x0132))
  const exifPtr = readUint(ifd0.get(0x8769))

  const exifIfd = exifPtr !== undefined && exifPtr !== ifd0Offset ? readIfd(exifPtr) : new Map<number, IfdEntry>()
  const dateTimeOriginal = readAscii(exifIfd.get(0x9003))
  const dateTimeDigitized = readAscii(exifIfd.get(0x9004))
  const exposure = formatExposureTime(readRational(exifIfd.get(0x829a)))
  const fNumber = formatFNumber(readRational(exifIfd.get(0x829d)))
  const isoRaw = readUint(exifIfd.get(0x8827))
  const iso = isoRaw !== undefined && isoRaw > 0 && isoRaw <= 10_000_000 ? isoRaw : undefined
  const focalLength = formatFocalLength(readRational(exifIfd.get(0x920a)))
  const lens = readAscii(exifIfd.get(0xa434))

  const parsedDate = parseExifDate(dateTimeOriginal) ?? parseExifDate(dateTimeDigitized) ?? parseExifDate(dateTime)

  const result: PhotoExif = {}
  if (parsedDate) {
    result.takenAt = parsedDate.takenAt
    result.takenAtText = parsedDate.takenAtText
  }
  if (make) result.make = make
  if (model) result.model = model
  if (lens) result.lens = lens
  if (focalLength) result.focalLength = focalLength
  if (fNumber) result.fNumber = fNumber
  if (exposure) result.exposureTime = exposure
  if (iso !== undefined) result.iso = iso

  return Object.keys(result).length > 0 ? result : undefined
}

function parseExifDate(value: string | undefined): { takenAt: number; takenAtText: string } | undefined {
  if (!value) return undefined
  const match = /^(\d{4})[:/-](\d{2})[:/-](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(value)
  if (!match) return undefined
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = match[6] ? Number(match[6]) : 0
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return undefined
  }
  const date = new Date(year, month - 1, day, hour, minute, second)
  const takenAt = date.getTime()
  if (!Number.isFinite(takenAt)) return undefined
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return undefined
  return {
    takenAt,
    takenAtText: `${match[1]}.${match[2]}.${match[3]} ${match[4]}:${match[5]}`
  }
}

function formatExposureTime(value: { num: number; den: number } | undefined): string | undefined {
  if (!value || value.num <= 0 || value.den <= 0) return undefined
  const seconds = value.num / value.den
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined
  if (seconds >= 1) return `${Number(seconds.toFixed(1))}s`
  const reciprocal = Math.round(value.den / value.num)
  if (reciprocal >= 2) return `1/${reciprocal}s`
  return `${Number(seconds.toFixed(1))}s`
}

function formatFNumber(value: { num: number; den: number } | undefined): string | undefined {
  if (!value || value.num <= 0 || value.den <= 0) return undefined
  const f = value.num / value.den
  if (!Number.isFinite(f) || f <= 0) return undefined
  return `f/${Number(f.toFixed(1))}`
}

function formatFocalLength(value: { num: number; den: number } | undefined): string | undefined {
  if (!value || value.num <= 0 || value.den <= 0) return undefined
  const mm = value.num / value.den
  if (!Number.isFinite(mm) || mm <= 0) return undefined
  return `${Number(mm.toFixed(2))}mm`
}

function stripControlChars(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0x20 && code !== 0x7f) out += text[i]
  }
  return out
}

function matchesBytes(bytes: Uint8Array, offset: number, pattern: readonly number[]): boolean {
  if (offset + pattern.length > bytes.length) return false
  for (let i = 0; i < pattern.length; i++) if (bytes[offset + i] !== pattern[i]) return false
  return true
}

function ascii4(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3])
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
}

function readSizedUintBE(bytes: Uint8Array, offset: number, size: number): number | null {
  if (size === 0) return 0
  if (size === 4) return readU32BE(bytes, offset)
  if (size === 8) {
    const high = readU32BE(bytes, offset)
    const low = readU32BE(bytes, offset + 4)
    if (high > 0x1fffff) return null
    return high * 0x100000000 + low
  }
  return null
}
