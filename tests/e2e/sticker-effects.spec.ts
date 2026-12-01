import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { PNG } from 'pngjs'

// 스티커 효과 (docs/sticker-effects.md): 흰 테두리+그림자 on a thumbnail sticker, checked in the saved 1080 PNG.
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
test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'photokkumi-effects-'))
  await writeFile(join(directory, '배경.png'), makePng(1200, 800, () => [20, 40, 200, 255]))
  // A red disc (radius 150) on a transparent 360×360 square: placed at its own size in the middle of the 1080 thumbnail.
  await writeFile(join(directory, '빨간 원.png'), makePng(360, 360, (x, y) => (x + 0.5 - 180) ** 2 + (y + 0.5 - 180) ** 2 <= 150 ** 2 ? [220, 30, 30, 255] : [0, 0, 0, 0]))
})
test.afterAll(async () => {
  for (const child of launched.values()) if (running(child)) child.kill('SIGKILL')
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
})

test('썸네일 스티커 흰 테두리+그림자: 저장 픽셀·확대와 무관·되돌리기', async () => {
  test.setTimeout(120_000)
  const app = await electron.launch({ args: [resolve('out/main/index.js'), `--user-data-dir=${join(directory, 'profile')}`], env: { ...process.env, ELECTRON_RENDERER_URL: '', PHOTOKKUMI_DEFAULT_STICKERS: 'none' } })
  launched.set(app, app.process())
  try {
    const page: Page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1180, 820))
    const select = (paths: string | string[]) => app.evaluate(({ dialog }, selected) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: Array.isArray(selected) ? selected : [selected] }) }, paths)
    await expect(page.getByRole('button', { name: '사진 열기', exact: true })).toBeVisible()
    await select(join(directory, '배경.png'))
    await page.getByRole('button', { name: '사진 열기', exact: true }).click()
    await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
    await page.getByRole('tab', { name: '썸네일 만들기' }).click()
    await expect(page.getByRole('button', { name: '썸네일 저장' })).toBeEnabled()
    await page.getByRole('combobox', { name: '썸네일 형식' }).selectOption('png')
    await page.getByRole('tab', { name: '꾸미기' }).click()
    // Register the sticker and place it (360 px, its own size, centered at 540,540).
    await select(join(directory, '빨간 원.png'))
    await page.getByRole('button', { name: '스티커 관리', exact: true }).click()
    await page.getByRole('button', { name: 'PNG 등록', exact: true }).click()
    await expect(page.getByRole('button', { name: 'PNG 등록', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '관리 닫기', exact: true }).click()
    await page.getByRole('button', { name: '빨간 원 배치', exact: true }).click()
    const presets = page.getByRole('radiogroup', { name: '스티커 효과 고르기' })
    await expect(presets.getByRole('radio', { name: '없음', exact: true })).toHaveAttribute('aria-checked', 'true')
    // Move it 300 px up (Shift+↑ = 10 px), above the template's title: center 540,240.
    // Clicking the sticker on the canvas puts the keyboard focus in the editor.
    const frame = page.getByTestId('canvas-frame'), box = (await frame.boundingBox())!, scale = Number(await frame.getAttribute('data-scale'))
    await page.mouse.click(box.x + 540 * scale, box.y + 540 * scale)
    for (let i = 0; i < 30; i++) await page.keyboard.press('Shift+ArrowUp')

    let saves = 0
    const saveThumb = async () => {
      await select(directory)
      await page.getByRole('button', { name: '썸네일 저장' }).click()
      const status = page.getByRole('status')
      await expect(status).toContainText(saves ? `_thumb_${saves}.png` : '_thumb.png')
      const name = saves ? `배경_thumb_${saves}.png` : '배경_thumb.png'
      saves++
      const image = PNG.sync.read(await readFile(join(directory, name)))
      expect([image.width, image.height]).toEqual([1080, 1080])
      return image
    }
    const px = (image: PNG, x: number, y: number) => [...image.data.subarray((y * 1080 + x) * 4, (y * 1080 + x) * 4 + 3)]
    const sum = (value: number[]) => value.reduce((total, item) => total + item, 0)
    // Disc radius 150 px; outline 4% of 360 = 14.4 px; shadow 3% (10.8 px) toward 60° (down-right), blur σ 5.4 px.
    const polar = (radius: number, degrees: number) => [Math.round(540 + radius * Math.cos(degrees * Math.PI / 180)), Math.round(240 + radius * Math.sin(degrees * Math.PI / 180))] as const
    const plain = await saveThumb()
    const ring = polar(157, 0), shadow = polar(168, 60), away = polar(172, 240), far = [540, 1000] as const
    expect(sum(px(plain, ...ring))).toBeLessThan(600) // no ring yet

    await presets.getByRole('radio', { name: '흰 테두리+그림자', exact: true }).click()
    await expect(presets.getByRole('radio', { name: '흰 테두리+그림자', exact: true })).toHaveAttribute('aria-checked', 'true')
    const fx = await saveThumb()
    expect(px(fx, ...ring).every(value => value >= 250)).toBe(true) // white ring just outside the disc edge
    expect(px(fx, ...polar(130, 0))).toEqual([220, 30, 30]) // the sticker itself is unchanged
    expect(sum(px(plain, ...shadow)) - sum(px(fx, ...shadow))).toBeGreaterThan(20) // darker toward the shadow direction (down-right)
    expect(Math.abs(sum(px(plain, ...away)) - sum(px(fx, ...away)))).toBeLessThanOrEqual(3) // not on the other side
    expect(px(fx, ...far)).toEqual(px(plain, ...far)) // background far away untouched

    // The editor view's zoom does not change the saved pixels.
    for (let i = 0; i < 3; i++) await page.getByRole('button', { name: '확대', exact: true }).click()
    const zoomed = await saveThumb()
    expect(Buffer.compare(zoomed.data, fx.data)).toBe(0)

    // Undo takes the effect off again.
    await page.getByRole('button', { name: '실행 취소' }).click()
    await expect(presets.getByRole('radio', { name: '없음', exact: true })).toHaveAttribute('aria-checked', 'true')
    const undone = await saveThumb()
    expect(Buffer.compare(undone.data, plain.data)).toBe(0)

    // 바닥 그림자: a soft flat ellipse under the disc's bottom (y 390), nothing above the disc.
    await presets.getByRole('radio', { name: '바닥 그림자', exact: true }).click()
    const ground = await saveThumb()
    expect(px(ground, 540, 380)).toEqual([220, 30, 30]) // the disc covers the ellipse's upper half
    expect(sum(px(plain, 540, 398)) - sum(px(ground, 540, 398))).toBeGreaterThan(10) // just below the bottom: darker
    expect(px(ground, 540, 70)).toEqual(px(plain, 540, 70)) // above the disc: untouched
    expect(px(ground, 380, 398)).toEqual(px(plain, 380, 398)) // beside the ellipse: untouched
    expect(errors).toEqual([])
  } finally { await closeApp(app) }
})
