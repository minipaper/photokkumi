import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { PNG } from 'pngjs'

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

async function select(path: string | string[] | null) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({
      canceled: selected === null,
      filePaths: selected ? (Array.isArray(selected) ? selected : [selected]) : []
    })
  }, path)
}

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

function pixel(image: PNG, x: number, y: number): [number, number, number] {
  const at = (image.width * y + x) * 4
  return [image.data[at], image.data[at + 1], image.data[at + 2]]
}

function countDiffPixels(
  image: PNG,
  rect: { x: number; y: number; width: number; height: number },
  bg: [number, number, number],
  threshold = 30
): number {
  let count = 0
  const xEnd = Math.min(image.width, rect.x + rect.width)
  const yEnd = Math.min(image.height, rect.y + rect.height)
  for (let y = Math.max(0, rect.y); y < yEnd; y++) {
    for (let x = Math.max(0, rect.x); x < xEnd; x++) {
      const [r, g, b] = pixel(image, x, y)
      if (Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]) > threshold) count++
    }
  }
  return count
}

async function openSettingsPopover() {
  const toggle = page.getByRole('button', { name: /^저장 설정/ })
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  await expect(page.locator('#output-settings')).toBeVisible()
}

async function closeSettingsPopover() {
  const toggle = page.getByRole('button', { name: /^저장 설정/ })
  if (await toggle.getAttribute('aria-expanded') === 'true') await toggle.click()
  await expect(page.locator('#output-settings')).toBeHidden()
}

async function setRangeValue(label: string, value: number) {
  await page.getByRole('slider', { name: label, exact: true }).evaluate((el, v) => {
    const input = el as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, String(v))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, value)
}

test.beforeEach(async () => {
  errors.length = 0
  directory = await mkdtemp(join(tmpdir(), 'photokkumi-watermark-'))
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

test('텍스트 워터마크 모두 저장 · 스티커 워터마크 저장하고 다음 · 재실행 유지 · 삭제 보호 · 760×580 레이아웃', async () => {
  const DARK_BLUE: [number, number, number] = [20, 40, 120]
  const DARK_GREEN: [number, number, number] = [20, 100, 40]
  const BRIGHT_RED: [number, number, number] = [250, 20, 20]

  const photo1 = join(directory, 'landscape.png')
  const photo2 = join(directory, 'portrait.png')
  const stickerPath = join(directory, '서명 로고.png')
  const outDir = join(directory, 'output')
  await mkdir(outDir)

  await writeFile(photo1, makePng(600, 400, () => [...DARK_BLUE, 255]))
  await writeFile(photo2, makePng(400, 600, () => [...DARK_GREEN, 255]))
  await writeFile(stickerPath, makePng(100, 100, () => [...BRIGHT_RED, 255]))
  const beforeHashes = [hash(await readFile(photo1)), hash(await readFile(photo2))]

  // 1. 사진 2장 열기 (가로 1, 세로 1)
  await select([photo1, photo2])
  await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.locator('.photo-item')).toHaveCount(2)

  // 2. 저장 설정 기본 탭은 항상 '크기·형식'이며 '워터마크' 탭으로 전환 가능
  await openSettingsPopover()
  await expect(page.getByRole('tab', { name: '크기·형식', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('combobox', { name: '출력 형식', exact: true })).toBeVisible()

  await page.getByRole('tab', { name: /^워터마크/ }).click()
  await expect(page.getByRole('checkbox', { name: '모든 사진에 워터마크 자동 넣기', exact: true })).not.toBeChecked()

  // 텍스트 워터마크 켜기 (우측 하단, 흰색, 투명도 90%, 크기 30%)
  await page.getByRole('checkbox', { name: '모든 사진에 워터마크 자동 넣기', exact: true }).check()
  await page.getByRole('textbox', { name: '워터마크 문구', exact: true }).fill('@myblog')
  await page.getByRole('radio', { name: '흰색', exact: true }).click()
  await expect(page.getByRole('radio', { name: '우하', exact: true })).toHaveAttribute('aria-checked', 'true')
  await setRangeValue('워터마크 크기', 30)
  await setRangeValue('워터마크 투명도', 90)
  await expect(page.getByRole('button', { name: /^저장 설정/ })).toHaveAttribute('title', /WM/)
  await closeSettingsPopover()

  // 캔버스 미리보기에도 우측 하단 워터마크 픽셀이 그려지고 좌측 상단은 원본 유지
  await expect.poll(async () => page.getByTestId('photo-content').evaluate(() => {
    const canvas = document.querySelector('[data-testid=photo-content]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')!
    const w = canvas.width, h = canvas.height
    const br = ctx.getImageData(Math.floor(w * 0.55), Math.floor(h * 0.72), Math.floor(w * 0.43), Math.floor(h * 0.26)).data
    const tl = ctx.getImageData(4, 4, 1, 1).data
    let bright = 0
    for (let i = 0; i < br.length; i += 4) if (br[i] > 150 && br[i + 1] > 150 && br[i + 2] > 150) bright++
    return { bright, tl: [tl[0], tl[1], tl[2]] }
  })).toEqual({ bright: expect.any(Number), tl: DARK_BLUE })

  const previewCheck = await page.getByTestId('photo-content').evaluate(() => {
    const canvas = document.querySelector('[data-testid=photo-content]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')!
    const w = canvas.width, h = canvas.height
    const br = ctx.getImageData(Math.floor(w * 0.55), Math.floor(h * 0.72), Math.floor(w * 0.43), Math.floor(h * 0.26)).data
    let bright = 0
    for (let i = 0; i < br.length; i += 4) if (br[i] > 150 && br[i + 1] > 150 && br[i + 2] > 150) bright++
    return bright
  })
  expect(previewCheck).toBeGreaterThan(20)

  // 3. 모두 저장 → 두 사진 모두 우측 하단에 텍스트 워터마크 합성, 좌측 상단은 원본 유지
  await select(outDir)
  await page.getByRole('button', { name: '모두 저장 (2)' }).click()
  await expect(page.getByRole('status')).toContainText('2장 모두 저장 완료')

  const saved1 = PNG.sync.read(await readFile(join(outDir, 'landscape_kkumi.png')))
  const saved2 = PNG.sync.read(await readFile(join(outDir, 'portrait_kkumi.png')))
  expect([saved1.width, saved1.height]).toEqual([600, 400])
  expect([saved2.width, saved2.height]).toEqual([400, 600])

  // 좌측 상단은 원본 배경 그대로
  expect(pixel(saved1, 10, 10)).toEqual(DARK_BLUE)
  expect(pixel(saved2, 10, 10)).toEqual(DARK_GREEN)
  // 우측 하단 영역에 워터마크 픽셀이 존재
  expect(countDiffPixels(saved1, { x: 350, y: 280, width: 240, height: 110 }, DARK_BLUE, 80)).toBeGreaterThan(150)
  expect(countDiffPixels(saved2, { x: 180, y: 480, width: 210, height: 110 }, DARK_GREEN, 80)).toBeGreaterThan(150)
  // 원본 파일 불변
  expect([hash(await readFile(photo1)), hash(await readFile(photo2))]).toEqual(beforeHashes)

  // 4. 스티커 등록 → 워터마크를 스티커(좌상, 100%, 20%, 여백 5%)로 변경 → 출력 설정 변경 상태 전이 + 삭제 보호 확인
  await select(stickerPath)
  await page.getByRole('button', { name: '스티커 관리', exact: true }).click()
  await page.getByRole('button', { name: 'PNG 등록', exact: true }).click()
  await expect(page.getByRole('button', { name: 'PNG 등록', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '관리 닫기', exact: true }).click()

  await openSettingsPopover()
  await page.getByRole('tab', { name: /^워터마크/ }).click()
  await page.getByRole('radio', { name: '스티커', exact: true }).click()
  await page.getByRole('radio', { name: '서명 로고', exact: true }).click()
  await page.getByRole('radio', { name: '좌상', exact: true }).click()
  await setRangeValue('워터마크 크기', 20)
  await setRangeValue('워터마크 여백', 5)
  await setRangeValue('워터마크 투명도', 100)
  await closeSettingsPopover()

  // 워터마크 변경으로 이미 저장했던 2장 모두 '출력 설정 변경' 상태로 전환된다
  expect(await page.locator('.photo-item').evaluateAll(items => items.map(el => el.getAttribute('data-state'))))
    .toEqual(['출력 설정 변경', '출력 설정 변경'])

  // 사용 중인 워터마크 스티커는 스티커 관리에서 삭제할 수 없다
  await page.getByRole('button', { name: '스티커 관리', exact: true }).click()
  await expect(page.getByRole('button', { name: '서명 로고 삭제', exact: true })).toBeDisabled()
  const stickerId = await page.evaluate(async () => {
    const res = await window.photokkumi.listStickers()
    return res.ok ? res.value[0]?.id ?? null : null
  })
  expect(stickerId).toBeTruthy()
  const deleteRejected = await page.evaluate(id => window.photokkumi.deleteSticker(id!), stickerId)
  expect(deleteRejected.ok).toBe(false)
  await page.getByRole('button', { name: '관리 닫기', exact: true }).click()

  // 잘못된 워터마크 IPC 페이로드는 메인에서 거부된다
  const badIpc = await page.evaluate(() => window.photokkumi.updateOutputSettings({
    format: 'png',
    resizeEnabled: false,
    resizeBasis: 'width',
    landscapeSize: 1600,
    portraitSize: 900,
    preventUpscale: true,
    quality: 100,
    watermark: {
      enabled: true,
      kind: 'sticker',
      text: '@bad',
      fontId: 'pretendard',
      color: '#ffffff',
      shadow: true,
      stickerId: '../evil.png',
      position: 'br',
      margin: 4,
      scale: 18,
      opacity: 60
    }
  }))
  expect(badIpc.ok).toBe(false)

  // 5. 저장하고 다음 → 1번 사진 저장 + 2번 사진으로 이동 + 좌상 스티커 픽셀 확인
  await page.getByRole('button', { name: '저장하고 다음' }).click()
  await expect(page.getByRole('button', { name: '사진 2: portrait.png' })).toHaveAttribute('aria-pressed', 'true')

  const stickerSaved = PNG.sync.read(await readFile(join(outDir, 'landscape_kkumi_1.png')))
  // 600×400, margin=5% of 400 = 20, scale=20% of 600 = 120 → 좌상 (20..140, 20..140)
  expect(pixel(stickerSaved, 80, 80)).toEqual(BRIGHT_RED)
  expect(pixel(stickerSaved, 560, 360)).toEqual(DARK_BLUE)

  // 6. 760×580 최소 창 크기에서 팝오버 열기·탭 전환 및 툴바 레이아웃 회귀 확인
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(580)

  const toolbarFit = await page.evaluate(() => {
    const bar = document.querySelector('.toolbar')!
    return {
      overflowX: bar.scrollWidth > bar.clientWidth + 1,
      height: bar.getBoundingClientRect().height,
      pageOverflowX: document.documentElement.scrollWidth > window.innerWidth + 1
    }
  })
  expect(toolbarFit.overflowX).toBe(false)
  expect(toolbarFit.height).toBeLessThanOrEqual(52)
  expect(toolbarFit.pageOverflowX).toBe(false)

  await openSettingsPopover()
  // 기본 탭은 항상 크기·형식
  await expect(page.getByRole('tab', { name: '크기·형식', exact: true })).toHaveAttribute('aria-selected', 'true')
  const checkPopoverFit = () => page.locator('#output-settings').evaluate(el => {
    const r = el.getBoundingClientRect()
    return {
      inViewportX: r.left >= 0 && r.right <= window.innerWidth + 1,
      inViewportY: r.top >= 0 && r.bottom <= window.innerHeight + 1,
      overflowX: el.scrollWidth > el.clientWidth + 1
    }
  })
  expect(await checkPopoverFit()).toEqual({ inViewportX: true, inViewportY: true, overflowX: false })

  await page.getByRole('tab', { name: /^워터마크/ }).click()
  expect(await checkPopoverFit()).toEqual({ inViewportX: true, inViewportY: true, overflowX: false })

  // 글자 모드도 760×580에서 뷰포트 안에 깔끔히 들어온다
  await page.getByRole('radio', { name: '글자', exact: true }).click()
  expect(await checkPopoverFit()).toEqual({ inViewportX: true, inViewportY: true, overflowX: false })

  // 다시 스티커 모드로 되돌려 재실행 영구 저장 검증 준비
  await page.getByRole('radio', { name: '스티커', exact: true }).click()
  await closeSettingsPopover()

  // 설정 저장 완료를 대기한 뒤 앱 재실행
  await expect.poll(async () => {
    const res = await page.evaluate(() => window.photokkumi.getOutputSettings())
    return res.ok ? res.value.watermark : null
  }).toMatchObject({ enabled: true, kind: 'sticker', stickerId, position: 'tl', margin: 5, scale: 20, opacity: 100 })

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy()))
  await closeApp(app)

  app = await launchApp()
  page = await app.firstWindow()
  page.on('pageerror', error => errors.push(error.message))
  await expect(page.getByRole('button', { name: '사진 열기', exact: true })).toBeVisible()
  await app.context().setOffline(true)

  // 7. 재실행 후 워터마크 설정 유지 + 바로 저장해도 스티커 워터마크 자동 합성
  await openSettingsPopover()
  await page.getByRole('tab', { name: /^워터마크/ }).click()
  await expect(page.getByRole('checkbox', { name: '모든 사진에 워터마크 자동 넣기', exact: true })).toBeChecked()
  await expect(page.getByRole('radio', { name: '스티커', exact: true })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('radio', { name: '서명 로고', exact: true })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('radio', { name: '좌상', exact: true })).toHaveAttribute('aria-checked', 'true')
  await closeSettingsPopover()

  await select([photo1])
  await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
  await page.keyboard.press('ControlOrMeta+s')
  await expect(page.getByRole('status')).toContainText('저장 완료')

  const afterRestart = PNG.sync.read(await readFile(join(outDir, 'landscape_kkumi_2.png')))
  expect(pixel(afterRestart, 80, 80)).toEqual(BRIGHT_RED)
  expect(pixel(afterRestart, 560, 360)).toEqual(DARK_BLUE)

  // 저장된 파일 수 확인
  const files = (await readdir(outDir)).sort()
  expect(files).toEqual(['landscape_kkumi.png', 'landscape_kkumi_1.png', 'landscape_kkumi_2.png', 'portrait_kkumi.png'])
})
