import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { PNG } from 'pngjs'
import { killTree, removeDir } from './process-cleanup'

let directory: string
const launched = new Map<ElectronApplication, ChildProcess>()
const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null
const delay = (ms: number) => new Promise<void>(done => setTimeout(done, ms))
process.once('exit', () => { for (const child of launched.values()) if (running(child)) killTree(child) })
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
const BLUE = [20, 60, 210], RED = [225, 45, 45]

test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'photokkumi-inset-'))
  await writeFile(join(directory, '배경.png'), makePng(800, 800, () => [...BLUE, 255]))
  await writeFile(join(directory, '서브.png'), makePng(800, 600, () => [...RED, 255]))
})
test.afterAll(async () => {
  for (const child of launched.values()) if (running(child)) killTree(child)
  await removeDir(directory)
})

test('썸네일 원형·폴라로이드 액자 사진 넣기 + PNG 픽셀·실행 취소·760×580 한 줄 배치', async () => {
  test.setTimeout(120_000)
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${join(directory, 'profile')}`],
    env: { ...process.env, ELECTRON_RENDERER_URL: '', PHOTOKKUMI_DEFAULT_STICKERS: 'none' }
  })
  const child = app.process()
  if (child) launched.set(app, child)
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', value => errors.push(value.message))
    await page.getByRole('button', { name: '사진 열기', exact: true }).waitFor()

    const select = async (...paths: string[]) => {
      await app.evaluate(({ dialog }, filePaths) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths })
      }, paths)
    }

    // Open both photos and enter Thumbnail mode.
    await select(join(directory, '배경.png'), join(directory, '서브.png'))
    await page.getByRole('button', { name: '사진 열기', exact: true }).click()
    await expect(page.getByRole('button', { name: /^사진 2:/ })).toBeVisible()
    await page.getByRole('tab', { name: /썸네일/ }).click()
    await page.getByRole('combobox', { name: '썸네일 형식' }).selectOption('png')

    // Clear dim and texts so exported pixels isolate the blue background and red circle inset cleanly.
    await page.getByRole('tab', { name: '배경' }).click()
    await page.getByRole('slider', { name: '어둡게' }).fill('0')
    await page.getByRole('tab', { name: /^글자/ }).click()
    await page.getByRole('button', { name: '모두 지우기' }).click()

    // Open 원형·액자 사진 넣기 from 꾸미기 > 누끼·스티커 and insert a red circle inset with white border.
    await page.getByRole('tab', { name: /^꾸미기/ }).click()
    await page.getByRole('button', { name: '원형·액자 사진 넣기' }).click()
    const dialog = page.getByRole('dialog', { name: '원형·액자 사진 넣기' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '액자 사진: 서브.png' }).click()
    await expect(dialog.getByRole('button', { name: '썸네일에 넣기' })).toBeEnabled()
    await dialog.getByRole('button', { name: '썸네일에 넣기' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByTestId('thumb-sticker-count')).toHaveText('1')

    // Export 1080×1080 PNG and check circle center (RED), circular border (WHITE), and transparent corner (BLUE).
    await select(directory)
    await page.getByRole('button', { name: '썸네일 저장' }).click()
    await expect(page.getByRole('status')).toContainText('썸네일 저장 완료 · 배경_thumb.png (1080 × 1080)')
    const image = PNG.sync.read(await readFile(join(directory, '배경_thumb.png')))
    const px = (x: number, y: number) => [...image.data.subarray((y * 1080 + x) * 4, (y * 1080 + x) * 4 + 3)]
    const near = (actual: number[], expected: number[], tol = 12) => actual.every((v, i) => Math.abs(v - expected[i]) <= tol)
    // Placed centered at (540, 540) with long side = 40% of 1080 = 432px (circle radius ~194px, white border ~11px).
    expect(near(px(540, 540), RED)).toBe(true)
    expect(near(px(540, 540 - 189), [255, 255, 255], 16)).toBe(true)
    // Outside the circle's rounded corner (within bounding box corner 540-185, 540-185 -> radius 261 > 194): pure BLUE background.
    expect(near(px(540 - 185, 540 - 185), BLUE)).toBe(true)

    // Add a Polaroid inset with caption, then undo cleanly.
    await page.getByRole('button', { name: '원형·액자 사진 넣기' }).click()
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '액자 사진: 서브.png' }).click()
    await dialog.getByRole('radio', { name: '폴라로이드' }).click()
    await dialog.getByRole('textbox', { name: '폴라로이드 하단 문구' }).fill('B1 캡슐팡')
    await dialog.getByRole('button', { name: '썸네일에 넣기' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByTestId('thumb-sticker-count')).toHaveText('2')
    await page.getByRole('button', { name: '실행 취소' }).click()
    await expect(page.getByTestId('thumb-sticker-count')).toHaveText('1')

    // At 760×580 minimum window, both cutout/inset buttons stay on one single row without clipping.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
    await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(580)
    const row = await page.evaluate(() => {
      const container = document.querySelector('.cutout-row')!
      const buttons = [...container.querySelectorAll('button')]
      const rects = buttons.map(b => b.getBoundingClientRect())
      return {
        count: buttons.length,
        sameRow: rects.length === 2 && Math.abs(rects[0].top - rects[1].top) <= 1,
        clipped: buttons.some(b => b.scrollWidth > b.clientWidth + 1),
        overflow: container.scrollWidth > container.clientWidth + 1
      }
    })
    expect(row).toEqual({ count: 2, sameRow: true, clipped: false, overflow: false })
    expect(errors).toEqual([])
  } finally {
    await closeApp(app)
  }
})
