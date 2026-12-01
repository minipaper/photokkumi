import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'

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

function makeExifJpeg(width: number, height: number, rgbColor: [number, number, number], dateTimeOriginal: string): Buffer {
  const data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = rgbColor[0]
    data[i * 4 + 1] = rgbColor[1]
    data[i * 4 + 2] = rgbColor[2]
    data[i * 4 + 3] = 255
  }
  const encoded = jpeg.encode({ width, height, data }, 95).data

  // Minimal little-endian TIFF: IFD0 -> ExifIFDPointer, ExifIFD -> DateTimeOriginal (0x9003).
  const dt = Buffer.from(`${dateTimeOriginal}\0`, 'ascii') // 20 bytes
  const tiffHeader = Buffer.alloc(8)
  tiffHeader.write('II', 0, 'latin1')
  tiffHeader.writeUInt16LE(42, 2)
  tiffHeader.writeUInt32LE(8, 4)

  const ifd0 = Buffer.alloc(2 + 12 + 4)
  const exifIfdOffset = 8 + ifd0.length
  ifd0.writeUInt16LE(1, 0)
  ifd0.writeUInt16LE(0x8769, 2) // ExifIFDPointer
  ifd0.writeUInt16LE(4, 4)      // LONG
  ifd0.writeUInt32LE(1, 6)
  ifd0.writeUInt32LE(exifIfdOffset, 10)

  const exifIfd = Buffer.alloc(2 + 12 + 4)
  const dtOffset = exifIfdOffset + exifIfd.length
  exifIfd.writeUInt16LE(1, 0)
  exifIfd.writeUInt16LE(0x9003, 2) // DateTimeOriginal
  exifIfd.writeUInt16LE(2, 4)      // ASCII
  exifIfd.writeUInt32LE(dt.length, 6)
  exifIfd.writeUInt32LE(dtOffset, 10)

  const app1Body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiffHeader, ifd0, exifIfd, dt])
  const app1Header = Buffer.alloc(4)
  app1Header[0] = 0xff; app1Header[1] = 0xe1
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
const near = (actual: number[], expected: number[], tolerance = 16) => {
  expect(actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance), `${actual} ≈ ${expected}`).toBe(true)
}

test.beforeEach(async () => {
  errors.length = 0
  directory = await mkdtemp(join(tmpdir(), 'photokkumi-batch-sort-'))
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

test('EXIF 촬영순 정렬·드래그 순서 변경·미저장 사진 모두 저장·오류 복구·760×580 레이아웃', async () => {
  const BLUE: [number, number, number] = [25, 65, 220]
  const GREEN: [number, number, number] = [30, 180, 60]
  const YELLOW: [number, number, number] = [235, 200, 30]
  const RED: [number, number, number] = [245, 25, 25]

  const photoA = join(directory, 'a_late.jpg')
  const photoB = join(directory, 'b_early.jpg')
  const photoC = join(directory, 'c_mid.jpg')
  const stickerPath = join(directory, '빨강 스티커.png')
  const outDir = join(directory, '결과')
  await mkdir(outDir)

  await writeFile(photoA, makeExifJpeg(400, 300, BLUE, '2026:11:29 18:00:00'))
  await writeFile(photoB, makeExifJpeg(400, 300, GREEN, '2026:11:29 09:15:00'))
  await writeFile(photoC, makeExifJpeg(400, 300, YELLOW, '2026:11:29 13:45:00'))
  await writeFile(stickerPath, makePng(120, 120, () => [...RED, 255]))

  const beforeHashes = await Promise.all([photoA, photoB, photoC].map(async file => hash(await readFile(file))))

  // 1. 사진 3장 열기
  await select([photoA, photoB, photoC])
  await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.locator('.photo-item')).toHaveCount(3)

  const stripNames = () => page.locator('.photo-item').evaluateAll(items => items.map(el => el.getAttribute('aria-label')))
  expect(await stripNames()).toEqual(['사진 1: a_late.jpg', '사진 2: b_early.jpg', '사진 3: c_mid.jpg'])
  await expect(page.getByRole('button', { name: '모두 저장 (3)' })).toBeEnabled()

  // 2. 촬영순 정렬 시 EXIF DateTimeOriginal 오름차순으로 재배열된다
  const sortTakenAt = page.getByRole('button', { name: '촬영순', exact: true })
  await expect(sortTakenAt).toHaveAttribute('title', 'EXIF 촬영 시각순 정렬')
  await sortTakenAt.click()
  expect(await stripNames()).toEqual(['사진 1: b_early.jpg', '사진 2: c_mid.jpg', '사진 3: a_late.jpg'])
  // 현재 보고 있던 a_late.jpg는 활성 상태를 유지한다
  await expect(page.getByRole('button', { name: '사진 3: a_late.jpg' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.photo-nav h2')).toHaveText('3 / 3')

  // 이름순 정렬 후 다시 촬영순 확인
  await page.getByRole('button', { name: '이름순', exact: true }).click()
  expect(await stripNames()).toEqual(['사진 1: a_late.jpg', '사진 2: b_early.jpg', '사진 3: c_mid.jpg'])
  await sortTakenAt.click()
  expect(await stripNames()).toEqual(['사진 1: b_early.jpg', '사진 2: c_mid.jpg', '사진 3: a_late.jpg'])

  // 3. a_late.jpg에 스티커 등록·배치 후 드래그로 1번 자리로 이동 → 편집 상태·활성 사진 유지
  await select(stickerPath)
  await page.getByRole('button', { name: '스티커 관리', exact: true }).click()
  await page.getByRole('button', { name: 'PNG 등록', exact: true }).click()
  await expect(page.getByRole('button', { name: 'PNG 등록', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '관리 닫기', exact: true }).click()

  await page.getByRole('button', { name: '빨강 스티커 배치', exact: true }).click()
  await expect(page.getByRole('button', { name: '배치 1: 빨강 스티커' })).toBeVisible()
  await expect(page.getByRole('button', { name: '사진 3: a_late.jpg' })).toHaveAttribute('data-state', '수정됨')

  await page.getByRole('button', { name: '사진 3: a_late.jpg' }).dragTo(page.getByRole('button', { name: '사진 1: b_early.jpg' }))
  expect(await stripNames()).toEqual(['사진 1: a_late.jpg', '사진 2: b_early.jpg', '사진 3: c_mid.jpg'])
  await expect(page.locator('.drop-overlay')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '사진 1: a_late.jpg' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: '사진 1: a_late.jpg' })).toHaveAttribute('data-state', '수정됨')
  await expect(page.getByRole('button', { name: '배치 1: 빨강 스티커' })).toBeVisible()

  // 4. 출력 폴더 선택을 취소하면 아무것도 저장하지 않고 유지한다
  await select(null)
  await page.getByRole('button', { name: '모두 저장 (3)' }).click()
  await expect(page.getByRole('status')).toContainText('저장이 취소되었습니다')
  expect(await readdir(outDir)).toEqual([])
  await expect(page.getByRole('button', { name: '모두 저장 (3)' })).toBeEnabled()

  // 5. 모두 저장 클릭 → 3장 모두 <원본stem>_kkumi.png로 저장 (연번 금지!), 픽셀·EXIF 제거·원본 불변 확인
  await select(outDir)
  await page.getByRole('button', { name: '모두 저장 (3)' }).click()
  await expect(page.getByRole('status')).toContainText('3장 모두 저장 완료')
  await expect(page.getByRole('button', { name: '모두 저장', exact: true })).toBeDisabled()
  expect(await page.locator('.photo-item').evaluateAll(items => items.map(el => el.getAttribute('data-state')))).toEqual(['저장 완료', '저장 완료', '저장 완료'])

  const savedNames = (await readdir(outDir)).sort()
  expect(savedNames).toEqual(['a_late_kkumi.png', 'b_early_kkumi.png', 'c_mid_kkumi.png'])

  for (const name of savedNames) {
    const raw = await readFile(join(outDir, name))
    expect(raw.includes(Buffer.from('Exif'))).toBe(false)
  }
  const pngA = PNG.sync.read(await readFile(join(outDir, 'a_late_kkumi.png')))
  const pngB = PNG.sync.read(await readFile(join(outDir, 'b_early_kkumi.png')))
  const pngC = PNG.sync.read(await readFile(join(outDir, 'c_mid_kkumi.png')))
  expect([pngA.width, pngA.height]).toEqual([400, 300])
  near(rgb(pngA, 200, 150), RED)    // 스티커가 붙은 중앙
  near(rgb(pngA, 10, 10), BLUE)     // 배경
  near(rgb(pngB, 200, 150), GREEN)  // b_early에는 스티커가 섞이지 않음
  near(rgb(pngC, 200, 150), YELLOW) // c_mid에는 스티커가 섞이지 않음

  const afterHashes = await Promise.all([photoA, photoB, photoC].map(async file => hash(await readFile(file))))
  expect(afterHashes).toEqual(beforeHashes)

  // 6. 출력 형식을 JPG로 바꾸면 다시 미저장 3장이 되고, 2번째 저장 실패 시 1번째 완료는 유지·2~3번째는 미저장 유지
  await page.getByRole('button', { name: /^저장 설정/ }).click()
  await page.getByRole('combobox', { name: '출력 형식', exact: true }).selectOption('jpg')
  await page.getByRole('button', { name: /^저장 설정/ }).click()
  await expect(page.getByRole('button', { name: '모두 저장 (3)' })).toBeEnabled()

  await app.evaluate(() => {
    const fs = process.getBuiltinModule('node:fs/promises') as typeof import('node:fs/promises')
    const link = fs.link.bind(fs)
    let count = 0
    fs.link = async (...args: Parameters<typeof fs.link>) => {
      if (/_kkumi(?:_\d+)?\.jpg$/.test(String(args[1]))) {
        count++
        if (count === 2) throw Object.assign(new Error('disk full'), { code: 'EIO' })
      }
      return link(...args)
    }
  })

  await page.getByRole('button', { name: '모두 저장 (3)' }).click()
  await expect(page.getByRole('alert')).toContainText('저장하지 못했습니다')
  await expect(page.getByRole('button', { name: '모두 저장 (2)' })).toBeEnabled()
  expect(await page.locator('.photo-item').evaluateAll(items => items.map(el => el.getAttribute('data-state')))).toEqual(['저장 완료', '출력 설정 변경', '출력 설정 변경'])
  const jpgBytes = await readFile(join(outDir, 'a_late_kkumi.jpg'))
  expect(jpgBytes.includes(Buffer.from('Exif'))).toBe(false)

  // 7. 760×580 최소 창 크기에서 하단 정렬/모두 저장 바와 전체 레이아웃 회귀 확인
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(580)
  const layout = await page.evaluate(() => {
    const photoList = document.querySelector('.photo-list')!
    const toolbar = document.querySelector('.toolbar')!
    const aside = document.querySelector('aside')!
    return {
      pageOverflow: document.documentElement.scrollHeight > window.innerHeight || document.documentElement.scrollWidth > window.innerWidth,
      photoListOverflowX: photoList.scrollWidth > photoList.clientWidth + 1,
      toolbarOverflowX: toolbar.scrollWidth > toolbar.clientWidth + 1,
      toolbarHeight: toolbar.getBoundingClientRect().height,
      asideOverflowY: aside.scrollHeight > aside.clientHeight + 1,
      canvasHeight: document.querySelector('[data-testid=canvas-area]')!.getBoundingClientRect().height
    }
  })
  expect(layout).toMatchObject({
    pageOverflow: false,
    photoListOverflowX: false,
    toolbarOverflowX: false,
    asideOverflowY: false
  })
  expect(layout.toolbarHeight).toBeLessThanOrEqual(52)
  expect(layout.canvasHeight).toBeGreaterThan(250)
  await expect(page.getByRole('button', { name: '촬영순', exact: true })).toBeInViewport()
  await expect(page.getByRole('button', { name: '이름순', exact: true })).toBeInViewport()
  await expect(page.getByRole('button', { name: '모두 저장 (2)' })).toBeInViewport()
})
