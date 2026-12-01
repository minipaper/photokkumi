import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import { DEFAULT_FRAME, frameLayout } from '../../src/shared/frame'

let app: ElectronApplication
let page: Page
let directory: string
const errors: string[] = []
const launched = new Map<ElectronApplication, ChildProcess>()
const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null
process.once('exit', () => { for (const child of launched.values()) if (running(child)) child.kill('SIGKILL') })

async function launchApp() {
  const target = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${join(directory, 'profile')}`],
    env: { ...process.env, ELECTRON_RENDERER_URL: '', PHOTOKKUMI_DEFAULT_STICKERS: 'none' }
  })
  launched.set(target, target.process())
  return target
}
const delay = (ms: number) => new Promise<void>(done => setTimeout(done, ms))
async function closeApp(target: ElectronApplication) {
  const child = launched.get(target)
  if (child && running(child)) {
    const exited = new Promise<void>(done => child.once('exit', () => done()))
    await Promise.race([target.close().catch(() => undefined), delay(10_000)])
    if (running(child)) child.kill('SIGKILL')
    await Promise.race([exited, delay(5_000)])
  } else if (!child) await target.close().catch(() => undefined)
  launched.delete(target)
}

function makePng(width: number, height: number, pixel: (x: number, y: number) => number[]) {
  const image = new PNG({ width, height })
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) image.data.set(pixel(x, y), (y * width + x) * 4)
  return PNG.sync.write(image)
}

type TagSpec =
  | { tag: number; kind: 'ascii'; value: string }
  | { tag: number; kind: 'short'; value: number }
  | { tag: number; kind: 'long'; value: number }
  | { tag: number; kind: 'rational'; num: number; den: number }

function buildTiff(ifd0Tags: TagSpec[], exifTags: TagSpec[]): Buffer {
  const encodeIfd = (tags: TagSpec[], baseOffset: number): Buffer => {
    const tableSize = 2 + tags.length * 12 + 4
    const extraChunks: Buffer[] = []
    let extraCursor = baseOffset + tableSize
    const table = Buffer.alloc(tableSize)
    table.writeUInt16LE(tags.length, 0)
    for (let i = 0; i < tags.length; i++) {
      const spec = tags[i]
      const entry = 2 + i * 12
      table.writeUInt16LE(spec.tag, entry)
      if (spec.kind === 'ascii') {
        const bytes = Buffer.from(`${spec.value}\0`, 'utf8')
        table.writeUInt16LE(2, entry + 2)
        table.writeUInt32LE(bytes.length, entry + 4)
        if (bytes.length <= 4) bytes.copy(table, entry + 8)
        else {
          table.writeUInt32LE(extraCursor, entry + 8)
          extraChunks.push(bytes)
          extraCursor += bytes.length
        }
      } else if (spec.kind === 'short') {
        table.writeUInt16LE(3, entry + 2)
        table.writeUInt32LE(1, entry + 4)
        table.writeUInt16LE(spec.value, entry + 8)
      } else if (spec.kind === 'long') {
        table.writeUInt16LE(4, entry + 2)
        table.writeUInt32LE(1, entry + 4)
        table.writeUInt32LE(spec.value, entry + 8)
      } else if (spec.kind === 'rational') {
        table.writeUInt16LE(5, entry + 2)
        table.writeUInt32LE(1, entry + 4)
        const bytes = Buffer.alloc(8)
        bytes.writeUInt32LE(spec.num, 0)
        bytes.writeUInt32LE(spec.den, 4)
        table.writeUInt32LE(extraCursor, entry + 8)
        extraChunks.push(bytes)
        extraCursor += 8
      }
    }
    return Buffer.concat([table, ...extraChunks])
  }

  const header = Buffer.alloc(8)
  header.write('II', 0, 'latin1')
  header.writeUInt16LE(42, 2)
  header.writeUInt32LE(8, 4)

  const probe = encodeIfd([...ifd0Tags, { tag: 0x8769, kind: 'long', value: 0 }], 8)
  const exifOffset = 8 + probe.length
  const finalIfd0 = encodeIfd([...ifd0Tags, { tag: 0x8769, kind: 'long', value: exifOffset }], 8)
  const exifBuf = encodeIfd(exifTags, exifOffset)
  return Buffer.concat([header, finalIfd0, exifBuf])
}

function makeRichExifJpeg(width: number, height: number, rgbColor: [number, number, number]): Buffer {
  const data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = rgbColor[0]
    data[i * 4 + 1] = rgbColor[1]
    data[i * 4 + 2] = rgbColor[2]
    data[i * 4 + 3] = 255
  }
  const encoded = jpeg.encode({ width, height, data }, 95).data
  const tiff = buildTiff(
    [
      { tag: 0x010f, kind: 'ascii', value: 'Apple' },
      { tag: 0x0110, kind: 'ascii', value: 'iPhone 15 Pro' }
    ],
    [
      { tag: 0x9003, kind: 'ascii', value: '2026:11:29 14:30:00' },
      { tag: 0x920a, kind: 'rational', num: 24, den: 1 },
      { tag: 0x829d, kind: 'rational', num: 18, den: 10 },
      { tag: 0x829a, kind: 'rational', num: 1, den: 250 },
      { tag: 0x8827, kind: 'short', value: 100 }
    ]
  )
  const app1Body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])
  const app1Header = Buffer.alloc(4)
  app1Header[0] = 0xff
  app1Header[1] = 0xe1
  app1Header.writeUInt16BE(app1Body.length + 2, 2)
  return Buffer.concat([encoded.subarray(0, 2), app1Header, app1Body, encoded.subarray(2)])
}

async function select(path: string | string[] | null) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: selected === null, filePaths: selected ? (Array.isArray(selected) ? selected : [selected]) : [] })
  }, path)
}

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const rgb = (image: { width: number; data: Uint8Array | Buffer }, x: number, y: number) => {
  const at = (image.width * y + x) * 4
  return [image.data[at], image.data[at + 1], image.data[at + 2]]
}
const near = (actual: number[], expected: number[], tolerance = 14) => {
  expect(actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance), `${actual} ≈ ${expected}`).toBe(true)
}

test.beforeEach(async () => {
  errors.length = 0
  directory = await mkdtemp(join(tmpdir(), 'photokkumi-frame-'))
  app = await launchApp()
  page = await app.firstWindow()
  page.on('pageerror', error => errors.push(error.message))
  await expect(page.getByRole('button', { name: '사진 열기', exact: true })).toBeVisible()
  await app.context().setOffline(true)
})

test.afterEach(async () => {
  if (app) {
    if (page && !page.isClosed()) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy()))
    await closeApp(app)
  }
  if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  expect(errors).toEqual([])
})

test('EXIF·폴라로이드·그림자 프레임 적용·저장 픽셀·메타데이터 제거·모든 사진에 적용·760×580 레이아웃·IPC 보안 거부', async () => {
  const BLUE: [number, number, number] = [30, 80, 215]
  const GREEN: [number, number, number] = [35, 175, 70]
  const CREAM: [number, number, number] = [248, 245, 240]
  const WHITE: [number, number, number] = [255, 255, 255]

  const exifPhoto = join(directory, 'jeju.jpg')
  const plainPhoto = join(directory, 'plain.png')
  const outDir = join(directory, '결과')
  await mkdir(outDir)

  await writeFile(exifPhoto, makeRichExifJpeg(400, 300, BLUE))
  await writeFile(plainPhoto, makePng(400, 300, () => [...GREEN, 255]))
  const beforeExifHash = hash(await readFile(exifPhoto))
  const beforePlainHash = hash(await readFile(plainPhoto))

  // 1. 사진 2장 열기 (EXIF JPEG + EXIF 없는 PNG)
  await select([exifPhoto, plainPhoto])
  await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.locator('.photo-item')).toHaveCount(2)

  // 2. 프레임 탭 → EXIF 선택 → 감지된 EXIF 요약 표시, 크림색 + 캡션 설정
  const frameTab = page.getByRole('tab', { name: /^프레임/ })
  await frameTab.click()
  await page.getByRole('radio', { name: 'EXIF', exact: true }).click()

  const summary = page.getByTestId('frame-exif-summary')
  await expect(summary).toContainText('Apple iPhone 15 Pro')
  await expect(summary).toContainText('2026.11.29 14:30')
  await expect(summary).toContainText('24mm f/1.8 1/250s ISO 100')

  await page.getByRole('radio', { name: '크림', exact: true }).click()
  const captionInput = page.getByRole('textbox', { name: '한 줄 메모' })
  await captionInput.fill('제주 바다 산책')
  await captionInput.blur()

  const expectedExif = frameLayout(400, 300, { ...DEFAULT_FRAME, style: 'exif', color: '#f8f5f0', caption: '제주 바다 산책' })
  await expect(page.locator('.canvas-info')).toContainText(`${expectedExif.width} × ${expectedExif.height} px`)

  // 3. 저장하고 다음 → 출력 크기, 크림색 테두리, 사진 중앙, 하단 글자 픽셀, EXIF 제거 검증
  await select(outDir)
  await page.getByRole('button', { name: '저장하고 다음', exact: true }).click()
  await expect(page.getByRole('button', { name: '사진 2: plain.png' })).toHaveAttribute('aria-pressed', 'true')

  const savedExifRaw = await readFile(join(outDir, 'jeju_kkumi.png'))
  expect(savedExifRaw.includes(Buffer.from('Exif'))).toBe(false)
  expect(savedExifRaw.includes(Buffer.from('iPhone'))).toBe(false)
  expect(savedExifRaw.includes(Buffer.from('Apple'))).toBe(false)

  const exifPng = PNG.sync.read(savedExifRaw)
  expect([exifPng.width, exifPng.height]).toEqual([expectedExif.width, expectedExif.height])
  near(rgb(exifPng, 4, 4), CREAM, 2)
  near(rgb(exifPng, exifPng.width - 5, 4), CREAM, 2)
  near(rgb(exifPng, expectedExif.photoX + 200, expectedExif.photoY + 150), BLUE, 14)

  // 하단 여백 영역에 어두운 텍스트 픽셀이 실제로 렌더링되었는지 확인
  let darkTextPixels = 0
  for (let y = expectedExif.photoY + expectedExif.photoHeight + 4; y < exifPng.height - 4; y++) {
    for (let x = expectedExif.photoX + 10; x < expectedExif.photoX + expectedExif.photoWidth - 10; x++) {
      const [r, g, b] = rgb(exifPng, x, y)
      if (r < 170 && g < 170 && b < 170) darkTextPixels++
    }
  }
  expect(darkTextPixels).toBeGreaterThan(80)

  // 4. 2번째 사진(EXIF 없음)에서 EXIF 선택 시 안내 문구 확인 → 폴라로이드 + 모든 사진에 적용 → 그림자 프레임 저장 검증
  await page.getByRole('radio', { name: 'EXIF', exact: true }).click()
  await expect(page.getByTestId('frame-exif-summary')).toContainText('이 사진에는 EXIF 촬영 정보가 없습니다')

  await page.getByRole('radio', { name: '폴라로이드', exact: true }).click()
  await page.getByRole('textbox', { name: '한 줄 메모' }).fill('오늘의 기록')
  await page.getByRole('textbox', { name: '한 줄 메모' }).blur()
  await page.getByRole('button', { name: '모든 사진에 적용', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('프레임 설정을 다른 사진 1장에 적용했습니다')

  // 1번째 사진에 폴라로이드가 전파되었는지 확인
  await page.getByRole('button', { name: '사진 1: jeju.jpg' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: '버리기', exact: true }).click()
  await expect(page.getByRole('button', { name: '사진 1: jeju.jpg' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('radio', { name: '폴라로이드', exact: true })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('textbox', { name: '한 줄 메모' })).toHaveValue('오늘의 기록')

  // 그림자 프레임 선택 시 기본 둥글기 16px 적용 확인 + 저장 픽셀 검증 (모서리 둥글기 + 그림자)
  await page.getByRole('radio', { name: '그림자', exact: true }).click()
  await expect(page.getByRole('slider', { name: '모서리 둥글기' })).toHaveValue('16')
  await page.getByRole('radio', { name: '흰색', exact: true }).click()

  const expectedShadow = frameLayout(400, 300, { ...DEFAULT_FRAME, style: 'shadow', color: '#ffffff', radius: 16 })
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await expect(page.getByRole('status')).toContainText('저장 완료 · jeju_kkumi_1.png')

  const shadowPng = PNG.sync.read(await readFile(join(outDir, 'jeju_kkumi_1.png')))
  expect([shadowPng.width, shadowPng.height]).toEqual([expectedShadow.width, expectedShadow.height])
  // 바깥 여백은 흰색, 둥근 모서리의 꼭짓점 픽셀도 사진 색이 아니라 흰색/배경, 사진 중앙은 파란색
  near(rgb(shadowPng, 2, 2), WHITE, 2)
  near(rgb(shadowPng, expectedShadow.photoX + 1, expectedShadow.photoY + 1), WHITE, 18)
  near(rgb(shadowPng, expectedShadow.photoX + 200, expectedShadow.photoY + 150), BLUE, 14)
  // 사진 바로 아래 여백에 그림자(흰색보다 어두운 픽셀)가 존재
  let shadowPixels = 0
  for (let y = expectedShadow.photoY + expectedShadow.photoHeight + 1; y < shadowPng.height - 1; y++) {
    const [r, g, b] = rgb(shadowPng, expectedShadow.photoX + 200, y)
    if (r < 248 && g < 248 && b < 248) shadowPixels++
  }
  expect(shadowPixels).toBeGreaterThan(2)

  // 원본 파일 불변 확인
  expect(hash(await readFile(exifPhoto))).toBe(beforeExifHash)
  expect(hash(await readFile(plainPhoto))).toBe(beforePlainHash)

  // 5. 위조된 프레임 크기 및 잘못된 프레임 값 IPC 거부 확인
  const plainId = await page.evaluate(async () => {
    // Use an already-loaded PNG size mismatch & invalid frame values through window.photokkumi.saveImage
    const canvas = new OffscreenCanvas(400, 300)
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#00ff00'
    ctx.fillRect(0, 0, 400, 300)
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    const png = new Uint8Array(await blob.arrayBuffer())
    const output = (await window.photokkumi.getOutputSettings())
    if (!output.ok) throw new Error(output.error)
    const badFrameRes = await window.photokkumi.saveImage({
      photoId: '00000000-0000-0000-0000-000000000000',
      png,
      output: output.value,
      frame: {
        style: 'minimal', color: '#ffffff', thickness: 99, radius: 0, caption: '',
        showDate: true, showCamera: true, showExposure: true
      }
    })
    return { badFrameRes, png: Array.from(png) }
  })
  expect(plainId.badFrameRes).toEqual({ ok: false, error: '유효하지 않은 저장 요청입니다.' })

  // 실제 열려 있는 사진 ID로 위조된 크기(프레임 적용 요청인데 원본 400x300 PNG 전송) 거부 확인
  await select([plainPhoto])
  const mismatchResult = await page.evaluate(async () => {
    const chosen = await window.photokkumi.choosePhotos()
    if (!chosen.ok || !chosen.value?.length) throw new Error('no photo')
    const photoId = chosen.value[0].id
    const canvas = new OffscreenCanvas(400, 300)
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#00ff00'
    ctx.fillRect(0, 0, 400, 300)
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    const png = new Uint8Array(await blob.arrayBuffer())
    const output = await window.photokkumi.getOutputSettings()
    if (!output.ok) throw new Error(output.error)
    return window.photokkumi.saveImage({
      photoId,
      png,
      output: output.value,
      frame: {
        style: 'minimal', color: '#ffffff', thickness: 6, radius: 0, caption: '',
        showDate: true, showCamera: true, showExposure: true
      }
    })
  })
  expect(mismatchResult).toEqual({ ok: false, error: '출력 크기가 설정과 다릅니다.' })

  // 6. 760×580 최소 창 크기에서 우측 6개 탭(.side-tabs) 및 프레임 패널 레이아웃 회귀 확인
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(580)

  const layout = await page.evaluate(() => {
    const sideTabs = document.querySelector('.side-tabs[aria-label="편집 패널"]')!
    const tabButtons = Array.from(sideTabs.querySelectorAll('button'))
    const clippedTab = tabButtons.some(btn => btn.scrollWidth > btn.clientWidth + 1)
    const toolbar = document.querySelector('.toolbar')!
    const aside = document.querySelector('.workspace aside')!
    return {
      tabCount: tabButtons.length,
      sideTabsOverflowX: sideTabs.scrollWidth > sideTabs.clientWidth + 1,
      clippedTab,
      pageOverflow: document.documentElement.scrollHeight > window.innerHeight || document.documentElement.scrollWidth > window.innerWidth,
      toolbarOverflowX: toolbar.scrollWidth > toolbar.clientWidth + 1,
      asideOverflowY: aside.scrollHeight > aside.clientHeight + 1,
      canvasHeight: document.querySelector('[data-testid=canvas-area]')!.getBoundingClientRect().height
    }
  })
  expect(layout).toMatchObject({
    tabCount: 8,
    sideTabsOverflowX: false,
    clippedTab: false,
    pageOverflow: false,
    toolbarOverflowX: false,
    asideOverflowY: false
  })
  expect(layout.canvasHeight).toBeGreaterThan(250)
  await expect(frameTab).toBeInViewport()
})
