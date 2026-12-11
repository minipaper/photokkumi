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

async function serveSyntheticModel() {
  const model = makeSyntheticOrmbgOnnx()
  server = createServer((req, res) => {
    if (req.url !== '/ormbg.onnx') { res.writeHead(404); res.end(); return }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(model.length) }); res.end(model)
  })
  const local = server
  await new Promise<void>((done, reject) => {
    local.once('error', reject)
    local.listen(0, '127.0.0.1', () => { local.off('error', reject); done() })
  })
  const port = (server.address() as { port: number }).port
  const manifest = join(directory, 'ai-manifest.json')
  await writeFile(manifest, JSON.stringify({ ormbg: { url: `http://127.0.0.1:${port}/ormbg.onnx`, bytes: model.length, sha256: hash(model) } }))
  return manifest
}

test('썸네일 사진 누끼 넣기: 모델 다운로드·대상 영역·2장 일괄·실행 취소/다시 실행·이동·1080 저장 픽셀·라이브러리에 저장', async () => {
  test.setTimeout(180_000)
  const manifest = await serveSyntheticModel()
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

test('일러스트 누끼 보정·수동 변환·버전 비교·타이틀 배치와 최종 PNG/JPG 저장', async () => {
  const manifest = await serveSyntheticModel()
  const source = join(directory, '피사체.png')
  // A cream cup and its handle; a second bright subject outside the target area.
  const original = makePng(400, 200, (x, y) => {
    const cupRim = ((x - 86) / 40) ** 2 + ((y - 63) / 13) ** 2 <= 1
    const cupBase = ((x - 86) / 36) ** 2 + ((y - 130) / 11) ** 2 <= 1
    const cupSide = y >= 63 && y <= 130 && Math.abs(x - 86) < 40 - (y - 63) / 17
    const handle = ((x - 126) / 23) ** 2 + ((y - 94) / 22) ** 2
    if (cupRim && ((x - 86) / 34) ** 2 + ((y - 63) / 9) ** 2 <= 1) return [236, 197, 164, 255]
    if (cupRim || cupBase || cupSide || (handle >= 0.42 && handle <= 1) || (y >= 55 && y < 145 && x >= 260 && x < 350)) return [255, 255, 255, 255]
    return [0, 0, 0, 255]
  })
  await writeFile(source, original)
  const second = join(directory, '원형.png')
  const secondOriginal = makePng(200, 200, (x, y) => (x - 100) ** 2 + (y - 100) ** 2 <= 72 ** 2
    ? [250, 244, 220, 255] : [0, 0, 0, 255])
  await writeFile(second, secondOriginal)
  const app = await electron.launch({ args: [resolve('out/main/index.js'), `--user-data-dir=${join(directory, 'profile')}`],
    env: { ...process.env, ELECTRON_RENDERER_URL: '', PHOTOKKUMI_DEFAULT_STICKERS: 'none', PHOTOKKUMI_AI_MODEL_MANIFEST: manifest } })
  launched.set(app, app.process())
  try {
    const page = await app.firstWindow()
    const pageErrors: string[] = []
    page.on('pageerror', error => pageErrors.push(error.message))
    const choose = (paths: string[]) => app.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = async () => ({ canceled: !chosen.length, filePaths: chosen })
    }, paths)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
    await page.getByRole('tab', { name: '일러스트 만들기' }).click()
    await page.getByRole('button', { name: '사진 누끼 넣기' }).click()
    const dialog = page.getByRole('dialog', { name: '사진 누끼 넣기' })
    await choose([source])
    await dialog.getByRole('button', { name: '＋ 사진 열기' }).click()
    const sourceStage = dialog.getByTestId('cutout-stage')
    await expect(sourceStage).toBeVisible()
    const { x, y, width, height } = (await sourceStage.boundingBox())!
    await page.mouse.move(x + width * 0.04, y + height * 0.1)
    await page.mouse.down()
    await page.mouse.move(x + width * 0.44, y + height * 0.9)
    await page.mouse.up()
    await expect(dialog.getByTestId('cutout-box')).toBeVisible()
    await dialog.getByRole('button', { name: /AI 모델 다운로드/ }).click()
    await dialog.getByRole('button', { name: '누끼 만들기 (1장)' }).click()
    await dialog.getByRole('button', { name: '콜라주에 넣기 (1개)' }).click()
    await expect(dialog).toBeHidden()

    const preview = page.getByRole('group', { name: '일러스트 콜라주 캔버스' })
    await expect(preview).toBeVisible()
    const area = (await preview.boundingBox())!
    await page.mouse.move(area.x + area.width * 0.5, area.y + area.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(area.x + area.width * 0.75, area.y + area.height * 0.5, { steps: 8 })
    await page.mouse.up()
    expect(await layoutProblems(page, '.illust-workspace')).toEqual([])
    await page.getByRole('tab', { name: '사진 편집' }).click()
    await page.getByRole('tab', { name: '일러스트 만들기' }).click()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    const close = page.getByRole('dialog', { name: '저장하지 않은 편집' })
    await close.getByRole('button', { name: '취소' }).click()
    await expect(close).toBeHidden()
    const save = page.getByRole('button', { name: 'PNG로 저장', exact: true })
    await choose([])
    await save.click()
    await expect(page.getByRole('status')).toContainText('저장을 취소했습니다')
    await expect(save).toBeEnabled()
    const invalidDirectory = join(directory, '없는 폴더')
    await choose([invalidDirectory])
    await save.click()
    await expect(page.getByRole('alert')).toContainText('저장하지 못했습니다')
    await expect(save).toBeEnabled()
    await choose([directory])
    await save.click()
    await expect(page.getByRole('status')).toContainText('피사체_illust.png')
    const png = PNG.sync.read(await readFile(join(directory, '피사체_illust.png')))
    expect([png.width, png.height]).toEqual([1200, 1600])
    const pixel = (px: number, py: number) => [...png.data.subarray((py * png.width + px) * 4, (py * png.width + px) * 4 + 4)]
    expect(pixel(900, 800)).toEqual([255, 255, 255, 255])
    const background = pixel(10, 800)
    expect(pixel(600, 800).every((value, index) => Math.abs(value - background[index]) <= 1)).toBe(true)
    expect(pixel(600, 800)).not.toEqual([255, 255, 255, 255])
    expect(hash(await readFile(source))).toBe(hash(original))

    await page.getByRole('button', { name: '사진 누끼 넣기' }).click()
    await choose([second])
    await dialog.getByRole('button', { name: '＋ 사진 열기' }).click()
    await dialog.getByRole('button', { name: '누끼 만들기 (1장)' }).click()
    await dialog.getByRole('button', { name: '마스크 보정' }).click()
    const maskDialog = page.getByRole('dialog', { name: '누끼 마스크 보정' })
    expect(await layoutProblems(page, 'dialog[open]')).toEqual([])
    const mask = maskDialog.getByRole('img', { name: '마스크 보정 캔버스' })
    const maskAlpha = () => mask.evaluate(node => {
      const canvas = node as HTMLCanvasElement
      return canvas.getContext('2d')!.getImageData(canvas.width * 0.40, canvas.height * 0.5, 1, 1).data[3]
    })
    await expect.poll(maskAlpha).toBeGreaterThan(50)
    await maskDialog.getByLabel('마스크 색').selectOption({ label: '빨강' })
    await maskDialog.getByRole('button', { name: '지우기 브러시' }).click()
    await maskDialog.getByRole('slider', { name: '브러시 크기' }).fill('20')
    const maskArea = (await mask.boundingBox())!
    await page.mouse.click(maskArea.x + maskArea.width * 0.40, maskArea.y + maskArea.height * 0.5)
    await expect.poll(maskAlpha).toBe(0)
    await maskDialog.getByRole('button', { name: '실행 취소' }).click()
    await expect.poll(maskAlpha).toBeGreaterThan(50)
    await maskDialog.getByRole('button', { name: '다시 실행' }).click()
    await expect.poll(maskAlpha).toBe(0)
    await maskDialog.getByRole('button', { name: '마스크 적용' }).click()
    await dialog.getByRole('button', { name: '콜라주에 넣기 (1개)' }).click()
    const layer = page.getByLabel('누끼 레이어')
    await expect(layer.locator('option')).toHaveCount(2)
    await expect(layer.locator('option:checked')).toHaveText('2. 원형.png')
    await page.getByRole('button', { name: '뒤로', exact: true }).click()
    await expect(layer.locator('option:checked')).toHaveText('1. 원형.png')
    await page.getByRole('button', { name: '앞으로', exact: true }).click()
    await expect(layer.locator('option:checked')).toHaveText('2. 원형.png')
    const board = (await preview.boundingBox())!
    await page.mouse.move(board.x + board.width * 0.58, board.y + board.height * 0.56)
    await page.mouse.down()
    await page.mouse.move(board.x + board.width * 0.36, board.y + board.height * 0.56, { steps: 8 })
    await page.mouse.up()
    await page.getByRole('button', { name: '좌우 반전' }).click()
    await expect(page.getByRole('button', { name: '좌우 반전' })).toHaveAttribute('aria-pressed', 'true')
    await page.getByLabel('가장자리 페더링').selectOption({ label: '약하게' })
    await page.getByLabel('캔버스 비율').selectOption('1:1')
    await page.getByRole('checkbox', { name: '타이틀 안전 영역' }).check()
    await expect(page.getByText(/1:1 · 1600 × 1600 px/)).toBeVisible()
    expect(await layoutProblems(page, '.illust-workspace')).toEqual([])
    await save.click()
    await expect(page.getByRole('status')).toContainText('피사체_illust_1.png')
    const square = PNG.sync.read(await readFile(join(directory, '피사체_illust_1.png')))
    expect([square.width, square.height]).toEqual([1600, 1600])
    const channel = (px: number, py: number, index: number) => square.data[(py * square.width + px) * 4 + index]
    // The erased hole is moved to the right half of the second layer by the flip. Pick points away from its feathered edge.
    expect(channel(480, 895, 0)).toBeGreaterThan(channel(645, 895, 0) + 5)
    expect(channel(50, 50, 0)).toBeGreaterThan(channel(50, 1550, 0) + 12)
    expect(Math.abs(channel(128, 1320, 0) - channel(48, 1320, 0))).toBeLessThanOrEqual(1)
    expect(hash(await readFile(second))).toBe(hash(secondOriginal))
    await page.getByRole('button', { name: '선택 누끼 삭제' }).click()
    await expect(layer.locator('option')).toHaveCount(1)
    await page.getByLabel('캔버스 비율').selectOption('4:3')
    const landscapeArea = (await preview.boundingBox())!
    // Find the blue rotation handle above the cup in the actual preview canvas.
    const handleY = await preview.locator('canvas').evaluate(node => {
      const canvas = node as HTMLCanvasElement
      const center = Math.round(canvas.width * 0.75)
      const { data } = canvas.getContext('2d')!.getImageData(center - 8, 0, 16, Math.floor(canvas.height / 2))
      for (let index = 0; index < data.length; index += 4) {
        if (data[index + 2] - data[index] > 54 && data[index + 2] > 210) {
          return (Math.floor(index / 64) + 3) / canvas.height
        }
      }
      return -1
    })
    expect(handleY).toBeGreaterThan(0)
    await page.mouse.move(landscapeArea.x + landscapeArea.width * 0.75, landscapeArea.y + landscapeArea.height * handleY)
    await page.mouse.down()
    await page.mouse.move(landscapeArea.x + landscapeArea.width * 0.94, landscapeArea.y + landscapeArea.height * 0.5, { steps: 12 })
    await page.mouse.up()
    await save.click()
    await expect(page.getByRole('status')).toContainText('피사체_illust_2.png')
    const landscape = PNG.sync.read(await readFile(join(directory, '피사체_illust_2.png')))
    expect([landscape.width, landscape.height]).toEqual([1600, 1200])
    // After a quarter turn, the coffee that was above the cup's center appears to its right.
    let coffeeCount = 0, coffeeX = 0, coffeeY = 0
    for (let index = 0; index < landscape.data.length; index += 4) {
      const r = landscape.data[index], g = landscape.data[index + 1], b = landscape.data[index + 2]
      if (r - g > 22 && g - b > 12) {
        coffeeCount++
        coffeeX += (index / 4) % landscape.width
        coffeeY += Math.floor(index / 4 / landscape.width)
      }
    }
    expect(coffeeCount).toBeGreaterThan(500)
    const xCoffee = Math.round(coffeeX / coffeeCount), yCoffee = Math.round(coffeeY / coffeeCount)
    expect(xCoffee).toBeGreaterThan(1280)
    const previewColor = await preview.locator('canvas').evaluate((node, point) => {
      const canvas = node as HTMLCanvasElement
      return [...canvas.getContext('2d')!.getImageData(point.x * canvas.width, point.y * canvas.height, 1, 1).data]
    }, { x: xCoffee / landscape.width, y: yCoffee / landscape.height })
    const coffeeOffset = (yCoffee * landscape.width + xCoffee) * 4
    const savedColor = landscape.data.subarray(coffeeOffset, coffeeOffset + 4)
    expect(previewColor.every((value, index) => Math.abs(value - savedColor[index]) <= 4)).toBe(true)

    await page.mouse.move(landscapeArea.x + landscapeArea.width * 0.75, landscapeArea.y + landscapeArea.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(landscapeArea.x + landscapeArea.width * 0.97, landscapeArea.y + landscapeArea.height * 0.5, { steps: 8 })
    await page.mouse.up()
    await save.click()
    await expect(page.getByRole('status')).toContainText('피사체_illust_3.png')
    const clipped = PNG.sync.read(await readFile(join(directory, '피사체_illust_3.png')))
    expect(clipped.data[(600 * clipped.width + clipped.width - 1) * 4]).toBeGreaterThan(232)

    await page.mouse.move(landscapeArea.x + landscapeArea.width * 0.97, landscapeArea.y + landscapeArea.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(landscapeArea.x + landscapeArea.width * 0.26, landscapeArea.y + landscapeArea.height * 0.5, { steps: 12 })
    await page.mouse.up()
    await page.getByRole('button', { name: '합성 이미지 복사' }).click()
    await expect(page.getByRole('status')).toContainText('합성 이미지를 클립보드에 복사했습니다')
    const copiedSize = await app.evaluate(async ({ clipboard, nativeImage }) => {
      const item = (await clipboard.read()).find(entry => entry.types.includes('image/png'))!
      const png = await item.getType('image/png')
      return nativeImage.createFromBuffer(Buffer.from(await png.arrayBuffer())).getSize()
    })
    expect(copiedSize).toEqual({ width: 1600, height: 1200 })
    await page.getByRole('button', { name: '변환', exact: true }).click()
    const styles = page.getByLabel('일러스트 스타일')
    await expect(styles.locator('option')).toHaveCount(10)
    await styles.selectOption('flat_illustration')
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    await app.evaluate(({ clipboard }) => clipboard.writeText('따뜻한 골목'))
    const extra = page.getByRole('textbox', { name: '추가 요청' })
    await extra.focus()
    await page.keyboard.press(`${mod}+v`)
    await expect(extra).toHaveValue('따뜻한 골목')
    await page.getByRole('button', { name: '프롬프트 복사' }).click()
    await expect(page.getByRole('status')).toContainText('프롬프트를 복사했습니다')
    const prompt = await app.evaluate(({ clipboard }) => clipboard.readText())
    expect(prompt).toContain('No comic panels')
    expect(prompt).toContain('Additional direction: 따뜻한 골목')

    // Edits made after copying must not change the baseline of the returned image.
    await page.getByRole('button', { name: '배치', exact: true }).click()
    await page.getByLabel('캔버스 비율').selectOption('1:1')
    await page.getByRole('button', { name: '변환', exact: true }).click()
    const openResult = page.getByRole('button', { name: '결과 파일 열기' })
    const invalid = join(directory, '그림.svg')
    const oversized = join(directory, '너무 넓은.png')
    const portrait = join(directory, '세로 결과.png')
    const returned = makePng(240, 320, (x, y) => {
      const handle = ((x - 170) / 24) ** 2 + ((y - 172) / 23) ** 2
      if (y > 130 && y < 203 && Math.abs(x - 119) < 51 - (y - 130) / 12) return [210, 43, 80, 255]
      if (((x - 119) / 51) ** 2 + ((y - 130) / 13) ** 2 <= 1) return [246, 177, 150, 255]
      if (handle <= 1 && handle > 0.45) return [192, 53, 87, 255]
      if (((x - 124) / 80) ** 2 + ((y - 202) / 15) ** 2 <= 1) return [213, 159, 137, 255]
      if (y > 188) return [236, 197, 171, 255]
      return [250, 230, 200, 255]
    })
    await writeFile(invalid, '<svg/>')
    await writeFile(oversized, makePng(8193, 1, () => [0, 0, 0, 255]))
    await writeFile(portrait, returned)
    await choose([invalid]); await openResult.click()
    await expect(page.getByRole('alert')).toContainText('JPG 또는 PNG')
    await choose([oversized]); await openResult.click()
    await expect(page.getByRole('alert')).toContainText('해상도 제한')
    await choose([]); await openResult.click()
    await expect(page.getByRole('group', { name: '변환 전후 비교' })).toHaveCount(0)
    await choose([portrait]); await openResult.click()
    const versions = page.getByLabel('변환 버전')
    await expect(versions.locator('option:checked')).toHaveText('1. 세로 결과')
    const before = page.getByRole('img', { name: '비교 기준 합성본' })
    await expect(before).toHaveAttribute('width', '1600')
    await expect(before).toHaveAttribute('height', '1200')
    const beforePixel = await before.evaluate(node => [...(node as HTMLCanvasElement).getContext('2d')!.getImageData(416, 600, 1, 1).data])
    expect(beforePixel[1]).toBeGreaterThan(245)
    const compare = page.getByRole('slider', { name: '변환 전후 비교 위치' })
    const comparison = (await page.getByRole('group', { name: '변환 전후 비교' }).boundingBox())!
    await page.mouse.move(comparison.x + comparison.width / 2, comparison.y + comparison.height / 2)
    await page.mouse.down()
    await page.mouse.move(comparison.x + comparison.width / 4, comparison.y + comparison.height / 2, { steps: 8 })
    await page.mouse.up()
    await expect(compare).toHaveAttribute('aria-valuetext', '경계 25%')
    await compare.press('ArrowRight')
    await expect(compare).toHaveAttribute('aria-valuetext', '경계 26%')
    expect(await layoutProblems(page, '.illust-workspace')).toEqual([])
    await page.getByRole('button', { name: '변환 PNG 저장' }).click()
    await expect(page.getByRole('status')).toContainText('피사체_illust_result.png')
    const fitted = PNG.sync.read(await readFile(join(directory, '피사체_illust_result.png')))
    expect([fitted.width, fitted.height]).toEqual([1600, 1200])
    const resultPixel = (px: number, py: number) => [...fitted.data.subarray((py * fitted.width + px) * 4, (py * fitted.width + px) * 4 + 4)]
    expect(resultPixel(800, 600)).toEqual([210, 43, 80, 255])
    expect(resultPixel(100, 600)[1]).toBeGreaterThan(200)
    expect(hash(await readFile(portrait))).toBe(hash(returned))
    await page.getByRole('button', { name: '합성 PNG 저장' }).click()
    await expect(page.getByRole('status')).toContainText('피사체_illust_4.png')

    const blue = makePng(400, 200, () => [25, 60, 220, 255])
    await app.evaluate(async ({ clipboard, ClipboardItem }, bytes) => {
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(bytes)], { type: 'image/png' }) })])
    }, [...blue])
    await page.getByRole('button', { name: '변환', exact: true }).focus()
    await page.keyboard.press(`${mod}+v`)
    await expect(versions.locator('option')).toHaveCount(2)
    await expect(versions.locator('option:checked')).toHaveText(/2\. 클립보드/)
    const after = page.getByRole('img', { name: '변환 후 이미지' })
    const resultBlue = await after.evaluate(node => [...(node as HTMLCanvasElement).getContext('2d')!.getImageData(800, 600, 1, 1).data])
    expect(resultBlue).toEqual([25, 60, 220, 255])
    await expect(before).toHaveAttribute('height', '1600')
    await versions.selectOption({ index: 0 })
    await expect(before).toHaveAttribute('height', '1200')
    await versions.selectOption({ index: 1 })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await close.getByRole('button', { name: '취소' }).click()
    await expect(close).toBeHidden()
    await page.getByRole('button', { name: '버전 삭제' }).click()
    await expect(versions.locator('option')).toHaveCount(1)
    await expect(versions.locator('option:checked')).toHaveText('1. 세로 결과')

    await page.getByRole('button', { name: '타이틀', exact: true }).click()
    const titleSource = page.getByLabel('타이틀 대상')
    await expect(titleSource.locator('option:checked')).toHaveText('변환 · 세로 결과')
    const title = page.getByRole('textbox', { name: '제목', exact: true })
    await title.fill('카페 산책')
    await page.getByRole('textbox', { name: '부제', exact: true }).fill('골목의 작은 쉼표')
    await page.getByLabel('날짜', { exact: true }).fill('2026-12-12')
    await page.getByLabel('타이틀 템플릿', { exact: true }).selectOption('ribbon')
    await page.getByLabel('타이틀 팔레트', { exact: true }).selectOption({ label: '바다 남색' })
    const titleFont = page.getByLabel('타이틀 글꼴', { exact: true })
    await expect(titleFont).toHaveValue('gowunbatang', { timeout: 1600 })
    await expect(titleFont.locator('option')).toHaveCount(19)
    await page.getByLabel('타이틀 크기').fill('1.25')
    const titlePreview = page.getByRole('group', { name: '타이틀 미리보기' })
    await expect(titlePreview).toBeVisible()
    const titleArea = (await titlePreview.boundingBox())!
    const ribbonColor = () => titlePreview.locator('canvas').evaluate(node => {
      const canvas = node as HTMLCanvasElement
      const data = canvas.getContext('2d')!.getImageData(canvas.width * 0.57, canvas.height * 0.85, 1, 1).data
      return data[2] - data[0]
    })
    await expect.poll(ribbonColor).toBeGreaterThan(60)
    const originalType = await titlePreview.locator('canvas').evaluate(node => (node as HTMLCanvasElement).toDataURL())
    await titleFont.selectOption('gaegu')
    await expect.poll(async () => {
      if (await ribbonColor() <= 60) return false
      return await titlePreview.locator('canvas').evaluate(node => (node as HTMLCanvasElement).toDataURL()) !== originalType
    }).toBe(true)
    await page.mouse.move(titleArea.x + titleArea.width * 0.5, titleArea.y + titleArea.height * 0.85)
    await page.mouse.down()
    await page.mouse.move(titleArea.x + titleArea.width * 0.65, titleArea.y + titleArea.height * 0.73, { steps: 12 })
    await page.mouse.up()
    expect(await layoutProblems(page, '.illust-workspace')).toEqual([])
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'illust.png') })
    for (const [width, height] of [[1024, 768], [1280, 800]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size[0], size[1]), [width, height])
      await title.focus()
      await expect(title).toBeFocused()
      expect(await layoutProblems(page, '.illust-workspace')).toEqual([])
    }

    await page.getByRole('button', { name: '타이틀', exact: true }).focus()
    await page.keyboard.press(`${mod}+Shift+c`)
    await expect(page.getByRole('status')).toContainText('타이틀이 적용된 이미지를 클립보드에 복사했습니다')
    const copiedTitle = PNG.sync.read(Buffer.from(await app.evaluate(async ({ clipboard }) => {
      const item = (await clipboard.read()).find(entry => entry.types.includes('image/png'))!
      return [...new Uint8Array(await (await item.getType('image/png')).arrayBuffer())]
    })))
    await page.getByRole('button', { name: '최종 PNG 저장' }).click()
    await expect(page.getByRole('status')).toContainText('피사체_illust_result_title.png')
    const resultTitle = PNG.sync.read(await readFile(join(directory, '피사체_illust_result_title.png')))
    expect([resultTitle.width, resultTitle.height]).toEqual([1600, 1200])
    const titlePixel = (img: { width: number; data: Uint8Array }, px: number, py: number) =>
      [...img.data.subarray((py * img.width + px) * 4, (py * img.width + px) * 4 + 4)]
    const previewInk = await titlePreview.locator('canvas').evaluate(node => {
      const canvas = node as HTMLCanvasElement
      return [...canvas.getContext('2d')!.getImageData(canvas.width * 1200 / 1600, canvas.height * 875 / 1200, 1, 1).data]
    })
    expect(titlePixel(resultTitle, 1200, 875)).toEqual([31, 78, 121, 255])
    expect(titlePixel(resultTitle, 1200, 875)).toEqual(previewInk)
    expect(copiedTitle.data.equals(resultTitle.data)).toBe(true)
    expect(titlePixel(resultTitle, 100, 600)).toEqual(titlePixel(fitted, 100, 600))

    await titleSource.selectOption('composition')
    await expect(title).toHaveValue('')
    await expect(titleFont).toHaveValue('gowunbatang')
    await title.fill('오늘의 콜라주')
    await page.getByLabel('타이틀 템플릿', { exact: true }).selectOption('shield')
    await page.getByLabel('최종 형식', { exact: true }).selectOption('jpg')
    const saveJpg = page.getByRole('button', { name: '최종 JPG 저장' })
    await saveJpg.click()
    await expect(page.getByRole('status')).toContainText('피사체_illust_title.jpg')
    const jpgBytes = await readFile(join(directory, '피사체_illust_title.jpg'))
    const finalJpg = jpeg.decode(jpgBytes)
    expect([finalJpg.width, finalJpg.height]).toEqual([1600, 1600])
    expect(jpgBytes.includes(Buffer.from([69, 120, 105, 102, 0, 0]))).toBe(false)
    await saveJpg.click()
    await expect(page.getByRole('status')).toContainText('피사체_illust_title_1.jpg')
    await titleSource.selectOption({ index: 1 })
    expect(pageErrors).toEqual([])
    await expect(title).toHaveValue('카페 산책')
    await expect(titleFont).toHaveValue('gaegu')

    await title.fill('편집 복구 확인')
    await page.getByRole('button', { name: '변환', exact: true }).click()
    await page.getByRole('button', { name: '타이틀', exact: true }).click()
    await expect(title).toHaveValue('편집 복구 확인')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await close.getByRole('button', { name: '취소' }).click()
    await expect(close).toBeHidden()
    await expect(title).toHaveValue('편집 복구 확인')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    const closed = page.waitForEvent('close')
    await close.getByRole('button', { name: '저장', exact: true }).click()
    await closed
    const finalResult = jpeg.decode(await readFile(join(directory, '피사체_illust_result_title.jpg')))
    expect([finalResult.width, finalResult.height]).toEqual([1600, 1200])
    expect(pageErrors).toEqual([])
    expect(hash(await readFile(source))).toBe(hash(original))

  } finally { await closeApp(app) }
})
