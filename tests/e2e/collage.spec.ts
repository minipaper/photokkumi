import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, readFile, writeFile, readdir, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync, type ChildProcess } from 'node:child_process'
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import { killTree, removeDir } from './process-cleanup'

// 사진 합치기 E2E. Launch/teardown helpers are copied from editor.spec.ts (forced kill so no Electron outlives the run).
let app: ElectronApplication
let page: Page
let directory: string
const errors: string[] = []
const launched = new Map<ElectronApplication, ChildProcess>()
const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null
process.once('exit', () => { for (const child of launched.values()) if (running(child)) killTree(child) })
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
async function select(path: string | string[] | null) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: selected === null, filePaths: selected ? (Array.isArray(selected) ? selected : [selected]) : [] })
  }, path)
}
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
function rgb(image: { width: number; data: Uint8Array | Buffer }, x: number, y: number) { const at = (image.width * y + x) * 4; return [image.data[at], image.data[at + 1], image.data[at + 2]] }
function near(actual: number[], expected: number[], tolerance = 12) { expect(actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance), `${actual} ≈ ${expected}`).toBe(true) }
/**
 * Top/bottom padding (px) between a label pill and its white glyphs inside region [x0, x1) × [y0, y1) over a solid `background`.
 * Pill = every pixel that differs from the background; glyphs = `glyph` pixels (near-white by default).
 */
function labelPadding(image: { width: number; data: Uint8Array | Buffer }, [x0, y0, x1, y1]: number[], background: number[], tolerance = 40,
  glyph = (pixel: number[]) => Math.min(...pixel) > 200) {
  let pillTop = Infinity, pillBottom = -Infinity, textTop = Infinity, textBottom = -Infinity
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const pixel = rgb(image, x, y)
    if (pixel.some((value, index) => Math.abs(value - background[index]) > tolerance)) { pillTop = Math.min(pillTop, y); pillBottom = Math.max(pillBottom, y) }
    if (glyph(pixel)) { textTop = Math.min(textTop, y); textBottom = Math.max(textBottom, y) }
  }
  expect(Number.isFinite(pillTop) && Number.isFinite(textTop)).toBe(true)
  return { top: textTop - pillTop, bottom: pillBottom - textBottom }
}
/** Opens the layout list (count tab `group`), picks `name`, and closes the list again. */
async function chooseLayout(name: string, group?: string) {
  const pick = page.getByRole('button', { name: /^레이아웃:/ })
  if (await pick.getAttribute('aria-expanded') !== 'true') await pick.click()
  if (group) await page.getByRole('radiogroup', { name: '사진 장수' }).getByRole('radio', { name: group, exact: true }).click()
  await page.getByRole('radiogroup', { name: '레이아웃', exact: true }).getByRole('radio', { name, exact: true }).click()
  await pick.click()
  await expect(pick).toHaveAttribute('aria-label', `레이아웃: ${name}`)
}

test.beforeEach(async () => {
  errors.length = 0
  directory = await mkdtemp(join(tmpdir(), 'photokkumi-collage-'))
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
  await removeDir(directory)
  expect(errors).toEqual([])
})

const RED = [220, 30, 30], MAGENTA = [255, 0, 255], GREEN = [30, 180, 60], BLUE = [30, 60, 220], YELLOW = [240, 210, 20]
test('사진 합치기: 2×2·세로 이어붙이기 저장 픽셀, 편집 반영, 끌기, 이름 번호, 원본 불변, 최소 창', async () => {
  // Synthetic solid photos; the first one has a magenta strip on the left that only shows after panning.
  const files: [string, Buffer][] = [
    ['1 빨강.png', makePng(1200, 800, x => x < 200 ? [...MAGENTA, 255] : [...RED, 255])],
    ['2 초록.png', makePng(800, 1200, () => [...GREEN, 255])],
    ['3 파랑.png', makePng(1000, 1000, () => [...BLUE, 255])],
    ['4 노랑.png', makePng(1200, 900, () => [...YELLOW, 255])]
  ]
  const paths = files.map(([name]) => join(directory, name))
  for (const [index, [, bytes]] of files.entries()) await writeFile(paths[index], bytes)
  const before = await Promise.all(paths.map(async path => hash(await readFile(path))))
  const output = join(directory, '결과')
  await (await import('node:fs/promises')).mkdir(output)

  await select(paths); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: /^사진 4:/ })).toBeVisible()
  // Edit photo 2 in the editor: a 90° turn (800×1200 → 1200×800) must reach the collage.
  await page.getByRole('button', { name: /^사진 2:/ }).click()
  await page.getByRole('tab', { name: /자르기/ }).click()
  await page.getByRole('button', { name: '오른쪽으로 90° 회전' }).click()
  await page.getByRole('button', { name: '완료', exact: true }).click()

  await page.getByRole('tab', { name: '사진 합치기' }).click()
  await expect(page.getByRole('tab', { name: '사진 합치기' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('button', { name: '레이아웃: 4장 2×2' })).toBeVisible()
  const saveButton = page.getByRole('button', { name: '합친 사진 저장' })
  await expect(saveButton).toBeEnabled()
  await expect(page.getByRole('button', { name: /^칸 1: 1 빨강/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^칸 4: 4 노랑/ })).toBeVisible()

  await page.getByRole('spinbutton', { name: '간격', exact: true }).fill('20')
  await page.getByRole('radio', { name: '배경색: 검정' }).click()
  await page.getByRole('radio', { name: 'PNG' }).click()
  await expect(page.getByTestId('collage-size')).toHaveText('1080 × 1080 px · PNG')
  // Drag cell 1's photo all the way right: its left (magenta) strip comes into view.
  const first = (await page.getByRole('button', { name: /^칸 1:/ }).boundingBox())!
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2); await page.mouse.down()
  await page.mouse.move(first.x + first.width / 2 + 400, first.y + first.height / 2, { steps: 8 }); await page.mouse.up()

  await select(output)
  await saveButton.click()
  await expect(page.getByRole('status')).toContainText('합친 사진 저장 완료 · 1 빨강_collage.png')
  const grid = PNG.sync.read(await readFile(join(output, '1 빨강_collage.png')))
  expect([grid.width, grid.height]).toEqual([1080, 1080])
  // gap 20 + outer margin 20: cells at x/y 20 and 550, 510 px square.
  near(rgb(grid, 275, 275), RED); near(rgb(grid, 805, 275), GREEN); near(rgb(grid, 275, 805), BLUE); near(rgb(grid, 805, 805), YELLOW)
  near(rgb(grid, 30, 275), MAGENTA) // panned: source x 0–800 → the first 127 px are magenta
  near(rgb(grid, 540, 275), [0, 0, 0], 2); near(rgb(grid, 5, 5), [0, 0, 0], 2); near(rgb(grid, 275, 1075), [0, 0, 0], 2)

  // Second save: a numbered name, the first file untouched.
  await saveButton.click()
  await expect(page.getByRole('status')).toContainText('1 빨강_collage_1.png')

  // Copy collage to clipboard from the top toolbar and verify full-resolution PNG dimensions & cell/gap pixels.
  const copyButton = page.locator('.toolbar').getByRole('button', { name: '클립보드 복사', exact: true })
  await expect(copyButton).toBeEnabled()
  await copyButton.click()
  await expect(page.getByRole('status')).toContainText('클립보드에 복사했습니다 · 블로그 에디터에서 Ctrl+V로 붙여넣으세요.')
  const clipBytes = await app.evaluate(async ({ clipboard }) => {
    const item = (await clipboard.read()).find(entry => entry.types.includes('image/png'))
    return item ? [...new Uint8Array(await (await item.getType('image/png')).arrayBuffer())] : null
  })
  expect(clipBytes).not.toBeNull()
  const clipGrid = PNG.sync.read(Buffer.from(clipBytes!))
  expect([clipGrid.width, clipGrid.height]).toEqual([1080, 1080])
  near(rgb(clipGrid, 275, 275), RED); near(rgb(clipGrid, 805, 275), GREEN); near(rgb(clipGrid, 275, 805), BLUE); near(rgb(clipGrid, 805, 805), YELLOW)
  near(rgb(clipGrid, 30, 275), MAGENTA)
  near(rgb(clipGrid, 540, 275), [0, 0, 0], 2); near(rgb(clipGrid, 5, 5), [0, 0, 0], 2)

  // Swap cells 1 and 4, then a vertical stack (keeps the four photos) as JPG on white with no outer margin.
  await page.getByRole('button', { name: /^칸 1:/ }).click()
  await page.getByRole('button', { name: '⇄ 다른 칸과 바꾸기' }).click()
  await page.getByRole('button', { name: /^칸 4:/ }).click()
  await expect(page.getByRole('button', { name: /^칸 1: 4 노랑/ })).toBeVisible()
  await chooseLayout('세로 이어붙이기')
  await page.getByRole('spinbutton', { name: '간격', exact: true }).fill('10')
  await page.getByRole('checkbox', { name: /바깥 여백/ }).uncheck()
  await page.getByRole('radio', { name: '배경색: 흰색' }).click()
  await page.getByRole('radio', { name: 'JPG' }).click()
  // 1080 wide: 노랑 810 + 초록 (turned, 3:2) 720 + 파랑 1080 + 빨강 720 + 3 gaps.
  await expect(page.getByTestId('collage-size')).toHaveText('1080 × 3360 px · JPG')
  await expect(saveButton).toBeEnabled()
  await saveButton.click()
  await expect(page.getByRole('status')).toContainText('합친 사진 저장 완료 · 4 노랑_collage.jpg')
  const stack = jpeg.decode(await readFile(join(output, '4 노랑_collage.jpg')), { useTArray: true })
  expect([stack.width, stack.height]).toEqual([1080, 3360])
  near(rgb(stack, 540, 405), YELLOW); near(rgb(stack, 540, 820 + 360), GREEN); near(rgb(stack, 540, 1550 + 540), BLUE); near(rgb(stack, 540, 2640 + 360), RED)
  near(rgb(stack, 540, 815), [255, 255, 255], 6)
  near(rgb(stack, 3, 405), YELLOW) // no outer margin
  expect((await readdir(output)).sort()).toEqual(['1 빨강_collage.png', '1 빨강_collage_1.png', '4 노랑_collage.jpg'])

  // Main refuses forged requests: unknown photo, size mismatch, non-PNG bytes.
  const forged = await page.evaluate(async () => {
    const photoId = crypto.randomUUID()
    const canvas = new OffscreenCanvas(4, 4); canvas.getContext('2d')!.fillRect(0, 0, 4, 4)
    const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
    return Promise.all([
      window.photokkumi.saveCollage({ photoId, png, format: 'png', width: 4, height: 4 }),
      window.photokkumi.saveCollage({ photoId: '../../etc/passwd'.padEnd(36, 'x'), png, format: 'png', width: 4, height: 4 }),
      (window.photokkumi.saveCollage as (request: unknown) => Promise<{ ok: boolean }>)({ photoId, png, format: 'png', width: 4, height: 4, path: '/tmp' })
    ])
  })
  expect(forged.map(item => item.ok)).toEqual([false, false, false])
  // A real photo id with a size that does not match the PNG is refused too.
  await select(paths)
  const mismatch = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(4, 4); canvas.getContext('2d')!.fillRect(0, 0, 4, 4)
    const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
    const photo = await window.photokkumi.choosePhotos()
    return { photos: photo.ok, result: photo.ok && photo.value ? await window.photokkumi.saveCollage({ photoId: photo.value[0].id, png, format: 'png', width: 5, height: 4 }) : null }
  })
  expect(mismatch.result).toEqual({ ok: false, error: '합친 사진의 크기가 요청과 다릅니다.' })
  expect(await page.locator('.photo-item').count()).toBe(4)

  // The smallest window: the left mode rail and the collage panel fit without clipping or scrolling.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(580)
  const layout = await page.evaluate(() => {
    const overflow = (element: Element | null) => !!element && element.scrollHeight > element.clientHeight + 1
    const rail = document.querySelector('.mode-rail')!
    const tabs = [...rail.querySelectorAll('button')]
    const toolbar = document.querySelector('.toolbar')!
    return {
      page: document.documentElement.scrollHeight > window.innerHeight || document.documentElement.scrollWidth > window.innerWidth,
      aside: overflow(document.querySelector('.collage-side')), panel: overflow(document.querySelector('.collage-panel')),
      rail: rail.scrollHeight > rail.clientHeight + 1 || rail.scrollWidth > rail.clientWidth + 1,
      toolbar: toolbar.scrollWidth > toolbar.clientWidth + 1 || toolbar.getBoundingClientRect().height > 52,
      tabs: tabs.some(item => item.scrollWidth > item.clientWidth + 1),
      stage: document.querySelector('[data-testid=collage-stage]')!.getBoundingClientRect().height,
      // Free space under the last panel row: headroom for Windows' taller Malgun Gothic.
      spare: Math.round(document.querySelector('.collage-panel')!.getBoundingClientRect().bottom - document.querySelector('.collage-panel')!.lastElementChild!.getBoundingClientRect().bottom)
    }
  })
  test.info().annotations.push({ type: 'min-window', description: JSON.stringify(layout) })
  await page.screenshot({ path: test.info().outputPath('collage-minimum-window.png') })
  expect(layout).toMatchObject({ page: false, aside: false, panel: false, rail: false, toolbar: false, tabs: false })
  expect(layout.stage).toBeGreaterThan(200)
  expect(layout.spare).toBeGreaterThanOrEqual(16)
  expect(await page.getByRole('tab', { name: '사진 합치기' }).evaluate(element => (element as HTMLElement).innerText)).toBe('합치기')
  await expect(saveButton).toBeInViewport()
  await expect(page.getByRole('button', { name: '빼기', exact: true })).toBeInViewport()
  // The fifth tab still leaves the photo editor's and thumbnail's one-row toolbars room at 760 px.
  for (const tab of [page.getByRole('tab').first(), page.getByRole('tab', { name: /썸네일/ })]) {
    await tab.click()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    const bar = await page.evaluate(() => {
      const toolbar = document.querySelector('.toolbar')!
      const spacer = [...toolbar.querySelectorAll('.toolbar-spacer')].find(item => (item as HTMLElement).offsetParent)
      return { wide: toolbar.scrollWidth > toolbar.clientWidth + 1, tall: toolbar.getBoundingClientRect().height > 52, spare: spacer?.getBoundingClientRect().width ?? 0 }
    })
    expect({ wide: bar.wide, tall: bar.tall }).toEqual({ wide: false, tall: false })
    // Windows' Malgun Gothic is wider than the macOS fonts: keep room here so the Windows toolbar still fits.
    if (process.platform === 'darwin') expect(bar.spare).toBeGreaterThanOrEqual(80)
  }

  // Originals are byte-for-byte unchanged.
  expect(await Promise.all(paths.map(async path => hash(await readFile(path))))).toEqual(before)
})

test('사선·만화 컷 레이아웃: 레이아웃 고르기, 사선 칸 누르기, 미리보기·저장 픽셀, 최소 창', async () => {
  const files: [string, Buffer][] = [
    ['1 빨강.png', makePng(1000, 1000, () => [...RED, 255])],
    ['2 파랑.png', makePng(1000, 1000, () => [...BLUE, 255])],
    ['3 초록.png', makePng(1000, 1000, () => [...GREEN, 255])]
  ]
  const paths = files.map(([name]) => join(directory, name))
  for (const [index, [, bytes]] of files.entries()) await writeFile(paths[index], bytes)
  const before = await Promise.all(paths.map(async path => hash(await readFile(path))))
  const output = join(directory, '결과')
  await mkdir(output)
  await select(paths); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: /^사진 3:/ })).toBeVisible()
  await page.getByRole('tab', { name: '사진 합치기' }).click()

  // The list opens on the current layout's count tab (2×2 → 4장) with generated icons; every count tab has layouts.
  const pick = page.getByRole('button', { name: /^레이아웃:/ })
  await pick.click()
  await expect(pick).toHaveAttribute('aria-expanded', 'true')
  const groups = page.getByRole('radiogroup', { name: '사진 장수' })
  await expect(groups.getByRole('radio', { name: '4장', exact: true })).toHaveAttribute('aria-checked', 'true')
  const list = page.getByRole('radiogroup', { name: '레이아웃', exact: true })
  for (const group of ['2장', '3장', '4장', '5장', '6장', '7장+']) {
    await groups.getByRole('radio', { name: group, exact: true }).click()
    expect(await list.getByRole('radio').count(), group).toBeGreaterThanOrEqual(5)
    expect(await list.locator('svg polygon, svg rect').count()).toBeGreaterThan(10)
  }
  await page.keyboard.press('Escape')
  await expect(pick).toHaveAttribute('aria-expanded', 'false')
  await chooseLayout('2장 대각선', '2장')

  await page.getByRole('spinbutton', { name: '간격', exact: true }).fill('20')
  await page.getByRole('checkbox', { name: /바깥 여백/ }).uncheck()
  await page.getByRole('radio', { name: '배경색: 검정' }).click()
  await page.getByRole('radio', { name: 'PNG' }).click()
  await expect(page.getByTestId('collage-size')).toHaveText('1080 × 1080 px · PNG')

  // Both cells' boxes cover the whole picture; only the triangle under the pointer takes the click.
  const frame = (await page.locator('.collage-frame').boundingBox())!
  await page.mouse.click(frame.x + frame.width * 0.8, frame.y + frame.height * 0.8)
  await expect(page.getByRole('button', { name: /^칸 2:/ })).toHaveAttribute('aria-pressed', 'true')
  await page.mouse.click(frame.x + frame.width * 0.2, frame.y + frame.height * 0.2)
  await expect(page.getByRole('button', { name: /^칸 1:/ })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')

  // The preview canvas shows the same split as the saved file.
  await expect.poll(() => page.evaluate(() => {
    const canvas = document.querySelector('canvas[aria-label="합친 사진 미리보기"]') as HTMLCanvasElement
    const context = canvas.getContext('2d')!
    return [[0.2, 0.2], [0.8, 0.8], [0.5, 0.5]].map(([x, y]) => [...context.getImageData(Math.round(canvas.width * x), Math.round(canvas.height * y), 1, 1).data.slice(0, 3)])
  })).toEqual([RED, BLUE, [0, 0, 0]])

  await select(output)
  const saveButton = page.getByRole('button', { name: '합친 사진 저장' })
  await saveButton.click()
  await expect(page.getByRole('status')).toContainText('합친 사진 저장 완료 · 1 빨강_collage.png')
  const diagonal = PNG.sync.read(await readFile(join(output, '1 빨강_collage.png')))
  expect([diagonal.width, diagonal.height]).toEqual([1080, 1080])
  // Seam along x + y = 1080, 20 px wide across: 5 px off the line (diagonally) is gap, 18 px is photo on each side.
  for (const t of [150, 540, 930]) {
    near(rgb(diagonal, t, 1080 - t), [0, 0, 0], 2)
    near(rgb(diagonal, t - 5, 1080 - t - 5), [0, 0, 0], 2); near(rgb(diagonal, t + 5, 1080 - t + 5), [0, 0, 0], 2)
    near(rgb(diagonal, t - 18, 1080 - t - 18), RED); near(rgb(diagonal, t + 18, 1080 - t + 18), BLUE)
  }
  near(rgb(diagonal, 2, 2), RED); near(rgb(diagonal, 1077, 1077), BLUE) // no outer margin

  // A comic page: slanted tiers on white with rounded corners.
  await chooseLayout('3장 만화 컷', '3장')
  await page.getByRole('spinbutton', { name: '간격', exact: true }).fill('12')
  await page.getByRole('radio', { name: '배경색: 흰색' }).click()
  await page.getByRole('spinbutton', { name: '모서리 둥글게', exact: true }).fill('20')
  await expect(page.getByTestId('collage-size')).toHaveText('1080 × 1404 px · PNG')
  await saveButton.click()
  await expect(page.getByRole('status')).toContainText('1 빨강_collage_1.png')
  const comic = PNG.sync.read(await readFile(join(output, '1 빨강_collage_1.png')))
  expect([comic.width, comic.height]).toEqual([1080, 1404])
  near(rgb(comic, 540, 300), RED); near(rgb(comic, 250, 1100), BLUE); near(rgb(comic, 850, 1100), GREEN)
  // Top seam at y = 0.43 × 1404 under x = 540; the slanted bottom seam at x ≈ 0.53 × 1080 for y = 0.7 × 1404.
  near(rgb(comic, 540, 604), [255, 255, 255], 4); near(rgb(comic, 572, 983), [255, 255, 255], 4)
  near(rgb(comic, 1, 1), [255, 255, 255], 4) // rounded outer corner

  // Smallest window: the open list fits in the panel without the page, the panel or the list scrolling.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(580)
  await pick.click()
  for (const group of ['2장', '3장', '4장', '5장', '6장', '7장+']) {
    await groups.getByRole('radio', { name: group, exact: true }).click()
    const fit = await page.evaluate(() => {
      const overflow = (element: Element | null) => !!element && element.scrollHeight > element.clientHeight + 1
      const tiles = [...document.querySelectorAll('.collage-layouts button span')]
      return {
        page: document.documentElement.scrollHeight > window.innerHeight || document.documentElement.scrollWidth > window.innerWidth,
        aside: overflow(document.querySelector('.collage-side')), panel: overflow(document.querySelector('.collage-panel')),
        list: overflow(document.querySelector('.collage-layouts')),
        clipped: tiles.some(item => item.scrollWidth > item.clientWidth + 1),
        spare: Math.round(document.querySelector('.collage-panel')!.getBoundingClientRect().bottom - document.querySelector('.collage-layouts')!.getBoundingClientRect().bottom)
      }
    })
    test.info().annotations.push({ type: `picker-min-window ${group}`, description: JSON.stringify(fit) })
    expect({ ...fit, spare: undefined }, group).toEqual({ page: false, aside: false, panel: false, list: false, clipped: false, spare: undefined })
    // Headroom for Windows' taller Malgun Gothic.
    expect(fit.spare, group).toBeGreaterThanOrEqual(12)
  }
  await page.keyboard.press('Escape')
  await expect(pick).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('button', { name: '빼기', exact: true })).toBeInViewport()

  expect(await Promise.all(paths.map(async path => hash(await readFile(path))))).toEqual(before)
})

function findSystemFfmpeg(): string | null {
  for (const candidate of ['ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']) {
    const res = spawnSync(candidate, ['-hide_banner', '-version'], { encoding: 'utf8' })
    if (res.status === 0 && res.stdout.startsWith('ffmpeg version')) return candidate
  }
  return null
}

test('비포/애프터 비교 카드·클립보드·움짤 GIF(스톱모션·와이프)·IPC 보안·최소 창', async () => {
  const files: [string, Buffer][] = [
    ['1 비포.png', makePng(1000, 1000, () => [...RED, 255])],
    ['2 애프터.png', makePng(1000, 1000, () => [...GREEN, 255])],
    ['3 파랑.png', makePng(1000, 1000, () => [...BLUE, 255])],
    ['4 노랑.png', makePng(1000, 1000, () => [...YELLOW, 255])]
  ]
  const paths = files.map(([name]) => join(directory, name))
  for (const [index, [, bytes]] of files.entries()) await writeFile(paths[index], bytes)
  const before = await Promise.all(paths.map(async path => hash(await readFile(path))))
  const output = join(directory, '결과')
  await mkdir(output)

  await select(paths); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: /^사진 4:/ })).toBeVisible()

  await page.getByRole('tab', { name: '사진 합치기' }).click()
  await expect(page.getByRole('tab', { name: '사진 합치기' })).toHaveAttribute('aria-selected', 'true')

  // 1) Before & After comparison card with custom labels + divider + clipboard match
  await chooseLayout('비포/애프터', '2장')
  await expect(page.getByRole('checkbox', { name: '라벨 표시' })).toBeChecked()
  await page.getByRole('textbox', { name: '비포 라벨' }).fill('보정 전')
  await page.getByRole('textbox', { name: '애프터 라벨' }).fill('보정 후')
  await page.getByRole('spinbutton', { name: '간격', exact: true }).fill('0')
  await page.getByRole('checkbox', { name: /바깥 여백/ }).uncheck()
  await page.getByRole('radio', { name: 'PNG' }).click()
  await expect(page.getByTestId('collage-size')).toHaveText('1080 × 540 px · PNG')

  const saveButton = page.getByRole('button', { name: '합친 사진 저장' })
  await expect(saveButton).toBeEnabled()
  await select(output)
  await saveButton.click()
  await expect(page.getByRole('status')).toContainText('합친 사진 저장 완료 · 1 비포_collage.png')

  const card = PNG.sync.read(await readFile(join(output, '1 비포_collage.png')))
  expect([card.width, card.height]).toEqual([1080, 540])
  near(rgb(card, 270, 270), RED)
  near(rgb(card, 810, 270), GREEN)
  // Crisp white vertical divider at center x = 540, away from center arrow badge.
  near(rgb(card, 540, 120), [255, 255, 255], 8)
  // Dark pill badge areas at left top-left (28, 37) and right top-right (1052, 37) blend over RED / GREEN.
  const leftBadge = rgb(card, 28, 37)
  const rightBadge = rgb(card, 1052, 37)
  expect(leftBadge[0]).toBeLessThan(120)
  expect(rightBadge[1]).toBeLessThan(100)
  // Korean labels sit in the middle of their pill: equal space above and below the glyphs (was ~4px higher).
  for (const [region, color] of [[[0, 0, 300, 150], RED], [[780, 0, 1080, 150], GREEN]] as const) {
    const padding = labelPadding(card, [...region], [...color])
    expect(Math.abs(padding.top - padding.bottom), JSON.stringify(padding)).toBeLessThanOrEqual(1)
  }

  // Clipboard copy matches saved Before & After PNG dimensions & pixels.
  const copyButton = page.locator('.toolbar').getByRole('button', { name: '클립보드 복사', exact: true })
  await expect(copyButton).toBeEnabled()
  await copyButton.click()
  await expect(page.getByRole('status')).toContainText('클립보드에 복사했습니다')
  const clipBytes = await app.evaluate(async ({ clipboard }) => {
    const item = (await clipboard.read()).find(entry => entry.types.includes('image/png'))
    return item ? [...new Uint8Array(await (await item.getType('image/png')).arrayBuffer())] : null
  })
  expect(clipBytes).not.toBeNull()
  const clipCard = PNG.sync.read(Buffer.from(clipBytes!))
  expect([clipCard.width, clipCard.height]).toEqual([1080, 540])
  near(rgb(clipCard, 270, 270), RED)
  near(rgb(clipCard, 810, 270), GREEN)
  near(rgb(clipCard, 540, 120), [255, 255, 255], 8)
  expect(rgb(clipCard, 28, 37)[0]).toBeLessThan(120)

  // Unchecking labels removes the corner badges while keeping the divider.
  await page.getByRole('checkbox', { name: '라벨 표시' }).uncheck()
  await saveButton.click()
  await expect(page.getByRole('status')).toContainText('1 비포_collage_1.png')
  const noLabels = PNG.sync.read(await readFile(join(output, '1 비포_collage_1.png')))
  near(rgb(noLabels, 28, 37), RED)
  near(rgb(noLabels, 1052, 37), GREEN)
  near(rgb(noLabels, 540, 120), [255, 255, 255], 8)

  // 2) 움짤 GIF tab: Stopmotion (3 photos) & Before/After Wipe (2 photos) when ffmpeg is available.
  await page.getByRole('tab', { name: '움짤 GIF' }).click()
  await expect(page.getByRole('tab', { name: '움짤 GIF' })).toHaveAttribute('aria-selected', 'true')
  await expect(copyButton).toBeDisabled()
  const saveGifButton = page.getByRole('button', { name: 'GIF로 저장' })

  const ffmpeg = findSystemFfmpeg()
  if (ffmpeg) {
    await expect(saveGifButton).toBeEnabled({ timeout: 15_000 })
    // Deselect photo 4 so stopmotion uses 3 photos (1 비포, 2 애프터, 3 파랑).
    await page.getByRole('button', { name: /^사진 4:/ }).click()
    await expect(page.locator('.photo-nav h2')).toHaveText('3 / 10장')
    await page.getByRole('combobox', { name: 'GIF 너비' }).selectOption('480')
    await page.getByRole('combobox', { name: 'GIF 비율' }).selectOption('4:3')
    await page.getByRole('combobox', { name: '전환 간격' }).selectOption('500')
    await expect(page.getByTestId('collage-size')).toHaveText('480 × 360 px · GIF')

    await saveGifButton.click()
    await expect(page.getByRole('status')).toContainText('움짤 GIF 저장 완료 · 1 비포_motion.gif', { timeout: 30_000 })
    const motionPath = join(output, '1 비포_motion.gif')
    const motionGif = await readFile(motionPath)
    expect(motionGif.subarray(0, 6).toString('latin1')).toBe('GIF89a')
    expect([motionGif.readUInt16LE(6), motionGif.readUInt16LE(8)]).toEqual([480, 360])
    const motionProbe = spawnSync(ffmpeg, ['-hide_banner', '-i', motionPath, '-map', '0:v', '-f', 'null', '-'], { encoding: 'utf8' }).stderr
    expect(Number(/frame=\s*(\d+)/.exec(motionProbe.slice(motionProbe.lastIndexOf('frame=')))?.[1])).toBe(3)

    // Switch to Before/After Wipe GIF (24 frames, left=RED, right=GREEN).
    await page.getByRole('radiogroup', { name: '움짤 방식' }).getByRole('radio', { name: '비포/애프터' }).click()
    await page.getByRole('textbox', { name: '슬라이드 비포 라벨' }).fill('이전')
    await page.getByRole('textbox', { name: '슬라이드 애프터 라벨' }).fill('이후')
    // 검은고딕 at 35 px: textBaseline 'middle' centered its em box and left the Hangul labels ~4 px high.
    await page.getByRole('combobox', { name: '라벨 글꼴' }).selectOption('blackhansans')
    await page.getByRole('combobox', { name: 'GIF 너비' }).selectOption('800')
    await page.getByRole('combobox', { name: 'GIF 비율' }).selectOption('1:1')
    await page.getByLabel('라벨 글자색').fill('#ffff00')
    await page.getByLabel('라벨 배경색').fill('#000000')
    await page.getByRole('radiogroup', { name: '비교 막대 속도' }).getByRole('radio', { name: '빠르게' }).click()
    expect(JSON.parse(await page.evaluate(() => localStorage.getItem('pk.photoGif') ?? '{}'))).toMatchObject({
      wipeSpeed: 'fast', labelFont: 'blackhansans', labelColor: '#ffff00', labelBackground: '#000000', beforeLabel: '이전', afterLabel: '이후'
    })
    await expect(saveGifButton).toBeEnabled()
    await saveGifButton.click()
    await expect(page.getByRole('status')).toContainText('움짤 GIF 저장 완료 · 1 비포_compare.gif', { timeout: 30_000 })
    const wipePath = join(output, '1 비포_compare.gif')
    const wipeGif = await readFile(wipePath)
    expect(wipeGif.subarray(0, 6).toString('latin1')).toBe('GIF89a')
    expect([wipeGif.readUInt16LE(6), wipeGif.readUInt16LE(8)]).toEqual([800, 800])
    const wipeProbe = spawnSync(ffmpeg, ['-hide_banner', '-i', wipePath, '-map', '0:v', '-f', 'null', '-'], { encoding: 'utf8' }).stderr
    expect(Number(/frame=\s*(\d+)/.exec(wipeProbe.slice(wipeProbe.lastIndexOf('frame=')))?.[1])).toBe(24)
    // 빠르게 = 20 fps: every frame delay is 5/100 s (same 24 frames, so the size limits are unchanged).
    const delays: number[] = []
    for (let at = wipeGif.indexOf(Buffer.from([0x21, 0xf9, 0x04])); at >= 0; at = wipeGif.indexOf(Buffer.from([0x21, 0xf9, 0x04]), at + 1)) delays.push(wipeGif.readUInt16LE(at + 4))
    expect(delays.length).toBe(24)
    expect(new Set(delays)).toEqual(new Set([5]))

    // Decode middle frame (index 12: wipeProgress = 0.50) and verify left/right split pixels + divider.
    const midPngPath = join(directory, 'wipe-mid.png')
    const extract = spawnSync(ffmpeg, ['-hide_banner', '-y', '-i', wipePath, '-vf', 'select=eq(n\\,12)', '-vsync', '0', midPngPath], { encoding: 'utf8' })
    expect(extract.status).toBe(0)
    const mid = PNG.sync.read(await readFile(midPngPath))
    expect([mid.width, mid.height]).toEqual([800, 800])
    near(rgb(mid, 200, 400), RED, 20)
    near(rgb(mid, 600, 400), GREEN, 20)
    near(rgb(mid, 400, 150), [255, 255, 255], 20)
    // Yellow Korean glyphs on a black pill, evenly padded above and below (GIF dithering: 2 px tolerance).
    expect(rgb(mid, 40, 56)[0]).toBeLessThan(60)
    for (const [region, color] of [[[0, 0, 380, 140], RED], [[420, 0, 800, 140], GREEN]] as const) {
      const padding = labelPadding(mid, [...region], [...color], 60, pixel => pixel[0] > 180 && pixel[1] > 180 && pixel[2] < 110)
      expect(Math.abs(padding.top - padding.bottom), JSON.stringify(padding)).toBeLessThanOrEqual(1)
    }
  }

  // 3) Invalid savePhotoGif IPC requests must be refused by main.
  await select(paths)
  const forgedGif = await page.evaluate(async () => {
    const mkPng = async (w: number, h: number) => {
      const c = new OffscreenCanvas(w, h); c.getContext('2d')!.fillRect(0, 0, w, h)
      return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())
    }
    const p4 = await mkPng(4, 4)
    const p8 = await mkPng(8, 4)
    const opened = await window.photokkumi.choosePhotos()
    const realId = opened.ok && opened.value ? opened.value[0].id : crypto.randomUUID()
    const fakeId = crypto.randomUUID()
    const raw = window.photokkumi.savePhotoGif as (req: unknown) => Promise<{ ok: boolean; error?: string }>
    return Promise.all([
      raw({ firstPhotoId: fakeId, mode: 'stopmotion', fps: 2, frames: [p4, p4] }),
      raw({ firstPhotoId: '../../etc/passwd'.padEnd(36, 'x'), mode: 'stopmotion', fps: 2, frames: [p4, p4] }),
      raw({ firstPhotoId: realId, mode: 'stopmotion', fps: 2, frames: [p4] }),
      raw({ firstPhotoId: realId, mode: 'stopmotion', fps: 0, frames: [p4, p4] }),
      raw({ firstPhotoId: realId, mode: 'stopmotion', fps: 25, frames: [p4, p4] }),
      raw({ firstPhotoId: realId, mode: 'stopmotion', fps: 2, frames: [p4, p8] }),
      raw({ firstPhotoId: realId, mode: 'stopmotion', fps: 2, frames: [new Uint8Array([1, 2, 3, 4]), p4] }),
      raw({ firstPhotoId: realId, mode: 'stopmotion', fps: 2, frames: [p4, p4], path: '/tmp' })
    ])
  })
  expect(forgedGif.map(item => item.ok)).toEqual([false, false, false, false, false, false, false, false])

  // 4) 760×580 minimum window layout check for 움짤 GIF and 비포/애프터 collage panel.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(580)
  const checkMinLayout = () => page.evaluate(() => {
    const overflow = (element: Element | null) => !!element && element.scrollHeight > element.clientHeight + 1
    const rail = document.querySelector('.mode-rail')!
    const tabs = [...rail.querySelectorAll('button')]
    const toolbar = document.querySelector('.toolbar')!
    const panel = document.querySelector('.collage-panel')!
    return {
      page: document.documentElement.scrollHeight > window.innerHeight || document.documentElement.scrollWidth > window.innerWidth,
      aside: overflow(document.querySelector('.collage-side')), panel: overflow(panel),
      rail: rail.scrollHeight > rail.clientHeight + 1 || rail.scrollWidth > rail.clientWidth + 1,
      toolbar: toolbar.scrollWidth > toolbar.clientWidth + 1 || toolbar.getBoundingClientRect().height > 52,
      tabs: tabs.some(item => item.scrollWidth > item.clientWidth + 1),
      stage: document.querySelector('[data-testid=collage-stage]')!.getBoundingClientRect().height,
      spare: Math.round(panel.getBoundingClientRect().bottom - panel.lastElementChild!.getBoundingClientRect().bottom)
    }
  })

  // 움짤 GIF (비포/애프터 mode)
  const gifWipeLayout = await checkMinLayout()
  expect(gifWipeLayout).toMatchObject({ page: false, aside: false, panel: false, rail: false, toolbar: false, tabs: false })
  expect(gifWipeLayout.stage).toBeGreaterThan(200)
  expect(gifWipeLayout.spare).toBeGreaterThanOrEqual(16)

  // 합친 사진 (비포/애프터 layout with label inputs)
  await page.getByRole('tab', { name: '합친 사진' }).click()
  const baLayout = await checkMinLayout()
  expect(baLayout).toMatchObject({ page: false, aside: false, panel: false, rail: false, toolbar: false, tabs: false })
  expect(baLayout.stage).toBeGreaterThan(200)
  expect(baLayout.spare).toBeGreaterThanOrEqual(16)

  // Originals remain byte-for-byte unchanged.
  expect(await Promise.all(paths.map(async path => hash(await readFile(path))))).toEqual(before)
})

test('사진 합치기 → 썸네일로 보내기 + 그라데이션 어둡게·이중 외곽선 템플릿 픽셀 검증', async () => {
  const files: [string, Buffer][] = [
    ['1 빨강.png', makePng(600, 600, () => [...RED, 255])],
    ['2 초록.png', makePng(600, 600, () => [...GREEN, 255])],
    ['3 파랑.png', makePng(600, 600, () => [...BLUE, 255])],
    ['4 노랑.png', makePng(600, 600, () => [...YELLOW, 255])]
  ]
  const paths = files.map(([name]) => join(directory, name))
  for (const [index, [, bytes]] of files.entries()) await writeFile(paths[index], bytes)
  const before = await Promise.all(paths.map(async path => hash(await readFile(path))))
  const output = join(directory, '결과')
  await mkdir(output)

  await select(paths); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: /^사진 4:/ })).toBeVisible()
  await page.getByRole('tab', { name: '사진 합치기' }).click()
  await page.getByRole('spinbutton', { name: '간격', exact: true }).fill('0')
  await page.getByRole('checkbox', { name: /바깥 여백/ }).uncheck()

  // Send 2×2 collage straight into Thumbnail mode.
  const toThumb = page.locator('.toolbar').getByRole('button', { name: '썸네일로 보내기', exact: true })
  await expect(toThumb).toBeEnabled()
  await toThumb.click()
  await expect(page.getByRole('tab', { name: /썸네일/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('status')).toContainText('합친 사진을 썸네일 배경으로 보냈습니다')

  // Apply the new blog-style bottom-gradient + double-outline template.
  await page.getByRole('button', { name: '템플릿: 더블 테두리 하단' }).click()
  await expect(page.getByRole('button', { name: '템플릿: 더블 테두리 하단' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('tab', { name: '배경' }).click()
  await expect(page.getByRole('radiogroup', { name: '어둡게 위치' }).getByRole('radio', { name: '아래', exact: true })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('button', { name: '배경 사진: 합친사진.png' })).toHaveAttribute('aria-pressed', 'true')

  // Verify double outline controls appear in the Text tab.
  await page.getByRole('tab', { name: /^글자/ }).click()
  await expect(page.getByRole('slider', { name: '이중 외곽선 두께' })).toBeVisible()

  // Export PNG and verify top stays bright RED/GREEN while bottom is darkened by the bottom gradient.
  await page.getByRole('combobox', { name: '썸네일 형식' }).selectOption('png')
  await select(output)
  await page.getByRole('button', { name: '썸네일 저장' }).click()
  await expect(page.getByRole('status')).toContainText('썸네일 저장 완료 · 합친사진_thumb.png (1080 × 1080)')
  const saved = PNG.sync.read(await readFile(join(output, '합친사진_thumb.png')))
  expect([saved.width, saved.height]).toEqual([1080, 1080])
  // Top 35% of bottom-gradient dim has 0% darkening -> crisp RED (left) & GREEN (right).
  near(rgb(saved, 120, 120), RED, 4)
  near(rgb(saved, 960, 120), GREEN, 4)
  // Bottom edge has 65% darkening -> BLUE/YELLOW scaled down to ~35%.
  const bottomLeft = rgb(saved, 40, 1060), bottomRight = rgb(saved, 1040, 1060)
  near(bottomLeft, BLUE.map(v => Math.round(v * 0.35)), 8)
  near(bottomRight, YELLOW.map(v => Math.round(v * 0.35)), 8)

  // Main refuses invalid collage:import payloads.
  const badImports = await page.evaluate(async () => Promise.all([
    window.photokkumi.importCollagePhoto(new Uint8Array(0)),
    window.photokkumi.importCollagePhoto(new Uint8Array([1, 2, 3, 4])),
    (window.photokkumi.importCollagePhoto as (value: unknown) => Promise<{ ok: boolean }>)('not-bytes')
  ]))
  expect(badImports.map(item => item.ok)).toEqual([false, false, false])

  expect(await Promise.all(paths.map(async path => hash(await readFile(path))))).toEqual(before)
})
