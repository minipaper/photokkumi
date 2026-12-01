import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { layoutProblems } from './layout-check'
import { killTree, removeDir, closeServer } from './process-cleanup'

// 사진 누끼 넣기 (썸네일): offline, with a tiny synthetic ORMBG model whose alpha is the pixel brightness (white = subject).
// PHOTOKKUMI_CUTOUT_SHOTS=/dir saves screenshots (window size from PHOTOKKUMI_CUTOUT_SIZE, e.g. 760x580) for visual review.
const SHOTS = process.env.PHOTOKKUMI_CUTOUT_SHOTS ?? ''
const SIZE = (process.env.PHOTOKKUMI_CUTOUT_SIZE ?? '1180x820').split('x').map(Number)
const hash = (bytes: Buffer | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
function makePng(width: number, height: number, fill: (x: number, y: number) => number[]): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) png.data.set(fill(x, y), (y * width + x) * 4)
  return PNG.sync.write(png)
}
function varint(n: number): Buffer {
  const out: number[] = []
  let v = n >>> 0
  while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v >>>= 7 }
  out.push(v)
  return Buffer.from(out)
}
const tag = (field: number, wire: number) => varint((field << 3) | wire)
const fVarint = (field: number, val: number) => Buffer.concat([tag(field, 0), varint(val)])
const fBytes = (field: number, buf: Buffer | string) => {
  const b = typeof buf === 'string' ? Buffer.from(buf, 'utf8') : buf
  return Buffer.concat([tag(field, 2), varint(b.length), b])
}
function valueInfo(name: string, dims: number[]): Buffer {
  const shape = Buffer.concat(dims.map(d => fBytes(1, fVarint(1, d))))
  return Buffer.concat([fBytes(1, name), fBytes(2, fBytes(1, Buffer.concat([fVarint(1, 1), fBytes(2, shape)])))])
}
/** `pixel_values` [1,3,1024,1024] → `alphas` [1,1,1024,1024] = mean of RGB (same model as ai-tools.spec.ts). */
function makeSyntheticOrmbgOnnx(): Buffer {
  const axes = Buffer.concat([fBytes(1, 'axes'), fVarint(8, 1), fVarint(20, 7)])
  const keep = Buffer.concat([fBytes(1, 'keepdims'), fVarint(3, 1), fVarint(20, 2)])
  const node = Buffer.concat([fBytes(1, 'pixel_values'), fBytes(2, 'alphas'), fBytes(4, 'ReduceMean'), fBytes(5, axes), fBytes(5, keep)])
  const graph = Buffer.concat([fBytes(1, node), fBytes(2, 'synthetic_ormbg'), fBytes(11, valueInfo('pixel_values', [1, 3, 1024, 1024])), fBytes(12, valueInfo('alphas', [1, 1, 1024, 1024]))])
  return Buffer.concat([fVarint(1, 8), fBytes(7, graph), fBytes(8, Buffer.concat([fBytes(1, ''), fVarint(2, 17)]))])
}

let directory = ''
let server: Server | undefined
const launched = new Map<ElectronApplication, ChildProcess>()
const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null
const delay = (ms: number) => new Promise<void>(done => setTimeout(done, ms))
async function closeApp(target: ElectronApplication) {
  const child = launched.get(target)
  if (child && running(child)) {
    const exited = new Promise<void>(done => child.once('exit', () => done()))
    await Promise.race([target.close().catch(() => undefined), delay(10_000)])
    if (running(child)) killTree(child)
    await Promise.race([exited, delay(5_000)])
  }
  launched.delete(target)
}
test.beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'pk-e2e-cutout-')) })
test.afterEach(async () => {
  for (const child of launched.values()) if (running(child)) killTree(child)
  launched.clear()
  if (server) { await closeServer(server); server = undefined }
  await removeDir(directory)
})

test('썸네일 사진 누끼 넣기: 모델 다운로드·대상 영역·2장 일괄·실행 취소/다시 실행·이동·1080 저장 픽셀·라이브러리에 저장', async () => {
  test.setTimeout(180_000)
  const model = makeSyntheticOrmbgOnnx()
  server = createServer((req, res) => {
    if (req.url !== '/ormbg.onnx') { res.writeHead(404); res.end(); return }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(model.length) }); res.end(model)
  })
  await new Promise<void>(done => server!.listen(0, '127.0.0.1', () => done()))
  const port = (server.address() as { port: number }).port
  const manifest = join(directory, 'ai-manifest.json')
  await writeFile(manifest, JSON.stringify({ ormbg: { url: `http://127.0.0.1:${port}/ormbg.onnx`, bytes: model.length, sha256: hash(model) } }))
  // Background: plain blue. Cutout photos: black field with white subjects (the synthetic model keeps only bright pixels).
  const background = join(directory, '배경.png'), single = join(directory, '하나.png'), pair = join(directory, '둘.png'), blank = join(directory, '빈.png'), outDir = join(directory, '결과')
  await mkdir(outDir)
  await writeFile(background, makePng(400, 400, () => [20, 40, 200, 255]))
  await writeFile(single, makePng(300, 300, (x, y) => x >= 100 && x < 200 && y >= 100 && y < 200 ? [255, 255, 255, 255] : [0, 0, 0, 255]))
  // Two subjects side by side; the target box picks the left one only.
  await writeFile(pair, makePng(400, 200, (x, y) => y >= 50 && y < 150 && ((x >= 40 && x < 140) || (x >= 260 && x < 360)) ? [255, 255, 255, 255] : [0, 0, 0, 255]))
  // No bright pixel at all: the model finds no subject.
  await writeFile(blank, makePng(200, 150, () => [0, 0, 0, 255]))
  const originals = await Promise.all([single, pair].map(async path => hash(await readFile(path))))

  const app = await electron.launch({ args: [resolve('out/main/index.js'), `--user-data-dir=${join(directory, 'profile')}`],
    env: { ...process.env, ELECTRON_RENDERER_URL: '', PHOTOKKUMI_DEFAULT_STICKERS: 'none', PHOTOKKUMI_AI_MODEL_MANIFEST: manifest } })
  launched.set(app, app.process())
  const errors: string[] = []
  try {
    const page: Page = await app.firstWindow()
    page.on('pageerror', error => errors.push(error.message))
    if (SHOTS) await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), SIZE)
    const select = (paths: string[]) => app.evaluate(({ dialog }, chosen) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: chosen }) }, paths)
    const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${SIZE.join('x')}-${name}`) }) }
    await select([background]); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
    await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
    await page.getByRole('tab', { name: '썸네일 만들기' }).click()
    const saveThumb = page.getByRole('button', { name: '썸네일 저장' })
    await expect(saveThumb).toBeEnabled()
    await page.getByRole('tab', { name: '꾸미기' }).click()
    // Base output before any cutout, to compare pixels later.
    await select([outDir]); await saveThumb.click()
    await expect(page.getByRole('status')).toContainText('썸네일 저장 완료 · 배경_thumb.jpg')
    await shot('panel.png')

    // Open the dialog, add three photos (one without a subject), download the model.
    await page.getByRole('button', { name: '사진 누끼 넣기' }).click()
    const dialog = page.getByRole('dialog', { name: '사진 누끼 넣기' })
    await expect(dialog).toBeVisible()
    await shot('dialog-empty.png')
    await select([single, pair, blank]); await dialog.getByRole('button', { name: '＋ 사진 열기' }).click()
    await expect(dialog.getByRole('button', { name: /^누끼 사진: / })).toHaveCount(4)
    await expect(dialog.getByRole('button', { name: '누끼 사진: 빈.png' })).toHaveAttribute('aria-pressed', 'true')
    await shot('dialog-model.png')
    await expect(dialog.getByRole('button', { name: '누끼 사진: 하나.png' })).toHaveAttribute('aria-pressed', 'true')
    await expect(dialog.getByRole('button', { name: '누끼 사진: 둘.png' })).toHaveAttribute('aria-pressed', 'true')
    await expect(dialog.getByRole('button', { name: '누끼 사진: 배경.png' })).toHaveAttribute('aria-pressed', 'false')
    await dialog.getByRole('button', { name: /AI 모델 다운로드/ }).click()
    await expect(dialog.getByRole('button', { name: '누끼 만들기 (3장)' })).toBeEnabled()

    // Target box around the left subject of 둘.png (the active photo after opening is the first new one, so pick 둘 twice: select is kept, it becomes active).
    await dialog.getByRole('button', { name: '누끼 사진: 둘.png' }).click()
    const stage = dialog.getByTestId('cutout-stage')
    await expect(stage).toBeVisible()
    const area = (await stage.boundingBox())!
    await page.mouse.move(area.x + area.width * 0.05, area.y + area.height * 0.1)
    await page.mouse.down()
    await page.mouse.move(area.x + area.width * 0.4, area.y + area.height * 0.9, { steps: 6 })
    await page.mouse.up()
    await expect(dialog.getByTestId('cutout-box')).toBeVisible()
    await expect(dialog.getByText('대상 영역 안만 AI에 보냅니다')).toBeVisible()

    await dialog.getByRole('button', { name: '누끼 만들기 (3장)' }).click()
    await expect(dialog.getByRole('button', { name: '썸네일에 넣기 (2개)' })).toBeEnabled({ timeout: 60_000 })
    await expect(dialog.getByRole('button', { name: '누끼 사진: 빈.png' }).getByText('없음')).toBeVisible()
    await expect(dialog.getByRole('button', { name: '누끼 사진: 하나.png' }).getByText('완료')).toBeVisible()
    const preview = dialog.getByLabel('누끼 미리보기')
    await expect(preview).toBeVisible()
    // Only the boxed subject: about square (both subjects would be ~3:1).
    const size = await preview.evaluate(node => [(node as HTMLCanvasElement).width, (node as HTMLCanvasElement).height])
    expect(size[0] / size[1]).toBeGreaterThan(0.8)
    expect(size[0] / size[1]).toBeLessThan(1.25)
    await dialog.getByRole('slider', { name: '가장자리 다듬기' }).fill('2')
    await shot('dialog.png')
    // Shared layout lint, also with full-em Hangul (Malgun Gothic / AppleGothic); the dialog must fit without scrolling or clipping.
    for (const wide of [false, true]) {
      if (wide) await page.evaluate(() => { const style = document.createElement('style'); style.id = 'wide'; style.textContent = '* { font-family: "Malgun Gothic", AppleGothic, sans-serif !important; }'; document.head.append(style) })
      await delay(100)
      expect(await layoutProblems(page, 'dialog[open]')).toEqual([])
      expect(await page.evaluate(() => { const node = document.querySelector('dialog[open]')!; return node.scrollHeight - node.clientHeight })).toBeLessThanOrEqual(1)
      if (wide) { await shot('dialog-wide.png'); await page.evaluate(() => document.getElementById('wide')?.remove()) }
    }
    await dialog.getByRole('button', { name: '썸네일에 넣기 (2개)' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('status')).toContainText('누끼 2개를 넣었습니다. 피사체를 찾지 못한 사진 1장은 뺐습니다.')
    await expect(page.getByTestId('thumb-sticker-count')).toHaveText('2')
    await expect(page.getByRole('button', { name: '누끼 1: 하나_누끼' })).toBeVisible()
    await expect(page.getByRole('button', { name: '누끼 2: 둘_누끼' })).toHaveAttribute('aria-pressed', 'true')
    const toLibrary = page.getByRole('button', { name: '라이브러리에 저장' })
    await expect(toLibrary).toBeVisible()

    // Selecting via chip list switches selection; top toolbar shortcut button is also enabled.
    await page.getByRole('button', { name: '누끼 1: 하나_누끼' }).click()
    await expect(page.getByRole('button', { name: '누끼 1: 하나_누끼' })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: '누끼 2: 둘_누끼' }).click()
    await expect(page.getByRole('button', { name: '사진 누끼', exact: true })).toBeEnabled()

    // Undo removes both (one step), redo brings them back.
    await page.getByRole('button', { name: '실행 취소' }).click()
    await expect(toLibrary).toBeHidden()
    await page.getByRole('button', { name: '다시 실행' }).click()
    await expect(toLibrary).toBeVisible()

    // Move the selected (second, top) cutout from (572, 572) to the upper left.
    const frame = page.getByTestId('canvas-frame')
    const box = (await frame.boundingBox())!, scale = Number(await frame.getAttribute('data-scale'))
    const from = 540 + 1080 * 0.03
    await page.mouse.move(box.x + from * scale, box.y + from * scale)
    await page.mouse.down()
    await page.mouse.move(box.x + (from - 300) * scale, box.y + (from - 300) * scale, { steps: 12 })
    await page.mouse.up()
    await shot('canvas.png')

    await saveThumb.click()
    await expect(page.getByRole('status')).toContainText('썸네일 저장 완료 · 배경_thumb_1.jpg')
    const before = jpeg.decode(await readFile(join(outDir, '배경_thumb.jpg')))
    const after = jpeg.decode(await readFile(join(outDir, '배경_thumb_1.jpg')))
    expect([after.width, after.height]).toEqual([1080, 1080])
    const at = (image: { data: Uint8Array }, x: number, y: number) => [...image.data.subarray((y * 1080 + x) * 4, (y * 1080 + x) * 4 + 3)]
    const white = (pixel: number[]) => pixel.every(value => value > 235)
    // Moved cutout (upper left) and the first cutout (right of centre, above the title) are white; a far corner is unchanged.
    for (const [x, y] of [[180, 180], [660, 420]]) {
      expect(white(at(before, x, y))).toBe(false)
      expect(white(at(after, x, y))).toBe(true)
    }
    at(after, 1060, 20).forEach((value, index) => expect(Math.abs(value - at(before, 1060, 20)[index])).toBeLessThanOrEqual(6))

    // 라이브러리에 저장 registers the selected cutout once (category 누끼).
    await toLibrary.click()
    await expect(page.getByRole('status')).toContainText("스티커 라이브러리 '누끼' 분류에 저장했습니다")
    const listed = await page.evaluate(async () => { const result = await window.photokkumi.listStickers(); return result.ok ? result.value.map(item => [item.name, item.category]) : [] })
    expect(listed).toEqual([['둘_누끼', '누끼']])
    // Cutout ids never reach main as sticker references.
    const refused = await page.evaluate(async () => window.photokkumi.setStickerReferences('thumbnail', ['cutout-x']))
    expect(refused.ok).toBe(false)
    expect(await Promise.all([single, pair].map(async path => hash(await readFile(path))))).toEqual(originals)
    expect(errors).toEqual([])
  } finally { await closeApp(app) }
})
