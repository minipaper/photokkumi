import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { PNG } from 'pngjs'
import { killTree, removeDir } from './process-cleanup'

let app: ElectronApplication
let page: Page
let directory: string
const errors: string[] = []
const launched = new Map<ElectronApplication, ChildProcess>()
const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null
process.once('exit', () => { for (const child of launched.values()) if (running(child)) killTree(child) })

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
    if (running(child)) killTree(child)
    await Promise.race([exited, delay(5_000)])
  } else if (!child) await target.close().catch(() => undefined)
  launched.delete(target)
}

function makePng(width: number, height: number, pixel: (x: number, y: number) => number[]) {
  const image = new PNG({ width, height })
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) image.data.set(pixel(x, y), (y * width + x) * 4)
  return PNG.sync.write(image)
}

async function sampleCenterPixel(target: Page): Promise<number[]> {
  return target.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="photo-content"]')
    if (!canvas) return [-1, -1, -1, -1]
    const ctx = canvas.getContext('2d')
    if (!ctx) return [-1, -1, -1, -1]
    const data = ctx.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data
    return [data[0], data[1], data[2], data[3]]
  })
}

test.beforeEach(async () => {
  errors.length = 0
  directory = await mkdtemp(join(tmpdir(), 'photokkumi-ux-'))
  app = await launchApp()
  page = await app.firstWindow()
  page.on('pageerror', error => errors.push(error.message))
  await expect(page.getByRole('button', { name: '사진 열기' })).toBeVisible()
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  await removeDir(directory)
  expect(errors).toEqual([])
})

test('클립보드 붙여넣기(Ctrl+V), 보정 프리셋·워커, 원본 비교(버튼·\\), 스마트 스냅, 단축키 모달이 동작한다', async () => {
  // 1. 단축키 안내 모달 (?, Esc, F1, 상태바 ? 버튼)
  await page.keyboard.press('?')
  const shortcutsDialog = page.getByRole('dialog', { name: '키보드 단축키' })
  await expect(shortcutsDialog).toBeVisible()
  await expect(shortcutsDialog.getByText('원본 사진과 비교')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(shortcutsDialog).toBeHidden()

  await page.keyboard.press('F1')
  await expect(shortcutsDialog).toBeVisible()
  await shortcutsDialog.getByRole('button', { name: '닫기' }).click()
  await expect(shortcutsDialog).toBeHidden()

  await page.getByRole('button', { name: '단축키 안내' }).click()
  await expect(shortcutsDialog).toBeVisible()
  await shortcutsDialog.getByRole('button', { name: '닫기' }).click()
  await expect(shortcutsDialog).toBeHidden()

  // 2. 빈 클립보드에서 pastePhoto 호출 시 에러 안내
  await app.evaluate(({ clipboard }) => clipboard.clear())
  const emptyPaste = await page.evaluate(() => window.photokkumi.pastePhoto())
  expect(emptyPaste.ok).toBe(false)

  // 3. 클립보드에 1400×1000 회색 PNG를 넣고 Ctrl/Cmd+V로 바로 불러오기 (1200px 초과 → Web Worker 원본 해상도 보정 경로 검증)
  const pngBytes = makePng(1400, 1000, () => [120, 120, 120, 255])
  await app.evaluate(async ({ clipboard, ClipboardItem }, raw: number[]) => {
    const bytes = new Uint8Array(raw)
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })])
  }, [...pngBytes])

  await page.keyboard.press('ControlOrMeta+v')
  await expect(page.getByTestId('canvas-frame')).toBeVisible()
  await expect(page.locator('.canvas-info')).toContainText('클립보드_')
  await expect(page.locator('.canvas-info')).toContainText('1400 × 1000 px')

  const originalPixel = await sampleCenterPixel(page)
  expect(originalPixel[0]).toBeGreaterThan(105)
  expect(originalPixel[0]).toBeLessThan(135)

  // 편집 전에는 원본 비교 버튼 비활성화
  const compareBtn = page.getByTestId('compare-original')
  await expect(compareBtn).toBeDisabled()

  // 4. 보정 탭: 원클릭 프리셋 + 내 프리셋 저장/적용/삭제 + Web Worker 원본 해상도 반영
  await page.getByRole('tab', { name: '보정' }).click()
  const foodBtn = page.getByRole('button', { name: '음식·카페' })
  await foodBtn.click()
  await expect(foodBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('spinbutton', { name: '노출' })).toHaveValue('10')
  await expect(page.getByRole('spinbutton', { name: '색온도' })).toHaveValue('14')

  // Worker 기반 원본 해상도 재계산 반영 확인 (노출+10 & 따뜻한 색온도+14 → R 채널 상승)
  await expect.poll(async () => (await sampleCenterPixel(page))[0], { timeout: 5000 }).toBeGreaterThan(originalPixel[0] + 10)
  // 220ms 디바운스 후 Web Worker 원본 해상도 패스까지 완료될 시간 확보 후 최종 픽셀 확인
  await delay(400)
  const adjustedPixel = await sampleCenterPixel(page)
  expect(adjustedPixel[0]).toBeGreaterThan(adjustedPixel[2] + 5)

  // 5. 원본 비교: 버튼 길게 누르기 & \ 키 홀드
  await expect(compareBtn).toBeEnabled()
  const box = (await compareBtn.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expect(page.getByTestId('original-badge')).toBeVisible()
  await expect(page.getByTestId('canvas-frame')).toHaveAttribute('data-comparing', '1')
  await expect.poll(async () => (await sampleCenterPixel(page))[0], { timeout: 3000 }).toBeLessThan(adjustedPixel[0] - 8)
  await page.mouse.up()
  await expect(page.getByTestId('original-badge')).toBeHidden()
  await expect(page.getByTestId('canvas-frame')).toHaveAttribute('data-comparing', '0')

  await page.keyboard.down('Backslash')
  await expect(page.getByTestId('original-badge')).toBeVisible()
  await page.keyboard.up('Backslash')
  await expect(page.getByTestId('original-badge')).toBeHidden()

  // 내 프리셋 저장 → 초기화 → 재적용 → 삭제
  await page.getByRole('button', { name: '+ 내 프리셋' }).click()
  await page.getByRole('textbox', { name: '내 프리셋 이름' }).fill('테스트톤')
  await page.locator('.adjust-preset-form').getByRole('button', { name: '저장' }).click()
  const userPresetBtn = page.getByRole('button', { name: '테스트톤', exact: true })
  await expect(userPresetBtn).toBeVisible()

  await page.getByRole('button', { name: '초기화' }).click()
  await expect(page.getByRole('spinbutton', { name: '노출' })).toHaveValue('0')
  await userPresetBtn.click()
  await expect(page.getByRole('spinbutton', { name: '노출' })).toHaveValue('10')
  await page.getByRole('button', { name: '테스트톤 프리셋 삭제' }).click()
  await expect(userPresetBtn).toBeHidden()

  // 6. 캔버스 스마트 스냅: 글자 추가 후 중앙 근처로 드래그하면 정중앙(700, 500)으로 스냅
  await page.getByRole('button', { name: '글자 넣기' }).click()
  const disclosure = page.getByRole('button', { name: /위치·크기 숫자로 조정/ })
  if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click()
  const xInput = page.getByRole('spinbutton', { name: '중심 X' })
  const yInput = page.getByRole('spinbutton', { name: '중심 Y' })
  // 일단 중앙에서 150px 떨어뜨림
  await xInput.fill('850')
  await yInput.fill('650')
  await expect(xInput).toHaveValue('850')

  // 캔버스에서 글자(850, 650)를 중앙 근처(704, 504)로 드래그 → 자석 스냅으로 (700, 500)에 정확히 맞춤
  const frameBox = (await page.getByTestId('canvas-frame').boundingBox())!
  const scale = Number(await page.getByTestId('canvas-frame').getAttribute('data-scale'))
  const startX = frameBox.x + 850 * scale
  const startY = frameBox.y + 650 * scale
  const nearCenterX = frameBox.x + 704 * scale
  const nearCenterY = frameBox.y + 504 * scale
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(nearCenterX, nearCenterY, { steps: 10 })
  await page.mouse.up()
  await expect(xInput).toHaveValue('700')
  await expect(yInput).toHaveValue('500')

  // Alt 키를 누르고 중앙에서 6px 옆으로 드래그하면 스냅 해제되어 중앙(700)으로 끌려가지 않음
  await page.keyboard.down('Alt')
  await page.mouse.move(frameBox.x + 700 * scale, frameBox.y + 500 * scale)
  await page.mouse.down()
  await page.mouse.move(frameBox.x + 708 * scale, frameBox.y + 500 * scale, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  const altX = Number(await xInput.inputValue())
  expect(altX).toBeGreaterThanOrEqual(704)
})
