import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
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

async function select(path: string | string[] | null) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({
      canceled: selected === null,
      filePaths: selected ? (Array.isArray(selected) ? selected : [selected]) : []
    })
  }, path)
}

function pixel(image: PNG, x: number, y: number) {
  const at = (image.width * y + x) * 4
  return [image.data[at], image.data[at + 1], image.data[at + 2], image.data[at + 3]]
}

function countDarkPixels(image: PNG) {
  let count = 0
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i + 3] > 200 && image.data[i] < 90 && image.data[i + 1] < 90 && image.data[i + 2] < 90) count++
  }
  return count
}

async function readClipPng() {
  const bytes = await app.evaluate(async ({ clipboard }) => {
    const item = (await clipboard.read()).find(entry => entry.types.includes('image/png'))
    return item ? [...new Uint8Array(await (await item.getType('image/png')).arrayBuffer())] : null
  })
  return bytes ? PNG.sync.read(Buffer.from(bytes)) : null
}

test.beforeEach(async () => {
  errors.length = 0
  directory = await mkdtemp(join(tmpdir(), 'photokkumi-card-'))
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

test('요약 카드 만들기: 4종 전환·편집·PNG 저장 픽셀·클립보드 복사 투명 PNG·내 카드 재실행 유지', async () => {
  const rail = page.getByRole('tablist', { name: '작업 모드' })
  await rail.getByRole('tab', { name: '요약 카드 만들기', exact: true }).click()
  const host = page.locator('.info-card-workspace')
  await expect(host).toBeVisible()
  await expect(page.getByTestId('card-size')).toContainText('720 ×')

  // Verify toolbar output buttons order and no footer duplication.
  const toolbar = page.locator('.toolbar')
  const copyBtn = toolbar.getByRole('button', { name: '클립보드 복사', exact: true })
  const saveBtn = toolbar.getByRole('button', { name: 'PNG로 저장', exact: true })
  await expect(copyBtn).toBeEnabled()
  await expect(saveBtn).toBeEnabled()
  await expect(saveBtn).toHaveClass(/\bprimary\b/)
  await expect(host.locator('.maker-footer').getByRole('button')).toHaveCount(0)

  // 1. Place card: edit title, rating, add row, change theme & width (860px)
  await host.getByRole('textbox', { name: '카드 제목', exact: true }).fill('을지로 브런치 카페')
  await host.getByRole('spinbutton', { name: '별점', exact: true }).fill('4.5')
  await host.getByRole('button', { name: '+ 행 추가', exact: true }).click()
  await host.getByRole('textbox', { name: '정보 항목 6', exact: true }).fill('추천 좌석')
  await host.getByRole('textbox', { name: '정보 내용 6', exact: true }).fill('2층 창가 햇살 자리')

  // Switch width to 860px from top toolbar
  await toolbar.getByRole('radio', { name: '860', exact: true }).click()
  await expect(page.getByTestId('card-size')).toContainText('860 ×')

  // Switch theme to 로즈 밀크 (#b45a78 / bg #fff8f9) in 디자인 tab
  await host.getByRole('tab', { name: '디자인', exact: true }).click()
  await host.getByRole('radio', { name: '테마: 로즈 밀크', exact: true }).click()
  await host.getByRole('tab', { name: '내용', exact: true }).click()

  // Save PNG to output folder and decode pixels
  await select(directory)
  await saveBtn.click()
  await expect(page.getByRole('status')).toContainText('요약 카드 저장 완료 · 을지로 브런치 카페.png')

  const savedPng = PNG.sync.read(await readFile(join(directory, '을지로 브런치 카페.png')))
  expect(savedPng.width).toBe(860)
  expect(savedPng.height).toBeGreaterThan(400)
  // Rounded corners outside card body stay transparent
  expect(pixel(savedPng, 0, 0)[3]).toBe(0)
  expect(pixel(savedPng, savedPng.width - 1, 0)[3]).toBe(0)
  // Top masking tape on sticker style uses 로즈 밀크 secondary (#e2a3a3) over card paper (#fff8f9)
  const topTape = pixel(savedPng, Math.floor(savedPng.width / 2), 28)
  expect(topTape[3]).toBeGreaterThan(180)
  expect(topTape[0]).toBeGreaterThan(200)
  // Card interior has warm blush background (#fff8f9) and rendered dark ink text pixels
  const interior = pixel(savedPng, 80, 120)
  expect(interior[3]).toBe(255)
  expect(interior[0]).toBeGreaterThan(240)
  expect(countDarkPixels(savedPng)).toBeGreaterThan(2000)

  // Second save does not overwrite; creates _1 suffix
  await saveBtn.click()
  await expect(page.getByRole('status')).toContainText('을지로 브런치 카페_1.png')
  expect((await readdir(directory)).filter(name => name.endsWith('.png')).sort()).toEqual([
    '을지로 브런치 카페.png',
    '을지로 브런치 카페_1.png'
  ])

  // Copy to clipboard -> verify transparent PNG matches saved width/height
  await app.evaluate(({ clipboard }) => clipboard.clear())
  await copyBtn.click()
  await expect(page.getByRole('status')).toContainText('클립보드에 복사했습니다')
  const copied = await readClipPng()
  expect(copied).not.toBeNull()
  expect([copied!.width, copied!.height]).toEqual([savedPng.width, savedPng.height])
  expect(pixel(copied!, 0, 0)[3]).toBe(0)
  expect(countDarkPixels(copied!)).toBeGreaterThan(2000)

  // Save current card to 내 카드
  await host.getByRole('tab', { name: /내 카드/ }).click()
  await host.getByRole('button', { name: /지금 카드 저장/ }).click()
  await expect(host.getByRole('button', { name: '내 카드 1: 을지로 브런치 카페', exact: true })).toBeVisible()

  // 2. Switch across all remaining 3 card kinds, edit, and verify each renders cleanly
  await host.getByRole('tab', { name: '내용', exact: true }).click()

  // Review card
  await host.getByRole('radio', { name: '리뷰 총평', exact: true }).click()
  await host.getByRole('textbox', { name: '카드 제목', exact: true }).fill('키보드 1달 사용 리뷰')
  await host.getByRole('spinbutton', { name: '전체 별점', exact: true }).fill('5')
  await saveBtn.click()
  await expect(page.getByRole('status')).toContainText('키보드 1달 사용 리뷰.png')
  const reviewPng = PNG.sync.read(await readFile(join(directory, '키보드 1달 사용 리뷰.png')))
  expect(reviewPng.width).toBe(860)
  expect(reviewPng.height).toBeGreaterThan(450)
  expect(countDarkPixels(reviewPng)).toBeGreaterThan(2000)

  // Compare card
  await host.getByRole('radio', { name: 'A vs B', exact: true }).click()
  await host.getByRole('textbox', { name: '카드 제목', exact: true }).fill('노트북 A vs B 비교')
  await host.getByRole('textbox', { name: '항목 A 이름', exact: true }).fill('에어 13')
  await host.getByRole('textbox', { name: '항목 B 이름', exact: true }).fill('프로 14')
  await saveBtn.click()
  await expect(page.getByRole('status')).toContainText('노트북 A vs B 비교.png')
  const comparePng = PNG.sync.read(await readFile(join(directory, '노트북 A vs B 비교.png')))
  expect(comparePng.width).toBe(860)
  expect(comparePng.height).toBeGreaterThan(400)
  expect(countDarkPixels(comparePng)).toBeGreaterThan(2000)

  // Checklist card + receipt ticket style
  await host.getByRole('radio', { name: '체크리스트', exact: true }).click()
  await host.getByRole('textbox', { name: '카드 제목', exact: true }).fill('캠핑 준비물 체크')
  await host.getByRole('tab', { name: '디자인', exact: true }).click()
  await host.getByRole('radio', { name: '영수증', exact: true }).click()
  await saveBtn.click()
  await expect(page.getByRole('status')).toContainText('캠핑 준비물 체크.png')
  const checkPng = PNG.sync.read(await readFile(join(directory, '캠핑 준비물 체크.png')))
  expect(checkPng.width).toBe(860)
  expect(checkPng.height).toBeGreaterThan(400)
  expect(countDarkPixels(checkPng)).toBeGreaterThan(2000)

  // Relaunch app and confirm both 내 카드 and last card state persist
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy()))
  await closeApp(app)
  app = await launchApp()
  page = await app.firstWindow()
  page.on('pageerror', error => errors.push(error.message))
  await expect(page.getByRole('button', { name: '사진 열기', exact: true })).toBeVisible()

  await page.getByRole('tab', { name: '요약 카드 만들기', exact: true }).click()
  const reopened = page.locator('.info-card-workspace')
  await expect(reopened.getByRole('radio', { name: '체크리스트', exact: true })).toHaveAttribute('aria-checked', 'true')
  await expect(reopened.getByRole('textbox', { name: '카드 제목', exact: true })).toHaveValue('캠핑 준비물 체크')
  await reopened.getByRole('tab', { name: /내 카드/ }).click()
  await expect(reopened.getByRole('button', { name: '내 카드 1: 을지로 브런치 카페', exact: true })).toBeVisible()
  await reopened.getByRole('button', { name: '내 카드 1: 을지로 브런치 카페', exact: true }).click()
  await expect(reopened.getByRole('radio', { name: '맛집·장소', exact: true })).toHaveAttribute('aria-checked', 'true')
  await expect(reopened.getByRole('textbox', { name: '카드 제목', exact: true })).toHaveValue('을지로 브런치 카페')
})

test('요약 카드 IPC 보안 거부(경로 탐색·비-PNG·초과 크기)와 760·1024·1180 7개 모드 레일·툴바 48px 레이아웃', async () => {
  // Malformed saveInfoCard IPC requests must be rejected before any dialog or file write.
  const validPng = new Uint8Array(PNG.sync.write(new PNG({ width: 4, height: 4 })))
  const rejections = await page.evaluate(async (pngBytes) => {
    const png = new Uint8Array(pngBytes)
    const api = window.photokkumi
    const huge = new Uint8Array(24 * 1024 * 1024 + 1)
    return {
      traversal: (await api.saveInfoCard({ name: '../evil', png })).ok,
      slash: (await api.saveInfoCard({ name: 'a/b', png })).ok,
      backslash: (await api.saveInfoCard({ name: 'a\\b', png })).ok,
      emptyName: (await api.saveInfoCard({ name: '   ', png })).ok,
      svg: (await api.saveInfoCard({ name: '카드', png: new TextEncoder().encode('<svg/>') })).ok,
      jpeg: (await api.saveInfoCard({ name: '카드', png: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]) })).ok,
      emptyPng: (await api.saveInfoCard({ name: '카드', png: new Uint8Array() })).ok,
      oversize: (await api.saveInfoCard({ name: '카드', png: huge })).ok,
      extraKey: (await (api.saveInfoCard as (req: unknown) => Promise<{ ok: boolean }>)({ name: '카드', png, dir: '/tmp' })).ok
    }
  }, [...validPng])
  expect(rejections).toEqual({
    traversal: false,
    slash: false,
    backslash: false,
    emptyName: false,
    svg: false,
    jpeg: false,
    emptyPng: false,
    oversize: false,
    extraKey: false
  })

  // Verify 7 modes in left rail & toolbar height 48px without overflow at 760x580, 1024x768, 1180x820
  const modes = ['사진 편집', '사진 합치기', '동영상', '썸네일 만들기', '스티커 만들기', '이모티콘 만들기', '요약 카드 만들기'] as const
  for (const [w, h] of [[760, 580], [1024, 768], [1180, 820]] as const) {
    await app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setContentSize(width, height), [w, h])
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    for (const name of modes) {
      await page.getByRole('tab', { name, exact: true }).click()
      const layout = await page.evaluate(() => {
        const toolbar = document.querySelector('.toolbar')!
        const rail = document.querySelector('.mode-rail')!
        const visibleButtons = [...toolbar.querySelectorAll('button')].filter(item => (item as HTMLElement).offsetParent)
        return {
          barHeight: Math.round(toolbar.getBoundingClientRect().height),
          barOverflow: toolbar.scrollWidth > toolbar.clientWidth + 1,
          clippedButton: visibleButtons.some(btn => btn.scrollWidth > btn.clientWidth + 1),
          railCount: rail.querySelectorAll('button[role="tab"]').length,
          railOverflow: rail.scrollHeight > rail.clientHeight + 1 || rail.scrollWidth > rail.clientWidth + 1,
          pageOverflowX: document.documentElement.scrollWidth > window.innerWidth + 1
        }
      })
      expect(layout, `${w}x${h} ${name}`).toEqual({
        barHeight: 48,
        barOverflow: false,
        clippedButton: false,
        railCount: 7,
        railOverflow: false,
        pageOverflowX: false
      })
    }
  }
})
