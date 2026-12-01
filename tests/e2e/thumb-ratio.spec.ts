import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { PNG } from 'pngjs'

// 썸네일 캔버스 비율 (docs/thumbnail.md): 16:9 and 4:5 saves with a cover-cropped photo, text and an effect sticker,
// undo of a ratio change, the 1:1-only template hint, main's size check, and 사진 누끼 넣기 without a background photo.
let directory: string
const launched = new Map<ElectronApplication, ChildProcess>()
const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null
const delay = (ms: number) => new Promise<void>(done => setTimeout(done, ms))
process.once('exit', () => { for (const child of launched.values()) if (running(child)) child.kill('SIGKILL') })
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
const BLUE = [20, 40, 200], ORANGE = [230, 140, 20]
test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'photokkumi-ratio-'))
  // Top half blue, bottom half orange: where the edge lands shows how the photo was cover-cropped.
  await writeFile(join(directory, '배경.png'), makePng(1200, 800, (_x, y) => [...(y < 400 ? BLUE : ORANGE), 255]))
  await writeFile(join(directory, '빨간 원.png'), makePng(360, 360, (x, y) => (x + 0.5 - 180) ** 2 + (y + 0.5 - 180) ** 2 <= 150 ** 2 ? [220, 30, 30, 255] : [0, 0, 0, 0]))
})
test.afterAll(async () => {
  for (const child of launched.values()) if (running(child)) child.kill('SIGKILL')
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
})

test('썸네일 캔버스 비율: 16:9·4:5 저장, 실행 취소, 템플릿 안내, 크기 검사, 사진 없이 누끼', async () => {
  test.setTimeout(150_000)
  const app = await electron.launch({ args: [resolve('out/main/index.js'), `--user-data-dir=${join(directory, 'profile')}`], env: { ...process.env, ELECTRON_RENDERER_URL: '', PHOTOKKUMI_DEFAULT_STICKERS: 'none' } })
  launched.set(app, app.process())
  try {
    const page: Page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1180, 820))
    const select = (paths: string | string[]) => app.evaluate(({ dialog }, selected) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: Array.isArray(selected) ? selected : [selected] }) }, paths)
    await expect(page.getByRole('button', { name: '사진 열기', exact: true })).toBeVisible()
    const status = page.getByRole('status')

    // No photo anywhere: the thumbnail is a colour background, and 사진 누끼 넣기 still works on it.
    await page.getByRole('tab', { name: '썸네일 만들기' }).click()
    await expect(page.getByRole('button', { name: '썸네일 저장' })).toBeEnabled()
    await page.getByRole('tab', { name: '꾸미기' }).click()
    await expect(page.getByRole('button', { name: '사진 누끼 넣기' })).toBeEnabled()
    await page.getByRole('combobox', { name: '썸네일 형식' }).selectOption('png')

    // Background photo, then 16:9.
    await page.getByRole('tab', { name: '배경' }).click()
    await select(join(directory, '배경.png'))
    await page.getByRole('button', { name: '＋ 사진 열기' }).click()
    await expect(page.getByRole('button', { name: '배경 사진: 배경.png' })).toHaveAttribute('aria-pressed', 'true')
    const ratios = page.getByRole('radiogroup', { name: '캔버스 비율' })
    await expect(ratios.getByRole('radio', { name: '1:1' })).toHaveAttribute('aria-checked', 'true')
    await ratios.getByRole('radio', { name: '16:9' }).click()
    await expect(ratios.getByRole('radio', { name: '16:9' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByText('썸네일 · 1920 × 1080 px')).toBeVisible()

    // Text and an effect sticker on the wide canvas.
    const textsBefore = Number((await page.getByRole('tab', { name: /^글자/ }).textContent())?.replace(/\D/g, '') || 0)
    await page.getByRole('button', { name: '글자 넣기' }).first().click()
    await page.getByRole('textbox', { name: '글자 내용' }).fill('가로 썸네일')
    await expect(page.getByRole('tab', { name: /^글자/ })).toHaveText(`글자${textsBefore + 1}`)
    await page.getByRole('tab', { name: '꾸미기' }).click()
    await select(join(directory, '빨간 원.png'))
    await page.getByRole('button', { name: '스티커 관리', exact: true }).click()
    await page.getByRole('button', { name: 'PNG 등록', exact: true }).click()
    await expect(page.getByRole('button', { name: 'PNG 등록', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '관리 닫기', exact: true }).click()
    await page.getByRole('button', { name: '빨간 원 배치', exact: true }).click()
    await page.getByRole('radiogroup', { name: '스티커 효과 고르기' }).getByRole('radio', { name: '흰 테두리+그림자', exact: true }).click()
    // Placed at the canvas center (960,540); move it 300 px up, clear of the template's texts.
    const frame = page.getByTestId('canvas-frame'), box = (await frame.boundingBox())!, scale = Number(await frame.getAttribute('data-scale'))
    await page.mouse.click(box.x + 960 * scale, box.y + 540 * scale)
    for (let i = 0; i < 30; i++) await page.keyboard.press('Shift+ArrowUp')

    let saves = 0
    const saveThumb = async (width: number, height: number) => {
      await select(directory)
      await page.getByRole('button', { name: '썸네일 저장' }).click()
      const name = saves ? `배경_thumb_${saves}.png` : '배경_thumb.png'
      await expect(status).toContainText(`썸네일 저장 완료 · ${name} (${width} × ${height})`)
      saves++
      const image = PNG.sync.read(await readFile(join(directory, name)))
      expect([image.width, image.height]).toEqual([width, height])
      return (x: number, y: number) => [...image.data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)]
    }
    // The first template dims the photo 50%.
    const near = (actual: number[], color: number[], factor = 0.5) => actual.every((value, index) => Math.abs(value - color[index] * factor) <= 3)
    const wide = await saveThumb(1920, 1080)
    // 1200×800 → 1920×1280 cover, 100 px cut off the top: the blue/orange edge lands at y 540.
    expect(near(wide(5, 5), BLUE) && near(wide(1914, 5), BLUE) && near(wide(5, 530), BLUE)).toBe(true)
    expect(near(wide(5, 550), ORANGE) && near(wide(1914, 1074), ORANGE)).toBe(true)
    expect(wide(960, 240)).toEqual([220, 30, 30]) // the sticker
    expect(wide(960 + 157, 240).every(value => value >= 250)).toBe(true) // its white outline

    // 4:5: everything keeps its place relative to the center (x −420, y +135).
    await page.getByRole('tab', { name: '배경' }).click()
    await ratios.getByRole('radio', { name: '4:5' }).click()
    await expect(page.getByText('썸네일 · 1080 × 1350 px')).toBeVisible()
    const tall = await saveThumb(1080, 1350)
    // 1200×800 → 2025×1350 cover: the edge lands at y 675.
    expect(near(tall(5, 5), BLUE) && near(tall(5, 665), BLUE) && near(tall(5, 685), ORANGE) && near(tall(1074, 1344), ORANGE)).toBe(true)
    expect(tall(540, 375)).toEqual([220, 30, 30])
    expect(tall(540 + 157, 375).every(value => value >= 250)).toBe(true)

    // Undo returns to 16:9 in one step.
    await page.getByRole('button', { name: '실행 취소' }).click()
    await expect(ratios.getByRole('radio', { name: '16:9' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByText('썸네일 · 1920 × 1080 px')).toBeVisible()
    const again = await saveThumb(1920, 1080)
    expect(again(960, 240)).toEqual([220, 30, 30])

    // Templates are 1:1 only: the list is disabled with a short hint.
    await page.getByRole('tab', { name: '템플릿' }).click()
    await expect(page.getByRole('note')).toContainText('템플릿은 1:1에서 쓸 수 있어요')
    await expect(page.getByRole('button', { name: '템플릿: NEW POST 왼쪽' })).toBeDisabled()
    await page.getByRole('tab', { name: '배경' }).click()
    await ratios.getByRole('radio', { name: '1:1' }).click()
    await page.getByRole('tab', { name: '템플릿' }).click()
    await expect(page.getByRole('note')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '템플릿: NEW POST 왼쪽' })).toBeEnabled()

    // main accepts exactly the four canvas sizes.
    const forged = await page.evaluate(async bytes => window.photokkumi.saveThumbnail({ photoId: null, png: new Uint8Array(bytes), format: 'png' }), [...makePng(1080, 1920, () => [0, 0, 0, 255])])
    expect(forged).toEqual({ ok: false, error: '썸네일 크기는 1080×1080·1440×1080·1920×1080·1080×1350 중 하나여야 합니다.' })
    expect(errors).toEqual([])
  } finally { await closeApp(app) }
})
