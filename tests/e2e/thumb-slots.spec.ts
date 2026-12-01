import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { templateById } from '../../src/shared/thumb-templates'
import { fitInSlot, type TemplateSlot } from '../../src/shared/thumb-slots'
import { layoutProblems } from './layout-check'
import { killTree, removeDir, closeServer } from './process-cleanup'

// 누끼형 템플릿: offline, with the synthetic ORMBG model of cutout.spec.ts (alpha = brightness, white = subject).
// PHOTOKKUMI_SLOT_SHOTS=/dir saves screenshots (window size from PHOTOKKUMI_SLOT_SIZE, e.g. 760x580) for visual review.
const SHOTS = process.env.PHOTOKKUMI_SLOT_SHOTS ?? ''
const SIZE = (process.env.PHOTOKKUMI_SLOT_SIZE ?? '1180x820').split('x').map(Number)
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
test.beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'pk-e2e-slots-')) })
test.afterEach(async () => {
  for (const child of launched.values()) if (running(child)) killTree(child)
  launched.clear()
  if (server) { await closeServer(server); server = undefined }
  await removeDir(directory)
})

const center = (slot: TemplateSlot) => [Math.round(slot.x + slot.w / 2), Math.round(slot.y + slot.h / 2)]

// 누끼형 템플릿 8종은 주석 처리로 임시 숨김(thumb-templates.ts / ThumbPanel.tsx). 재활성화 시 skip 해제.
test.skip('누끼형 템플릿: 빈 자리 점선(저장 안 됨)·누끼 2개 자리 맞춤·템플릿 바꾸면 따라감·실행 취소', async () => {
  test.setTimeout(180_000)
  const trio = templateById('s-trio')!, vs = templateById('s-vs')!
  const model = makeSyntheticOrmbgOnnx()
  server = createServer((req, res) => {
    if (req.url !== '/ormbg.onnx') { res.writeHead(404); res.end(); return }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(model.length) }); res.end(model)
  })
  await new Promise<void>(done => server!.listen(0, '127.0.0.1', () => done()))
  const port = (server.address() as { port: number }).port
  const manifest = join(directory, 'ai-manifest.json')
  await writeFile(manifest, JSON.stringify({ ormbg: { url: `http://127.0.0.1:${port}/ormbg.onnx`, bytes: model.length, sha256: hash(model) } }))
  // Background: plain blue. Cutouts: a white square and a tall white bar on black (only bright pixels survive).
  const background = join(directory, '배경.png'), square = join(directory, '네모.png'), tall = join(directory, '세로.png'), outDir = join(directory, '결과')
  await mkdir(outDir)
  await writeFile(background, makePng(400, 400, () => [20, 40, 200, 255]))
  await writeFile(square, makePng(300, 300, (x, y) => x >= 100 && x < 200 && y >= 100 && y < 200 ? [255, 255, 255, 255] : [0, 0, 0, 255]))
  await writeFile(tall, makePng(300, 300, (x, y) => x >= 120 && x < 180 && y >= 60 && y < 240 ? [255, 255, 255, 255] : [0, 0, 0, 255]))

  const app = await electron.launch({ args: [resolve('out/main/index.js'), `--user-data-dir=${join(directory, 'profile')}`],
    env: { ...process.env, ELECTRON_RENDERER_URL: '', PHOTOKKUMI_DEFAULT_STICKERS: 'none', PHOTOKKUMI_AI_MODEL_MANIFEST: manifest } })
  launched.set(app, app.process())
  const errors: string[] = []
  try {
    const page: Page = await app.firstWindow()
    page.on('pageerror', error => errors.push(error.message))
    if (SHOTS) {
      await mkdir(SHOTS, { recursive: true })
      await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), SIZE)
    }
    const select = (paths: string[]) => app.evaluate(({ dialog }, chosen) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: chosen }) }, paths)
    const shot = async (name: string) => { if (SHOTS) { await delay(400); await page.screenshot({ path: join(SHOTS, `${SIZE.join('x')}-${name}`) }) } }
    await select([background]); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
    await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
    await page.getByRole('tab', { name: '썸네일 만들기' }).click()
    const saveThumb = page.getByRole('button', { name: '썸네일 저장' })
    await expect(saveThumb).toBeEnabled()

    // 누끼형 filter: 8 templates, the other kinds keep their own lists.
    await page.getByRole('radio', { name: '누끼형' }).click()
    await expect(page.getByRole('button', { name: /^템플릿: / })).toHaveCount(8)
    for (const wide of [false, true]) {
      if (wide) await page.evaluate(() => { const style = document.createElement('style'); style.id = 'wide'; style.textContent = '* { font-family: "Malgun Gothic", AppleGothic, sans-serif !important; }'; document.head.append(style) })
      await delay(150)
      expect(await layoutProblems(page, 'aside')).toEqual([])
      // The five kind buttons stay on one row.
      const tops = await page.getByRole('radiogroup', { name: '템플릿 종류' }).getByRole('radio').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top)))
      expect(new Set(tops).size).toBe(1)
      if (wide) { await shot('gallery-wide.png'); await page.evaluate(() => document.getElementById('wide')?.remove()) }
    }
    await page.getByRole('button', { name: '템플릿: 셋 겹쳐 놓기' }).click()
    const frame = page.getByTestId('canvas-frame')
    await expect(frame).toHaveAttribute('data-slot-hints', '3')
    await shot('gallery.png')

    // The template saved without any cutout: the reference for "placeholders are not in the file".
    await select([outDir]); await saveThumb.click()
    await expect(page.getByRole('status')).toContainText('썸네일 저장 완료 · 배경_thumb.jpg')

    // Clicking the placeholder's label opens 사진 누끼 넣기.
    const box = (await frame.boundingBox())!, scale = Number(await frame.getAttribute('data-scale'))
    const [px, py] = center(trio.slots![0])
    await page.mouse.click(box.x + px * scale, box.y + py * scale)
    const dialog = page.getByRole('dialog', { name: '사진 누끼 넣기' })
    await expect(dialog).toBeVisible()
    await select([square, tall]); await dialog.getByRole('button', { name: '＋ 사진 열기' }).click()
    await expect(dialog.getByRole('button', { name: '누끼 사진: 네모.png' })).toHaveAttribute('aria-pressed', 'true')
    await expect(dialog.getByRole('button', { name: '누끼 사진: 세로.png' })).toHaveAttribute('aria-pressed', 'true')
    await dialog.getByRole('button', { name: /AI 모델 다운로드/ }).click()
    await dialog.getByRole('button', { name: '누끼 만들기 (2장)' }).click()
    await dialog.getByRole('button', { name: '썸네일에 넣기 (2개)' }).click({ timeout: 60_000 })
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('status')).toContainText('누끼 2개를 넣었습니다. 2개는 누끼 자리에 맞췄습니다.')
    await expect(frame).toHaveAttribute('data-slot-hints', '1')
    await page.getByRole('tab', { name: '템플릿', exact: true }).click()
    await shot('filled.png')

    await saveThumb.click()
    await expect(page.getByRole('status')).toContainText('썸네일 저장 완료 · 배경_thumb_1.jpg')
    const empty = jpeg.decode(await readFile(join(outDir, '배경_thumb.jpg')))
    const filled = jpeg.decode(await readFile(join(outDir, '배경_thumb_1.jpg')))
    expect([filled.width, filled.height]).toEqual([1080, 1080])
    const at = (image: { data: Uint8Array }, x: number, y: number) => [...image.data.subarray((y * 1080 + x) * 4, (y * 1080 + x) * 4 + 3)]
    const white = (pixel: number[]) => pixel.every(value => value > 235)
    const same = (a: number[], b: number[]) => a.every((value, index) => Math.abs(value - b[index]) <= 6)
    // Slot 1 holds the square (fitted to the slot's width, bottom-aligned), slot 2 the tall bar (fitted to its height).
    const first = fitInSlot({ width: 1, height: 1 }, trio.slots![0]), second = fitInSlot({ width: 1, height: 2.6 }, trio.slots![1])
    expect(white(at(filled, Math.round(first.x), Math.round(first.y)))).toBe(true)
    expect(white(at(filled, Math.round(first.x), Math.round(first.y + first.height / 2 - 12)))).toBe(true)
    expect(white(at(filled, Math.round(second.x), Math.round(second.y)))).toBe(true)
    for (const [x, y] of [[first.x, first.y], [second.x, second.y]]) expect(white(at(empty, Math.round(x), Math.round(y)))).toBe(false)
    // Above the square, still inside slot 1, the background is untouched (the cutout kept its ratio inside the box).
    expect(same(at(filled, Math.round(first.x), trio.slots![0].y + 40), at(empty, Math.round(first.x), trio.slots![0].y + 40))).toBe(true)
    // The empty third slot: no placeholder pixels, exactly like the file saved without cutouts.
    const [ex, ey] = center(trio.slots![2])
    for (const [x, y] of [[ex, ey], [trio.slots![2].x + 6, trio.slots![2].y + 30], [ex, trio.slots![2].y + trio.slots![2].h - 8]]) expect(same(at(filled, x, y), at(empty, x, y))).toBe(true)

    // Switching to a two-slot template moves both cutouts into its slots; undo puts everything back.
    await page.getByRole('radio', { name: '누끼형' }).click()
    await page.getByRole('button', { name: '템플릿: 둘 나란히 비교' }).click()
    await expect(page.getByRole('status')).toContainText('누끼 2개를 자리에 맞췄습니다.')
    await expect(frame).toHaveAttribute('data-slot-hints', '0')
    await shot('switched.png')
    await saveThumb.click()
    await expect(page.getByRole('status')).toContainText('썸네일 저장 완료 · 배경_thumb_2.jpg')
    const switched = jpeg.decode(await readFile(join(outDir, '배경_thumb_2.jpg')))
    for (const slot of vs.slots!) expect(white(at(switched, ...(center(slot) as [number, number])))).toBe(true)
    expect(white(at(switched, Math.round(first.x), Math.round(first.y + first.height / 2 - 12)))).toBe(false)

    await page.getByRole('button', { name: '실행 취소' }).click()
    await expect(page.getByRole('button', { name: '템플릿: 셋 겹쳐 놓기' })).toHaveAttribute('aria-pressed', 'true')
    await expect(frame).toHaveAttribute('data-slot-hints', '1')
    await saveThumb.click()
    await expect(page.getByRole('status')).toContainText('썸네일 저장 완료 · 배경_thumb_3.jpg')
    const undone = jpeg.decode(await readFile(join(outDir, '배경_thumb_3.jpg')))
    for (const [x, y] of [[first.x, first.y], [second.x, second.y], [ex, ey]]) expect(same(at(undone, Math.round(x), Math.round(y)), at(filled, Math.round(x), Math.round(y)))).toBe(true)
    if (SHOTS) {
      // Every 누끼형 template with the two cutouts, for visual review.
      for (const name of ['제품 하나 크게', '둘 나란히 비교', '셋 겹쳐 놓기', '음식 + 큰 글자', '인물 + 말풍선', '왼쪽 글 + 오른쪽 누끼', '아래 줄지어 3개', '원형 배지 + 누끼']) {
        await page.getByRole('button', { name: `템플릿: ${name}` }).click()
        await expect(page.getByRole('button', { name: `템플릿: ${name}` })).toHaveAttribute('aria-pressed', 'true')
        await delay(1500)
        await frame.screenshot({ path: join(SHOTS, `${SIZE.join('x')}-template-${name.replace(/[^\p{L}\p{N}]+/gu, '_')}.png`) })
      }
    }
    // A non-slot template drops the slots: no placeholders, the cutouts stay where they are.
    await page.getByRole('radio', { name: '전체' }).click()
    await page.getByRole('button', { name: '템플릿: 큰 원' }).click()
    await expect(frame).toHaveAttribute('data-slot-hints', '0')
    expect(errors).toEqual([])
  } finally { await closeApp(app) }
})
