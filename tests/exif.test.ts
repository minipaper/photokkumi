import { describe, it, expect } from 'vitest'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import { readExif } from '../src/main/exif'
import { PhotoStore } from '../src/main/photos'

type TagSpec =
  | { tag: number; kind: 'ascii'; value: string }
  | { tag: number; kind: 'short'; value: number }
  | { tag: number; kind: 'long'; value: number }
  | { tag: number; kind: 'rational'; num: number; den: number }

function buildTiff(le: boolean, ifd0Tags: TagSpec[], exifTags: TagSpec[] = []): Buffer {
  const writeU16 = (buf: Buffer, off: number, val: number) => le ? buf.writeUInt16LE(val, off) : buf.writeUInt16BE(val, off)
  const writeU32 = (buf: Buffer, off: number, val: number) => le ? buf.writeUInt32LE(val >>> 0, off) : buf.writeUInt32BE(val >>> 0, off)

  const encodeIfd = (tags: TagSpec[], baseOffset: number): Buffer => {
    const tableSize = 2 + tags.length * 12 + 4
    const extraChunks: Buffer[] = []
    let extraCursor = baseOffset + tableSize
    const table = Buffer.alloc(tableSize)
    writeU16(table, 0, tags.length)

    for (let i = 0; i < tags.length; i++) {
      const spec = tags[i]
      const entry = 2 + i * 12
      writeU16(table, entry, spec.tag)
      if (spec.kind === 'ascii') {
        const bytes = Buffer.from(`${spec.value}\0`, 'utf8')
        writeU16(table, entry + 2, 2)
        writeU32(table, entry + 4, bytes.length)
        if (bytes.length <= 4) bytes.copy(table, entry + 8)
        else {
          writeU32(table, entry + 8, extraCursor)
          extraChunks.push(bytes)
          extraCursor += bytes.length
        }
      } else if (spec.kind === 'short') {
        writeU16(table, entry + 2, 3)
        writeU32(table, entry + 4, 1)
        writeU16(table, entry + 8, spec.value)
      } else if (spec.kind === 'long') {
        writeU16(table, entry + 2, 4)
        writeU32(table, entry + 4, 1)
        writeU32(table, entry + 8, spec.value)
      } else if (spec.kind === 'rational') {
        writeU16(table, entry + 2, 5)
        writeU32(table, entry + 4, 1)
        const bytes = Buffer.alloc(8)
        writeU32(bytes, 0, spec.num)
        writeU32(bytes, 4, spec.den)
        writeU32(table, entry + 8, extraCursor)
        extraChunks.push(bytes)
        extraCursor += 8
      }
    }
    return Buffer.concat([table, ...extraChunks])
  }

  const header = Buffer.alloc(8)
  header.write(le ? 'II' : 'MM', 0, 'latin1')
  writeU16(header, 2, 42)
  writeU32(header, 4, 8)

  if (!exifTags.length) {
    return Buffer.concat([header, encodeIfd(ifd0Tags, 8)])
  }
  const withPointer: TagSpec[] = [...ifd0Tags, { tag: 0x8769, kind: 'long', value: 0 }]
  const probe = encodeIfd(withPointer, 8)
  const exifOffset = 8 + probe.length
  const finalIfd0 = encodeIfd([...ifd0Tags, { tag: 0x8769, kind: 'long', value: exifOffset }], 8)
  const exifBuf = encodeIfd(exifTags, exifOffset)
  return Buffer.concat([header, finalIfd0, exifBuf])
}

function makeJpegWithExif(tiff: Buffer, extraApp1?: Buffer): Buffer {
  const raw = jpeg.encode({ width: 16, height: 12, data: Buffer.alloc(16 * 12 * 4, 128) }, 90).data
  const app1Payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])
  const app1 = Buffer.alloc(4 + app1Payload.length)
  app1[0] = 0xff; app1[1] = 0xe1
  app1.writeUInt16BE(app1Payload.length + 2, 2)
  app1Payload.copy(app1, 4)

  const segments: Buffer[] = [raw.subarray(0, 2)]
  if (extraApp1) {
    const seg = Buffer.alloc(4 + extraApp1.length)
    seg[0] = 0xff; seg[1] = 0xe1
    seg.writeUInt16BE(extraApp1.length + 2, 2)
    extraApp1.copy(seg, 4)
    segments.push(seg)
  }
  segments.push(app1, raw.subarray(2))
  return Buffer.concat(segments)
}

function box(type: string, payload: Buffer): Buffer {
  const out = Buffer.alloc(8 + payload.length)
  out.writeUInt32BE(out.length, 0)
  out.write(type, 4, 'latin1')
  payload.copy(out, 8)
  return out
}

function makeSyntheticHeicIsobmff(tiff: Buffer, withExifPrefix: boolean): Buffer {
  const ftyp = box('ftyp', Buffer.from('heic\x00\x00\x00\x00mif1heic', 'latin1'))
  const exifPayload = withExifPrefix
    ? Buffer.concat([Buffer.from([0, 0, 0, 6]), Buffer.from('Exif\0\0', 'latin1'), tiff])
    : Buffer.concat([Buffer.from([0, 0, 0, 0]), tiff])

  const infePayload = Buffer.alloc(16)
  infePayload[0] = 2 // version 2
  infePayload.writeUInt16BE(7, 4) // item_ID = 7
  infePayload.write('Exif', 8, 'latin1')
  const infe = box('infe', infePayload)

  const iinfHeader = Buffer.alloc(6)
  iinfHeader[0] = 0 // version 0
  iinfHeader.writeUInt16BE(1, 4) // entry_count = 1
  const iinf = box('iinf', Buffer.concat([iinfHeader, infe]))

  const makeMeta = (mdatDataOffset: number) => {
    const ilocPayload = Buffer.alloc(4 + 2 + 2 + 2 + 2 + 2 + 4 + 4)
    ilocPayload[0] = 0 // version 0
    ilocPayload[4] = 0x44 // offsetSize=4, lengthSize=4
    ilocPayload[5] = 0x00 // baseOffsetSize=0
    ilocPayload.writeUInt16BE(1, 6) // item_count = 1
    ilocPayload.writeUInt16BE(7, 8) // item_ID = 7
    ilocPayload.writeUInt16BE(0, 10) // data_reference_index
    ilocPayload.writeUInt16BE(1, 12) // extent_count = 1
    ilocPayload.writeUInt32BE(mdatDataOffset, 14)
    ilocPayload.writeUInt32BE(exifPayload.length, 18)
    const iloc = box('iloc', ilocPayload)
    return box('meta', Buffer.concat([Buffer.alloc(4), iinf, iloc]))
  }

  const probeMeta = makeMeta(0)
  const mdatDataOffset = ftyp.length + probeMeta.length + 8
  const meta = makeMeta(mdatDataOffset)
  const mdat = box('mdat', exifPayload)
  return Buffer.concat([ftyp, meta, mdat])
}

describe('readExif', () => {
  it('리틀엔디안(II) JPEG의 촬영 시각·카메라·노출·ISO·초점거리·렌즈를 파싱한다', () => {
    const tiff = buildTiff(true, [
      { tag: 0x010f, kind: 'ascii', value: 'Apple' },
      { tag: 0x0110, kind: 'ascii', value: 'iPhone 16 Pro' },
      { tag: 0x0132, kind: 'ascii', value: '2026:11:29 15:00:00' }
    ], [
      { tag: 0x9003, kind: 'ascii', value: '2026:11:29 14:32:10' },
      { tag: 0x9004, kind: 'ascii', value: '2026:11:29 14:33:00' },
      { tag: 0x829a, kind: 'rational', num: 1, den: 125 },
      { tag: 0x829d, kind: 'rational', num: 18, den: 10 },
      { tag: 0x8827, kind: 'short', value: 100 },
      { tag: 0x920a, kind: 'rational', num: 26, den: 1 },
      { tag: 0xa434, kind: 'ascii', value: 'iPhone 16 Pro back triple camera 6.765mm f/1.78' }
    ])
    const jpg = makeJpegWithExif(tiff)
    const exif = readExif(jpg)
    expect(exif).toEqual({
      takenAt: new Date(2026, 10, 29, 14, 32, 10).getTime(),
      takenAtText: '2026.11.29 14:32',
      make: 'Apple',
      model: 'iPhone 16 Pro',
      lens: 'iPhone 16 Pro back triple camera 6.765mm f/1.78',
      focalLength: '26mm',
      fNumber: 'f/1.8',
      exposureTime: '1/125s',
      iso: 100
    })
  })

  it('빅엔디안(MM) JPEG과 XMP 선행 APP1, 날짜 우선순위(Digitized/DateTime) 및 긴 노출을 파싱한다', () => {
    const tiff = buildTiff(false, [
      { tag: 0x010f, kind: 'ascii', value: 'SONY' },
      { tag: 0x0110, kind: 'ascii', value: 'ILCE-7M4' },
      { tag: 0x0132, kind: 'ascii', value: '2026:05:01 09:05:00' }
    ], [
      { tag: 0x9004, kind: 'ascii', value: '2026:05:01 08:45:30' },
      { tag: 0x829a, kind: 'rational', num: 15, den: 10 },
      { tag: 0x829d, kind: 'rational', num: 28, den: 10 },
      { tag: 0x8827, kind: 'short', value: 3200 },
      { tag: 0x920a, kind: 'rational', num: 245, den: 10 }
    ])
    const xmp = Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>', 'latin1')
    const exif = readExif(makeJpegWithExif(tiff, xmp))
    expect(exif).toEqual({
      takenAt: new Date(2026, 4, 1, 8, 45, 30).getTime(),
      takenAtText: '2026.05.01 08:45',
      make: 'SONY',
      model: 'ILCE-7M4',
      focalLength: '24.5mm',
      fNumber: 'f/2.8',
      exposureTime: '1.5s',
      iso: 3200
    })

    // DateTimeOriginal이 없고 DateTimeDigitized도 없으면 IFD0 DateTime을 사용한다.
    const fallbackTiff = buildTiff(false, [
      { tag: 0x0132, kind: 'ascii', value: '2025:12:31 23:59:59' }
    ], [
      { tag: 0x829a, kind: 'rational', num: 4, den: 5 }
    ])
    expect(readExif(makeJpegWithExif(fallbackTiff))).toEqual({
      takenAt: new Date(2025, 11, 31, 23, 59, 59).getTime(),
      takenAtText: '2025.12.31 23:59',
      exposureTime: '0.8s'
    })
  })

  it('HEIC ISOBMFF Exif 아이템(0 오프셋·Exif 헤더 오프셋)과 시그니처 스캔을 지원한다', () => {
    const tiff = buildTiff(true, [
      { tag: 0x0110, kind: 'ascii', value: 'iPhone 15' }
    ], [
      { tag: 0x9003, kind: 'ascii', value: '2026:10:15 11:20:00' },
      { tag: 0x8827, kind: 'short', value: 64 }
    ])
    const expected = {
      takenAt: new Date(2026, 9, 15, 11, 20, 0).getTime(),
      takenAtText: '2026.10.15 11:20',
      model: 'iPhone 15',
      iso: 64
    }
    expect(readExif(makeSyntheticHeicIsobmff(tiff, false))).toEqual(expected)
    expect(readExif(makeSyntheticHeicIsobmff(tiff, true))).toEqual(expected)

    // meta/iloc 없이 mdat 안에 Exif\0\0 + TIFF만 있는 경우도 폴백 스캔으로 읽는다.
    const ftyp = box('ftyp', Buffer.from('heic\x00\x00\x00\x00heic', 'latin1'))
    const rawFallback = Buffer.concat([ftyp, Buffer.from([0, 0, 0, 0]), Buffer.from('Exif\0\0', 'latin1'), tiff])
    expect(readExif(rawFallback)).toEqual(expected)
  })

  it('EXIF 없는 PNG·JPEG과 손상/악성 버퍼를 예외 없이 undefined로 처리한다', () => {
    const png = PNG.sync.write(new PNG({ width: 8, height: 8 }))
    expect(readExif(png)).toBeUndefined()

    const plainJpg = jpeg.encode({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 200) }, 90).data
    expect(readExif(plainJpg)).toBeUndefined()

    const malformedInputs = [
      new Uint8Array(0),
      new Uint8Array([0xff, 0xd8]),
      new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x01]), // length < 2
      new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00]), // length overflow
      Buffer.from('ffd8ffe1001845786966000049492a00ffffffff', 'hex'), // out-of-bounds IFD0 offset
      Buffer.from('ffd8ffe1001e45786966000049492a0008000000ffff0f010200ffffffff00000000', 'hex'), // huge IFD count & value count
      makeJpegWithExif(buildTiff(true, [
        { tag: 0x0132, kind: 'ascii', value: '0000:00:00 00:00:00' },
        { tag: 0x8769, kind: 'long', value: 8 } // self-referential pointer
      ])),
      makeJpegWithExif(buildTiff(true, [
        { tag: 0x0132, kind: 'ascii', value: '2026:02:30 10:00:00' } // invalid calendar day
      ], [
        { tag: 0x829a, kind: 'rational', num: 1, den: 0 }, // zero denominator
        { tag: 0x829d, kind: 'rational', num: 0, den: 10 },
        { tag: 0x920a, kind: 'rational', num: 50, den: 0 }
      ]))
    ]
    for (const input of malformedInputs) {
      expect(() => readExif(input)).not.toThrow()
      expect(readExif(input)).toBeUndefined()
    }
  })

  it('PhotoStore.add가 원본 JPEG에서 추출한 EXIF를 PhotoInfo에 포함한다', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'photokkumi-exif-store-'))
    try {
      const tiff = buildTiff(true, [
        { tag: 0x010f, kind: 'ascii', value: 'Canon' },
        { tag: 0x0110, kind: 'ascii', value: 'EOS R6' }
      ], [
        { tag: 0x9003, kind: 'ascii', value: '2026:11:29 18:05:00' },
        { tag: 0x8827, kind: 'short', value: 400 }
      ])
      const photoPath = join(dir, 'exif.jpg')
      await writeFile(photoPath, makeJpegWithExif(tiff))
      const store = new PhotoStore(() => 'data:image/png;base64,thumb')
      const [info] = await store.add([photoPath])
      expect(info.exif).toEqual({
        takenAt: new Date(2026, 10, 29, 18, 5, 0).getTime(),
        takenAtText: '2026.11.29 18:05',
        make: 'Canon',
        model: 'EOS R6',
        iso: 400
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
