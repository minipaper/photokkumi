import { Buffer } from 'node:buffer'
import fs from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import process from 'node:process'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { cutout, trimTransparent } from '../src/shared/picture-import.ts'

/**
 * Syncs bundled family-character emoticon presets from an external folder into
 * `src/renderer/public/emoticons/` + `manifest.json`.
 *
 * Usage:
 *   npm run emoticons:sync -- <sourceDir>
 *   (default sourceDir: ../emoticon-generator/public/stickers)
 *
 * Only direct `.png` / `.jpg` / `.jpeg` files in <sourceDir> are read.
 * `sample_emoticon.*` and subdirectories (sheets, pilot, my-character) are never copied.
 */
const MAX_SIDE = 420
const TRIM_PAD = 4
const CUTOUT_TOLERANCE = 34
const OUT_DIR = resolve(process.cwd(), 'src/renderer/public/emoticons')
const DEFAULT_SOURCE = resolve(process.cwd(), '../emoticon-generator/public/stickers')

const CHAR_KO = {
  cat: '엄마 고양이',
  lamb: '아들 양',
  raccoon: '아빠 너구리',
  'cat-lamb': '엄마+아들',
  'cat-raccoon': '엄마+아빠',
  family: '세 식구 합동'
}
const VALID_CHARS = new Set(Object.keys(CHAR_KO))
const VALID_THEMES = new Set(['범용', '먹방', '음식요리', '리뷰', '공부', '육아', '일상'])
const THEME_MAP = {
  gen: '범용',
  blog: '범용',
  food: '먹방',
  cook: '음식요리',
  rev: '리뷰',
  daily: '일상',
  study: '공부',
  parent: '육아'
}

/** High-quality premultiplied-alpha area downscale to fit within `maxSide`. */
function downscale(image, maxSide) {
  const longest = Math.max(image.width, image.height)
  if (longest <= maxSide) return image
  const scale = maxSide / longest
  const dstW = Math.max(1, Math.round(image.width * scale))
  const dstH = Math.max(1, Math.round(image.height * scale))
  const src = image.data
  const dst = new Uint8ClampedArray(dstW * dstH * 4)
  const sx = image.width / dstW
  const sy = image.height / dstH
  for (let y = 0; y < dstH; y++) {
    const y0 = y * sy
    const y1 = Math.min(image.height, (y + 1) * sy)
    const iy0 = Math.floor(y0)
    const iy1 = Math.ceil(y1)
    for (let x = 0; x < dstW; x++) {
      const x0 = x * sx
      const x1 = Math.min(image.width, (x + 1) * sx)
      const ix0 = Math.floor(x0)
      const ix1 = Math.ceil(x1)
      let r = 0, g = 0, b = 0, a = 0, weightSum = 0
      for (let py = iy0; py < iy1; py++) {
        const wy = Math.min(y1, py + 1) - Math.max(y0, py)
        if (wy <= 0) continue
        const row = py * image.width
        for (let px = ix0; px < ix1; px++) {
          const wx = Math.min(x1, px + 1) - Math.max(x0, px)
          if (wx <= 0) continue
          const w = wx * wy
          const p = (row + px) * 4
          const alpha = src[p + 3] / 255
          r += src[p] * alpha * w
          g += src[p + 1] * alpha * w
          b += src[p + 2] * alpha * w
          a += alpha * w
          weightSum += w
        }
      }
      const out = (y * dstW + x) * 4
      const avgA = weightSum > 0 ? a / weightSum : 0
      if (avgA > 1e-4) {
        dst[out] = Math.round(r / a)
        dst[out + 1] = Math.round(g / a)
        dst[out + 2] = Math.round(b / a)
        dst[out + 3] = Math.round(avgA * 255)
      }
    }
  }
  return { data: dst, width: dstW, height: dstH }
}

function encodePng(image) {
  const png = new PNG({ width: image.width, height: image.height })
  png.data = Buffer.from(image.data)
  return PNG.sync.write(png, { deflateLevel: 9, filterType: 4 })
}

async function readMetadataMap(sourceDir) {
  const map = new Map()
  const metaPath = resolve(sourceDir, '../../src/data/stickers.ts')
  try {
    const text = await fs.readFile(metaPath, 'utf8')
    const anchor = text.indexOf('= [')
    const start = anchor >= 0 ? anchor + 2 : text.indexOf('[')
    const end = text.lastIndexOf(']')
    if (start < 0 || end <= start) return map
    const entries = JSON.parse(text.slice(start, end + 1))
    if (!Array.isArray(entries)) return map
    for (const item of entries) {
      if (item && typeof item.id === 'string') map.set(item.id, item)
    }
  } catch { /* optional metadata file */ }
  return map
}

function deriveMeta(id, meta) {
  let character = 'family'
  if (typeof meta?.character === 'string' && VALID_CHARS.has(meta.character)) {
    character = meta.character
  } else if (id.startsWith('cat-lamb-')) {
    character = 'cat-lamb'
  } else if (id.startsWith('cat-raccoon-')) {
    character = 'cat-raccoon'
  } else if (id.startsWith('family-')) {
    character = 'family'
  } else if (id.startsWith('cat-')) {
    character = 'cat'
  } else if (id.startsWith('lamb-')) {
    character = 'lamb'
  } else if (id.startsWith('raccoon-')) {
    character = 'raccoon'
  }

  let theme = typeof meta?.category === 'string' && VALID_THEMES.has(meta.category.trim()) ? meta.category.trim() : ''
  if (!theme) {
    const parts = id.split('-')
    const key = (parts[0] === 'cat' && (parts[1] === 'lamb' || parts[1] === 'raccoon')) ? parts[2] : parts[1]
    theme = THEME_MAP[key] ?? '일상'
  }

  const name = (typeof meta?.title === 'string' && meta.title.trim()
    ? meta.title.trim()
    : `${CHAR_KO[character]} ${id.replace(/^(cat-lamb|cat-raccoon|cat|lamb|raccoon|family)-/, '')}`).slice(0, 40)

  const defaultCaption = typeof meta?.defaultCaption === 'string' ? meta.defaultCaption : undefined
  const suggestedCaptions = Array.isArray(meta?.suggestedCaptions)
    ? meta.suggestedCaptions.filter(value => typeof value === 'string').slice(0, 8)
    : undefined

  return { character, theme, name, defaultCaption, suggestedCaptions }
}

function needsCutout(image) {
  const { data, width, height } = image
  let borderTotal = 0, borderOpaqueWhite = 0
  const check = (x, y) => {
    const p = (y * width + x) * 4
    borderTotal++
    if (data[p + 3] > 200 && data[p] >= 220 && data[p + 1] >= 220 && data[p + 2] >= 220) borderOpaqueWhite++
  }
  for (let x = 0; x < width; x++) { check(x, 0); check(x, height - 1) }
  for (let y = 1; y < height - 1; y++) { check(0, y); check(width - 1, y) }
  return borderTotal > 0 && borderOpaqueWhite / borderTotal >= 0.5
}

async function main() {
  const sourceDir = resolve(process.argv[2] ?? DEFAULT_SOURCE)
  const entries = await fs.readdir(sourceDir, { withFileTypes: true })
  const files = entries
    .filter(entry => entry.isFile())
    .map(entry => entry.name)
    .filter(name => /\.(png|jpe?g)$/i.test(name) && !/^sample_emoticon\./i.test(name) && !name.startsWith('.'))
    .sort()

  if (!files.length) throw new Error(`No PNG/JPG files found in ${sourceDir}`)

  const metaMap = await readMetadataMap(sourceDir)
  await fs.mkdir(OUT_DIR, { recursive: true })
  // Remove previous generated images and manifest while preserving LICENSE.md.
  for (const entry of await fs.readdir(OUT_DIR, { withFileTypes: true })) {
    if (entry.isFile() && (/\.(png|webp)$/i.test(entry.name) || entry.name === 'manifest.json')) {
      await fs.unlink(join(OUT_DIR, entry.name))
    }
  }

  const items = []
  let totalBytes = 0
  let cutoutCount = 0
  let keptCount = 0
  for (const fileName of files) {
    const ext = extname(fileName).toLowerCase()
    const id = basename(fileName, ext).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '')
    if (!id) continue
    const raw = await fs.readFile(join(sourceDir, fileName))
    let rgba
    if (ext === '.jpg' || ext === '.jpeg') {
      const decoded = jpeg.decode(raw, { useTArray: true })
      rgba = { data: new Uint8ClampedArray(decoded.data), width: decoded.width, height: decoded.height }
    } else {
      const decoded = PNG.sync.read(raw)
      rgba = { data: new Uint8ClampedArray(decoded.data), width: decoded.width, height: decoded.height }
    }
    if (needsCutout(rgba)) {
      rgba = cutout(rgba, { tolerance: CUTOUT_TOLERANCE, innerWhite: false })
      cutoutCount++
    } else {
      keptCount++
    }
    const trimmed = trimTransparent(rgba, TRIM_PAD)
    if (!trimmed) {
      process.stderr.write(`Skipped empty image: ${fileName}\n`)
      continue
    }
    const scaled = downscale(trimmed, MAX_SIDE)
    const encoded = encodePng(scaled)
    const outFile = `${id}.png`
    await fs.writeFile(join(OUT_DIR, outFile), encoded)
    totalBytes += encoded.byteLength

    const derived = deriveMeta(id, metaMap.get(id))
    items.push({
      id,
      character: derived.character,
      theme: derived.theme,
      name: derived.name,
      file: outFile,
      sourceFile: fileName,
      ...(derived.defaultCaption ? { defaultCaption: derived.defaultCaption } : {}),
      ...(derived.suggestedCaptions?.length ? { suggestedCaptions: derived.suggestedCaptions } : {})
    })
  }

  const manifest = { schemaVersion: 1, items }
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  await fs.writeFile(join(OUT_DIR, 'manifest.json'), manifestBytes)
  totalBytes += manifestBytes.byteLength

  process.stdout.write(`Synced ${items.length} emoticons (${cutoutCount} cut out, ${keptCount} already transparent) from ${sourceDir} -> ${OUT_DIR} (${(totalBytes / 1024 / 1024).toFixed(2)} MiB, ${totalBytes} bytes)\n`)
}

main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exit(1)
})
