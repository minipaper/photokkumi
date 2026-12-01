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

async function selectDialog(path: string | string[] | null) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: selected === null, filePaths: selected ? (Array.isArray(selected) ? selected : [selected]) : [] })
  }, path)
}

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const rgb = (image: { width: number; data: Uint8Array | Buffer }, x: number, y: number) => {
  const at = (image.width * y + x) * 4
  return [image.data[at], image.data[at + 1], image.data[at + 2]]
}
const near = (actual: number[], expected: number[], tolerance = 24) => {
  expect(actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance), `${actual} ≈ ${expected}`).toBe(true)
}

async function canvasPoint(photoX: number, photoY: number) {
  const frame = page.getByTestId('canvas-frame')
  const box = (await frame.boundingBox())!
  const scale = Number(await frame.getAttribute('data-scale'))
  const panX = Number(await frame.getAttribute('data-pan-x'))
  const panY = Number(await frame.getAttribute('data-pan-y'))
  return { x: box.x + panX + photoX * scale, y: box.y + panY + photoY * scale }
}

async function dragPhoto(x1: number, y1: number, x2: number, y2: number) {
  const start = await canvasPoint(x1, y1)
  const end = await canvasPoint(x2, y2)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 10 })
  await page.mouse.up()
}

async function clickPhoto(photoX: number, photoY: number) {
  const pt = await canvasPoint(photoX, photoY)
  await page.mouse.click(pt.x, pt.y)
}

test.beforeEach(async () => {
  errors.length = 0
  directory = await mkdtemp(join(tmpdir(), 'photokkumi-annotations-'))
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

test('주석 도구 4종(화살표·강조·자동 번호 배지·돋보기) 생성·픽셀 일치·삭제/undo·90° 회전·760×580 레이아웃', async () => {
  const BG = [220, 225, 232]
  const MAGENTA = [255, 0, 200]
  const RED = [239, 68, 68]
  const BLUE = [59, 130, 246]
  const GREEN = [34, 197, 94]

  // 800×600 합성 사진: 밝은 회색 배경 + (200, 300)에 반지름 16px 선명한 마젠타 점
  const photoPath = join(directory, 'sample.png')
  const photoBytes = makePng(800, 600, (x, y) => {
    const dist = Math.hypot(x - 200, y - 300)
    return dist <= 16 ? [...MAGENTA, 255] : [...BG, 255]
  })
  await writeFile(photoPath, photoBytes)
  const originalHash = hash(photoBytes)
  const outDir = join(directory, 'out')
  await mkdir(outDir)

  await selectDialog([photoPath])
  await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByTestId('canvas-frame')).toBeVisible()

  // 주석 탭 열기
  await page.getByRole('tab', { name: /주석/ }).click()
  await expect(page.getByRole('region', { name: '주석' })).toBeVisible()
  await expect(page.getByTestId('annotation-count')).toHaveText('0')

  // 1. 화살표 드래그 생성 (빨강 #ef4444, 선 두께 10)
  await page.getByRole('radio', { name: /화살표/ }).click()
  await page.getByRole('spinbutton', { name: '선 두께' }).fill('10')
  await dragPhoto(100, 100, 320, 100)
  await expect(page.getByTestId('annotation-count')).toHaveText('1')

  // 2. 강조 테두리 드래그 생성 (파랑 #3b82f6, 사각, 선 두께 8)
  await page.getByRole('radio', { name: /강조/ }).click()
  await page.getByRole('radio', { name: '파랑', exact: true }).click()
  await page.getByRole('spinbutton', { name: '선 두께' }).fill('8')
  await dragPhoto(500, 80, 700, 220)
  await expect(page.getByTestId('annotation-count')).toHaveText('2')

  // 3. 번호 배지 2회 클릭 → 1, 2 자동 증가 확인 (초록 #22c55e)
  await page.getByRole('radio', { name: /번호/ }).click()
  await page.getByRole('radio', { name: '초록', exact: true }).click()
  await expect(page.getByTestId('next-badge-number')).toContainText('1')
  await clickPhoto(140, 480)
  await expect(page.getByTestId('annotation-count')).toHaveText('3')
  await expect(page.getByRole('button', { name: /번호 1/ })).toBeVisible()
  await clickPhoto(260, 480)
  await expect(page.getByTestId('annotation-count')).toHaveText('4')
  await expect(page.getByRole('button', { name: /번호 2/ })).toBeVisible()

  // 4. 돋보기 생성: (200, 300) 마젠타 점 위에 원본 원을 두고 (460, 300)에 2× 확대 원 배치
  await page.getByRole('radio', { name: /돋보기/ }).click()
  await page.getByRole('radio', { name: '빨강', exact: true }).click()
  await dragPhoto(200, 300, 460, 300)
  await expect(page.getByTestId('annotation-count')).toHaveText('5')

  // 저장 후 PNG 픽셀 검증
  await selectDialog(outDir)
  await page.getByRole('button', { name: '저장하고 다음', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('마지막 사진까지 저장했습니다')

  const files1 = (await readdir(outDir)).filter(name => name.endsWith('.png')).sort()
  expect(files1).toHaveLength(1)
  const saved1 = PNG.sync.read(await readFile(join(outDir, files1[0])))
  expect([saved1.width, saved1.height]).toEqual([800, 600])

  // 화살표 몸통 중앙 (200, 100) → 빨강
  near(rgb(saved1, 200, 100), RED)
  // 강조 테두리 상단 선 (600, 80) → 파랑, 내부 (600, 150) → 투명(원본 회색 유지)
  near(rgb(saved1, 600, 80), BLUE)
  near(rgb(saved1, 600, 150), BG, 10)
  // 번호 배지 1·2 내부 영역(숫자 옆 원판) → 초록
  near(rgb(saved1, 140 - 14, 480), GREEN)
  near(rgb(saved1, 260 - 14, 480), GREEN)
  // 돋보기 확대 검증:
  // 원본 마젠타 점(반지름 16px) 바깥 24px 지점 (224, 300)은 여전히 배경 회색이지만,
  // 2× 확대된 돋보기 원 중심 (460, 300) 및 중심에서 24px 떨어진 (484, 300)은 마젠타로 확대되어 그려져야 함!
  near(rgb(saved1, 224, 300), BG, 10)
  near(rgb(saved1, 460, 300), MAGENTA)
  near(rgb(saved1, 484, 300), MAGENTA)

  // 5. Delete 삭제 + Ctrl/Cmd+Z undo 확인
  await page.getByTestId('canvas-area').focus()
  await page.keyboard.press('Delete')
  await expect(page.getByTestId('annotation-count')).toHaveText('4')
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.keyboard.press(`${mod}+z`)
  await expect(page.getByTestId('annotation-count')).toHaveText('5')

  // 6. 90° 시계 방향 회전 후 저장 → 회전된 좌표에서 돋보기 확대 픽셀 검증
  await page.getByRole('tab', { name: /자르기/ }).click()
  await page.getByRole('button', { name: '오른쪽으로 90° 회전' }).click()
  await page.getByRole('button', { name: '완료', exact: true }).click()
  await page.getByRole('button', { name: '저장하고 다음', exact: true }).click()
  await expect.poll(async () => (await readdir(outDir)).filter(name => name.endsWith('.png')).length).toBe(2)

  const files2 = (await readdir(outDir)).filter(name => name.endsWith('.png')).sort()
  const newest = files2.find(name => !files1.includes(name))!
  const saved2 = PNG.sync.read(await readFile(join(outDir, newest)))
  expect([saved2.width, saved2.height]).toEqual([600, 800])

  // (460, 300) → 90° 시계 회전: (600 - 300, 460) = (300, 460), (484, 300) → (300, 484)
  near(rgb(saved2, 300, 460), MAGENTA)
  near(rgb(saved2, 300, 484), MAGENTA)
  // (200, 100) 화살표 중앙 → 90° 시계 회전: (600 - 100, 200) = (500, 200)
  near(rgb(saved2, 500, 200), RED)

  // 원본 파일 불변 검증
  expect(hash(await readFile(photoPath))).toBe(originalHash)

  // 7. 760×580 최소 창에서 우측 탭(7개 탭 포함 시뮬레이션 포함)·주석 패널 스크롤/잘림 없음 검증
  await page.getByRole('tab', { name: /주석/ }).click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(760)
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(580)

  for (const toolName of [/화살표/, /강조/, /번호/, /돋보기/]) {
    await page.getByRole('radio', { name: toolName }).click()
    const layout = await page.evaluate(() => {
      const tabsBar = document.querySelector('aside .side-tabs')!
      const tabs = [...document.querySelectorAll('aside .side-tabs button')]
      const panel = document.querySelector('.annotation-panel')!
      const aside = document.querySelector('aside')!
      return {
        pageX: document.documentElement.scrollWidth > window.innerWidth + 1,
        pageY: document.documentElement.scrollHeight > window.innerHeight + 1,
        asideOverflow: aside.scrollHeight > aside.clientHeight + 1 || aside.scrollWidth > aside.clientWidth + 1,
        tabsOverflow: tabsBar.scrollWidth > tabsBar.clientWidth + 1,
        tabsClipped: tabs.some(tab => tab.scrollWidth > tab.clientWidth + 1),
        panelX: panel.scrollWidth > panel.clientWidth + 1,
        panelY: panel.scrollHeight > panel.clientHeight + 1
      }
    })
    expect(layout, `760×580 주석 탭 (${toolName})`).toEqual({
      pageX: false,
      pageY: false,
      asideOverflow: false,
      tabsOverflow: false,
      tabsClipped: false,
      panelX: false,
      panelY: false
    })
  }

  // 향후 7번째 탭('프레임')이 추가되어도 248px 사이드바에서 넘치지 않는지 검증
  const sevenTabFit = await page.evaluate(() => {
    const tabsBar = document.querySelector('aside .side-tabs')!
    const extra = document.createElement('button')
    extra.setAttribute('role', 'tab')
    extra.textContent = '프레임'
    tabsBar.appendChild(extra)
    const tabs = [...tabsBar.querySelectorAll('button')]
    const result = {
      tabsOverflow: tabsBar.scrollWidth > tabsBar.clientWidth + 1,
      tabsClipped: tabs.some(tab => tab.scrollWidth > tab.clientWidth + 1)
    }
    extra.remove()
    return result
  })
  expect(sevenTabFit, '7개 탭(프레임 포함) 248px 적합성').toEqual({ tabsOverflow: false, tabsClipped: false })
})
