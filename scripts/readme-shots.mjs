import { _electron as electron } from '@playwright/test'
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
// Regenerates docs/images/*.png using free Unsplash photography (with offline fallback to synthetic art):
//   npm run build && npm run shots
// Optional cache dir: PHOTOKKUMI_SHOT_CACHE=/path/to/dir (needs ffmpeg for car crop & video clip, macOS sips for resize).
const ROOT = process.cwd(), OUT = resolve(ROOT, 'docs/images-raw'), W = 1280, H = 800
if (process.argv.includes('--illust')) {
  const shots = await mkdtemp(join(tmpdir(), 'pk-readme-illust-'))
  try {
    const result = spawnSync('playwright', ['test', 'tests/e2e/ai-studio.spec.ts', '--project=native', '--grep', '760×580'], {
      stdio: 'inherit', env: { ...process.env, PHOTOKKUMI_STUDIO_SHOTS: shots, PHOTOKKUMI_STUDIO_PHOTOS: process.env.PHOTOKKUMI_SHOT_CACHE ?? '' }
    })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error('AI 변환 스크린샷 캡처에 실패했습니다.')
    await copyFile(join(shots, 'draw-title-1180x820.png'), resolve(ROOT, 'docs/images/illust.png'))
  } finally { await rm(shots, { recursive: true, force: true }) }
  process.exit(0)
}
const dir = await mkdtemp(join(tmpdir(), 'pk-readme-')), saved = join(dir, '결과'); await mkdir(saved); await mkdir(OUT, { recursive: true })
const cacheDir = process.env.PHOTOKKUMI_SHOT_CACHE || ''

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

/** Builds a clean minimal JPEG APP1 EXIF segment (Make, Model, DateTimeOriginal, Exposure, FNumber, ISO, FocalLength). */
function buildExifSegment() {
  const chunks = []
  const push = (...bufs) => chunks.push(...bufs)
  const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n, 0); return b }
  const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n, 0); return b }
  const rational = (num, den) => Buffer.concat([u32(num), u32(den)])
  const ascii = s => Buffer.from(s + '\0', 'ascii')

  // TIFF header (8 bytes): II, 42, IFD0 at offset 8
  const tiffParts = [Buffer.from([0x49, 0x49, 0x2a, 0x00]), u32(8)]
  const makeVal = ascii('Apple')
  const modelVal = ascii('iPhone 15 Pro')
  const dateVal = ascii('2026:11:29 17:42:00')
  const expVal = rational(1, 500)
  const fVal = rational(18, 10)
  const focalVal = rational(26, 1)

  // IFD0: 3 entries (Make, Model, ExifIFD) -> 2 + 3*12 + 4 = 42 bytes -> ends at 8 + 42 = 50
  const ifd0End = 50
  const makeOff = ifd0End
  const modelOff = makeOff + makeVal.length
  const exifIfdOff = modelOff + modelVal.length
  // ExifIFD: 5 entries (ExposureTime, FNumber, ISO, DateTimeOriginal, FocalLength) -> 2 + 5*12 + 4 = 66 bytes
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
    entry(0x8827, 3, 1, 50), // ISO 50 inline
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
  // Insert APP1 EXIF right after APP0 (JFIF) if present so standard decoders & EXIF parsers both read it cleanly.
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
  // Crop the vertical street car photo to a crisp 1600x1150 horizontal frame highlighting the white car, plate (BKR-6918), and address (384).
  const cropRes = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', join(dir, '거리 주차_raw.jpg'), '-vf', 'crop=1600:1150:0:850', '-q:v', '2', join(dir, '거리 주차.jpg')])
  if (cropRes.status !== 0) await copyFile(join(dir, '거리 주차_raw.jpg'), join(dir, '거리 주차.jpg'))
}

// Kill every launched Electron when the script ends, even on a thrown error or Ctrl+C.
const launched = new Set()
process.once('exit', () => { for (const child of launched) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(130))

const launch = async (profile = 'profile') => {
  // Keep default bundled stickers enabled so the real 7-direction animal & deco stickers show up naturally!
  const target = await electron.launch({
    args: ['--force-device-scale-factor=2', resolve(ROOT, 'out/main/index.js'), `--user-data-dir=${join(dir, profile)}`],
    env: { ...process.env, ELECTRON_RENDERER_URL: '' }
  })
  launched.add(target.process())
  return target
}

let useReal = true
try {
  await prepareUnsplashPhotos()
} catch (err) {
  useReal = false
  process.stderr.write(`Unsplash download skipped (${err.message}); falling back to synthetic art.\n`)
}

let app = await launch(), page = await app.firstWindow()
await app.evaluate(({ BrowserWindow }, [w, h]) => { const b = BrowserWindow.getAllWindows()[0]; b.setContentSize(w, h); b.center() }, [W, H])
await page.getByRole('button', { name: '사진 열기', exact: true }).waitFor()
const path = name => join(dir, name)
if (!useReal) {
  const src = await readFile(new URL('./readme-art.js', import.meta.url), 'utf8')
  const files = await page.evaluate(`(async () => { ${src}; return art() })()`)
  for (const [name, data] of Object.entries(files)) await writeFile(path(name), Buffer.from(data))
}

const pick = async p => app.evaluate(({ dialog }, s) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: s }) }, p)
const shot = async (name, clip) => page.screenshot({ path: join(OUT, name), ...(clip ? { clip } : {}) })
const field = async (name, v) => { const f = page.getByRole('spinbutton', { name, exact: true }); await f.fill(String(v)); await f.press('Tab') }
const hideTempFolder = async () => {
  await page.evaluate("document.querySelectorAll('.folder-name').forEach(node => { if (node.textContent && node.textContent.includes('결과')) node.textContent = '블로그_완료' })")
}

// Wait for initial default sticker pack seeding to finish before opening photos.
await page.getByRole('button', { name: '고양이 정면 배치', exact: true }).waitFor({ timeout: 20000 })
const photoNames = useReal
  ? ['공원 산책.jpg', '거리 주차.jpg', '성수 카페.jpg', '제주 노을.jpg', '라떼 아트.jpg', '체리 팬케이크.jpg', '티타임.jpg']
  : ['산책.png', '거리.png', '카페.png', '노을.png', '세로 산책.png']
await pick(photoNames.map(path))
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

// 1. Hero edit.png: real couple photo with bundled 7-direction animal stickers (cat front + raccoon left 3/4) + sparkle deco!
await place('고양이 정면', 725, 365, 345, -7)
await place('너구리 왼쪽 반측면', 1075, 445, 320, 6)
await place('반짝이 묶음', 1245, 255, 190, 8)
await pick([saved]); await page.keyboard.press('ControlOrMeta+s'); await page.waitForTimeout(1100)
if (await openNums.getAttribute('aria-expanded') === 'true') await openNums.click()
await page.locator('button', { hasText: '2. 너구리 왼쪽 반측면' }).click(); await page.waitForTimeout(250)
await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(300)
await shot('edit.png')

// 2. blur.png: real parked white car — rectangular mosaic over license plate (BKR-6918) + kraft masking tape over building number (384)!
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
// Deselect and add a kraft masking tape over the building number plaque (384)
await page.mouse.click(box.x + 80, box.y + 80); await page.waitForTimeout(200)
await page.getByRole('radio', { name: '테이프' }).click()
await page.getByRole('radio', { name: '크라프트' }).click()
await drawRegion(40, -140)
await field('중심 X', 862); await field('중심 Y', 240); await field('영역 너비', 135); await field('영역 높이', 64)
if (await openNums.getAttribute('aria-expanded') === 'true') await openNums.click()
await page.evaluate('document.activeElement?.blur()')
await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(500)
await shot('blur.png')

// 3. annotations.png: real cafe interior — numbered badges ①②, red callout box, arrow, and a 2x loupe magnifying the chalkboard menu!
await page.getByRole('button', { name: /^사진 3:/ }).click()
await page.getByRole('button', { name: '버리기', exact: true }).first().click(); await page.waitForTimeout(700)
await page.getByRole('tab', { name: /^주석/ }).click(); await page.waitForTimeout(250)
// Helper to draw on canvas in relative canvas coordinates (photo fits centered inside canvas-area).
const stage = await page.evaluate(`(() => {
  const el = document.querySelector('.canvas-area canvas')
  const r = el.getBoundingClientRect()
  const scale = Math.min((r.width - 24) / 1600, (r.height - 24) / 1370)
  const ox = r.left + (r.width - 1600 * scale) / 2
  const oy = r.top + (r.height - 1370 * scale) / 2
  return { ox, oy, scale, w: 1600 * scale, h: 1370 * scale }
})()`)
const pt = (rx, ry) => ({ x: stage.ox + stage.w * rx, y: stage.oy + stage.h * ry })
// (a) Callout box highlighting the copper pendant lamp & seating
await page.getByRole('radio', { name: /강조/ }).click()
await page.getByRole('radio', { name: '주황' }).click()
{ const a = pt(0.28, 0.21), b = pt(0.45, 0.39); await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(220) }
// (b) Arrow pointing to the long wooden communal table
await page.getByRole('radio', { name: /화살표/ }).click()
await page.getByRole('radio', { name: '빨강' }).click()
{ const a = pt(0.22, 0.85), b = pt(0.36, 0.72); await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(220) }
// (c) Numbered badges ①, ②
await page.getByRole('radio', { name: /번호/ }).click()
await page.getByRole('radio', { name: '빨강' }).click()
{ const p1 = pt(0.27, 0.20); await page.mouse.click(p1.x, p1.y); await page.waitForTimeout(200) }
{ const p2 = pt(0.21, 0.86); await page.mouse.click(p2.x, p2.y); await page.waitForTimeout(200) }
// (d) Loupe magnifying the high-contrast chalkboard text on the right
await page.getByRole('radio', { name: /돋보기/ }).click()
await page.getByRole('radio', { name: '파랑' }).click()
{ const a = pt(0.95, 0.22), b = pt(0.76, 0.56); await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(250) }
const loupeSize = page.getByRole('spinbutton', { name: '돋보기 크기', exact: true })
if (await loupeSize.isVisible().catch(() => false)) { await loupeSize.fill('115'); await loupeSize.press('Tab') }
await page.evaluate('document.activeElement?.blur()')
await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(500)
await shot('annotations.png')

// 4. frame.png: real ocean sunset with EXIF info frame (Apple iPhone 15 Pro · 2026.11.29 17:42 · 26mm f/1.8 1/500s ISO 50) + subtle watermark!
await page.getByRole('button', { name: /^사진 4:/ }).click()
await page.getByRole('button', { name: '버리기', exact: true }).first().click(); await page.waitForTimeout(700)
// Enable a subtle text watermark in 저장 설정 -> 워터마크
await page.getByRole('button', { name: '저장 설정' }).click(); await page.waitForTimeout(200)
await page.getByRole('tab', { name: '워터마크' }).click(); await page.waitForTimeout(200)
await page.getByRole('checkbox', { name: /워터마크 자동 넣기/ }).check()
const wmInput = page.locator('#output-settings input[type="text"]')
await wmInput.fill('@photokkumi_blog')
await page.getByRole('button', { name: '저장 설정' }).click(); await page.waitForTimeout(250)
// Apply EXIF photo frame
await page.getByRole('tab', { name: /^프레임/ }).click(); await page.waitForTimeout(250)
await page.getByRole('radio', { name: 'EXIF' }).click()
await page.getByRole('radio', { name: '크림' }).click()
await page.getByRole('textbox', { name: '한 줄 메모' }).fill('오후 5시, 노을이 번지는 바다')
await page.evaluate('document.activeElement?.blur()')
await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(550)
await shot('frame.png')
// Turn watermark off for subsequent shots so thumbnail/collage stay clean
await page.getByRole('button', { name: '저장 설정' }).click()
await page.getByRole('tab', { name: '워터마크' }).click()
await page.getByRole('checkbox', { name: /워터마크 자동 넣기/ }).uncheck()
await page.getByRole('button', { name: '저장 설정' }).click(); await page.waitForTimeout(200)
// Reset frame on sunset so collage uses the clean full-bleed photo
await page.getByRole('button', { name: '초기화' }).click(); await page.waitForTimeout(200)

// 5. thumb.png: latte art photo as 1080x1080 blog thumbnail with highlighter template!
await page.getByRole('button', { name: /^사진 5:/ }).click()
await page.getByRole('button', { name: '버리기', exact: true }).first().click(); await page.waitForTimeout(600)
await page.getByRole('tab', { name: '썸네일 만들기' }).click(); await page.waitForTimeout(400)
await page.getByRole('button', { name: '템플릿: 형광펜 강조' }).click(); await page.waitForTimeout(400)
await page.getByRole('tab', { name: /^글자/ }).click()
const caption = page.getByRole('textbox', { name: '글자 내용' })
for (const [idx, line] of [[1, '주말 카페 투어'], [2, '성수동 라떼 맛집'], [3, '내돈내산 후기'], [4, '분위기 · 주차 · 대표메뉴 총정리']]) {
  await page.getByRole('button', { name: new RegExp(`^글자 ${idx}:`) }).click()
  await caption.fill(line)
}
await page.evaluate('document.activeElement?.blur()')
await page.getByRole('tab', { name: '템플릿' }).click()
await page.mouse.click(W / 2 - 420, 120) // click empty backdrop to clear selection box for a crisp thumbnail preview
await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(550)
await shot('thumb.png')

// 6. collage.png: 2x2 photo collage of latte, pancakes, tea flatlay, and sunset!
await page.getByRole('tab', { name: '사진 합치기' }).click(); await page.waitForTimeout(500)
{ const pick = page.getByRole('button', { name: /^레이아웃:/ }); await pick.click(); await page.getByRole('radiogroup', { name: '사진 장수' }).getByRole('radio', { name: '4장', exact: true }).click(); await page.getByRole('radio', { name: '4장 2×2' }).click(); await pick.click(); await page.waitForTimeout(300) }
// Place our four food/travel shots into cells 1..4
for (const [cellIdx, photoIdx] of [[1, 5], [2, 6], [3, 7], [4, 4]]) {
  await page.getByRole('button', { name: new RegExp(`^칸 ${cellIdx}:`) }).click()
  await page.getByRole('button', { name: new RegExp(`^사진 ${photoIdx}:`) }).click()
  await page.waitForTimeout(250)
}
const collageField = async (name, v) => { const f = page.getByRole('spinbutton', { name, exact: true }); await f.fill(String(v)); await f.press('Tab') }
await collageField('간격', 14); await collageField('모서리 둥글게', 18)
await page.getByRole('radio', { name: '배경색: 베이지' }).click()
await page.waitForFunction("[...document.querySelectorAll('button')].some(b => b.textContent === '합친 사진 저장' && !b.disabled)")
await hideTempFolder()
await page.evaluate('document.activeElement?.blur()')
await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(600)
await shot('collage.png')

// 7. card.png: Blog Info Summary Card — Butter Peach + Kawaii Sticker style (with Color Hunt palette strip visible)!
await page.getByRole('tab', { name: '요약 카드 만들기', exact: true }).click(); await page.waitForTimeout(500)
const cardHost = page.locator('[aria-label="요약 카드 만들기"]')
await cardHost.getByRole('radio', { name: '리뷰 총평' }).click(); await page.waitForTimeout(250)
await cardHost.getByRole('tab', { name: '디자인' }).click(); await page.waitForTimeout(200)
await cardHost.getByRole('radio', { name: '테마: 버터 피치' }).click()
await cardHost.getByRole('radio', { name: '다꾸 스티커' }).click(); await page.waitForTimeout(300)
await hideTempFolder()
await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(500)
await shot('card.png')

// 7b. card-receipt.png: Place Info Card — Mocha Latte + Receipt Ticket style!
await cardHost.getByRole('radio', { name: '맛집·장소' }).click(); await page.waitForTimeout(200)
await cardHost.getByRole('radio', { name: '테마: 모카 라떼' }).click()
await cardHost.getByRole('radio', { name: '영수증' }).click(); await page.waitForTimeout(350)
await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(450)
await shot('card-receipt.png')

// Create a crisp pan video clip from the real ocean sunset photo for the video mode shot!
const clip = join(dir, '제주 바다 영상.mp4')
spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-i', path(photoNames[3]), '-f', 'lavfi', '-i', 'sine=frequency=330:duration=6', '-vf', "scale=1600:-2,zoompan=z='1.0+0.002*on':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=180:s=1280x720:fps=30", '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip])

await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
app = await launch('profile-extra'); page = await app.firstWindow()
await app.evaluate(({ BrowserWindow }, [w, h]) => { const b = BrowserWindow.getAllWindows()[0]; b.setContentSize(w, h); b.center() }, [W, H])

// 8. maker.png: Disclosure sticker (식사권 제공) with unified top toolbar!
await page.getByRole('tab', { name: '스티커 만들기', exact: true }).click()
await page.getByRole('tab', { name: '문구', exact: true }).click()
await page.getByRole('button', { name: /^식사권 제공/ }).click()
await page.getByRole('tab', { name: '디자인', exact: true }).click()
await page.getByRole('button', { name: '디자인: 연한 카드' }).click()
await page.getByRole('tab', { name: '스타일', exact: true }).click()
await page.getByRole('radio', { name: '강조색: 민트' }).click(); await page.getByRole('radio', { name: '크게', exact: true }).click()
await page.getByRole('tab', { name: '디자인', exact: true }).click()
await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(700)
await shot('maker.png')

// 8b. divider.png: Blog divider with center text and 50-icon palette visible!
await page.getByRole('radio', { name: '구분선', exact: true }).click(); await page.waitForTimeout(250)
await page.getByRole('button', { name: '구분선 프리셋: 하트 · 오늘의 레시피', exact: true }).click(); await page.waitForTimeout(250)
await page.getByRole('radio', { name: '구분선 아이콘: 커피', exact: true }).scrollIntoViewIfNeeded()
await page.getByRole('radio', { name: '구분선 아이콘: 체크', exact: true }).scrollIntoViewIfNeeded()
await page.getByRole('radio', { name: '구분선 아이콘: 하트', exact: true }).scrollIntoViewIfNeeded()
await page.mouse.move(W / 2, H - 60); await page.waitForTimeout(500)
await shot('divider.png')

// 9. emoticon.png: Bundled character emoticon with caption badge & white die-cut border!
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
await shot('emoticon.png')

// 10. gif.png: Real ocean sunset clip with 1:1 crop + GIF 5MB target cap + top "현재 장면 사진으로" button!
await page.getByRole('tab', { name: '동영상' }).click()
await pick([clip]); await page.getByRole('button', { name: '동영상 열기' }).click()
await page.getByTestId('gif-frame').waitFor({ timeout: 30000 })
await page.getByRole('spinbutton', { name: '끝 시간' }).fill('4.5'); await page.getByRole('spinbutton', { name: '시작 시간' }).fill('1')
await page.getByRole('combobox', { name: '자르기 비율' }).selectOption('1:1')
await page.getByRole('combobox', { name: '목표 용량' }).selectOption('5')
await page.waitForTimeout(700)
await shot('gif.png')

await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
for (const name of ['edit', 'blur', 'annotations', 'frame', 'thumb', 'collage', 'card', 'card-receipt', 'maker', 'divider', 'emoticon', 'gif']) {
  spawnSync('sips', ['-Z', '1600', join(OUT, name + '.png'), '--out', resolve(ROOT, 'docs/images', name + '.png')])
}
process.stdout.write('done\n')
process.exit(0)
