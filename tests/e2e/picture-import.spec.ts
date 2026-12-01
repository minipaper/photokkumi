import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'

// 그림 가져오기 E2E. Launch/teardown helpers follow editor.spec.ts (forced kill so no Electron outlives the run).
let app: ElectronApplication
let page: Page
let directory: string
const errors: string[] = []
const launched = new Map<ElectronApplication, ChildProcess>()
const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null
process.once('exit', () => { for (const child of launched.values()) if (running(child)) child.kill('SIGKILL') })
async function launchApp() {
  const target = await electron.launch({ args: [resolve('out/main/index.js'), `--user-data-dir=${join(directory, 'profile')}`], env: { ...process.env, ELECTRON_RENDERER_URL: '', PHOTOKKUMI_DEFAULT_STICKERS: 'none' } })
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
function pixels(width: number, height: number, pixel: (x: number, y: number) => number[]) {
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4)
  return data
}
function makePng(width: number, height: number, pixel: (x: number, y: number) => number[]) {
  const image = new PNG({ width, height }); image.data = pixels(width, height, pixel)
  return PNG.sync.write(image)
}
async function select(path: string | null) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: selected === null, filePaths: selected ? [selected] : [] })
  }, path)
}
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const manager = () => page.getByRole('dialog', { name: '스티커 관리', exact: true })
async function openManager() {
  await page.getByRole('button', { name: '스티커 관리', exact: true }).click()
  await expect(manager()).toBeVisible()
}
async function openPicture(path: string) {
  await select(path)
  await manager().getByRole('button', { name: '그림 가져오기', exact: true }).click()
  await expect(page.getByRole('region', { name: '그림 가져오기' })).toBeVisible()
}
interface Manifest { stickers: { id: string; name: string; category: string; width: number; height: number }[] }
const manifest = async () => JSON.parse(await readFile(join(directory, 'profile', 'library.json'), 'utf8')) as Manifest
const sticker = async (id: string) => PNG.sync.read(await readFile(join(directory, 'profile', 'stickers', `${id}.png`)))
const at = (image: PNG, x: number, y: number) => [...image.data.subarray((image.width * y + x) * 4, (image.width * y + x) * 4 + 4)]

/**
 * 2×2 white-background sheet, 800×600 (cells 400×300). Each cell: a dark brown ring (outline) filled
 * with its own colour, a warm cream patch inside, and a small sparkle 14 px right of the ring.
 */
const FILLS = [[220, 40, 40], [40, 160, 60], [40, 70, 210], [230, 190, 20]]
const DARK = [70, 45, 30], CREAM = [255, 244, 225]
function sheetPixel(x: number, y: number) {
  const cell = (y >= 300 ? 2 : 0) + (x >= 400 ? 1 : 0), cx = (x % 400) - 180, cy = (y % 300) - 150, d = Math.hypot(cx, cy)
  if (d < 20) return [...CREAM, 255]
  if (d < 80) return [...FILLS[cell], 255]
  if (d < 90) return [...DARK, 255]
  if (cx >= 104 && cx < 114 && cy >= -60 && cy < -50) return [255, 120, 180, 255]
  return [255, 255, 255, 255]
}

test.beforeEach(async () => {
  errors.length = 0
  directory = await mkdtemp(join(tmpdir(), 'photokkumi-picture-'))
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

test('그림 가져오기: 흰 배경 2×2 시트를 칸 나누기·자동 감지로 나눠 투명 스티커 4개로 넣고, 원본은 그대로 둔다', async () => {
  const sheetPath = join(directory, '캐릭터 시트.png')
  await writeFile(sheetPath, makePng(800, 600, sheetPixel))
  const before = hash(await readFile(sheetPath))
  await openManager()
  await openPicture(sheetPath)
  const region = page.getByRole('region', { name: '그림 가져오기' })
  await expect(region.getByText('800 × 600')).toBeVisible()
  // 한 장 그대로: one piece; 자동 감지: four drawings (the sparkle merges into its character).
  await expect(region.getByRole('button', { name: /^조각 \d+$/ })).toHaveCount(1)
  await region.getByRole('radio', { name: '자동 감지' }).click()
  await expect(region.getByRole('button', { name: /^조각 \d+$/ })).toHaveCount(4)
  await region.getByRole('slider', { name: '합치기 거리' }).fill('0')
  await expect(region.getByRole('button', { name: /^조각 \d+$/ })).toHaveCount(8)
  await region.getByRole('slider', { name: '합치기 거리' }).fill('30')
  await expect(region.getByRole('button', { name: /^조각 \d+$/ })).toHaveCount(4)
  // 칸 나누기 2×2: clicking a box excludes it, clicking again puts it back.
  await region.getByRole('radio', { name: '칸 나누기' }).click()
  await expect(region.getByRole('button', { name: /^조각 \d+$/ })).toHaveCount(4)
  await region.getByRole('button', { name: '조각 2', exact: true }).click()
  await expect(region.getByRole('button', { name: '조각 2', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await expect(region.getByRole('button', { name: '3개 라이브러리에 추가' })).toBeVisible()
  await region.getByRole('button', { name: '조각 2', exact: true }).click()
  await region.getByRole('radio', { name: '어두운색' }).click()
  await expect(region.getByRole('img', { name: '조각 4 미리보기' })).toBeVisible()
  await region.getByRole('textbox', { name: '그림 이름' }).fill('토끼')
  await region.getByRole('combobox', { name: '넣을 분류' }).selectOption({ label: '새 분류…' })
  await region.getByRole('textbox', { name: '새 분류 이름' }).fill('캐릭터')
  await region.getByRole('button', { name: '4개 라이브러리에 추가' }).click()
  await expect(manager().getByText("그림 4개를 스티커 라이브러리 '캐릭터' 분류에 추가했습니다.")).toBeVisible()
  await expect(region).toHaveCount(0)
  for (const n of [1, 2, 3, 4]) await expect(manager().getByRole('article', { name: `스티커 토끼_${n}` })).toBeVisible()

  const { stickers } = await manifest()
  expect(stickers.map(item => [item.name, item.category])).toEqual([1, 2, 3, 4].map(n => [`토끼_${n}`, '캐릭터']))
  for (const [index, item] of stickers.entries()) {
    const image = await sticker(item.id)
    // Trimmed to the ring + sparkle (181 + 2×8 padding wide ≈ 217 with the sparkle), corners transparent.
    expect(image.width).toBeLessThan(260); expect(image.height).toBeLessThan(210)
    for (const [x, y] of [[0, 0], [image.width - 1, 0], [0, image.height - 1], [image.width - 1, image.height - 1]]) expect(at(image, x, y)[3]).toBe(0)
    // Ring centre sits 8 px padding + 90 px radius from the left/top of the trimmed piece.
    const cx = 8 + 90, cy = 8 + 90 - 0
    expect(at(image, cx, cy)).toEqual([...CREAM, 255]) // enclosed cream kept
    expect(at(image, cx + 50, cy)).toEqual([...FILLS[index], 255]) // drawing colour kept
    expect(at(image, cx + 85, cy)).toEqual([...DARK, 255]) // outline kept
    expect(at(image, cx + 64, cy - 64)[3]).toBe(0) // white between ring and sparkle removed
  }
  // Same sheet again with a border: new pieces differ (larger), the source file is never touched.
  await openPicture(sheetPath)
  await region.getByRole('radio', { name: '칸 나누기' }).click()
  await region.getByRole('button', { name: '2×2' }).click()
  await region.getByRole('checkbox', { name: '테두리 넣기' }).check()
  await region.getByRole('button', { name: '조각 3', exact: true }).click()
  await region.getByRole('button', { name: '조각 4', exact: true }).click()
  await region.getByRole('textbox', { name: '그림 이름' }).fill('테두리')
  await region.getByRole('button', { name: '2개 라이브러리에 추가' }).click()
  await expect(manager().getByText("그림 2개를 스티커 라이브러리 '미분류' 분류에 추가했습니다.")).toBeVisible()
  const bordered = (await manifest()).stickers.filter(item => item.name.startsWith('테두리_'))
  expect(bordered).toHaveLength(2)
  const first = await sticker(bordered[0].id)
  expect(first.width).toBe((await sticker(stickers[0].id)).width + 18) // 8 px border + 1 px edge on each side
  expect(at(first, 9 + 8 + 90 - 94, 9 + 8 + 90)).toEqual([255, 255, 255, 255]) // white die-cut border just outside the outline
  expect(at(first, 0, 0)[3]).toBe(0)
  expect(hash(await readFile(sheetPath))).toBe(before)
})

test('그림 가져오기: JPG 한 장 그대로, 손상·큰 그림·잘못된 요청 거부', async () => {
  // A single JPG drawing (lossy): white edges are removed, the coloured blob stays.
  const jpgPath = join(directory, 'drawing.jpg')
  const blob = (x: number, y: number) => Math.hypot(x - 150, y - 100) < 60 ? [40, 70, 210, 255] : [255, 255, 255, 255]
  await writeFile(jpgPath, jpeg.encode({ data: pixels(300, 200, blob), width: 300, height: 200 }, 92).data)
  await openManager()
  await openPicture(jpgPath)
  const region = page.getByRole('region', { name: '그림 가져오기' })
  await region.getByRole('button', { name: '1개 라이브러리에 추가' }).click()
  await expect(manager().getByText("그림 1개를 스티커 라이브러리 '미분류' 분류에 추가했습니다.")).toBeVisible()
  const [item] = (await manifest()).stickers
  expect(item.name).toBe('drawing')
  const image = await sticker(item.id)
  expect(Math.abs(image.width - 136)).toBeLessThanOrEqual(4)
  expect(at(image, 0, 0)[3]).toBe(0)
  const center = at(image, Math.floor(image.width / 2), Math.floor(image.height / 2))
  expect(center[3]).toBe(255); expect(Math.abs(center[2] - 210)).toBeLessThanOrEqual(12)

  // Not an image (SVG text named .png), an unsupported extension and an over-16 MP picture are refused with a message.
  const fake = join(directory, 'fake.png'); await writeFile(fake, '<svg xmlns="http://www.w3.org/2000/svg"/>')
  await select(fake); await manager().getByRole('button', { name: '그림 가져오기', exact: true }).click()
  await expect(manager().getByRole('alert')).toBeVisible()
  await expect(page.getByRole('region', { name: '그림 가져오기' })).toHaveCount(0)
  const gif = join(directory, 'x.gif'); await writeFile(gif, 'GIF89a')
  expect(await (async () => { await select(gif); return page.evaluate(() => window.photokkumi.choosePicture()) })()).toEqual({ ok: false, error: 'JPG 또는 PNG 그림만 가져올 수 있습니다.' })
  const huge = join(directory, 'huge.png'); await writeFile(huge, makePng(4001, 4001, () => [255, 255, 255, 255]))
  await select(huge)
  expect(await page.evaluate(() => window.photokkumi.choosePicture())).toEqual({ ok: false, error: '이미지 해상도 제한을 초과했습니다.' })
  // The renderer cannot name a file: extra arguments are dropped by the preload, so a cancelled dialog reads nothing.
  await select(null)
  expect(await page.evaluate(() => (window.photokkumi.choosePicture as unknown as (path: string) => Promise<unknown>)('/etc/passwd'))).toEqual({ ok: true, value: null })
  // A forged call with arguments straight to the channel is refused by main.
  const forged = await app.evaluate(async ({ ipcMain, BrowserWindow }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>> })._invokeHandlers
    const contents = BrowserWindow.getAllWindows()[0].webContents
    return handlers.get('library:picture')!({ sender: contents, senderFrame: contents.mainFrame }, '/etc/passwd')
  })
  expect(forged).toEqual({ ok: false, error: '유효하지 않은 라이브러리 요청입니다.' })
  // Pieces go through the validated maker path: over-4 MP or non-PNG bytes are refused.
  const big = makePng(2001, 2001, () => [10, 20, 30, 255])
  expect((await page.evaluate(png => window.photokkumi.addMakerStickers({ items: [{ name: 'big', png: new Uint8Array(png) }], category: '' }), [...big])).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.addMakerStickers({ items: [{ name: 'x', png: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]) }], category: '' }))).ok).toBe(false)
  expect((await manifest()).stickers).toHaveLength(1)
})
