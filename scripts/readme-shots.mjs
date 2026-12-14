import { _electron as electron } from '@playwright/test'
import { createHash } from 'node:crypto'
import { copyFile, mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
import { PNG } from 'pngjs'

// Regenerates docs/images/*.png using free Unsplash photography (with optional offline fallback):
//   npm run build && npm run shots
// Flags:
//   --strict-photos   Fail if Unsplash photo download fails (prevents silent fallback to synthetic art).
//   --with-ai         Also capture AI screenshots (demoire, ai-eraser, ai-bg + before/after crops)
//                     using SHA-256 verified ONNX models cached under ~/.cache/photokkumi-ai-models.
//   --ai-only         Run only the --with-ai captures without regenerating the 12 core screenshots.
// Optional cache env vars:
//   PHOTOKKUMI_SHOT_CACHE=/path/to/photo-cache
//   PHOTOKKUMI_MODEL_CACHE=/path/to/model-cache

const args = new Set(process.argv.slice(2))
const STRICT_PHOTOS = args.has('--strict-photos')
const AI_ONLY = args.has('--ai-only')
const WITH_AI = args.has('--with-ai') || AI_ONLY

const ROOT = process.cwd()
const OUT = resolve(ROOT, 'docs/images-raw')
const DOCS_IMAGES = resolve(ROOT, 'docs/images')
const W = 1280
const H = 800

// docs/images/illust.png and product-studio.png show Windows Vulkan local AI and are captured by hand (docs/ai-studio.md).
const dir = await mkdtemp(join(tmpdir(), 'pk-readme-'))
const saved = join(dir, '결과')
await mkdir(saved, { recursive: true })
await mkdir(OUT, { recursive: true })
await mkdir(DOCS_IMAGES, { recursive: true })

const cacheDir = process.env.PHOTOKKUMI_SHOT_CACHE || ''
const modelCacheDir = process.env.PHOTOKKUMI_MODEL_CACHE || join(homedir(), '.cache', 'photokkumi-ai-models')

// Free Unsplash License photos (credited in docs/notices.md).
const UNSPLASH = [
  { file: '공원 산책.jpg', cache: 'couple2.jpg', url: 'https://images.unsplash.com/photo-1763739906424-757c3635e3e9?w=1600&q=85&auto=format&fit=crop' },
  { file: '거리 주차_raw.jpg', cache: 'car1.jpg', url: 'https://images.unsplash.com/photo-1763268265028-1631360c07dd?w=1600&q=85&auto=format&fit=crop' },
  { file: '성수 카페.jpg', cache: 'cafetable.jpg', url: 'https://images.unsplash.com/photo-1520209268518-aec60b8bb5ca?w=1600&q=85&auto=format&fit=crop' },
  { file: '제주 노을.jpg', cache: 'sunset.jpg', url: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=1600&q=85&auto=format&fit=crop', exif: true },
  { file: '라떼 아트.jpg', cache: 'cafe2.jpg', url: 'https://images.unsplash.com/photo-1534778101976-62847782c213?w=1600&q=85&auto=format&fit=crop' },
  { file: '체리 팬케이크.jpg', cache: 'brunch.jpg', url: 'https://images.unsplash.com/photo-1624462966542-73575ac06d69?w=1600&q=85&auto=format&fit=crop' },
  { file: '티타임.jpg', cache: 'cafe1.jpg', url: 'https://images.unsplash.com/photo-1596710629144-6f6abf933384?w=1600&q=85&auto=format&fit=crop' }
]

// Exact verified ONNX model specs matching src/shared/ai-models.ts.
const AI_MODELS = [
  {
    id: 'esdnet',
    filename: 'esdnet.onnx',
    url: 'https://github.com/minipaper/photokkumi/releases/download/models-esdnet-v1/esdnet-mix-fp32.onnx',
    bytes: 23_885_009,
    sha256: 'ef08a92a02bd081deddf8b065a8ebc02c1e177a5feeadbe7400c11284742e075'
  },
  {
    id: 'lama',
    filename: 'lama.onnx',
    url: 'https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx',
    bytes: 208_044_816,
    sha256: '1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6'
  },
  {
    id: 'ormbg',
    filename: 'ormbg.onnx',
    url: 'https://huggingface.co/onnx-community/ormbg-ONNX/resolve/main/onnx/model_fp16.onnx',
    bytes: 88_117_930,
    sha256: '06e4236d2c2fae771f56b6e4723b6ed870a554b661ea4da4a74f650bbd53cf57'
  }
]

/** Builds a clean minimal JPEG APP1 EXIF segment (Make, Model, DateTimeOriginal, Exposure, FNumber, ISO, FocalLength). */
function buildExifSegment() {
  const chunks = []
  const push = (...bufs) => chunks.push(...bufs)
  const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n, 0); return b }
  const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n, 0); return b }
  const rational = (num, den) => Buffer.concat([u32(num), u32(den)])
  const ascii = s => Buffer.from(s + '\0', 'ascii')

  const tiffParts = [Buffer.from([0x49, 0x49, 0x2a, 0x00]), u32(8)]
  const makeVal = ascii('Apple')
  const modelVal = ascii('iPhone 15 Pro')
  const dateVal = ascii('2026:11:29 17:42:00')
  const expVal = rational(1, 500)
  const fVal = rational(18, 10)
  const focalVal = rational(26, 1)

  const ifd0End = 50
  const makeOff = ifd0End
  const modelOff = makeOff + makeVal.length
  const exifIfdOff = modelOff + modelVal.length
  const exifDataOff = exifIfdOff + 66
  const expOff = exifDataOff
  const fOff = expOff + expVal.length
  const dateOff = fOff + fVal.length
  const focalOff = dateOff + dateVal.length

  const entry = (tag, type, count, valOrOff) => Buffer.concat([u16(tag), u16(type), u32(count), u32(valOrOff)])
  tiffParts.push(
    u16(3),
    entry(0x010f, 2, makeVal.length, makeOff),
    entry(0x0110, 2, modelVal.length, modelOff),
    entry(0x8769, 4, 1, exifIfdOff),
    u32(0),
    makeVal,
    modelVal,
    u16(5),
    entry(0x829a, 5, 1, expOff),
    entry(0x829d, 5, 1, fOff),
    entry(0x8827, 3, 1, 50),
    entry(0x9003, 2, dateVal.length, dateOff),
    entry(0x920a, 5, 1, focalOff),
    u32(0),
    expVal,
    fVal,
    dateVal,
    focalVal
  )
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), ...tiffParts])
  push(Buffer.from([0xff, 0xe1]))
  const len = Buffer.alloc(2); len.writeUInt16BE(payload.length + 2, 0)
  push(len, payload)
  return Buffer.concat(chunks)
}

function injectExif(jpegBytes) {
  if (jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) return jpegBytes
  let pos = 2
  if (jpegBytes[2] === 0xff && jpegBytes[3] === 0xe0 && jpegBytes.length > 6) {
    pos = 4 + jpegBytes.readUInt16BE(4)
  }
  return Buffer.concat([jpegBytes.subarray(0, pos), buildExifSegment(), jpegBytes.subarray(pos)])
}

async function prepareUnsplashPhotos() {
  for (const item of UNSPLASH) {
    const dest = join(dir, item.file)
    const cached = cacheDir ? join(cacheDir, item.cache) : ''
    let buf
    if (cached && existsSync(cached)) {
      buf = await readFile(cached)
    } else {
      const res = await globalThis.fetch(item.url, { headers: { 'User-Agent': 'PhotoKkumi-Readme/1.0' } })
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${item.file}`)
      buf = Buffer.from(await res.arrayBuffer())
    }
    if (item.exif) buf = injectExif(buf)
    await writeFile(dest, buf)
  }
  const cropRes = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', join(dir, '거리 주차_raw.jpg'), '-vf', 'crop=1600:1150:0:850', '-q:v', '2', join(dir, '거리 주차.jpg')])
  if (cropRes.status !== 0) await copyFile(join(dir, '거리 주차_raw.jpg'), join(dir, '거리 주차.jpg'))
}

async function verifySha256(filePath, expectedBytes, expectedHash) {
  const info = await stat(filePath)
  if (info.size !== expectedBytes) return false
  const buf = await readFile(filePath)
  const actual = createHash('sha256').update(buf).digest('hex')
  return actual === expectedHash
}

async function ensureAiModels(profileDir) {
  await mkdir(modelCacheDir, { recursive: true })
  const destModelsDir = join(profileDir, 'models')
  await mkdir(destModelsDir, { recursive: true })
  for (const spec of AI_MODELS) {
    const cachedPath = join(modelCacheDir, spec.filename)
    let valid = existsSync(cachedPath) && await verifySha256(cachedPath, spec.bytes, spec.sha256)
    if (!valid) {
      process.stdout.write(`Downloading AI model ${spec.id} (${Math.round(spec.bytes / 1024 / 1024)}MB)...\n`)
      const res = await globalThis.fetch(spec.url, { headers: { 'User-Agent': 'PhotoKkumi-Readme/1.0' } })
      if (!res.ok) throw new Error(`Failed to download ${spec.id}: HTTP ${res.status}`)
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length !== spec.bytes) throw new Error(`${spec.id} byte mismatch: got ${buf.length}, expected ${spec.bytes}`)
      const actual = createHash('sha256').update(buf).digest('hex')
      if (actual !== spec.sha256) throw new Error(`${spec.id} SHA-256 mismatch: ${actual}`)
      await writeFile(cachedPath, buf)
      process.stdout.write(`Verified ${spec.id} (SHA-256 OK)\n`)
    } else {
      process.stdout.write(`Using cached AI model ${spec.id}\n`)
    }
    await copyFile(cachedPath, join(destModelsDir, spec.filename))
  }
}

/** Resize shot to max 1600px long edge (macOS sips or ffmpeg fallback) and publish to docs/images/. */
function publishShot(rawPath, destName, maxEdge = 1600) {
  const destPath = join(DOCS_IMAGES, destName)
  if (!maxEdge) {
    return copyFile(rawPath, destPath)
  }
  const sips = spawnSync('sips', ['-Z', String(maxEdge), rawPath, '--out', destPath])
  if (sips.status === 0) return Promise.resolve()
  const ff = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', rawPath, '-vf', `scale='min(${maxEdge},iw)':'min(${maxEdge},ih)':force_original_aspect_ratio=decrease`, destPath])
  if (ff.status === 0) return Promise.resolve()
  return copyFile(rawPath, destPath)
}

/** Lossless exact pixel crop from a PNG file. */
async function cropPng(srcPath, destPath, x, y, w, h) {
  const src = PNG.sync.read(await readFile(srcPath))
  const out = new PNG({ width: w, height: h })
  for (let row = 0; row < h; row++) {
    const sy = y + row
    if (sy < 0 || sy >= src.height) continue
    const srcStart = (sy * src.width + x) * 4
    const dstStart = row * w * 4
    src.data.copy(out.data, dstStart, srcStart, srcStart + w * 4)
  }
  await writeFile(destPath, PNG.sync.write(out))
}

/** Generates a 100% synthetic cafe kiosk order photo with realistic LCD moire strictly inside the screen bezel. */
async function generateSyntheticKioskPhoto(page, destPath) {
  const bytes = await page.evaluate(async () => {
    const width = 1400, height = 1050
    const canvas = globalThis.document.createElement('canvas')
    canvas.width = width; canvas.height = height
    const ctx = canvas.getContext('2d')

    // Soft cafe interior backdrop (warm wood counter + bokeh wall)
    const wall = ctx.createLinearGradient(0, 0, 0, height)
    wall.addColorStop(0, '#e8dfd4')
    wall.addColorStop(0.7, '#d8c9b8')
    wall.addColorStop(1, '#a98562')
    ctx.fillStyle = wall
    ctx.fillRect(0, 0, width, height)

    // Warm bokeh circles in background
    const bokeh = [[140, 180, 90, 'rgba(255,244,222,0.38)'], [1240, 210, 110, 'rgba(255,240,210,0.35)'], [180, 560, 70, 'rgba(220,185,150,0.28)'], [1220, 620, 80, 'rgba(255,248,236,0.32)']]
    for (const [bx, by, br, fill] of bokeh) {
      ctx.fillStyle = fill; ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill()
    }
    // Wood counter at bottom
    ctx.fillStyle = '#8b6543'; ctx.fillRect(0, 860, width, 190)
    ctx.fillStyle = '#6f4e32'; ctx.fillRect(0, 860, width, 8)

    // Kiosk stand & dark bezel
    ctx.fillStyle = '#2b2d34'
    ctx.beginPath(); ctx.roundRect(275, 58, 850, 910, 28); ctx.fill()
    ctx.fillStyle = '#191b20'
    ctx.beginPath(); ctx.roundRect(290, 74, 820, 878, 18); ctx.fill()
    // Stand neck
    ctx.fillStyle = '#24262c'; ctx.fillRect(620, 960, 160, 90)

    // Screen area: x=316..1084 (768px), y=104..920 (816px)
    const sx = 316, sy = 104, sw = 768, sh = 816
    ctx.save()
    ctx.beginPath(); ctx.roundRect(sx, sy, sw, sh, 8); ctx.clip()

    // Crisp kiosk UI background
    ctx.fillStyle = '#f8f9fc'; ctx.fillRect(sx, sy, sw, sh)
    // Top blue header bar
    ctx.fillStyle = '#2554d7'; ctx.fillRect(sx, sy, sw, 118)
    ctx.fillStyle = '#ffffff'
    ctx.font = '700 40px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif'
    ctx.fillText('ORDER HERE', sx + 38, sy + 58)
    ctx.font = '500 22px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif'
    ctx.fillStyle = '#dbe7ff'
    ctx.fillText('CAFE KKUMI · 메뉴를 선택해 주세요', sx + 38, sy + 94)

    // Category pill tabs
    const tabs = ['추천 메뉴', '커피', '논커피', '디저트']
    tabs.forEach((label, idx) => {
      const tx = sx + 34 + idx * 172, ty = sy + 140
      ctx.fillStyle = idx === 0 ? '#2554d7' : '#e6ebf5'
      ctx.beginPath(); ctx.roundRect(tx, ty, 154, 48, 24); ctx.fill()
      ctx.fillStyle = idx === 0 ? '#ffffff' : '#334155'
      ctx.font = '700 21px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(label, tx + 77, ty + 32)
    })
    ctx.textAlign = 'left'

    // 4 Menu cards (2x2)
    const cards = [
      { title: '시그니처 라떼', sub: '고소한 에스프레소 + 우유', price: '5,500원', badge: 'BEST', tint: '#f3e5d0', cup: '#b57b4a' },
      { title: '바닐라 콜드브루', sub: '수제 마다가스카르 바닐라', price: '6,000원', badge: 'NEW', tint: '#e4ecf7', cup: '#6d4c35' },
      { title: '체리 팬케이크', sub: '갓 구운 수플레 + 체리콩포트', price: '11,500원', badge: '인기', tint: '#fae4e6', cup: '#c94957' },
      { title: '얼그레이 밀크티', sub: '진하게 우린 베르가못 티', price: '5,800원', badge: 'ICE', tint: '#e7f1ea', cup: '#9a714a' }
    ]
    cards.forEach((card, idx) => {
      const col = idx % 2, row = Math.floor(idx / 2)
      const cx = sx + 36 + col * 356, cy = sy + 206 + row * 256, cw = 336, ch = 242
      ctx.fillStyle = '#ffffff'
      ctx.beginPath(); ctx.roundRect(cx, cy, cw, ch, 16); ctx.fill()
      ctx.strokeStyle = '#dce3f0'; ctx.lineWidth = 2
      ctx.stroke()

      // Illustration thumbnail box inside card
      ctx.fillStyle = card.tint
      ctx.beginPath(); ctx.roundRect(cx + 16, cy + 14, cw - 32, 118, 12); ctx.fill()
      // Simple vector coffee cup / plate art
      ctx.fillStyle = '#ffffff'
      ctx.beginPath(); ctx.arc(cx + cw / 2, cy + 73, 38, 0, Math.PI * 2); ctx.fill()
      ctx.fillStyle = card.cup
      ctx.beginPath(); ctx.arc(cx + cw / 2, cy + 73, 28, 0, Math.PI * 2); ctx.fill()
      ctx.fillStyle = 'rgba(255,255,255,0.72)'
      ctx.beginPath(); ctx.arc(cx + cw / 2 - 7, cy + 67, 9, 0, Math.PI * 2); ctx.fill()

      // Badge
      ctx.fillStyle = idx === 0 ? '#ef4444' : '#2554d7'
      ctx.beginPath(); ctx.roundRect(cx + 26, cy + 24, 62, 26, 13); ctx.fill()
      ctx.fillStyle = '#ffffff'; ctx.font = '700 14px sans-serif'; ctx.textAlign = 'center'
      ctx.fillText(card.badge, cx + 57, cy + 42)
      ctx.textAlign = 'left'

      // Text
      ctx.fillStyle = '#111827'; ctx.font = '700 23px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif'
      ctx.fillText(card.title, cx + 20, cy + 166)
      ctx.fillStyle = '#64748b'; ctx.font = '500 15px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif'
      ctx.fillText(card.sub, cx + 20, cy + 191)
      ctx.fillStyle = '#2554d7'; ctx.font = '700 23px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif'
      ctx.fillText(card.price, cx + 20, cy + 224)
    })

    // Bottom cart summary bar
    ctx.fillStyle = '#1e293b'; ctx.fillRect(sx, sy + sh - 78, sw, 78)
    ctx.fillStyle = '#ffffff'; ctx.font = '700 22px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif'
    ctx.fillText('장바구니 2개 · 11,500원', sx + 34, sy + sh - 30)
    ctx.fillStyle = '#22c55e'
    ctx.beginPath(); ctx.roundRect(sx + sw - 210, sy + sh - 60, 176, 44, 10); ctx.fill()
    ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'
    ctx.fillText('결제하기', sx + sw - 122, sy + sh - 31)
    ctx.textAlign = 'left'
    ctx.restore()

    // Overlay realistic LCD camera moire interference strictly inside the screen rect!
    const img = ctx.getImageData(sx, sy, sw, sh)
    const d = img.data
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const i = (y * sw + x) * 4
        const nx = (x - sw * 0.42) / sw
        const ny = (y - sh * 0.46) / sh
        const r2 = nx * nx + ny * ny
        // Curved multi-frequency interference fringes + subtle RGB phase shift + fine LCD pixel grid
        const phase = 26 * nx + 18 * ny + 14 * r2
        const waveR = Math.sin(phase * Math.PI * 2) * 20 + Math.sin((x * 0.34 - y * 0.14) + r2 * 9) * 14
        const waveG = Math.sin((phase + 0.24) * Math.PI * 2) * 18 + Math.sin((x * 0.34 - y * 0.14) + r2 * 9 + 0.9) * 12
        const waveB = Math.sin((phase + 0.52) * Math.PI * 2) * 21 + Math.sin((x * 0.34 - y * 0.14) + r2 * 9 + 1.8) * 14
        const grid = ((x % 3 === 0 ? -9 : 4) + (y % 3 === 0 ? -7 : 3))
        d[i] = Math.max(0, Math.min(255, Math.round(d[i] + waveR + grid)))
        d[i + 1] = Math.max(0, Math.min(255, Math.round(d[i + 1] + waveG + grid)))
        d[i + 2] = Math.max(0, Math.min(255, Math.round(d[i + 2] + waveB + grid)))
      }
    }
    ctx.putImageData(img, sx, sy)

    const blob = await new Promise(resolveBlob => canvas.toBlob(resolveBlob, 'image/png'))
    return Array.from(new Uint8Array(await blob.arrayBuffer()))
  })
  await writeFile(destPath, Buffer.from(bytes))
}

// Kill every launched Electron when the script ends, even on a thrown error or Ctrl+C.
const launched = new Set()
process.once('exit', () => { for (const child of launched) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(130))

const launch = async (profile = 'profile') => {
  const profileDir = join(dir, profile)
  const target = await electron.launch({
    args: ['--force-device-scale-factor=2', resolve(ROOT, 'out/main/index.js'), `--user-data-dir=${profileDir}`],
    env: { ...process.env, ELECTRON_RENDERER_URL: '' }
  })
  launched.add(target.process())
  return target
}

let useReal = true
try {
  await prepareUnsplashPhotos()
} catch (err) {
  if (STRICT_PHOTOS) {
    process.stderr.write(`--strict-photos failed: ${err.message}\n`)
    process.exit(1)
  }
  useReal = false
  process.stderr.write(`Unsplash download skipped (${err.message}); falling back to synthetic art.\n`)
}

const path = name => join(dir, name)
const shot = async (page, name, clip) => page.screenshot({ path: join(OUT, name), ...(clip ? { clip } : {}) })
const pick = async (app, p) => app.evaluate(({ dialog }, s) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: s }) }, p)
const hideTempFolder = async page => {
  await page.evaluate("document.querySelectorAll('.folder-name').forEach(node => { if (node.textContent && node.textContent.includes('결과')) node.textContent = '블로그_완료' })")
}

if (!AI_ONLY) {
  let app = await launch('profile-core')
  let page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }, [w, h]) => { const b = BrowserWindow.getAllWindows()[0]; b.setContentSize(w, h); b.center() }, [W, H])
  await page.getByRole('button', { name: '사진 열기', exact: true }).waitFor()

  if (!useReal) {
    const src = await readFile(new URL('./readme-art.js', import.meta.url), 'utf8')
    const files = await page.evaluate(`(async () => { ${src}; return art() })()`)
    for (const [name, data] of Object.entries(files)) await writeFile(path(name), Buffer.from(data))
  }

  const field = async (name, v) => { const f = page.getByRole('spinbutton', { name, exact: true }); await f.fill(String(v)); await f.press('Tab') }

  // Wait for initial default sticker pack seeding (48 stickers including pack 3) before opening photos.
  await page.getByRole('button', { name: '고양이 정면 배치', exact: true }).waitFor({ timeout: 20000 })
  const photoNames = useReal
    ? ['공원 산책.jpg', '거리 주차.jpg', '성수 카페.jpg', '제주 노을.jpg', '라떼 아트.jpg', '체리 팬케이크.jpg', '티타임.jpg']
    : ['산책.png', '거리.png', '카페.png', '노을.png', '세로 산책.png']
  await pick(app, photoNames.map(path))
  await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await page.getByRole('button', { name: /^사진 1:/ }).waitFor({ timeout: 20000 })
  await page.waitForTimeout(500)

  const openNums = page.getByRole('button', { name: '위치·크기 숫자로 조정', exact: true })
  const place = async (name, x, y, w, r = 0) => {
    const btn = page.getByRole('button', { name: `${name} 배치`, exact: true })
    await btn.scrollIntoViewIfNeeded()
    await btn.click(); await page.waitForTimeout(220)
    if (await openNums.getAttribute('aria-expanded') !== 'true') await openNums.click()
    await field('중심 X', x); await field('중심 Y', y); await field('스티커 너비', w); if (r) await field('회전', r)
  }

  // 1. Hero edit.png: real couple photo + 7-direction animals + Pack 3 hand-drawn blog deco stickers!
  await place('고양이 정면', 725, 365, 345, -7)
  await place('너구리 왼쪽 반측면', 1075, 445, 320, 6)
  await place('반짝이 묶음', 1245, 255, 185, 8)
  await place('작은 왕관', 610, 175, 130, -18)
  await pick(app, [saved]); await page.keyboard.press('ControlOrMeta+s'); await page.waitForTimeout(1100)
  if (await openNums.getAttribute('aria-expanded') === 'true') await openNums.click()
  await page.locator('button', { hasText: '2. 너구리 왼쪽 반측면' }).click(); await page.waitForTimeout(250)
  // Scroll sticker library down slightly so Pack 3 hand-drawn stickers are also visible in the panel!
  await page.getByRole('button', { name: '작은 왕관 배치', exact: true }).scrollIntoViewIfNeeded()
  await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(300)
  await shot(page, 'edit.png')

  // 2. blur.png: real parked white car — rectangular mosaic over plate + kraft masking tape over address.
  await page.getByRole('button', { name: /^사진 2:/ }).click(); await page.waitForTimeout(700)
  await page.getByRole('tab', { name: /^가림/ }).click()
  const box = await page.locator('.canvas-area canvas').first().boundingBox()
  const drawRegion = async (dx, dy) => {
    const x = box.x + box.width / 2 + dx, y = box.y + box.height / 2 + dy
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 70, y + 40, { steps: 5 }); await page.mouse.up(); await page.waitForTimeout(250)
  }
  await page.getByRole('radio', { name: '▭ 사각형' }).click()
  await page.getByRole('radio', { name: '모자이크' }).click()
  await page.getByRole('spinbutton', { name: '가림 강도', exact: true }).fill('55')
  await drawRegion(-180, 120)
  if (await openNums.getAttribute('aria-expanded') !== 'true') await openNums.click()
  await field('중심 X', 378); await field('중심 Y', 858); await field('영역 너비', 142); await field('영역 높이', 70)
  await page.mouse.click(box.x + 80, box.y + 80); await page.waitForTimeout(200)
  await page.getByRole('radio', { name: '테이프' }).click()
  await page.getByRole('radio', { name: '크라프트' }).click()
  await drawRegion(40, -140)
  await field('중심 X', 862); await field('중심 Y', 240); await field('영역 너비', 135); await field('영역 높이', 64)
  if (await openNums.getAttribute('aria-expanded') === 'true') await openNums.click()
  await page.evaluate('document.activeElement?.blur()')
  await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(500)
  await shot(page, 'blur.png')

  // 3. annotations.png: real cafe interior — callout box, arrow, numbered badges, 2x loupe.
  await page.getByRole('button', { name: /^사진 3:/ }).click()
  await page.getByRole('button', { name: '버리기', exact: true }).first().click(); await page.waitForTimeout(700)
  await page.getByRole('tab', { name: /^주석/ }).click(); await page.waitForTimeout(250)
  const stage = await page.evaluate(`(() => {
    const el = document.querySelector('.canvas-area canvas')
    const r = el.getBoundingClientRect()
    const scale = Math.min((r.width - 24) / 1600, (r.height - 24) / 1370)
    const ox = r.left + (r.width - 1600 * scale) / 2
    const oy = r.top + (r.height - 1370 * scale) / 2
    return { ox, oy, scale, w: 1600 * scale, h: 1370 * scale }
  })()`)
  const pt = (rx, ry) => ({ x: stage.ox + stage.w * rx, y: stage.oy + stage.h * ry })
  await page.getByRole('radio', { name: /강조/ }).click()
  await page.getByRole('radio', { name: '주황' }).click()
  { const a = pt(0.28, 0.21), b = pt(0.45, 0.39); await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(220) }
  await page.getByRole('radio', { name: /화살표/ }).click()
  await page.getByRole('radio', { name: '빨강' }).click()
  { const a = pt(0.22, 0.85), b = pt(0.36, 0.72); await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(220) }
  await page.getByRole('radio', { name: /번호/ }).click()
  await page.getByRole('radio', { name: '빨강' }).click()
  { const p1 = pt(0.27, 0.20); await page.mouse.click(p1.x, p1.y); await page.waitForTimeout(200) }
  { const p2 = pt(0.21, 0.86); await page.mouse.click(p2.x, p2.y); await page.waitForTimeout(200) }
  await page.getByRole('radio', { name: /돋보기/ }).click()
  await page.getByRole('radio', { name: '파랑' }).click()
  { const a = pt(0.95, 0.22), b = pt(0.76, 0.56); await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(250) }
  const loupeSize = page.getByRole('spinbutton', { name: '돋보기 크기', exact: true })
  if (await loupeSize.isVisible().catch(() => false)) { await loupeSize.fill('115'); await loupeSize.press('Tab') }
  await page.evaluate('document.activeElement?.blur()')
  await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(500)
  await shot(page, 'annotations.png')

  // 4. frame.png: real ocean sunset with EXIF info frame + subtle watermark.
  await page.getByRole('button', { name: /^사진 4:/ }).click()
  await page.getByRole('button', { name: '버리기', exact: true }).first().click(); await page.waitForTimeout(700)
  await page.getByRole('button', { name: '저장 설정' }).click(); await page.waitForTimeout(200)
  await page.getByRole('tab', { name: '워터마크' }).click(); await page.waitForTimeout(200)
  await page.getByRole('checkbox', { name: /워터마크 자동 넣기/ }).check()
  const wmInput = page.locator('#output-settings input[type="text"]')
  await wmInput.fill('@photokkumi_blog')
  await page.getByRole('button', { name: '저장 설정' }).click(); await page.waitForTimeout(250)
  await page.getByRole('tab', { name: /^프레임/ }).click(); await page.waitForTimeout(250)
  await page.getByRole('radio', { name: 'EXIF' }).click()
  await page.getByRole('radio', { name: '크림' }).click()
  await page.getByRole('textbox', { name: '한 줄 메모' }).fill('오후 5시, 노을이 번지는 바다')
  await page.evaluate('document.activeElement?.blur()')
  await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(550)
  await shot(page, 'frame.png')
  await page.getByRole('button', { name: '저장 설정' }).click()
  await page.getByRole('tab', { name: '워터마크' }).click()
  await page.getByRole('checkbox', { name: /워터마크 자동 넣기/ }).uncheck()
  await page.getByRole('button', { name: '저장 설정' }).click(); await page.waitForTimeout(200)
  await page.getByRole('button', { name: '초기화' }).click(); await page.waitForTimeout(200)

  // 5. thumb.png & thumb-result.png: v0.1.49 flagship blog thumbnail (double outline + bottom gradient dim + polaroid photo inset)!
  await page.getByRole('button', { name: /^사진 5:/ }).click()
  await page.getByRole('button', { name: '버리기', exact: true }).first().click(); await page.waitForTimeout(600)
  await page.getByRole('tab', { name: '썸네일 만들기' }).click(); await page.waitForTimeout(450)
  await page.getByRole('radio', { name: '테마: 노랑' }).click(); await page.waitForTimeout(200)
  const tplBtn = page.getByRole('button', { name: '템플릿: 더블 테두리 하단' })
  await tplBtn.scrollIntoViewIfNeeded()
  await tplBtn.click(); await page.waitForTimeout(450)
  await page.getByRole('tab', { name: /^글자/ }).click()
  const caption = page.getByRole('textbox', { name: '글자 내용' })
  for (const [idx, line] of [[1, '주말 카페 투어'], [2, '서울숲 라떼 맛집'], [3, '내돈내산 솔직 후기 · 주차 · 대표메뉴']]) {
    await page.getByRole('button', { name: new RegExp(`^글자 ${idx}:`) }).click()
    await caption.fill(line)
  }
  // Add a clean Polaroid photo inset of the cherry pancakes in the top-right breathing room!
  await page.getByRole('tab', { name: /^꾸미기/ }).click(); await page.waitForTimeout(250)
  await page.getByRole('button', { name: '원형·액자 사진 넣기' }).click()
  const insetDialog = page.getByRole('dialog', { name: '원형·액자 사진 넣기' })
  await insetDialog.waitFor({ timeout: 10000 })
  await insetDialog.getByRole('button', { name: `액자 사진: ${photoNames[5]}` }).click(); await page.waitForTimeout(300)
  await insetDialog.getByRole('radio', { name: '폴라로이드' }).click(); await page.waitForTimeout(200)
  await insetDialog.getByRole('textbox', { name: '폴라로이드 하단 문구' }).fill('성수 브런치')
  await insetDialog.getByRole('button', { name: '썸네일에 넣기' }).click()
  await insetDialog.waitFor({ state: 'hidden', timeout: 10000 }); await page.waitForTimeout(300)
  // Position the polaroid inset cleanly in the upper-right area so it complements the latte art & bottom title.
  if (await openNums.getAttribute('aria-expanded') !== 'true') await openNums.click()
  await field('중심 X', 820); await field('중심 Y', 265); await field('스티커 너비', 340); await field('회전', 7)
  if (await openNums.getAttribute('aria-expanded') === 'true') await openNums.click()

  // Export crisp 1080x1080 PNG as thumb-result.png for the landing page hero overlay!
  await page.getByRole('combobox', { name: '썸네일 형식' }).selectOption('png')
  await pick(app, [saved])
  await page.getByRole('button', { name: '썸네일 저장' }).click()
  await page.waitForTimeout(1000)
  const exportedThumb = join(saved, '라떼 아트_thumb.png')
  if (existsSync(exportedThumb)) {
    await copyFile(exportedThumb, join(DOCS_IMAGES, 'thumb-result.png'))
  }
  await page.evaluate('document.activeElement?.blur()')
  await page.getByRole('tab', { name: '템플릿' }).click(); await page.waitForTimeout(250)
  await tplBtn.scrollIntoViewIfNeeded()
  await page.mouse.click(W / 2 - 420, 120)
  await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(550)
  await shot(page, 'thumb.png')

  // 6. collage.png: 2x2 photo collage with top "썸네일로 보내기" button clearly visible!
  await page.getByRole('tab', { name: '사진 합치기' }).click(); await page.waitForTimeout(500)
  { const layoutPick = page.getByRole('button', { name: /^레이아웃:/ }); await layoutPick.click(); await page.getByRole('radiogroup', { name: '사진 장수' }).getByRole('radio', { name: '4장', exact: true }).click(); await page.getByRole('radio', { name: '4장 2×2' }).click(); await layoutPick.click(); await page.waitForTimeout(300) }
  for (const [cellIdx, photoIdx] of [[1, 5], [2, 6], [3, 7], [4, 4]]) {
    await page.getByRole('button', { name: new RegExp(`^칸 ${cellIdx}:`) }).click()
    await page.getByRole('button', { name: new RegExp(`^사진 ${photoIdx}:`) }).click()
    await page.waitForTimeout(250)
  }
  const collageField = async (name, v) => { const f = page.getByRole('spinbutton', { name, exact: true }); await f.fill(String(v)); await f.press('Tab') }
  await collageField('간격', 14); await collageField('모서리 둥글게', 18)
  await page.getByRole('radio', { name: '배경색: 베이지' }).click()
  await page.waitForFunction("[...document.querySelectorAll('button')].some(b => b.textContent === '합친 사진 저장' && !b.disabled)")
  await hideTempFolder(page)
  await page.evaluate('document.activeElement?.blur()')
  await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(600)
  await shot(page, 'collage.png')

  // 7. card.png & 7b. card-receipt.png: Summary cards
  await page.getByRole('tab', { name: '요약 카드 만들기', exact: true }).click(); await page.waitForTimeout(500)
  const cardHost = page.locator('[aria-label="요약 카드 만들기"]')
  await cardHost.getByRole('radio', { name: '리뷰 총평' }).click(); await page.waitForTimeout(250)
  await cardHost.getByRole('tab', { name: '디자인' }).click(); await page.waitForTimeout(200)
  await cardHost.getByRole('radio', { name: '테마: 버터 피치' }).click()
  await cardHost.getByRole('radio', { name: '다꾸 스티커' }).click(); await page.waitForTimeout(300)
  await hideTempFolder(page)
  await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(500)
  await shot(page, 'card.png')

  await cardHost.getByRole('radio', { name: '맛집·장소' }).click(); await page.waitForTimeout(200)
  await cardHost.getByRole('radio', { name: '테마: 모카 라떼' }).click()
  await cardHost.getByRole('radio', { name: '영수증' }).click(); await page.waitForTimeout(350)
  await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(450)
  await shot(page, 'card-receipt.png')

  const clip = join(dir, '제주 바다 영상.mp4')
  spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-i', path(photoNames[3]), '-f', 'lavfi', '-i', 'sine=frequency=330:duration=6', '-vf', "scale=1600:-2,zoompan=z='1.0+0.002*on':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=180:s=1280x720:fps=30", '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip])

  await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  app = await launch('profile-extra')
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }, [w, h]) => { const b = BrowserWindow.getAllWindows()[0]; b.setContentSize(w, h); b.center() }, [W, H])

  // 8. maker.png & 8b. divider.png
  await page.getByRole('tab', { name: '스티커 만들기', exact: true }).click()
  await page.getByRole('tab', { name: '문구', exact: true }).click()
  await page.getByRole('button', { name: /^식사권 제공/ }).click()
  await page.getByRole('tab', { name: '디자인', exact: true }).click()
  await page.getByRole('button', { name: '디자인: 연한 카드' }).click()
  await page.getByRole('tab', { name: '스타일', exact: true }).click()
  await page.getByRole('radio', { name: '강조색: 민트' }).click(); await page.getByRole('radio', { name: '크게', exact: true }).click()
  await page.getByRole('tab', { name: '디자인', exact: true }).click()
  await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(700)
  await shot(page, 'maker.png')

  await page.getByRole('radio', { name: '구분선', exact: true }).click(); await page.waitForTimeout(250)
  await page.getByRole('button', { name: '구분선 프리셋: 하트 · 오늘의 레시피', exact: true }).click(); await page.waitForTimeout(250)
  await page.getByRole('radio', { name: '구분선 아이콘: 커피', exact: true }).scrollIntoViewIfNeeded()
  await page.getByRole('radio', { name: '구분선 아이콘: 체크', exact: true }).scrollIntoViewIfNeeded()
  await page.getByRole('radio', { name: '구분선 아이콘: 하트', exact: true }).scrollIntoViewIfNeeded()
  await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(500)
  await shot(page, 'divider.png')

  // 9. emoticon.png
  await page.getByRole('tab', { name: '이모티콘 만들기', exact: true }).click()
  const emo = page.locator('[aria-label="이모티콘 만들기"]')
  await emo.getByRole('radio', { name: '프리셋: 엄마 하트 뿅뿅', exact: true }).click()
  await emo.getByRole('tab', { name: '배치', exact: true }).click()
  await emo.getByRole('checkbox', { name: '흰 테두리(칼선)' }).check()
  await emo.getByRole('tab', { name: '글자', exact: true }).click()
  await emo.getByRole('textbox', { name: '이모티콘 문구', exact: true }).fill('너무 좋아요!')
  await emo.getByRole('radio', { name: '둥근 뱃지', exact: true }).click()
  await emo.getByRole('tab', { name: '캐릭터', exact: true }).click()
  await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(600)
  await shot(page, 'emoticon.png')

  // 10. gif.png
  await page.getByRole('tab', { name: '동영상' }).click()
  await pick(app, [clip]); await page.getByRole('button', { name: '동영상 열기' }).click()
  await page.getByTestId('gif-frame').waitFor({ timeout: 30000 })
  await page.getByRole('spinbutton', { name: '끝 시간' }).fill('4.5'); await page.getByRole('spinbutton', { name: '시작 시간' }).fill('1')
  await page.getByRole('combobox', { name: '자르기 비율' }).selectOption('1:1')
  await page.getByRole('combobox', { name: '목표 용량' }).selectOption('5')
  await page.waitForTimeout(700)
  await shot(page, 'gif.png')

  await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  for (const name of ['edit', 'blur', 'annotations', 'frame', 'thumb', 'collage', 'card', 'card-receipt', 'maker', 'divider', 'emoticon', 'gif']) {
    await publishShot(join(OUT, `${name}.png`), `${name}.png`, 1600)
  }
  process.stdout.write('Core screenshots published.\n')
}

if (WITH_AI) {
  const aiProfileDir = join(dir, 'profile-ai')
  const aiSavedDir = join(dir, 'ai-out')
  await mkdir(aiSavedDir, { recursive: true })
  try {
    await ensureAiModels(aiProfileDir)
    const app = await launch('profile-ai')
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }, [w, h]) => { const b = BrowserWindow.getAllWindows()[0]; b.setContentSize(w, h); b.center() }, [W, H])
    await page.getByRole('button', { name: '사진 열기', exact: true }).waitFor()

    const kioskPath = join(dir, '키오스크 주문.png')
    await generateSyntheticKioskPhoto(page, kioskPath)
    const cafePath = path('성수 카페.jpg')
    const couplePath = path('공원 산책.jpg')

    await pick(app, [cafePath, couplePath, kioskPath])
    await page.getByRole('button', { name: '사진 열기', exact: true }).click()
    await page.getByRole('button', { name: /^사진 3:/ }).waitFor({ timeout: 20000 })
    await page.waitForTimeout(500)

    // Ensure PNG output format for crisp lossless before/after exports
    await page.getByRole('button', { name: '저장 설정' }).click(); await page.waitForTimeout(200)
    const pngRadio = page.getByRole('radio', { name: /PNG/ }).first()
    if (await pngRadio.isVisible().catch(() => false)) await pngRadio.click()
    await page.getByRole('button', { name: '저장 설정' }).click(); await page.waitForTimeout(200)

    const getCanvasStage = async (imgW, imgH) => page.evaluate(([w, h]) => {
      const el = globalThis.document.querySelector('.canvas-area canvas')
      const r = el.getBoundingClientRect()
      const scale = Math.min((r.width - 24) / w, (r.height - 24) / h)
      const ox = r.left + (r.width - w * scale) / 2
      const oy = r.top + (r.height - h * scale) / 2
      return { ox, oy, scale, w: w * scale, h: h * scale }
    }, [imgW, imgH])

    // A. AI Eraser (LaMa): erase the prominent front stainless cutlery cup on the wooden table
    try {
      await page.getByRole('button', { name: /^사진 1:/ }).click(); await page.waitForTimeout(500)
      await page.locator('.side-tabs').getByRole('tab', { name: /^AI/ }).click(); await page.waitForTimeout(300)
      await page.getByRole('radio', { name: /^AI 지우개/ }).click(); await page.waitForTimeout(250)
      await page.getByTestId('ai-eraser-controls').waitFor({ timeout: 15000 })
      const brushSlider = page.getByRole('slider', { name: '지우개 브러시 크기' })
      await brushSlider.fill('76')

      const st = await getCanvasStage(1600, 1370)
      const p = (rx, ry) => ({ x: st.ox + st.w * rx, y: st.oy + st.h * ry })
      // Paint generously over the center stainless cutlery cup & silverware on the long wooden table!
      const s1 = p(0.512, 0.562), s2 = p(0.516, 0.678), s3 = p(0.530, 0.615), s4 = p(0.500, 0.615)
      await page.mouse.move(s1.x, s1.y); await page.mouse.down()
      await page.mouse.move(s2.x, s2.y, { steps: 12 })
      await page.mouse.move(s3.x, s3.y, { steps: 6 })
      await page.mouse.move(s4.x, s4.y, { steps: 6 })
      await page.mouse.up(); await page.waitForTimeout(300)

      await page.getByRole('button', { name: '지우기 실행' }).click()
      await page.getByRole('heading', { name: /적용된 지우개/ }).waitFor({ timeout: 120000 })
      await page.waitForTimeout(500)

      // Export clean erased image for exact before/after slider comparison (no red brush, no UI)
      await pick(app, [aiSavedDir])
      await page.keyboard.press('ControlOrMeta+s')
      await page.waitForTimeout(1500)
      const erasedOut = join(aiSavedDir, '성수 카페_kkumi.png')
      if (existsSync(erasedOut)) {
        // Produce matching 1200x800 crops centered cleanly on the wooden table & erased middle cutlery cup!
        const rawCafePng = join(dir, 'cafe_before.png')
        spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', cafePath, rawCafePng])
        await cropPng(rawCafePng, join(DOCS_IMAGES, 'eraser-before.png'), 200, 320, 1200, 800)
        await cropPng(erasedOut, join(DOCS_IMAGES, 'eraser-after.png'), 200, 320, 1200, 800)
        process.stdout.write('Published eraser-before.png & eraser-after.png\n')
      }

      // Now paint a red stroke neatly over the right cutlery holder to illustrate the brush UX in ai-eraser.png!
      await brushSlider.fill('60')
      const n1 = p(0.692, 0.538), n2 = p(0.696, 0.630)
      await page.mouse.move(n1.x, n1.y); await page.mouse.down()
      await page.mouse.move(n2.x, n2.y, { steps: 8 })
      await page.mouse.up(); await page.waitForTimeout(300)
      await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(300)
      await shot(page, 'ai-eraser.png')
      await publishShot(join(OUT, 'ai-eraser.png'), 'ai-eraser.png', 1600)
      process.stdout.write('Published ai-eraser.png\n')
    } catch (err) {
      process.stderr.write(`AI eraser shot failed (keeping existing image): ${err.message}\n`)
    }

    // B. AI Background Removal (ORMBG): couple photo transparent cutout on v0.1.49 UI
    try {
      await page.getByRole('button', { name: /^사진 2:/ }).click()
      const discardBtn = page.getByRole('button', { name: '버리기', exact: true }).first()
      if (await discardBtn.isVisible({ timeout: 1500 }).catch(() => false)) await discardBtn.click()
      await page.waitForTimeout(600)
      await page.locator('.side-tabs').getByRole('tab', { name: /^AI/ }).click(); await page.waitForTimeout(250)
      await page.getByRole('radio', { name: /^배경 제거/ }).click(); await page.waitForTimeout(250)
      await page.getByTestId('ai-bg-controls').waitFor({ timeout: 15000 })
      await page.getByRole('button', { name: '배경 제거 실행' }).click()
      await page.getByRole('button', { name: '배경 복원' }).waitFor({ timeout: 120000 })
      await page.waitForTimeout(600)
      await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(300)
      await shot(page, 'ai-bg.png')
      await publishShot(join(OUT, 'ai-bg.png'), 'ai-bg.png', 1600)
      process.stdout.write('Published ai-bg.png\n')
    } catch (err) {
      process.stderr.write(`AI bg-removal shot failed (keeping existing image): ${err.message}\n`)
    }

    // C. AI Demoire (ESDNet): synthetic kiosk order screen with region selection + 1:1 lossless before/after crop!
    try {
      await page.getByRole('button', { name: /^사진 3:/ }).click()
      const discardBtn = page.getByRole('button', { name: '버리기', exact: true }).first()
      if (await discardBtn.isVisible({ timeout: 1500 }).catch(() => false)) await discardBtn.click()
      await page.waitForTimeout(600)
      await page.locator('.side-tabs').getByRole('tab', { name: /^AI/ }).click(); await page.waitForTimeout(250)
      await page.getByRole('radio', { name: /^모아레/ }).click(); await page.waitForTimeout(250)
      await page.getByTestId('ai-demoire-controls').waitFor({ timeout: 15000 })
      await page.getByRole('radio', { name: '영역 지정', exact: true }).click(); await page.waitForTimeout(250)

      const st = await getCanvasStage(1400, 1050)
      const p = (rx, ry) => ({ x: st.ox + st.w * rx, y: st.oy + st.h * ry })
      const a = p(0.220, 0.092), b = p(0.780, 0.888)
      await page.mouse.move(a.x, a.y); await page.mouse.down()
      await page.mouse.move(b.x, b.y, { steps: 12 })
      await page.mouse.up(); await page.waitForTimeout(300)

      await page.getByRole('button', { name: '모아레 지우기', exact: true }).click()
      await page.getByRole('button', { name: '모아레 복원', exact: true }).waitFor({ timeout: 180000 })
      await page.waitForTimeout(600)

      await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(300)
      await shot(page, 'demoire.png')
      await publishShot(join(OUT, 'demoire.png'), 'demoire.png', 1600)

      // Export full-res PNG and produce 1:1 lossless native pixel crops (520x390) around the kiosk menu cards!
      await pick(app, [aiSavedDir])
      await page.keyboard.press('ControlOrMeta+s')
      await page.waitForTimeout(1500)
      const demoireOut = join(aiSavedDir, '키오스크 주문_kkumi.png')
      if (existsSync(demoireOut)) {
        await cropPng(kioskPath, join(DOCS_IMAGES, 'demoire-before.png'), 340, 290, 520, 390)
        await cropPng(demoireOut, join(DOCS_IMAGES, 'demoire-after.png'), 340, 290, 520, 390)
        process.stdout.write('Published demoire.png, demoire-before.png & demoire-after.png\n')
      }
    } catch (err) {
      process.stderr.write(`AI demoire shot failed (keeping existing image): ${err.message}\n`)
    }

    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  } catch (err) {
    process.stderr.write(`AI shot suite aborted (existing images preserved): ${err.message}\n`)
  }
}

process.stdout.write('done\n')
process.exit(0)
