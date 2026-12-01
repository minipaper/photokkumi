import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { PNG } from 'pngjs'
import {
  extractIccProfile,
  inspectPhotoInput,
  MAX_FILE_BYTES,
  MAX_INPUT_PIXELS,
  MAX_INPUT_SIDE,
  orientBitmap
} from '../src/main/images'
import { extractJpegThumbnail, resolveEmbeddedThumbnailOrientation } from '../src/main/exif'
import { withIccProfile } from '../src/main/heic'
import { PhotoStore } from '../src/main/photos'

/** Minimal JPEG with JFIF APP0, optional EXIF orientation + DateTime, and arbitrary SOF0 dimensions. */
function syntheticJpeg(width: number, height: number, options?: { orientation?: number; dateTime?: string }): Buffer {
  const jfif = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00])
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8]), jfif]
  if (options?.orientation || options?.dateTime) {
    // Build a minimal little-endian TIFF header inside APP1 "Exif\0\0"
    const entries: Array<{ tag: number; type: number; count: number; value: Buffer }> = []
    if (options.orientation) {
      const val = Buffer.alloc(4); val.writeUInt16LE(options.orientation, 0)
      entries.push({ tag: 0x0112, type: 3, count: 1, value: val })
    }
    const extra: Buffer[] = []
    const ifd0Size = 2 + (entries.length + (options.dateTime ? 1 : 0)) * 12 + 4
    let nextDataOffset = 8 + ifd0Size
    if (options.dateTime) {
      const str = Buffer.from(`${options.dateTime}\0`, 'ascii')
      const offsetBuf = Buffer.alloc(4); offsetBuf.writeUInt32LE(nextDataOffset, 0)
      entries.push({ tag: 0x0132, type: 2, count: str.length, value: offsetBuf })
      extra.push(str)
      nextDataOffset += str.length
    }
    const tiff = Buffer.alloc(nextDataOffset)
    tiff.write('II', 0, 'ascii')
    tiff.writeUInt16LE(42, 2)
    tiff.writeUInt32LE(8, 4)
    tiff.writeUInt16LE(entries.length, 8)
    entries.forEach((entry, i) => {
      const at = 10 + i * 12
      tiff.writeUInt16LE(entry.tag, at)
      tiff.writeUInt16LE(entry.type, at + 2)
      tiff.writeUInt32LE(entry.count, at + 4)
      entry.value.copy(tiff, at + 8, 0, 4)
    })
    let dataAt = 8 + ifd0Size
    for (const chunk of extra) { chunk.copy(tiff, dataAt); dataAt += chunk.length }
    const exifPayload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiff])
    const app1 = Buffer.alloc(4 + exifPayload.length)
    app1.writeUInt16BE(0xffe1, 0)
    app1.writeUInt16BE(exifPayload.length + 2, 2)
    exifPayload.copy(app1, 4)
    parts.push(app1)
  }
  const sof0 = Buffer.from([
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01
  ])
  parts.push(sof0, Buffer.from([0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00, 0xff, 0xd9]))
  return Buffer.concat(parts)
}

/** Minimal PNG header with arbitrary IHDR dimensions (and optional iCCP chunk). */
function syntheticPng(width: number, height: number, icc?: Uint8Array): Buffer {
  const base = PNG.sync.write(new PNG({ width: 2, height: 2 }))
  const out = Buffer.from(base)
  out.writeUInt32BE(width, 16)
  out.writeUInt32BE(height, 20)
  if (!icc) return out
  const compressed = deflateSync(icc)
  const payload = Buffer.concat([Buffer.from('ICC\0', 'latin1'), Buffer.from([0]), compressed])
  const chunk = Buffer.alloc(12 + payload.length)
  chunk.writeUInt32BE(payload.length, 0)
  chunk.write('iCCP', 4, 'latin1')
  payload.copy(chunk, 8)
  // Insert right after IHDR (8 signature + 25 IHDR = 33)
  return Buffer.concat([out.subarray(0, 33), chunk, out.subarray(33)])
}

describe('큰 사진 입력 한도와 메타데이터', () => {
  it('JPG/PNG 입력은 5,000만 화소·한 변 16,384px까지 허용하고 1,600만 화소·8,192px 초과는 축소 대상으로 표시한다', () => {
    expect(MAX_INPUT_PIXELS).toBe(50_000_000)
    expect(MAX_INPUT_SIDE).toBe(16384)

    const normal = inspectPhotoInput(syntheticJpeg(4000, 3000))
    expect(normal).toEqual({ width: 4000, height: 3000, orientation: 1, mime: 'image/jpeg', needsResize: false })

    const bigJpg = inspectPhotoInput(syntheticJpeg(5000, 4000, { orientation: 6 }))
    expect(bigJpg).toEqual({ width: 5000, height: 4000, orientation: 6, mime: 'image/jpeg', needsResize: true })

    const bigPng = inspectPhotoInput(syntheticPng(5712, 4284))
    expect(bigPng).toEqual({ width: 5712, height: 4284, orientation: 1, mime: 'image/png', needsResize: true })

    const wide = inspectPhotoInput(syntheticPng(12000, 1000))
    expect(wide.needsResize).toBe(true)

    expect(() => inspectPhotoInput(syntheticJpeg(8000, 7000))).toThrow('해상도')
    expect(() => inspectPhotoInput(syntheticPng(16385, 100))).toThrow('해상도')
    expect(() => inspectPhotoInput(Buffer.alloc(MAX_FILE_BYTES + 1))).toThrow('파일 크기')
  })

  it('orientBitmap은 1~8 EXIF 방향을 픽셀 단위로 정확히 적용한다', () => {
    // 3x2 bitmap with distinct pixels:
    // (0,0)=R  (1,0)=G  (2,0)=B
    // (0,1)=C  (1,1)=M  (2,1)=Y
    const pixels = [
      [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255],
      [0, 255, 255, 255], [255, 0, 255, 255], [255, 255, 0, 255]
    ]
    const raw = Buffer.concat(pixels.map(p => Buffer.from(p)))
    const at = (buf: Uint8Array, w: number, x: number, y: number) => [...buf.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)]

    expect(orientBitmap(raw, 3, 2, 1)).toEqual({ bytes: raw, width: 3, height: 2 })

    // Orientation 6 (90° CW): 3x2 -> 2x3
    // (0,0) becomes (1,0)=R; (0,1) becomes (0,0)=C; (2,0) becomes (1,2)=B; (2,1) becomes (0,2)=Y
    const rot6 = orientBitmap(raw, 3, 2, 6)
    expect([rot6.width, rot6.height]).toEqual([2, 3])
    expect(at(rot6.bytes, 2, 0, 0)).toEqual([0, 255, 255, 255]) // C
    expect(at(rot6.bytes, 2, 1, 0)).toEqual([255, 0, 0, 255])   // R
    expect(at(rot6.bytes, 2, 0, 2)).toEqual([255, 255, 0, 255]) // Y
    expect(at(rot6.bytes, 2, 1, 2)).toEqual([0, 0, 255, 255])   // B

    // Orientation 8 (90° CCW): 3x2 -> 2x3
    // (2,0)=B -> (0,0); (0,0)=R -> (0,2)
    const rot8 = orientBitmap(raw, 3, 2, 8)
    expect([rot8.width, rot8.height]).toEqual([2, 3])
    expect(at(rot8.bytes, 2, 0, 0)).toEqual([0, 0, 255, 255])
    expect(at(rot8.bytes, 2, 0, 2)).toEqual([255, 0, 0, 255])

    // Orientation 3 (180°): 3x2 -> 3x2
    const rot3 = orientBitmap(raw, 3, 2, 3)
    expect([rot3.width, rot3.height]).toEqual([3, 2])
    expect(at(rot3.bytes, 3, 0, 0)).toEqual([255, 255, 0, 255]) // Y
    expect(at(rot3.bytes, 3, 2, 1)).toEqual([255, 0, 0, 255])   // R
  })

  it('JPEG APP2 ICC_PROFILE(단일·분할)과 PNG iCCP 청크에서 ICC 프로필을 추출한다', () => {
    const baseJpg = syntheticJpeg(100, 80)
    expect(extractIccProfile(baseJpg)).toBeUndefined()

    const smallIcc = Buffer.alloc(536, 0x2a)
    const taggedSmall = withIccProfile(baseJpg, smallIcc)
    expect(Buffer.from(extractIccProfile(taggedSmall)!)).toEqual(smallIcc)

    const largeIcc = Buffer.alloc(70_000, 0x5c)
    largeIcc[0] = 0x11; largeIcc[69_999] = 0x99
    const taggedLarge = withIccProfile(baseJpg, largeIcc)
    expect(Buffer.from(extractIccProfile(taggedLarge)!)).toEqual(largeIcc)

    const pngNoIcc = syntheticPng(100, 80)
    expect(extractIccProfile(pngNoIcc)).toBeUndefined()

    const pngWithIcc = syntheticPng(100, 80, smallIcc)
    expect(Buffer.from(extractIccProfile(pngWithIcc)!)).toEqual(smallIcc)
  })
})

describe('PhotoStore 큰 JPG·PNG 작업용 사본', () => {
  it('16MP 초과 JPG·PNG를 작업용 사본으로 캐시하고 EXIF·원본 SHA-256·캐시 분실 재변환·50MP 거부를 처리한다', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'photokkumi-bigphoto-'))
    try {
      const cache = join(dir, 'converted')
      const jpgPath = join(dir, 'big-phone.jpg')
      const pngPath = join(dir, 'big-alpha.png')
      const hugePath = join(dir, 'huge-56mp.jpg')

      const jpgBytes = syntheticJpeg(5000, 4000, { orientation: 6, dateTime: '2026:11:30 14:25:00' })
      const pngBytes = syntheticPng(5712, 4284)
      const hugeBytes = syntheticJpeg(8000, 7000)
      await writeFile(jpgPath, jpgBytes)
      await writeFile(pngPath, pngBytes)
      await writeFile(hugePath, hugeBytes)

      const beforeHash = createHash('sha256').update(jpgBytes).digest('hex')
      const shrunkJpg = syntheticJpeg(3577, 4472) // orientation already applied, no EXIF orientation tag
      const shrunkPng = PNG.sync.write(new PNG({ width: 4618, height: 3464 }))
      let downscaleCalls = 0

      const store = new PhotoStore(() => 'data:image/png;base64,thumb', {
        directory: cache,
        convert: async () => Buffer.alloc(0),
        downscale: bytes => {
          downscaleCalls++
          return bytes[0] === 0x89 ? shrunkPng : shrunkJpg
        }
      })

      const rejected: string[] = []
      const list = await store.add([jpgPath, pngPath, hugePath], rejected)
      expect(rejected).toEqual(['huge-56mp.jpg'])
      expect(list).toHaveLength(2)
      // Deferred conversion: add() skips heavy downscale until read() or prefetch().
      expect(downscaleCalls).toBe(0)

      // Big JPG: oriented dimensions, EXIF takenAt preserved from original, downscaled flag set
      expect(list[0]).toMatchObject({
        name: 'big-phone.jpg',
        width: 3577,
        height: 4472,
        mime: 'image/jpeg',
        downscaled: true
      })
      expect(list[0].exif?.takenAtText).toBe('2026.11.30 14:25')

      // Big PNG alpha: PNG copy preserved
      expect(list[1]).toMatchObject({
        name: 'big-alpha.png',
        width: 4618,
        height: 3464,
        mime: 'image/png',
        downscaled: true
      })

      expect((await store.read(list[0].id)).bytes).toEqual(shrunkJpg)
      expect(downscaleCalls).toBe(1)
      expect(await readdir(cache)).toHaveLength(1)
      // Second read hits cache without re-running downscale.
      expect((await store.read(list[0].id)).bytes).toEqual(shrunkJpg)
      expect(downscaleCalls).toBe(1)

      expect((await store.read(list[1].id)).bytes).toEqual(shrunkPng)
      expect(downscaleCalls).toBe(2)
      expect(await readdir(cache)).toHaveLength(2)

      // Original file untouched
      expect(createHash('sha256').update(await readFile(jpgPath)).digest('hex')).toBe(beforeHash)

      // Cache deleted externally -> read() re-converts from verified original
      await rm(cache, { recursive: true })
      expect((await store.read(list[0].id)).bytes).toEqual(shrunkJpg)
      expect(downscaleCalls).toBe(3)

      // Original modified -> read() refuses
      await writeFile(jpgPath, syntheticJpeg(5000, 4000))
      await expect(store.read(list[0].id)).rejects.toThrow('변경')

      // Remove cleans up cache copy
      store.remove(list[0].id)
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(await readdir(cache)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('prefetch는 백그라운드에서 미리 변환하고 진행 중 read()와 중복 변환하지 않으며 제거된 사진 캐시는 정리한다', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'photokkumi-prefetch-'))
    try {
      const cache = join(dir, 'converted')
      const aPath = join(dir, 'a.jpg')
      const bPath = join(dir, 'b.jpg')
      await writeFile(aPath, syntheticJpeg(5000, 4000))
      await writeFile(bPath, syntheticJpeg(5000, 4000))
      const shrunk = syntheticJpeg(4472, 3577)

      let calls = 0
      const resolvers: Array<() => void> = []
      const store = new PhotoStore(() => 'thumb', {
        directory: cache,
        convert: async () => Buffer.alloc(0),
        downscale: () => new Promise<Buffer>(resolve => {
          calls++
          resolvers.push(() => resolve(shrunk))
        })
      })

      const [a, b] = await store.add([aPath, bPath])
      expect(calls).toBe(0)

      // Start background prefetch for a & b; read(a) joins the in-flight conversion instead of starting a second one.
      store.prefetch([a.id, b.id])
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(calls).toBe(1)

      const readA = store.read(a.id)
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(calls).toBe(1)

      resolvers.shift()!()
      expect((await readA).bytes).toEqual(shrunk)

      // Wait for prefetch to start b, then remove b before conversion finishes -> cache file must not leak.
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(calls).toBe(2)
      store.remove(b.id)
      resolvers.shift()!()
      await new Promise(resolve => setTimeout(resolve, 30))
      expect(await readdir(cache)).toHaveLength(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('JPEG EXIF IFD1 내장 썸네일을 추출하고 회전·비율 불일치 케이스를 안전하게 판별한다', () => {
    // Build a JPEG with APP1 Exif containing IFD0 (orientation=6) + IFD1 (embedded JPEG thumbnail)
    const embeddedThumb = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(140, 0xaa), Buffer.from([0xff, 0xd9])])
    const ifd0Size = 2 + 1 * 12 + 4
    const ifd1Offset = 8 + ifd0Size
    const ifd1Size = 2 + 3 * 12 + 4
    const thumbOffset = ifd1Offset + ifd1Size
    const tiff = Buffer.alloc(thumbOffset + embeddedThumb.length)
    tiff.write('II', 0, 'ascii')
    tiff.writeUInt16LE(42, 2)
    tiff.writeUInt32LE(8, 4)
    // IFD0: 1 entry (Orientation=6), next IFD -> ifd1Offset
    tiff.writeUInt16LE(1, 8)
    tiff.writeUInt16LE(0x0112, 10); tiff.writeUInt16LE(3, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt16LE(6, 18)
    tiff.writeUInt32LE(ifd1Offset, 22)
    // IFD1: Compression=6, JPEGInterchangeFormat=thumbOffset, JPEGInterchangeFormatLength=embeddedThumb.length
    tiff.writeUInt16LE(3, ifd1Offset)
    const writeIfd1 = (idx: number, tag: number, type: number, val: number) => {
      const at = ifd1Offset + 2 + idx * 12
      tiff.writeUInt16LE(tag, at); tiff.writeUInt16LE(type, at + 2); tiff.writeUInt32LE(1, at + 4)
      if (type === 3) tiff.writeUInt16LE(val, at + 8)
      else tiff.writeUInt32LE(val, at + 8)
    }
    writeIfd1(0, 0x0103, 3, 6)
    writeIfd1(1, 0x0201, 4, thumbOffset)
    writeIfd1(2, 0x0202, 4, embeddedThumb.length)
    embeddedThumb.copy(tiff, thumbOffset)

    const exifPayload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiff])
    const app1 = Buffer.alloc(4 + exifPayload.length)
    app1.writeUInt16BE(0xffe1, 0); app1.writeUInt16BE(exifPayload.length + 2, 2)
    exifPayload.copy(app1, 4)
    const jpegWithThumb = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, Buffer.from([0xff, 0xd9])])

    const found = extractJpegThumbnail(jpegWithThumb)
    expect(found).toBeDefined()
    expect(found!.bytes).toEqual(embeddedThumb)
    expect(found!.orientation).toBe(6)
    expect(found!.hasOwnOrientation).toBe(false)
    expect(extractJpegThumbnail(syntheticJpeg(1000, 800))).toBeUndefined()

    // Orientation 6 (raw landscape 4000x3000 -> portrait 3000x4000):
    // Unrotated landscape thumb (320x240) needs orientation 6; pre-rotated portrait thumb (240x320) needs orientation 1.
    expect(resolveEmbeddedThumbnailOrientation({ orientation: 6, hasOwnOrientation: false }, 4000, 3000, 6, 320, 240)).toBe(6)
    expect(resolveEmbeddedThumbnailOrientation({ orientation: 6, hasOwnOrientation: false }, 4000, 3000, 6, 240, 320)).toBe(1)
    // Letterboxed 4:3 thumbnail for a 16:9 photo is rejected so the main image is used instead.
    expect(resolveEmbeddedThumbnailOrientation({ orientation: 1, hasOwnOrientation: false }, 4000, 2250, 1, 160, 120)).toBeNull()
    // Ambiguous orientation=3 without IFD1 orientation falls back to main image.
    expect(resolveEmbeddedThumbnailOrientation({ orientation: 3, hasOwnOrientation: false }, 4000, 3000, 3, 320, 240)).toBeNull()
  })
})
