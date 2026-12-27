import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import { killTree, removeDir } from './process-cleanup'

let app: ElectronApplication
let page: Page
let directory: string
let source: string
let stickerPath: string
const errors: string[] = []
// Every Electron launched by this worker; force-killed if the worker exits early (failure, timeout, Ctrl+C).
// The child process is kept at launch: Playwright's app.process() returns undefined once the app is closed.
const launched = new Map<ElectronApplication, ChildProcess>()
const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null
process.once('exit', () => { for (const child of launched.values()) if (running(child)) killTree(child) })
async function launchApp(extraArgs: string[] = [], extraEnv: Record<string, string> = {}) {
  const target = await electron.launch({ args: [resolve('out/main/index.js'), `--user-data-dir=${join(directory, 'profile')}`, ...extraArgs], env: { ...process.env, ELECTRON_RENDERER_URL: '', PHOTOKKUMI_DEFAULT_STICKERS: 'none', ...extraEnv } })
  launched.set(target, target.process())
  return target
}
const delay = (ms: number) => new Promise<void>(done => setTimeout(done, ms))
// app.close() has hung before; fall back to killing the main process so no window outlives the test.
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
async function settings() {
  const toggle = page.getByRole('button', { name: /^저장 설정/ })
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
}
/** The numeric placement fields are folded by default; open them once (the choice persists). */
async function openFields() {
  const toggle = page.getByRole('button', { name: '위치·크기 숫자로 조정', exact: true })
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
}
const placementFields = ['중심 X', '중심 Y', '스티커 너비', '영역 너비', '영역 높이', '회전']
async function field(name: string, value: number) { if (placementFields.includes(name)) await openFields(); await page.getByRole('spinbutton', { name, exact: true }).fill(String(value)) }
async function value(name: string) { if (placementFields.includes(name)) await openFields(); return Number(await page.getByRole('spinbutton', { name, exact: true }).inputValue()) }
async function output(name = '한글 사진_kkumi.png') { return PNG.sync.read(await readFile(join(directory, name))) }
function pixel(image: PNG, x: number, y: number) { return [...image.data.subarray((image.width * y + x) * 4, (image.width * y + x) * 4 + 4)] }
/** Saves in place (no move) with Ctrl/Cmd+S once saving is allowed. */
async function saveKey() {
  await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
  // The shortcut is ignored while a dialog (close/switch confirmation) is still open.
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+s')
}
async function save() {
  await select(directory)
  await saveKey()
  await expect(page.getByRole('status')).toContainText('저장 완료')
}
async function openManager() {
  await page.getByRole('button', { name: '스티커 관리', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '스티커 관리', exact: true })).toBeVisible()
}
async function closeManager() {
  await page.getByRole('button', { name: '관리 닫기', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '스티커 관리', exact: true })).not.toBeVisible()
}
async function register(paths: string | string[] | null) {
  await select(paths); await openManager()
  await page.getByRole('button', { name: 'PNG 등록', exact: true }).click()
  await expect(page.getByRole('button', { name: 'PNG 등록', exact: true })).toBeEnabled()
  await closeManager()
}
async function load() {
  await select(source); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
  await register(stickerPath)
  await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  await openFields()
  await expect(page.getByRole('spinbutton', { name: '스티커 너비' })).toBeVisible()
}
async function failNextOutput() {
  await app.evaluate(() => {
    const fs = process.getBuiltinModule('node:fs/promises') as typeof import('node:fs/promises')
    const link = fs.link.bind(fs)
    let fail = true
    fs.link = async (...args: Parameters<typeof fs.link>) => {
      if (fail && /_kkumi(?:_\d+)?\.(png|jpg)$/.test(String(args[1]))) { fail = false; throw Object.assign(new Error('output denied'), { code: 'EIO' }) }
      return link(...args)
    }
  })
}

test.beforeEach(async () => {
  errors.length = 0
  directory = await mkdtemp(join(tmpdir(), 'photokkumi-e2e-'))
  source = join(directory, '한글 사진.png'); stickerPath = join(directory, '투명 스티커.png')
  await writeFile(source, makePng(1200, 800, () => [20, 40, 200, 255]))
  await writeFile(stickerPath, makePng(80, 40, (x, y) => y >= 30 ? [0, 0, 0, 0] : x < 40 ? [255, 0, 0, 255] : [0, 255, 0, 255]))
  const factor = test.info().project.metadata.deviceScaleFactor
  const scaleArgs = typeof factor === 'number' ? [`--force-device-scale-factor=${factor}`] : []
  app = await launchApp(scaleArgs)
  page = await app.firstWindow()
  page.on('pageerror', error => errors.push(error.message))
  // The title is hidden below 960px (small CI screens at 200%), so wait for a control that is always shown.
  await expect(page.getByRole('button', { name: '사진 열기', exact: true })).toBeVisible()
  if (typeof factor === 'number') expect(await page.evaluate(() => window.devicePixelRatio)).toBe(factor)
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

test('실제 마우스 이동·비율 유지 크기·회전 핸들, 원본 좌표 합성과 SHA-256', async () => {
  const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
  const original = hash(await readFile(source)); const stickerHash = hash(await readFile(stickerPath))
  await load()
  const frame = page.getByTestId('canvas-frame')
  const box = (await frame.boundingBox())!
  const scale = Number(await frame.getAttribute('data-scale'))
  expect(scale).toBeLessThan(1)
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    await page.mouse.move(box.x + x * scale, box.y + y * scale)
    await page.mouse.down()
    await page.mouse.move(box.x + (x + dx) * scale, box.y + (y + dy) * scale, { steps: 12 })
    await page.mouse.up()
  }
  await drag(580, 390, 80, 40)
  await expect.poll(async () => Math.abs(await value('중심 X') - 680)).toBeLessThan(2 / scale)
  await expect.poll(async () => Math.abs(await value('중심 Y') - 440)).toBeLessThan(2 / scale)
  await drag(await value('중심 X') + 40, await value('중심 Y') + 20, 40, 20)
  expect(await value('스티커 너비')).toBeGreaterThan(100)
  // Rotation handle is 50 CSS pixels above the top edge.
  const cx = await value('중심 X'); const cy = await value('중심 Y'); const width = await value('스티커 너비')
  const radius = width / 4 * scale + 50
  await page.mouse.move(box.x + cx * scale, box.y + cy * scale - radius)
  await page.mouse.down()
  await page.mouse.move(box.x + cx * scale + radius, box.y + cy * scale, { steps: 15 })
  await page.mouse.up()
  expect(Math.abs(await value('회전'))).toBeGreaterThan(40)

  await field('중심 X', 400); await field('중심 Y', 300); await field('스티커 너비', 160); await field('회전', 90)
  // Read only the photo/sticker layer, excluding Transformer UI. Include a border
  // location so sampling the overlay again cannot silently pass this regression.
  const samples = [[420, 270], [420, 330], [370, 300], [20, 20], [360, 300]]
  const readPreview = () => page.getByTestId('photo-content').evaluate((element, points) => {
    const canvas = element as HTMLCanvasElement
    const ctx = canvas.getContext('2d')!
    const ratioX = canvas.width / 1200
    const ratioY = canvas.height / 800
    return points.map(([x, y]) => [...ctx.getImageData(Math.floor(x * ratioX), Math.floor(y * ratioY), 1, 1).data])
  }, samples)
  await save()
  const image = await output()
  expect([image.width, image.height]).toEqual([1200, 800])
  expect(pixel(image, 420, 270)).toEqual([255, 0, 0, 255])
  expect(pixel(image, 420, 330)).toEqual([0, 255, 0, 255])
  expect(pixel(image, 370, 300)).toEqual([20, 40, 200, 255])
  expect(pixel(image, 360, 300)).toEqual([20, 40, 200, 255])
  // Input action completion does not mean Konva's next animation frame has painted.
  await expect.poll(readPreview).toEqual(samples.map(([x, y]) => pixel(image, x, y)))
  expect(hash(await readFile(source))).toBe(original)
  expect(hash(await readFile(stickerPath))).toBe(stickerHash)
  await page.screenshot({ path: 'test-results/stage-a-editor.png' })
  // Clip the portion outside the photo and keep existing output intact.
  const first = await readFile(join(directory, '한글 사진_kkumi.png'))
  await field('회전', 0); await field('중심 X', 0); await field('중심 Y', 0)
  await save()
  const clipped = await output('한글 사진_kkumi_1.png')
  expect(pixel(clipped, 20, 5)).toEqual([0, 255, 0, 255])
  expect(pixel(clipped, 100, 5)).toEqual([20, 40, 200, 255])
  expect(await readFile(join(directory, '한글 사진_kkumi.png'))).toEqual(first)
})

test('저장 실패·취소와 스티커 선택 취소가 편집을 보존하고 재시도된다', async () => {
  await load(); await field('회전', 35)
  await register(null)
  await expect(page.getByRole('spinbutton', { name: '회전', exact: true })).toHaveValue('35')
  await select(null); await saveKey()
  await expect(page.getByRole('status')).toContainText('취소')
  expect((await readdir(directory)).filter(x => x.includes('_kkumi'))).toEqual([])
  await select(join(directory, 'missing', 'directory'))
  await saveKey()
  await expect(page.getByRole('alert')).toContainText('저장하지 못했습니다')
  await expect(page.getByRole('spinbutton', { name: '회전', exact: true })).toHaveValue('35')
  await save()
  await field('회전', 50)
  await expect(page.locator('.canvas-info')).toContainText('수정됨')
})

test('안전한 창 설정·IPC 거부·잘못된 이미지 거부', async () => {
  const prefs = await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents as unknown as { getLastWebPreferences(): { sandbox: boolean; contextIsolation: boolean; nodeIntegration: boolean } }
    const p = contents.getLastWebPreferences()
    return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration }
  })
  expect(prefs).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false })
  expect(await page.evaluate(() => Object.keys(window.photokkumi).sort())).toEqual(['addEmoticons', 'addMakerStickers', 'aiModelStatus', 'backupLibrary', 'cancelAiModelDownload', 'cancelGif', 'cancelStudioDownload', 'cancelStudioRun', 'checkForUpdate', 'chooseGifTool', 'chooseOutputFolder', 'choosePhotoFolder', 'choosePhotos', 'choosePicture', 'copyImage', 'createGif', 'deleteAiModel', 'deleteEmoticon', 'deleteSticker', 'deleteStudio', 'downloadAiModel', 'downloadStudio', 'downloadUpdate', 'exportMp4', 'extractVideoFrame', 'getOutputFolder', 'getOutputSettings', 'getUpdateState', 'gifToolStatus', 'importCollagePhoto', 'importDroppedFiles', 'importDroppedStickers', 'importStickers', 'installUpdate', 'listEmoticons', 'listStickers', 'loadVideo', 'locateGifTool', 'onAiModelProgress', 'onCloseRequested', 'onGifProgress', 'onPhotoProgress', 'onStudioDownloadProgress', 'onStudioRunProgress', 'onUpdateState', 'openVideo', 'pastePhoto', 'prefetchPhotos', 'readEmoticon', 'readPhoto', 'removePhoto', 'resolveClose', 'restoreLibrary', 'runStudio', 'saveCollage', 'saveIllust', 'saveImage', 'saveInfoCard', 'saveMakerStickers', 'savePhotoGif', 'saveThumbnail', 'setStickerReferences', 'studioStatus', 'trackFrames', 'updateEmoticon', 'updateOutputSettings', 'updateSticker', 'useSticker'])
  expect(await page.evaluate(() => typeof (window as unknown as { require?: unknown }).require)).toBe('undefined')
  const invalid = await page.evaluate(() => window.photokkumi.saveImage({ photoId: '../../anything', png: new Uint8Array(), output: { format: 'png', resizeEnabled: false, resizeBasis: 'width', landscapeSize: 1600, portraitSize: 900, preventUpscale: true, quality: 100 } }))
  expect(invalid.ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.resolveClose({ requestId: 'forged', action: 'close' }))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.importDroppedFiles([new File(['x'], '/etc/passwd')]))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.importDroppedStickers([new File(['x'], '/etc/passwd')]))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.removePhoto('../../anything'))).ok).toBe(false)
  // Illustration output accepts only a filename and a decoded PNG of the canvas size.
  const smallPng = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1; canvas.height = 1
    return Array.from(atob(canvas.toDataURL('image/png').split(',')[1]), char => char.charCodeAt(0))
  })
  expect(await page.evaluate(png => window.photokkumi.saveIllust({ sourceName: '../photo.png', png: new Uint8Array(png) }), smallPng))
    .toEqual({ ok: false, error: '유효하지 않은 저장 요청입니다.' })
  expect(await page.evaluate(png => window.photokkumi.saveIllust({ sourceName: 'photo.png', png: new Uint8Array(png) }), smallPng))
    .toEqual({ ok: false, error: '지원하지 않는 그림 크기입니다.' })
  expect(await page.evaluate(png => window.photokkumi.saveIllust({
    sourceName: 'photo.png', kind: 'title', format: 'webp' as never, png: new Uint8Array(png)
  }), smallPng)).toEqual({ ok: false, error: '유효하지 않은 저장 요청입니다.' })
  // Sticker maker: malformed requests and non-PNG bytes are refused before any dialog or file write.
  expect((await page.evaluate(() => window.photokkumi.saveMakerStickers({ items: [{ name: '../x', png: [1, 2] as unknown as Uint8Array }], category: '' }))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.addMakerStickers({ items: [{ name: 'x', png: new TextEncoder().encode('<svg/>') }], category: '공정위' }))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.saveMakerStickers({ items: [{ name: 'x', png: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]) }], category: '' }))).ok).toBe(false)
  // Emoticon store IPC: path traversal, unknown IDs, and malformed payloads are refused.
  expect((await page.evaluate(() => window.photokkumi.readEmoticon('../../etc/passwd'))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.readEmoticon('0f8fad5b-d9cb-469f-a165-70867728950e'))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.deleteEmoticon('../../etc/passwd'))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.deleteEmoticon('0f8fad5b-d9cb-469f-a165-70867728950e'))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.addEmoticons([]))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.addEmoticons([{ name: 'x', png: new TextEncoder().encode('<svg/>') }]))).ok).toBe(false)
  // Clipboard copy: empty, wrong type, SVG, JPEG, and corrupt PNG payloads are refused.
  expect((await page.evaluate(() => window.photokkumi.copyImage(new Uint8Array()))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.copyImage('png' as unknown as Uint8Array))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.copyImage(new TextEncoder().encode('<svg/>')))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.copyImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.copyImage(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0])))).ok).toBe(false)
  // Auto-update is off outside a packaged Windows build; the version label stays, actions are refused.
  const version = (JSON.parse(await readFile(resolve('package.json'), 'utf8')) as { version: string }).version
  await expect(page.getByRole('button', { name: `v${version}`, exact: true })).toBeDisabled()
  expect((await page.evaluate(() => window.photokkumi.downloadUpdate())).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.installUpdate())).ok).toBe(false)
  // Forged state pushes are dropped by the preload; valid ones render the notice.
  const push = (state: unknown) => app.evaluate(({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].webContents.send('update:state', value), state)
  await push({ status: 'available', current: version, version: '<img src=x>' })
  await expect(page.getByRole('group', { name: '업데이트' }).getByRole('button', { name: '업데이트', exact: true })).toHaveCount(0)
  await push({ status: 'available', current: version, version: '9.9.9' })
  await expect(page.getByText('새 버전 9.9.9')).toBeVisible()
  await page.getByRole('button', { name: '나중에', exact: true }).click()
  await expect(page.getByText('새 버전 9.9.9')).toHaveCount(0)
  await push({ status: 'ready', current: version, version: '9.9.9' })
  await expect(page.getByRole('button', { name: '다시 시작해서 설치', exact: true })).toBeVisible()
  expect((await page.evaluate(() => window.photokkumi.loadVideo('../../etc/passwd'))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.loadVideo('00000000-0000-4000-8000-000000000000'))).ok).toBe(false)
  // Analysis frames: numbers only, at most 600 s; unknown videos are refused.
  for (const range of [[0, 1e9], [-1, 2], [2, 1], [0, Number.NaN]]) expect(await page.evaluate(([start, end]) => window.photokkumi.trackFrames('00000000-0000-4000-8000-000000000000', start, end), range)).toEqual({ ok: false, error: '유효하지 않은 GIF 요청입니다.' })
  expect((await page.evaluate(() => window.photokkumi.trackFrames('00000000-0000-4000-8000-000000000000', 0, 1))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.createGif('00000000-0000-4000-8000-000000000000', { start: 0, end: 1, width: 480, fps: 12 }, null))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.createGif('00000000-0000-4000-8000-000000000000', { start: 0, end: 1, width: 4800, fps: 12 }, null))).ok).toBe(false)
  // Overlays: masks must match the regions, PNGs stay within limits; checked before the video ID is even looked up.
  expect(await page.evaluate(() => window.photokkumi.exportMp4('00000000-0000-4000-8000-000000000000', { start: 0, end: 1, width: 0, audio: true },
    { regions: [{ x: 10, y: 10, width: 20, height: 20, rotation: 0, style: 'blur', strength: 50, shape: 'ellipse' }], masks: [], layer: null, stickers: [] }))).toEqual({ ok: false, error: '유효하지 않은 GIF 요청입니다.' })
  expect(await page.evaluate(() => window.photokkumi.exportMp4('00000000-0000-4000-8000-000000000000', { start: 0, end: 1, width: 0, audio: true },
    { regions: [], masks: [], layer: new Uint8Array(65 * 1024 * 1024), stickers: [] }))).toEqual({ ok: false, error: '유효하지 않은 GIF 요청입니다.' })
  // Moving stickers: at most 16, each an image and a motion only.
  expect(await page.evaluate(() => window.photokkumi.exportMp4('00000000-0000-4000-8000-000000000000', { start: 0, end: 1, width: 0, audio: true },
    { regions: [], masks: [], layer: null, stickers: Array.from({ length: 17 }, () => ({ image: new Uint8Array(8), motion: { keys: [{ t: 0, x: 1, y: 1, width: 1, height: 1, rotation: 0 }], from: 0, to: 1 } })) }))).toEqual({ ok: false, error: '유효하지 않은 GIF 요청입니다.' })
  expect(await page.evaluate(() => window.photokkumi.exportMp4('00000000-0000-4000-8000-000000000000', { start: 0, end: 1, width: 0, audio: true },
    { regions: [], masks: [], layer: null, stickers: [{ image: new Uint8Array(8), motion: { keys: [] as never[], from: 0, to: 1 }, path: '/etc/passwd' } as never] }))).toEqual({ ok: false, error: '유효하지 않은 GIF 요청입니다.' })
  expect((await page.evaluate(() => window.photokkumi.removePhoto('00000000-0000-4000-8000-000000000000'))).ok).toBe(false)
  const corrupt = join(directory, 'corrupt.png'); await writeFile(corrupt, '<svg/>')
  await select(corrupt); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('button', { name: '사진 열기', exact: true })).toBeEnabled()
  await load()
  const rejected = await page.evaluate(() => window.photokkumi.saveImage({ photoId: '00000000-0000-0000-0000-000000000000', png: new Uint8Array([137]), output: { format: 'png', resizeEnabled: false, resizeBasis: 'width', landscapeSize: 1600, portraitSize: 900, preventUpscale: true, quality: 100 } }))
  expect(rejected.ok).toBe(false)
  expect(await app.evaluate(async ({ net }) => (await net.fetch('app://bundle/../../package.json')).status)).toBe(403)
  // Face finder: the page may compile WebAssembly and read its own files, nothing more (no JS eval, no other origin).
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
  expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'"); expect(csp).toContain("connect-src 'self'"); expect(csp).not.toContain("'unsafe-eval'")
  const violation = await page.evaluate(() => new Promise<string>(resolve => {
    document.addEventListener('securitypolicyviolation', event => resolve(event.effectiveDirective), { once: true })
    void fetch('https://example.com/').catch(() => undefined)
  }))
  expect(violation).toBe('connect-src')
  // Scripts (and so workers) carry the same limits; the model and runtime are served only from their own folders.
  const worker = (await readdir(resolve('out/renderer/assets'))).find(name => name.startsWith('face-worker-'))!
  const served = await app.evaluate(async ({ net }, name) => {
    const script = await net.fetch(`app://bundle/assets/${name}`), model = await net.fetch('app://bundle/models/yunet/yunet.onnx')
    return [script.headers.get('content-security-policy'), model.status, model.headers.get('content-type'), (await net.fetch('app://bundle/models/yunet/LICENSE')).status]
  }, worker)
  expect(served).toEqual(["default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'", 200, 'application/octet-stream', 403])
})

test('EXIF 회전 JPG를 한 번만 회전하고 메타데이터 없이 저장한다', async () => {
  const image = new PNG({ width: 60, height: 40 })
  for (let y = 0; y < 40; y++) for (let x = 0; x < 60; x++) image.data.set(x < 30 ? [255, 0, 0, 255] : [0, 255, 0, 255], (y * 60 + x) * 4)
  const encoded = jpeg.encode(image, 100).data
  // Minimal TIFF IFD with orientation=6 (90° clockwise).
  const exif = Buffer.from('45786966000049492a0008000000010012010300010000000600000000000000', 'hex')
  const header = Buffer.alloc(4); header[0] = 255; header[1] = 225; header.writeUInt16BE(exif.length + 2, 2)
  source = join(directory, '방향.jpg')
  await writeFile(source, Buffer.concat([encoded.subarray(0, 2), header, exif, encoded.subarray(2)]))
  await select(source); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
  await expect.poll(() => page.locator('.photo-item img').evaluate(image => [(image as HTMLImageElement).naturalWidth, (image as HTMLImageElement).naturalHeight])).toEqual([40, 60])
  await save()
  const result = await output('방향_kkumi.png')
  expect([result.width, result.height]).toEqual([40, 60])
  expect(pixel(result, 20, 10)[0]).toBeGreaterThan(245)
  expect(pixel(result, 20, 50)[1]).toBeGreaterThan(245)
  const bytes = await readFile(join(directory, '방향_kkumi.png'))
  expect(bytes.includes(Buffer.from('eXIf'))).toBe(false)
  expect(bytes.includes(Buffer.from('Exif'))).toBe(false)
  await settings(); await page.getByRole('combobox', { name: '출력 형식', exact: true }).selectOption('jpg')
  await settings(); await page.getByRole('checkbox', { name: '블로그 크기로 리사이즈', exact: true }).check()
  await settings(); await field('세로 사진 길이', 20)
  await select(directory); await saveKey()
  await expect(page.getByRole('status')).toContainText('저장 완료')
  const jpgBytes = await readFile(join(directory, '방향_kkumi.jpg'))
  const resized = jpeg.decode(jpgBytes)
  expect([resized.width, resized.height]).toEqual([20, 30])
  expect(pixel(resized as unknown as PNG, 10, 5)[0]).toBeGreaterThan(230)
  expect(pixel(resized as unknown as PNG, 10, 25)[1]).toBeGreaterThan(230)
  expect(jpgBytes.includes(Buffer.from('Exif'))).toBe(false)
})

test('HEIC: 아이폰 사진을 열어 원본 그대로 두고 저장하며, Display P3 색을 보정하고 큰 사진은 1,600만 화소로 줄인다', async () => {
  const fixture = (name: string) => readFile(resolve('tests/fixtures', name))
  const srgb = join(directory, '아이폰.HEIC'), p3 = join(directory, 'p3.heic'), big = join(directory, '큰 사진.heic')
  await writeFile(srgb, await fixture('quad-srgb.heic')); await writeFile(p3, await fixture('quad-p3.heic')); await writeFile(big, await fixture('quad-24mp.heic'))
  const hash = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex')
  const before = await Promise.all([srgb, p3, big].map(hash))
  await select([srgb, p3, big]); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: '사진 1: 아이폰.HEIC', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: /^사진 \d+:/ })).toHaveCount(3)
  await expect(page.getByRole('status')).toContainText('사진 3장 추가')
  const cache = join(directory, 'profile', 'converted')
  expect(await readdir(cache)).toHaveLength(3)
  const near = (actual: number[], expected: number[], tolerance = 10) => expected.forEach((value, index) => expect(Math.abs(actual[index] - value), `${actual} ≈ ${expected}`).toBeLessThanOrEqual(tolerance))

  await save()
  const plain = await output('아이폰_kkumi.png')
  expect([plain.width, plain.height]).toEqual([96, 64])
  near(pixel(plain, 10, 10), [200, 60, 60, 255]); near(pixel(plain, 80, 10), [60, 180, 60, 255])
  near(pixel(plain, 10, 50), [60, 60, 200, 255]); near(pixel(plain, 80, 50), [128, 128, 128, 255])

  // The same numbers tagged Display P3 are more saturated once converted to sRGB (red ≈ 218, 42, 52).
  await page.getByRole('button', { name: '사진 2: p3.heic', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('p3.heic · 편집 중')
  await save()
  const wide = await output('p3_kkumi.png')
  expect(pixel(wide, 10, 10)[0]).toBeGreaterThanOrEqual(210)
  expect(pixel(wide, 10, 10)[1]).toBeLessThanOrEqual(52)

  await page.getByRole('button', { name: '사진 3: 큰 사진.heic', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('큰 사진.heic · 편집 중')
  await save()
  const large = await output('큰 사진_kkumi.png')
  expect([large.width, large.height]).toEqual([4618, 3464])
  near(pixel(large, 100, 100), [200, 60, 60, 255]); near(pixel(large, 4500, 3400), [128, 128, 128, 255])

  expect(await Promise.all([srgb, p3, big].map(hash))).toEqual(before)
  await page.getByRole('button', { name: 'p3.heic 목록에서 제거', exact: true }).click()
  await expect.poll(async () => (await readdir(cache)).length).toBe(2)
  await app.close()
  await expect.poll(async () => readdir(cache).then(() => 'exists', () => 'gone')).toBe('gone')
})

test('HEIC 내장 썸네일: 워커 풀로 빠르게 목록을 열고 열 때 변환하며 잘못된 prefetch IPC를 거부한다', async () => {
  const bytes = await readFile(resolve('tests/fixtures', 'quad-thumb.heic'))
  const files = await Promise.all([1, 2, 3, 4].map(async n => {
    const file = join(directory, `아이폰_${n}.heic`)
    await writeFile(file, bytes)
    return file
  }))
  await select(files)
  await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: '사진 1: 아이폰_1.heic', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: /^사진 \d+:/ })).toHaveCount(4)

  // Embedded thumbnail of orientation=6 HEIC must already be portrait (height > width).
  const thumbDims = await page.locator('.photo-item img').last().evaluate(img => [(img as HTMLImageElement).naturalWidth, (img as HTMLImageElement).naturalHeight])
  expect(thumbDims[1]).toBeGreaterThan(thumbDims[0])

  // Open photo 4 (not prefetched yet when photo 1 is active) -> converts on demand and saves oriented 480x640 pixels.
  await page.getByRole('button', { name: '사진 4: 아이폰_4.heic', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('아이폰_4.heic · 편집 중')
  await save()
  const saved = await output('아이폰_4_kkumi.png')
  expect([saved.width, saved.height]).toEqual([480, 640])
  expect(pixel(saved, 20, 20)[2]).toBeGreaterThan(190)   // TL blue
  expect(pixel(saved, 460, 20)[0]).toBeGreaterThan(190)  // TR red
  expect(pixel(saved, 460, 620)[1]).toBeGreaterThan(160) // BR green

  // Invalid prefetch IPC arguments must be rejected by main.
  const badId = await page.evaluate(() => window.photokkumi.prefetchPhotos(['../evil']))
  expect(badId.ok).toBe(false)
  const tooMany = await page.evaluate(() => window.photokkumi.prefetchPhotos([
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000003',
    '00000000-0000-4000-8000-000000000004'
  ]))
  expect(tooMany.ok).toBe(false)
})

test('큰 사진(JPG·PNG): 16MP 초과는 작업용 사본으로 축소·방향 1회 적용·알파 보존하고 50MP 초과는 거부한다', async () => {
  const bigJpg = join(directory, '폰사진.jpg')
  const bigPng = join(directory, '투명큰사진.png')
  const hugeJpg = join(directory, '초대형.jpg')
  // Generate large test images at runtime in the temp directory (never committed as fixtures).
  await app.evaluate(async ({ nativeImage }, paths) => {
    const fs = process.getBuiltinModule('node:fs/promises') as typeof import('node:fs/promises')
    // 5000x4000 (20MP) BGRA: left half red (R=220,G=40,B=40), right half green (R=40,G=200,B=40).
    const w1 = 5000, h1 = 4000
    const buf1 = Buffer.alloc(w1 * h1 * 4)
    const row1 = Buffer.alloc(w1 * 4)
    for (let x = 0; x < w1; x++) {
      const o = x * 4
      if (x < w1 / 2) { row1[o] = 40; row1[o + 1] = 40; row1[o + 2] = 220; row1[o + 3] = 255 }
      else { row1[o] = 40; row1[o + 1] = 200; row1[o + 2] = 40; row1[o + 3] = 255 }
    }
    for (let y = 0; y < h1; y++) row1.copy(buf1, y * w1 * 4)
    const encodedJpg = nativeImage.createFromBitmap(buf1, { width: w1, height: h1 }).toJPEG(95)
    // Inject EXIF APP1 with orientation=6 (90° CW -> portrait 4000x5000, top red / bottom green).
    const exif = Buffer.from('45786966000049492a0008000000010012010300010000000600000000000000', 'hex')
    const app1 = Buffer.alloc(4); app1[0] = 0xff; app1[1] = 0xe1; app1.writeUInt16BE(exif.length + 2, 2)
    await fs.writeFile(paths.bigJpg, Buffer.concat([encodedJpg.subarray(0, 2), app1, exif, encodedJpg.subarray(2)]))

    // 5712x4284 (24.5MP) PNG with alpha: left half opaque blue, right half fully transparent.
    const w2 = 5712, h2 = 4284
    const buf2 = Buffer.alloc(w2 * h2 * 4)
    const row2 = Buffer.alloc(w2 * 4)
    for (let x = 0; x < w2 / 2; x++) {
      const o = x * 4
      row2[o] = 220; row2[o + 1] = 80; row2[o + 2] = 40; row2[o + 3] = 255
    }
    for (let y = 0; y < h2; y++) row2.copy(buf2, y * w2 * 4)
    await fs.writeFile(paths.bigPng, nativeImage.createFromBitmap(buf2, { width: w2, height: h2 }).toPNG())

    // 8000x7000 (56MP > 50MP) minimal JPEG header to verify 50MP rejection without huge allocation.
    const jfif = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00])
    const sof0 = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, (7000 >> 8) & 0xff, 7000 & 0xff, (8000 >> 8) & 0xff, 8000 & 0xff, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01])
    await fs.writeFile(paths.hugeJpg, Buffer.concat([jfif, sof0, Buffer.from([0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00, 0xff, 0xd9])]))
  }, { bigJpg, bigPng, hugeJpg })

  const hash = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex')
  const before = await Promise.all([bigJpg, bigPng].map(hash))

  await select([bigJpg, bigPng])
  await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: '사진 1: 폰사진.jpg', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: /^사진 \d+:/ })).toHaveCount(2)
  await expect(page.getByRole('status')).toContainText('큰 사진 2장 1,600만 화소로 축소')

  const cache = join(directory, 'profile', 'converted')
  // First photo opens automatically (materialized); second is prefetched in the background or converted on open.
  await expect.poll(async () => (await readdir(cache)).length).toBeGreaterThanOrEqual(1)

  // Thumbnail of orientation=6 photo must be portrait (height > width).
  const thumbDims = await page.locator('.photo-item img').first().evaluate(img => [(img as HTMLImageElement).naturalWidth, (img as HTMLImageElement).naturalHeight])
  expect(thumbDims[1]).toBeGreaterThan(thumbDims[0])

  // Save big JPG: 5000x4000 -> fitPixels 4472x3577 -> orientation 6 -> 3577x4472, top red / bottom green.
  await save()
  const savedJpg = await output('폰사진_kkumi.png')
  expect([savedJpg.width, savedJpg.height]).toEqual([3577, 4472])
  expect(pixel(savedJpg, 1788, 500)[0]).toBeGreaterThan(200)
  expect(pixel(savedJpg, 1788, 500)[1]).toBeLessThan(70)
  expect(pixel(savedJpg, 1788, 3900)[1]).toBeGreaterThan(180)
  expect(pixel(savedJpg, 1788, 3900)[0]).toBeLessThan(70)

  // Save 24.5MP alpha PNG: 5712x4284 -> 4618x3464, left blue opaque / right transparent.
  await page.getByRole('button', { name: '사진 2: 투명큰사진.png', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('투명큰사진.png · 편집 중')
  expect(await readdir(cache)).toHaveLength(2)
  await save()
  const savedPng = await output('투명큰사진_kkumi.png')
  expect([savedPng.width, savedPng.height]).toEqual([4618, 3464])
  expect(pixel(savedPng, 500, 1700)[2]).toBeGreaterThan(200)
  expect(pixel(savedPng, 500, 1700)[3]).toBe(255)
  expect(pixel(savedPng, 4100, 1700)[3]).toBe(0)

  // Originals untouched (SHA-256 identical).
  expect(await Promise.all([bigJpg, bigPng].map(hash))).toEqual(before)

  // >50MP photo is rejected with clear resolution error, keeping existing photos intact.
  await select([hugeJpg])
  await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('해상도')
  await expect(page.getByRole('button', { name: /^사진 \d+:/ })).toHaveCount(2)
})

async function requestClose(quit = false) {
  await app.evaluate(({ BrowserWindow, app }, shouldQuit) => {
    setTimeout(() => { if (shouldQuit) app.quit(); else BrowserWindow.getAllWindows()[0]?.close() }, 0)
  }, quit)
}
test('미저장 닫기: 취소와 저장 취소·실패 시 편집 유지, 저장 성공 후에만 닫기', async () => {
  await load(); await field('회전', 35)
  await requestClose()
  const dialog = page.getByRole('dialog', { name: '저장하지 않은 편집' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByRole('spinbutton', { name: '회전', exact: true })).toHaveValue('35')
  await requestClose(); await select(null)
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('취소')
  await expect(dialog).not.toBeVisible()
  expect(page.isClosed()).toBe(false)
  await requestClose(); await select(join(directory, 'missing', 'folder'))
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('저장하지 못했습니다')
  await expect(dialog).not.toBeVisible()
  await expect(page.getByRole('spinbutton', { name: '회전', exact: true })).toHaveValue('35')
  await requestClose(); await select(directory)
  const closed = page.waitForEvent('close')
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await closed
  expect((await output()).width).toBe(1200)
})
test('앱 종료 요청: 취소는 종료를 취소하고 버리기는 파일을 만들지 않고 닫는다', async () => {
  await load(); await field('회전', 20)
  await requestClose(true)
  const dialog = page.getByRole('dialog', { name: '저장하지 않은 편집' })
  await expect(dialog).toBeVisible()
  // Repeated OS close/quit requests must not create overlapping dialogs.
  await requestClose(true)
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  expect(page.isClosed()).toBe(false)
  await expect(page.getByRole('spinbutton', { name: '회전', exact: true })).toHaveValue('20')
  await requestClose()
  const closed = page.waitForEvent('close')
  await dialog.getByRole('button', { name: '버리기', exact: true }).click()
  await closed
  expect((await readdir(directory)).filter(x => x.includes('_kkumi'))).toEqual([])
})

test('하드 링크 미지원 + 중간 쓰기 실패는 출력 정리와 편집을 유지하고 재시도된다', async () => {
  await load(); await field('회전', 25)
  await app.evaluate(async () => {
    const fs = process.getBuiltinModule('node:fs/promises') as typeof import('node:fs/promises')
    fs.link = async () => { throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' }) }
    const open = fs.open.bind(fs)
    let failOnce = true
    fs.open = async (...args: Parameters<typeof fs.open>) => {
      const handle = await open(...args)
      if (failOnce && String(args[0]).endsWith('_kkumi.png')) {
        failOnce = false
        handle.writeFile = async () => { await handle.write(Buffer.from('partial')); throw new Error('disk failure') }
      }
      return handle
    }
  })
  await select(directory); await saveKey()
  await expect(page.getByRole('alert')).toContainText('저장하지 못했습니다')
  expect((await readdir(directory)).filter(x => x.includes('_kkumi') || x.endsWith('.tmp'))).toEqual([])
  await expect(page.getByRole('spinbutton', { name: '회전', exact: true })).toHaveValue('25')
  await save()
  expect((await output()).width).toBe(1200)
})
test('저장된 편집은 확인 없이 닫고, 저장 중 닫기는 작업이 끝날 때까지 보류한다', async () => {
  await load(); await field('회전', 40)
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = () => new Promise(resolve => {
      setTimeout(() => resolve({ canceled: true, filePaths: [selected] }), 500)
    })
  }, directory)
  await saveKey()
  await expect(page.getByRole('button', { name: '처리 중…' })).toBeVisible()
  await requestClose()
  expect(page.isClosed()).toBe(false)
  const dialog = page.getByRole('dialog', { name: '저장하지 않은 편집' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await expect(page.getByRole('spinbutton', { name: '회전', exact: true })).toHaveValue('40')
  await save()
  const closed = page.waitForEvent('close')
  await requestClose()
  await closed
})

test('앱 종료 메뉴 요청에서 버리기를 선택하면 프로세스까지 종료한다', async () => {
  await load()
  await requestClose(true)
  const dialog = page.getByRole('dialog', { name: '저장하지 않은 편집' })
  await expect(dialog).toBeVisible()
  const closed = app.waitForEvent('close')
  await dialog.getByRole('button', { name: '버리기', exact: true }).click()
  await closed
})

async function restartWithLibrary() {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy()))
  await closeApp(app)
  app = await launchApp()
  page = await app.firstWindow()
  page.on('pageerror', error => errors.push(error.message))
  // The title is hidden below 960px (small CI screens at 200%), so wait for a control that is always shown.
  await expect(page.getByRole('button', { name: '사진 열기', exact: true })).toBeVisible()
  await app.context().setOffline(true)
}
test('라이브러리 다중 등록·중복·메타데이터·원본 이동·재시작·클릭 배치·삭제 보호', async () => {
  const second = join(directory, '다른 스티커.png')
  await writeFile(second, makePng(40, 40, () => [100, 100, 0, 255]))
  await openManager()
  await select([stickerPath, second, stickerPath])
  await page.getByRole('button', { name: 'PNG 등록', exact: true }).click()
  await expect(page.getByRole('img', { name: '투명 스티커', exact: true })).toBeVisible()
  await expect(page.getByRole('article')).toHaveCount(2)
  await page.getByRole('button', { name: '투명 스티커 즐겨찾기', exact: true }).click()
  await expect(page.getByRole('button', { name: '투명 스티커 즐겨찾기', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '투명 스티커 정보 편집' }).click()
  await page.getByRole('textbox', { name: '스티커 이름', exact: true }).fill('양')
  await page.getByRole('textbox', { name: '스티커 분류', exact: true }).fill('동물')
  await page.getByRole('button', { name: '정보 저장', exact: true }).click()
  await expect(page.getByRole('img', { name: '양', exact: true })).toBeVisible()
  await page.getByRole('dialog', { name: '스티커 관리', exact: true }).getByLabel('분류 필터', { exact: true }).selectOption('동물')
  await expect(page.getByRole('article')).toHaveCount(1)
  await rm(stickerPath)
  await restartWithLibrary()
  await openManager()
  await expect(page.getByRole('button', { name: '양 즐겨찾기', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => page.getByRole('img', { name: '양', exact: true }).evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(resolve(directory, 'profile'))
  await closeManager()
  await select(source); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await page.getByRole('button', { name: '양 배치', exact: true }).click()
  await openFields()
  await expect(page.getByRole('spinbutton', { name: '스티커 너비' })).toBeVisible()
  await openManager()
  await expect(page.getByRole('button', { name: '양 삭제', exact: true })).toBeDisabled()
  await closeManager()
  const assets = await page.evaluate(() => window.photokkumi.listStickers())
  expect(assets.ok).toBe(true)
  if (!assets.ok) throw new Error('library failed')
  const active = assets.value.find(item => item.name === '양')!
  expect((await page.evaluate(id => window.photokkumi.deleteSticker(id), active.id)).ok).toBe(false)
  await save()
  await openManager()
  await page.getByRole('button', { name: '다른 스티커 삭제', exact: true }).click()
  await page.getByRole('button', { name: '삭제 확인', exact: true }).click()
  await expect(page.getByRole('article')).toHaveCount(1)
  expect(await readFile(second)).toBeTruthy()
})
test('라이브러리 백업·복원 병합·취소와 손상 ZIP 실패 시 기존 항목 유지', async () => {
  await openManager()
  await select(stickerPath); await page.getByRole('button', { name: 'PNG 등록', exact: true }).click()
  await expect(page.getByRole('article')).toHaveCount(1)
  await select(directory); await page.getByRole('button', { name: '백업', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('백업 완료')
  const backup = join(directory, 'PhotoKkumi-library_kkumi.zip')
  expect((await readFile(backup)).length).toBeGreaterThan(0)
  await page.getByRole('button', { name: '투명 스티커 삭제', exact: true }).click()
  await page.getByRole('button', { name: '삭제 확인', exact: true }).click()
  await expect(page.getByRole('article')).toHaveCount(0)
  await select(backup); await page.getByRole('button', { name: '복원', exact: true }).click()
  await expect(page.getByRole('article')).toHaveCount(1)
  await select(backup); await page.getByRole('button', { name: '복원', exact: true }).click()
  await expect(page.getByRole('button', { name: '복원', exact: true })).toBeEnabled()
  await expect(page.getByRole('article')).toHaveCount(1)
  const bad = join(directory, 'broken.zip'); await writeFile(bad, 'not a zip')
  await select(bad); await page.getByRole('button', { name: '복원', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('article')).toHaveCount(1)
  await select(null); await page.getByRole('button', { name: '복원', exact: true }).click()
  await expect(page.getByRole('button', { name: '복원', exact: true })).toBeEnabled()
  await expect(page.getByRole('article')).toHaveCount(1)
  const invalid = await page.evaluate(() => window.photokkumi.useSticker('../other.png'))
  expect(invalid.ok).toBe(false)
})

test('선택 스티커 키보드 이동·삭제와 입력 보호, 회전 커서', async () => {
  await load()
  const count = page.getByTestId('instance-count')
  const frame = page.getByTestId('canvas-frame'), box = (await frame.boundingBox())!
  const scale = Number(await frame.getAttribute('data-scale'))
  const clickSticker = async () => {
    await frame.scrollIntoViewIfNeeded()
    const currentBox = (await frame.boundingBox())!
    const currentScale = Number(await frame.getAttribute('data-scale'))
    await page.mouse.click(currentBox.x + 580 * currentScale, currentBox.y + 390 * currentScale)
    await expect(page.getByRole('spinbutton', { name: '중심 X', exact: true })).toBeVisible()
  }
  // Clicking the canvas must transfer focus away from numeric inputs.
  await field('중심 X', 600)
  await clickSticker()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('spinbutton', { name: '중심 X', exact: true })).toHaveValue('601')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Shift+ArrowLeft')
  await page.keyboard.press('Shift+ArrowUp')
  expect(await value('중심 X')).toBe(591)
  expect(await value('중심 Y')).toBe(391)
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  expect(await value('중심 Y')).toBe(401)
  await page.getByRole('button', { name: '다시 실행', exact: true }).click()
  expect(await value('중심 Y')).toBe(391)
  const xInput = page.getByRole('spinbutton', { name: '중심 X', exact: true })
  await xInput.focus()
  await page.keyboard.press('ArrowRight')
  expect(await value('중심 Y')).toBe(391)
  expect(await value('중심 X')).toBe(591)
  await xInput.selectText()
  await page.keyboard.press('Backspace')
  await expect(count).toHaveText('1')
  await field('중심 X', 591)
  await xInput.selectText()
  await page.keyboard.press('Delete')
  await expect(count).toHaveText('1')
  await field('중심 X', 591)
  await clickSticker()
  await page.mouse.move(box.x + 591 * scale, box.y + (391 - 20) * scale - 50)
  const stage = page.locator('.konvajs-content')
  await expect(stage).toHaveCSS('cursor', /url\(/)
  await page.mouse.move(box.x + 20, box.y + 20)
  await expect(stage).toHaveCSS('cursor', 'auto')
  await save()
  expect(pixel(await output(), 560, 380)).toEqual([255, 0, 0, 255])
  await clickSticker()
  await page.keyboard.press('Delete')
  await expect(count).toHaveText('0')
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  await expect(count).toHaveText('1')
  await clickSticker()
  await page.keyboard.press('Backspace')
  await expect(count).toHaveText('0')
  await page.keyboard.press('ArrowRight')
  await expect(count).toHaveText('0')
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  await page.getByRole('button', { name: '선택 복제', exact: true }).click()
  await expect(count).toHaveText('2')
  await requestClose()
  const close = page.getByRole('dialog', { name: '저장하지 않은 편집' })
  await expect(close).toBeVisible()
  await page.keyboard.press('Delete')
  await page.keyboard.press('ArrowRight')
  await expect(count).toHaveText('2')
  await close.getByRole('button', { name: '취소', exact: true }).click()
  await expect(close).not.toBeVisible()
  await clickSticker()
  await page.keyboard.down('Delete')
  await expect(count).toHaveText('1')
  await page.keyboard.down('Delete')
  await page.keyboard.up('Delete')
  await expect(count).toHaveText('1')
})

test('동일 스티커 여러 개와 다른 스티커는 독립 편집·겹침·복제·삭제·undo·전체 저장된다', async () => {
  await load()
  const count = page.getByTestId('instance-count')
  await page.evaluate(() => {
    const original = window.createImageBitmap.bind(window)
    const state = window as unknown as { stickerDecodes: number }; state.stickerDecodes = 0
    window.createImageBitmap = ((source: ImageBitmapSource, options?: ImageBitmapOptions) => {
      state.stickerDecodes++; return original(source, options)
    }) as typeof createImageBitmap
  })
  const previewPixel = (x: number, y: number) => page.getByTestId('photo-content').evaluate((element, point) => {
    const canvas = element as HTMLCanvasElement
    return [...canvas.getContext('2d')!.getImageData(Math.floor(point[0] * canvas.width / 1200), Math.floor(point[1] * canvas.height / 800), 1, 1).data]
  }, [x, y])
  await field('중심 X', 200); await field('중심 Y', 200); await field('스티커 너비', 160); await field('회전', 90)
  await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  await expect(count).toHaveText('2')
  await expect(page.getByRole('spinbutton', { name: '중심 X', exact: true })).toHaveValue('620')
  await field('중심 X', 500); await field('중심 Y', 200); await field('스티커 너비', 160)
  await page.getByRole('button', { name: '배치 1: 투명 스티커', exact: true }).click()
  await expect(page.getByRole('spinbutton', { name: '중심 X', exact: true })).toHaveValue('200')
  await expect(page.getByRole('spinbutton', { name: '회전', exact: true })).toHaveValue('90')
  const other = join(directory, '노란 스티커.png')
  await writeFile(other, makePng(80, 80, () => [240, 180, 0, 255]))
  await register(other)
  await page.getByRole('button', { name: '노란 스티커 배치', exact: true }).click()
  await field('중심 X', 500); await field('중심 Y', 200); await field('회전', 45)
  await expect(count).toHaveText('3')
  // A non-selected asset must still be protected while any instance references it.
  await openManager()
  await expect(page.getByRole('button', { name: '투명 스티커 삭제', exact: true })).toBeDisabled()
  await closeManager()
  const list = await page.evaluate(() => window.photokkumi.listStickers())
  if (!list.ok) throw new Error('library failed')
  const originalAsset = list.value.find(item => item.name === '투명 스티커')!
  expect((await page.evaluate(id => window.photokkumi.deleteSticker(id), originalAsset.id)).ok).toBe(false)
  await save()
  let image = await output()
  expect(pixel(image, 220, 170)).toEqual([255, 0, 0, 255])
  expect(pixel(image, 220, 230)).toEqual([0, 255, 0, 255])
  expect(pixel(image, 490, 190)).toEqual([240, 180, 0, 255])
  await expect.poll(() => previewPixel(490, 190)).toEqual([240, 180, 0, 255])
  await page.getByRole('button', { name: '아래로', exact: true }).click()
  await save()
  image = await output('한글 사진_kkumi_1.png')
  expect(pixel(image, 490, 190)).toEqual([255, 0, 0, 255])
  await expect.poll(() => previewPixel(490, 190)).toEqual([255, 0, 0, 255])
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  await page.getByRole('button', { name: '선택 삭제', exact: true }).click()
  await expect(count).toHaveText('2')
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  await expect(count).toHaveText('3')
  await page.getByRole('button', { name: '다시 실행', exact: true }).click()
  await expect(count).toHaveText('2')
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  await page.getByRole('button', { name: '선택 복제', exact: true }).click()
  await expect(count).toHaveText('4')
  await field('중심 X', 800); await field('중심 Y', 400)
  const frame = page.getByTestId('canvas-frame'), box = (await frame.boundingBox())!
  const scale = Number(await frame.getAttribute('data-scale'))
  await page.mouse.click(box.x + 220 * scale, box.y + 170 * scale)
  await expect(page.getByRole('spinbutton', { name: '중심 X', exact: true })).toHaveValue('200')
  await expect(page.getByRole('spinbutton', { name: '회전', exact: true })).toHaveValue('90')
  await failNextOutput()
  await saveKey()
  await expect(page.getByRole('alert')).toContainText('저장하지 못했습니다')
  await expect(count).toHaveText('4')
  await requestClose()
  const close = page.getByRole('dialog', { name: '저장하지 않은 편집' })
  await close.getByRole('button', { name: '취소', exact: true }).click()
  await expect(count).toHaveText('4')
  await save()
  image = await output('한글 사진_kkumi_2.png')
  expect(pixel(image, 800, 400)).toEqual([240, 180, 0, 255])
  expect(pixel(image, 490, 190)).toEqual([240, 180, 0, 255])
  expect(pixel(image, 220, 170)).toEqual([255, 0, 0, 255])
  expect(await page.evaluate(() => (window as unknown as { stickerDecodes: number }).stickerDecodes)).toBe(1)
  page.once('dialog', dialog => dialog.dismiss())
  await page.getByRole('button', { name: '배치·이력 비우기', exact: true }).click()
  await expect(count).toHaveText('4')
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: '배치·이력 비우기', exact: true }).click()
  await expect(count).toHaveText('0')
  await expect(page.getByRole('button', { name: '실행 취소', exact: true })).toBeDisabled()
  await save()
  await openManager()
  await expect(page.getByRole('button', { name: '투명 스티커 삭제', exact: true })).toBeEnabled()
  await closeManager()
  const released = await page.evaluate(id => window.photokkumi.deleteSticker(id), originalAsset.id)
  expect(released.ok).toBe(true)

})

test('여러 사진의 배치·이력·완료 상태와 저장하고 다음은 독립적이다', async () => {
  await page.evaluate(() => {
    const original = window.createImageBitmap.bind(window)
    const state = window as unknown as { livePhotos: number; photoDecodes: number }
    state.livePhotos = 0; state.photoDecodes = 0
    window.createImageBitmap = (async (source: ImageBitmapSource, options?: ImageBitmapOptions) => {
      const bitmap = await original(source, options)
      if (bitmap.width > 100) {
        state.livePhotos++; state.photoDecodes++
        const close = bitmap.close.bind(bitmap)
        let closed = false
        bitmap.close = () => { if (!closed) { state.livePhotos--; closed = true }; close() }
      }
      return bitmap
    }) as typeof createImageBitmap
  })
  const second = join(directory, '두 번째.png')
  await writeFile(second, makePng(600, 900, () => [80, 100, 120, 255]))
  const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
  const originalHashes = await Promise.all([source, second].map(async path => hash(await readFile(path))))
  await select([source, second]); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  const firstRow = page.getByRole('button', { name: '사진 1: 한글 사진.png', exact: true })
  const secondRow = page.getByRole('button', { name: '사진 2: 두 번째.png', exact: true })
  await expect(firstRow).toHaveAttribute('aria-pressed', 'true')
  expect(await page.evaluate(() => (window as unknown as { photoDecodes: number }).photoDecodes)).toBe(1)
  await register(stickerPath); await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  await field('중심 X', 200); await field('중심 Y', 200)
  await select(null); await page.getByRole('button', { name: '저장하고 다음', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('취소')
  await expect(firstRow).toHaveAttribute('aria-pressed', 'true')
  await select(join(directory, 'missing'))
  await page.getByRole('button', { name: '저장하고 다음', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('저장하지 못했습니다')
  await expect(firstRow).toHaveAttribute('aria-pressed', 'true')
  expect(await value('중심 X')).toBe(200)
  await select(directory); await page.getByRole('button', { name: '저장하고 다음', exact: true }).click()
  await expect(secondRow).toHaveAttribute('aria-pressed', 'true')
  await expect(firstRow).toContainText('저장 완료')
  await expect(page.getByTestId('instance-count')).toHaveText('0')
  await expect(page.getByRole('button', { name: '실행 취소', exact: true })).toBeDisabled()
  await openManager()
  await expect(page.getByRole('button', { name: '투명 스티커 삭제', exact: true })).toBeDisabled()
  await closeManager()
  await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  await field('중심 X', 300); await field('중심 Y', 500)
  await page.getByRole('button', { name: '선택 복제', exact: true }).click()
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  await expect(page.getByTestId('instance-count')).toHaveText('1')
  await select(directory); await page.getByRole('button', { name: '저장하고 다음', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('작업이 완료')
  await expect(secondRow).toContainText('저장 완료')
  await page.getByRole('button', { name: '저장하고 다음', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('작업이 완료')
  expect((await readdir(directory)).filter(name => name.includes('_kkumi'))).toHaveLength(2)
  await firstRow.click()
  await expect(firstRow).toHaveAttribute('aria-pressed', 'true')
  expect(await value('중심 X')).toBe(200)
  await expect(page.getByTestId('instance-count')).toHaveText('1')
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  expect(await value('중심 Y')).toBe(400)
  await page.getByRole('button', { name: '다시 실행', exact: true }).click()
  expect(await value('중심 Y')).toBe(200)
  await field('중심 X', 220)
  await expect(firstRow).toContainText('저장 후 수정')
  await secondRow.click()
  const dialog = page.getByRole('dialog', { name: '사진을 바꾸기 전 저장' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(await value('중심 X')).toBe(220)
  await secondRow.click(); await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '버리기', exact: true }).click()
  await expect(secondRow).toHaveAttribute('aria-pressed', 'true')
  expect(await value('중심 X')).toBe(300)
  expect(await value('중심 Y')).toBe(500)
  await firstRow.click()
  await expect(firstRow).toHaveAttribute('aria-pressed', 'true')
  expect(await value('중심 X')).toBe(200)
  await expect(firstRow).toContainText('저장 완료')
  const firstImage = await output(), secondImage = await output('두 번째_kkumi.png')
  expect(pixel(firstImage, 180, 190)).toEqual([255, 0, 0, 255])
  expect(secondImage.width).toBe(600); expect(secondImage.height).toBe(900)
  expect(pixel(secondImage, 280, 490)).toEqual([255, 0, 0, 255])
  expect(await Promise.all([source, second].map(async path => hash(await readFile(path))))).toEqual(originalHashes)
  await expect.poll(() => page.evaluate(() => (window as unknown as { livePhotos: number }).livePhotos)).toBe(1)
})

test('사진 전환의 저장 실패·취소 및 대상 읽기 실패는 현재 편집을 보존한다', async () => {
  await load(); await field('중심 X', 200)
  const second = join(directory, '다음.png')
  const secondBytes = makePng(400, 300, () => [70, 80, 90, 255])
  await writeFile(second, secondBytes)
  await select([source, second]); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: /^사진 \d+:/ })).toHaveCount(2)
  expect(await value('중심 X')).toBe(200)
  const next = page.getByRole('button', { name: '다음 사진', exact: true })
  const dialog = page.getByRole('dialog', { name: '사진을 바꾸기 전 저장' })
  const firstRow = page.getByRole('button', { name: '사진 1: 한글 사진.png', exact: true })
  await next.click(); await expect(dialog).toBeVisible()
  await select(null); await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(firstRow).toHaveAttribute('aria-pressed', 'true')
  expect(await value('중심 X')).toBe(200)
  await next.click(); await expect(dialog).toBeVisible()
  await select(join(directory, 'missing')); await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('저장하지 못했습니다')
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await rm(second)
  await next.click(); await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '버리기', exact: true }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  expect(await value('중심 X')).toBe(200)
  await expect(page.getByTestId('instance-count')).toHaveText('1')
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await writeFile(second, secondBytes)
  await next.click(); await expect(dialog).toBeVisible()
  await select(directory); await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(firstRow).toContainText('저장 완료')
  await expect(page.getByTestId('instance-count')).toHaveText('0')
  await firstRow.click()
  await expect(firstRow).toHaveAttribute('aria-pressed', 'true')
  expect(await value('중심 X')).toBe(200)
  expect((await page.evaluate(() => window.photokkumi.readPhoto('../../secret'))).ok).toBe(false)
})

test('출력 너비·확대 방지·회전 좌표와 PNG 크기 및 입력 경계를 검증한다', async () => {
  await load()
  await field('중심 X', 400); await field('중심 Y', 300); await field('스티커 너비', 160); await field('회전', 90)
  await settings(); await expect(page.getByRole('spinbutton', { name: 'JPG 품질', exact: true })).toBeDisabled()
  await settings(); await page.getByRole('checkbox', { name: '블로그 크기로 리사이즈', exact: true }).check()
  await settings(); await field('가로 사진 길이', 600)
  await expect(page.getByTestId('output-size')).toHaveText('600 × 400 px')
  await save()
  const reduced = await output()
  expect([reduced.width, reduced.height]).toEqual([600, 400])
  expect(pixel(reduced, 210, 135)).toEqual([255, 0, 0, 255])
  expect(pixel(reduced, 210, 165)).toEqual([0, 255, 0, 255])
  await select(source)
  const infos = await page.evaluate(() => window.photokkumi.choosePhotos())
  if (!infos.ok || !infos.value) throw new Error('photo list failed')
  const mismatch = await page.evaluate(({ id, bytes }) => window.photokkumi.saveImage({
    photoId: id, png: new Uint8Array(bytes), output: { format: 'png', resizeEnabled: false, resizeBasis: 'width', landscapeSize: 1600, portraitSize: 900, preventUpscale: true, quality: 100 }
  }), { id: infos.value[0].id, bytes: [...await readFile(join(directory, '한글 사진_kkumi.png'))] })
  expect(mismatch.ok).toBe(false)
  if (!mismatch.ok) expect(mismatch.error).toContain('출력 크기')
  expect((await page.evaluate(() => window.photokkumi.updateOutputSettings({ format: 'png', resizeEnabled: true, resizeBasis: 'width', landscapeSize: 0, portraitSize: 900, preventUpscale: true, quality: 100 }))).ok).toBe(false)
  await settings(); await field('가로 사진 길이', 2400)
  await expect(page.getByTestId('output-size')).toHaveText('1200 × 800 px')
  await save()
  expect((await output('한글 사진_kkumi_1.png')).width).toBe(1200)
  await settings(); await page.getByRole('checkbox', { name: '확대 방지', exact: true }).uncheck()
  await expect(page.getByTestId('output-size')).toHaveText('2400 × 1600 px')
  await save()
  const enlarged = await output('한글 사진_kkumi_2.png')
  expect([enlarged.width, enlarged.height]).toEqual([2400, 1600])
  expect(pixel(enlarged, 840, 540)).toEqual([255, 0, 0, 255])
  for (const invalid of ['0', '-1', '1.5', '8193', '']) {
    await settings(); await page.getByRole('spinbutton', { name: '가로 사진 길이', exact: true }).fill(invalid)
    await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeDisabled()
    await expect(page.getByRole('alert')).toBeVisible()
  }
  await settings(); await field('가로 사진 길이', 8000)
  await expect(page.getByRole('alert')).toContainText('1,600만')
  await settings(); await page.getByRole('checkbox', { name: '블로그 크기로 리사이즈', exact: true }).uncheck()
  await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
})

test('투명 PNG와 반투명 스티커는 PNG 알파와 JPG 흰 배경·품질 100·충돌을 보존한다', async () => {
  await writeFile(source, makePng(400, 300, () => [0, 0, 0, 0]))
  await writeFile(stickerPath, makePng(80, 40, () => [255, 0, 0, 128]))
  const original = await readFile(source)
  await load()
  await field('중심 X', 200); await field('중심 Y', 150)
  await save()
  expect(pixel(await output(), 200, 150)).toEqual([255, 0, 0, 128])
  expect(pixel(await output(), 10, 10)[3]).toBe(0)
  await select(source)
  const infos = await page.evaluate(() => window.photokkumi.choosePhotos())
  if (!infos.ok || !infos.value) throw new Error('photo list failed')
  const transparentJpg = await page.evaluate(({ id, bytes }) => window.photokkumi.saveImage({
    photoId: id, png: new Uint8Array(bytes), output: { format: 'jpg', resizeEnabled: false, resizeBasis: 'width', landscapeSize: 1600, portraitSize: 900, preventUpscale: true, quality: 100 }
  }), { id: infos.value[0].id, bytes: [...original] })
  expect(transparentJpg.ok).toBe(false)
  if (!transparentJpg.ok) expect(transparentJpg.error).toContain('흰색 배경')
  await settings(); await page.getByRole('combobox', { name: '출력 형식', exact: true }).selectOption('jpg')
  await settings(); await expect(page.getByRole('spinbutton', { name: 'JPG 품질', exact: true })).toBeDisabled()
  await settings(); await expect(page.getByRole('spinbutton', { name: 'JPG 품질', exact: true })).toHaveValue('100')
  const row = page.getByRole('button', { name: '사진 1: 한글 사진.png', exact: true })
  await expect(row).toContainText('출력 설정 변경')
  const folder = await page.getByTestId('output-folder').textContent()
  await settings(); await select(null); await page.getByRole('button', { name: '출력 폴더 선택' }).click()
  await expect(page.getByTestId('output-folder')).toHaveText(folder!)
  await failNextOutput(); await saveKey()
  await expect(page.getByRole('alert')).toContainText('저장하지 못했습니다')
  await select(directory); await page.getByRole('button', { name: '저장하고 다음' }).click()
  await expect(page.getByRole('status')).toContainText('작업이 완료')
  const bytes = await readFile(join(directory, '한글 사진_kkumi.jpg'))
  const jpg = jpeg.decode(bytes)
  expect([jpg.width, jpg.height]).toEqual([400, 300])
  expect(pixel(jpg as unknown as PNG, 10, 10).slice(0, 3).every(channel => channel >= 250)).toBe(true)
  const center = pixel(jpg as unknown as PNG, 200, 150)
  expect(center[0]).toBeGreaterThan(245); expect(center[1]).toBeGreaterThan(115); expect(center[1]).toBeLessThan(140)
  expect(bytes.includes(Buffer.from('Exif'))).toBe(false)
  expect(bytes.includes(Buffer.from('GPS'))).toBe(false)
  await select(directory); await saveKey()
  await expect(page.getByRole('status')).toContainText('저장 완료')
  expect(await readFile(join(directory, '한글 사진_kkumi.jpg'))).toEqual(bytes)
  expect((await readFile(join(directory, '한글 사진_kkumi_1.jpg'))).length).toBeGreaterThan(0)
  expect(await readFile(source)).toEqual(original)
  expect((await page.evaluate(() => window.photokkumi.updateOutputSettings({ format: 'jpg', resizeEnabled: false, resizeBasis: 'width', landscapeSize: 1600, portraitSize: 900, preventUpscale: true, quality: 90 }))).ok).toBe(false)
  await settings(); await page.getByRole('checkbox', { name: '블로그 크기로 리사이즈', exact: true }).check()
  await settings(); await field('가로 사진 길이', 200)
  await expect.poll(async () => {
    const settings = await page.evaluate(() => window.photokkumi.getOutputSettings())
    return settings.ok ? settings.value.landscapeSize : null
  }).toBe(200)
  // Region defaults are a UI preference that also survives a restart.
  await page.getByRole('button', { name: /^저장 설정/ }).click()
  await page.getByRole('tab', { name: /가림/ }).click()
  await page.getByRole('radio', { name: '▭ 사각형' }).click(); await page.getByRole('radio', { name: '모자이크' }).click()
  await page.getByRole('spinbutton', { name: '가림 강도', exact: true }).fill('70')
  await restartWithLibrary()
  // The folder of the last save is used again without asking (the dialog stub would cancel).
  await expect(page.getByTestId('output-folder')).toHaveText(await realpath(directory))
  await page.getByRole('tab', { name: /가림/ }).click()
  await expect(page.getByRole('radio', { name: '▭ 사각형' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('radio', { name: '모자이크' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('spinbutton', { name: '가림 강도', exact: true })).toHaveValue('70')
  await select(source); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await select(null); await saveKey()
  await expect(page.getByRole('status')).toContainText('저장 완료')
  await settings(); await expect(page.getByRole('combobox', { name: '출력 형식', exact: true })).toHaveValue('jpg')
  await settings(); await expect(page.getByRole('spinbutton', { name: 'JPG 품질', exact: true })).toHaveValue('100')
  await settings(); await expect(page.getByRole('spinbutton', { name: '가로 사진 길이', exact: true })).toHaveValue('200')
})

test('출력 설정 쓰기 실패는 기존 설정과 편집을 보존하고 버리기로 종료할 수 있다', async () => {
  await load(); await field('회전', 25)
  await settings(); await page.getByRole('combobox', { name: '출력 형식', exact: true }).selectOption('jpg')
  await expect.poll(async () => {
    const result = await page.evaluate(() => window.photokkumi.getOutputSettings())
    return result.ok ? result.value.format : ''
  }).toBe('jpg')
  const path = join(directory, 'profile', 'settings.json')
  const before = await readFile(path)
  await app.evaluate(() => {
    const fs = process.getBuiltinModule('node:fs/promises') as typeof import('node:fs/promises')
    const rename = fs.rename.bind(fs)
    fs.rename = async (...args: Parameters<typeof fs.rename>) => {
      if (String(args[1]).endsWith('settings.json')) throw new Error('settings denied')
      return rename(...args)
    }
  })
  await settings(); await page.getByRole('checkbox', { name: '확대 방지', exact: true }).uncheck()
  await expect(page.getByRole('alert')).toContainText('출력 설정')
  expect(await readFile(path)).toEqual(before)
  await select(directory); await page.getByRole('button', { name: '저장하고 다음' }).click()
  await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
  await expect(page.getByRole('alert')).toContainText('출력 설정')
  expect(await value('회전')).toBe(25)
  expect((await readdir(directory)).some(name => name.includes('_kkumi'))).toBe(false)
  await requestClose()
  const dialog = page.getByRole('dialog', { name: '저장하지 않은 편집' })
  await expect(dialog).toBeVisible()
  const closed = page.waitForEvent('close')
  await dialog.getByRole('button', { name: '버리기', exact: true }).click()
  await closed
  expect(await readFile(path)).toEqual(before)
  expect((await readdir(join(directory, 'profile'))).some(name => name.endsWith('.tmp'))).toBe(false)
})

test('입력 폴더·하단 썸네일·출력 폴더 재사용과 방향별 블로그 크기로 저장한다', async () => {
  const fs = await import('node:fs/promises')
  const input = join(directory, '입력'), target = join(directory, '결과')
  await fs.mkdir(input); await fs.mkdir(target)
  await writeFile(join(input, '가로.png'), makePng(2200, 1400, () => [20, 40, 200, 255]))
  await writeFile(join(input, '세로.png'), makePng(1400, 2200, () => [50, 80, 120, 255]))
  await writeFile(join(input, '손상.png'), 'invalid')
  await writeFile(join(input, 'notes.txt'), 'ignored')
  await fs.mkdir(join(input, 'nested'))
  await writeFile(join(input, 'nested', '숨김.png'), makePng(20, 20, () => [0, 0, 0, 255]))
  await select(input); await page.getByRole('button', { name: '폴더 열기' }).click()
  await expect(page.getByRole('status')).toContainText('1개 제외')
  const rows = page.getByRole('button', { name: /^사진 \d+:/ })
  await expect(rows).toHaveCount(2)
  const strip = (await page.getByRole('region', { name: '사진 목록' }).boundingBox())!
  const canvas = (await page.getByTestId('canvas-area').boundingBox())!
  expect(strip.y).toBeGreaterThanOrEqual(canvas.y + canvas.height)
  const first = page.getByRole('button', { name: '사진 1: 가로.png' })
  const second = page.getByRole('button', { name: '사진 2: 세로.png' })
  await expect(first).toHaveAttribute('aria-pressed', 'true')
  await register(stickerPath)
  await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  await settings(); await select(target); await page.getByRole('button', { name: '출력 폴더 선택' }).click()
  await expect(page.getByTestId('output-folder')).toContainText('결과')
  await settings(); await select(null); await page.getByRole('button', { name: '출력 폴더 선택' }).click()
  await expect(page.getByTestId('output-folder')).toContainText('결과')
  await settings(); await page.getByRole('checkbox', { name: '블로그 크기로 리사이즈' }).check()
  await settings(); await expect(page.getByRole('spinbutton', { name: '가로 사진 길이' })).toHaveValue('1600')
  await settings(); await expect(page.getByRole('spinbutton', { name: '세로 사진 길이' })).toHaveValue('900')
  await expect(page.getByTestId('output-size')).toHaveText('1600 × 1018 px')
  await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => { throw new Error('추가 폴더 선택 금지') } })
  await page.getByRole('button', { name: '저장하고 다음' }).click()
  await expect(second).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('instance-count')).toHaveText('0')
  await expect(page.getByTestId('output-size')).toHaveText('900 × 1414 px')
  await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  await page.getByRole('button', { name: '저장하고 다음' }).click()
  await expect(page.getByRole('status')).toContainText('작업이 완료')
  const landscape = PNG.sync.read(await readFile(join(target, '가로_kkumi.png')))
  const portrait = PNG.sync.read(await readFile(join(target, '세로_kkumi.png')))
  expect([landscape.width, landscape.height]).toEqual([1600, 1018])
  expect([portrait.width, portrait.height]).toEqual([900, 1414])
  await settings(); await page.getByRole('combobox', { name: '리사이즈 기준' }).selectOption('longEdge')
  await expect(page.getByTestId('output-size')).toHaveText('573 × 900 px')
  await saveKey()
  await expect(page.getByRole('status')).toContainText('저장 완료')
  const long = PNG.sync.read(await readFile(join(target, '세로_kkumi_1.png')))
  expect([long.width, long.height]).toEqual([573, 900])
  const newTarget = join(directory, '결과2'); await fs.mkdir(newTarget)
  await settings(); await select(newTarget); await page.getByRole('button', { name: '출력 폴더 선택' }).click()
  await expect(second).toContainText('출력 폴더 변경')
  await page.getByRole('button', { name: '저장하고 다음' }).click()
  await expect(page.getByRole('status')).toContainText('작업이 완료')
  expect((await fs.readdir(newTarget))).toEqual(['세로_kkumi.png'])
})

test('확대·화면 이동은 저장 좌표를 바꾸지 않고 단축키와 관리 화면을 분리한다', async () => {
  await load()
  await expect(page.getByRole('button', { name: 'PNG 등록', exact: true })).toHaveCount(0)
  await field('중심 X', 400); await field('중심 Y', 300); await field('스티커 너비', 160); await field('회전', 90)
  await save()
  const before = await readFile(join(directory, '한글 사진_kkumi.png'))
  await page.getByRole('button', { name: '100%', exact: true }).click()
  const frame = page.getByTestId('canvas-frame')
  await expect(frame).toHaveAttribute('data-scale', '1')
  const wheelBox = (await frame.boundingBox())!
  await page.mouse.move(wheelBox.x + wheelBox.width / 2, wheelBox.y + wheelBox.height / 2)
  await page.keyboard.down('Control'); await page.mouse.wheel(0, -100); await page.keyboard.up('Control')
  await expect.poll(async () => Number(await frame.getAttribute('data-scale'))).toBeGreaterThan(1)
  await page.getByRole('button', { name: '100%', exact: true }).click()
  await expect(frame).toHaveAttribute('data-scale', '1')
  await page.getByRole('button', { name: '화면 이동', exact: true }).click()
  const box = (await frame.boundingBox())!
  const oldPan = Number(await frame.getAttribute('data-pan-x'))
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 - 80, box.y + box.height / 2 - 40, { steps: 10 })
  await page.mouse.up()
  await page.screenshot({ path: test.info().outputPath('zoom.png') })
  await expect.poll(async () => Number(await frame.getAttribute('data-pan-x'))).toBeLessThan(oldPan)
  expect(await value('중심 X')).toBe(400)
  expect(await value('중심 Y')).toBe(300)
  await save()
  expect(await readFile(join(directory, '한글 사진_kkumi_1.png'))).toEqual(before)
  await page.getByRole('button', { name: '화면 맞춤', exact: true }).click()
  await expect(frame).toHaveAttribute('data-pan-x', '0')
  expect(Number(await frame.getAttribute('data-scale'))).toBeLessThan(1)
  await page.getByTestId('canvas-area').focus()
  await page.keyboard.press('Control+d')
  await expect(page.getByTestId('instance-count')).toHaveText('2')
  await page.keyboard.press('Control+z')
  await expect(page.getByTestId('instance-count')).toHaveText('1')
  await page.keyboard.press('Control+Shift+z')
  await expect(page.getByTestId('instance-count')).toHaveText('2')
  await page.keyboard.press('Control+z'); await page.keyboard.press('Control+y')
  await expect(page.getByTestId('instance-count')).toHaveText('2')
  await page.getByRole('spinbutton', { name: '중심 X', exact: true }).focus()
  await page.keyboard.press('Control+d')
  await expect(page.getByTestId('instance-count')).toHaveText('2')
  await openManager()
  await expect(page.getByRole('button', { name: 'PNG 등록', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '투명 스티커 배치', exact: true })).toHaveCount(0)
  await page.keyboard.press('Control+d'); await page.keyboard.press('Control+z')
  await expect(page.getByTestId('instance-count')).toHaveText('2')
  await closeManager()
  await expect(page.getByRole('button', { name: '투명 스티커 배치', exact: true })).toBeVisible()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 580))
  await expect.poll(async () => (await page.getByTestId('canvas-area').boundingBox())!.height).toBeGreaterThan(80)
  await page.screenshot({ path: test.info().outputPath('minimum-window.png') })
})

test('최소 창 크기에서도 페이지·우측 패널은 스크롤하지 않고 스티커 목록만 스크롤한다', async () => {
  const paths = []
  for (let index = 0; index < 18; index++) {
    const path = join(directory, `도형${index}.png`)
    await writeFile(path, makePng(30, 30, () => [index * 12, 100, 200 - index * 8, 255]))
    paths.push(path)
  }
  await select(source); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await register(paths)
  await page.getByRole('button', { name: '도형0 배치', exact: true }).click()
  // Worst case for the panel height: numeric fields unfolded.
  await openFields()
  await expect(page.getByRole('spinbutton', { name: '스티커 너비' })).toBeVisible()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(580)
  const layout = await page.evaluate(() => {
    const overflow = (element: Element | null) => !!element && element.scrollHeight > element.clientHeight + 1
    const toolbar = document.querySelector('.toolbar')!.getBoundingClientRect()
    return {
      page: document.documentElement.scrollHeight > window.innerHeight || document.documentElement.scrollWidth > window.innerWidth,
      aside: overflow(document.querySelector('aside')), grid: overflow(document.querySelector('aside .sticker-grid')),
      toolbarHeight: toolbar.height, canvas: document.querySelector('[data-testid=canvas-area]')!.getBoundingClientRect().height
    }
  })
  expect(layout).toMatchObject({ page: false, aside: false, grid: true })
  expect(layout.toolbarHeight).toBeLessThanOrEqual(52)
  expect(layout.canvas).toBeGreaterThan(250)
  await expect(page.getByRole('spinbutton', { name: '스티커 너비' })).toBeInViewport()
  // The fifth side tab (자르기) and its panel fit the narrow sidebar without clipping or scrolling.
  await page.getByRole('tab', { name: /자르기/ }).click()
  const crop = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('aside .side-tabs button')]
    const panel = document.querySelector('.crop-panel')!
    const captions = [...document.querySelectorAll('.crop-presets small')]
    return { clipped: [...tabs, ...captions].some(item => item.scrollWidth > item.clientWidth + 1), panel: panel.scrollHeight > panel.clientHeight + 1, aside: document.querySelector('aside')!.scrollHeight > document.querySelector('aside')!.clientHeight + 1 }
  })
  expect(crop).toEqual({ clipped: false, panel: false, aside: false })
  await expect(page.getByRole('button', { name: '완료', exact: true })).toBeInViewport()
  // Every mode in the left rail fits inside 760px width without horizontal overflow or wrapping.
  const modeTabs = ['사진 편집', '사진 합치기', '동영상', '썸네일 만들기', '스티커 만들기', '이모티콘 만들기', '요약 카드 만들기']
  for (const name of modeTabs) {
    await page.getByRole('tab', { name }).click()
    const fit = await page.evaluate(() => {
      const bar = document.querySelector('.toolbar')!
      const rail = document.querySelector('.mode-rail')!
      return {
        pageX: document.documentElement.scrollWidth > window.innerWidth + 1,
        barX: bar.scrollWidth > bar.clientWidth + 1,
        barHeight: bar.getBoundingClientRect().height,
        railOverflow: rail.scrollHeight > rail.clientHeight + 1 || rail.scrollWidth > rail.clientWidth + 1
      }
    })
    expect(fit.pageX, `${name} pageX`).toBe(false)
    expect(fit.barX, `${name} barX`).toBe(false)
    expect(fit.barHeight, `${name} barHeight`).toBeLessThanOrEqual(52)
    expect(fit.railOverflow, `${name} railOverflow`).toBe(false)
  }
})

async function drop(paths: string[], selector = 'main') {
  // setInputFiles yields file-backed File objects, the same kind the OS file manager provides on drop.
  await page.evaluate(() => { const input = document.createElement('input'); input.type = 'file'; input.multiple = true; input.id = 'drop-source'; input.hidden = true; document.body.append(input) })
  await page.locator('#drop-source').setInputFiles(paths)
  await page.evaluate(selector => {
    const input = document.getElementById('drop-source') as HTMLInputElement, transfer = new DataTransfer()
    for (const file of Array.from(input.files ?? [])) transfer.items.add(file)
    const target = document.querySelector(selector)!
    target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    input.remove()
  }, selector)
}

test('탐색기에서 끌어 놓은 사진은 목록에 추가되고 썸네일에서 제거할 수 있다', async () => {
  const second = join(directory, '두 번째.png'), memo = join(directory, '메모.txt')
  await writeFile(second, makePng(300, 200, () => [200, 40, 20, 255])); await writeFile(memo, 'memo')
  await expect(page.getByText('사진을 이 창으로 끌어다 놓으세요')).toBeVisible()
  await drop([source])
  await expect(page.getByRole('button', { name: '사진 1: 한글 사진.png', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await drop([source, second, memo])
  await expect(page.getByRole('button', { name: /^사진 \d+:/ })).toHaveCount(2)
  await expect(page.getByRole('status')).toContainText('1장 추가')
  await expect(page.getByRole('status')).toContainText('메모.txt')
  await expect(page.locator('.drop-overlay')).toHaveCount(0)

  await register(stickerPath)
  await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  page.once('dialog', dialog => dialog.dismiss())
  await page.getByRole('button', { name: '한글 사진.png 목록에서 제거', exact: true }).click()
  await expect(page.getByRole('button', { name: /^사진 \d+:/ })).toHaveCount(2)
  await expect(page.getByTestId('instance-count')).toHaveText('1')
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: '한글 사진.png 목록에서 제거', exact: true }).click()
  await expect(page.getByRole('button', { name: /^사진 \d+:/ })).toHaveCount(1)
  await expect(page.getByRole('button', { name: '사진 1: 두 번째.png', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('instance-count')).toHaveText('0')
  await page.getByRole('button', { name: '두 번째.png 목록에서 제거', exact: true }).click()
  await expect(page.getByRole('region', { name: '사진 목록' })).toHaveCount(0)
  await expect(page.getByText('사진을 이 창으로 끌어다 놓으세요')).toBeVisible()
  await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeDisabled()
  await drop([second])
  await expect(page.getByRole('button', { name: '사진 1: 두 번째.png', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(errors).toEqual([])
})

test('빈 라이브러리는 바로 등록 버튼을 보여 주고, 스티커 목록에 끌어 놓은 PNG는 스티커로 등록된다', async () => {
  const memo = join(directory, '메모.txt'); await writeFile(memo, 'memo')
  // Without a photo the placed-items panel stays out of the way; the empty library offers a direct import.
  await expect(page.getByRole('region', { name: '올린 항목' })).toHaveCount(0)
  await select(stickerPath); await page.getByRole('button', { name: '스티커 PNG 추가', exact: true }).click()
  await expect(page.getByRole('button', { name: '투명 스티커 배치', exact: true })).toBeVisible()
  await openManager(); await page.getByRole('button', { name: '투명 스티커 삭제', exact: true }).click()
  await page.getByRole('button', { name: '삭제 확인', exact: true }).click(); await closeManager()
  await expect(page.getByRole('button', { name: '스티커 PNG 추가', exact: true })).toBeVisible()

  await drop([stickerPath, memo], '.library-pane .library')
  await expect(page.getByRole('button', { name: '투명 스티커 배치', exact: true })).toBeVisible()
  await expect(page.getByRole('status')).toContainText('스티커 1개를 등록')
  await expect(page.getByRole('status')).toContainText('메모.txt')
  // A sticker drop must not open the PNG as a photo.
  await expect(page.getByRole('region', { name: '사진 목록' })).toHaveCount(0)
  await drop([memo], '.library-pane .library')
  await expect(page.getByRole('alert')).toContainText('PNG 파일이 없습니다')

  // The floating bar next to the selection carries duplicate/order/delete.
  await drop([source])
  await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  const bar = page.getByRole('toolbar', { name: '선택 항목 도구' })
  await expect(bar).toBeVisible()
  await bar.getByRole('button', { name: '선택 복제', exact: true }).click()
  await expect(page.getByTestId('instance-count')).toHaveText('2')
  await expect(bar.getByRole('button', { name: '위로', exact: true })).toBeDisabled()
  await bar.getByRole('button', { name: '아래로', exact: true }).click()
  await bar.getByRole('button', { name: '선택 삭제', exact: true }).click()
  await expect(page.getByTestId('instance-count')).toHaveText('1')
  // Numeric fields stay folded until asked for.
  await expect(page.getByRole('spinbutton', { name: '중심 X', exact: true })).toHaveCount(0)
  expect(errors).toEqual([])
})

test('기본 스티커(동물·꾸미기)는 첫 실행에 한 번만 들어오고, 지운 스티커는 다시 시작해도 돌아오지 않는다', async () => {
  const pack = { PHOTOKKUMI_DEFAULT_STICKERS: resolve('resources/default-stickers') }
  await relaunch(pack)
  await expect(page.getByRole('button', { name: '고양이 정면 배치', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '너구리 뒷모습 배치', exact: true })).toBeAttached()
  await expect(page.getByRole('button', { name: '마스킹 테이프 배치', exact: true })).toBeAttached()
  await openManager(); await page.getByRole('button', { name: '고양이 정면 삭제', exact: true }).click()
  await page.getByRole('button', { name: '삭제 확인', exact: true }).click(); await closeManager()
  await expect(page.getByRole('button', { name: '고양이 정면 배치', exact: true })).toHaveCount(0)
  await relaunch(pack)
  await expect(page.getByRole('button', { name: '토끼 정면 배치', exact: true })).toBeAttached()
  await expect(page.getByRole('button', { name: '고양이 정면 배치', exact: true })).toHaveCount(0)
})

test('블러·모자이크 영역을 드래그로 그리고 이동·강도 조절·undo 후 저장 결과에서 원본 픽셀을 가린다', async () => {
  // Vertical 2px stripes: any blur turns the inside gray, mosaic turns each block into one flat color.
  await writeFile(source, makePng(1200, 800, x => Math.floor(x / 2) % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255]))
  await load()
  await page.getByRole('button', { name: '선택 삭제', exact: true }).click()
  const toggle = page.getByRole('button', { name: '블러·모자이크' })
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('tab', { name: /가림/ })).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Escape')
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await page.getByTestId('canvas-area').focus(); await page.keyboard.press('b')
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('radio', { name: '블러' })).toHaveAttribute('aria-checked', 'true')
  expect(await page.evaluate(() => document.scrollingElement?.scrollLeft ?? 0)).toBe(0)
  const frame = page.getByTestId('canvas-frame'), box = (await frame.boundingBox())!
  const scale = Number(await frame.getAttribute('data-scale'))
  const at = (x: number, y: number) => [box.x + x * scale, box.y + y * scale] as const
  await page.mouse.move(...at(300, 200)); await page.mouse.down()
  await page.mouse.move(...at(500, 400), { steps: 10 }); await page.mouse.up()
  await expect(page.getByTestId('region-count')).toHaveText('1')
  // The tool stays on: a click on empty photo only clears the selection, the next drag draws again.
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => Math.abs(await value('중심 X') - 400)).toBeLessThan(3 / scale)
  await expect.poll(async () => Math.abs(await value('영역 너비') - 200)).toBeLessThan(3 / scale)
  await page.mouse.click(...at(1000, 700))
  await expect(page.getByTestId('region-count')).toHaveText('1')
  await expect(page.getByTestId('region-target')).toContainText('다음에 그릴')
  // Rectangle started outside the photo snaps to the photo corner.
  await page.getByRole('radio', { name: /사각형/ }).click()
  await page.mouse.move(box.x - 12, box.y - 12); await page.mouse.down()
  await page.mouse.move(...at(200, 150), { steps: 10 }); await page.mouse.up()
  await expect(page.getByTestId('region-count')).toHaveText('2')
  await expect.poll(async () => Math.abs(await value('중심 X') - 100)).toBeLessThan(3 / scale)
  await expect.poll(async () => Math.abs(await value('영역 높이') - 150)).toBeLessThan(3 / scale)
  // Clicking an existing region selects it instead of drawing.
  await page.mouse.click(...at(400, 300))
  await expect(page.getByRole('button', { name: '가림 1: 블러', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('region-count')).toHaveText('2')
  // Drag the ellipse itself, then nudge with the keyboard like a sticker.
  await page.mouse.move(...at(400, 300)); await page.mouse.down()
  await page.mouse.move(...at(500, 300), { steps: 10 }); await page.mouse.up()
  await expect.poll(async () => Math.abs(await value('중심 X') - 500)).toBeLessThan(3 / scale)
  await field('중심 X', 600); await field('중심 Y', 400); await field('영역 너비', 200); await field('영역 높이', 200)
  await page.getByTestId('canvas-area').click({ position: { x: 5, y: 5 } })
  await page.getByRole('button', { name: '가림 1: 블러', exact: true }).click()
  await page.getByTestId('canvas-area').focus(); await page.keyboard.press('ArrowRight')
  expect(await value('중심 X')).toBe(601)
  await page.keyboard.press('ArrowLeft')

  // A slider drag is one undo step.
  const slider = page.getByRole('slider', { name: '가림 강도 슬라이더' })
  const before = await value('가림 강도')
  const sliderBox = (await slider.boundingBox())!
  await page.mouse.move(sliderBox.x + sliderBox.width * before / 100, sliderBox.y + sliderBox.height / 2); await page.mouse.down()
  await page.mouse.move(sliderBox.x + sliderBox.width * 0.7, sliderBox.y + sliderBox.height / 2, { steps: 8 })
  await page.mouse.move(sliderBox.x + sliderBox.width * 0.9, sliderBox.y + sliderBox.height / 2, { steps: 8 }); await page.mouse.up()
  expect(await value('가림 강도')).toBeGreaterThan(80)
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  expect(await value('가림 강도')).toBe(before)
  await page.getByRole('button', { name: '다시 실행', exact: true }).click()
  await field('가림 강도', 60)

  await save()
  const blurred = await output()
  const inside = pixel(blurred, 600, 400), outside = pixel(blurred, 1000, 700)
  expect(inside[0]).toBeGreaterThan(90); expect(inside[0]).toBeLessThan(165)
  expect(pixel(blurred, 601, 400)[0]).toBeLessThan(pixel(blurred, 600, 400)[0] + 20)
  expect([outside[0], pixel(blurred, 1002, 700)[0]].sort()).toEqual([0, 255])
  // The rectangle reaches the photo corner and stays square-edged: (1,1) is hidden, (212,100) is not.
  for (const [x, y] of [[1, 1], [100, 75], [190, 140]]) { const v = pixel(blurred, x, y)[0]; expect(v).toBeGreaterThan(60); expect(v).toBeLessThan(195) }
  expect([pixel(blurred, 212, 100)[0], pixel(blurred, 214, 100)[0]].sort()).toEqual([0, 255])
  expect(pixel(blurred, 600, 296)[0] === 0 || pixel(blurred, 600, 296)[0] === 255).toBe(true)

  await page.getByRole('radio', { name: '모자이크' }).click()
  await field('가림 강도', 100)
  await save()
  const mosaic = await output('한글 사진_kkumi_1.png')
  // 200px circle at strength 100 → 50px blocks aligned to the photo grid (550–600, 600–650).
  expect(pixel(mosaic, 560, 380)).toEqual(pixel(mosaic, 595, 395))
  expect(pixel(mosaic, 560, 380)[0]).toBeGreaterThan(100); expect(pixel(mosaic, 560, 380)[0]).toBeLessThan(155)
  await page.getByRole('button', { name: '선택 삭제', exact: true }).click()
  await expect(page.getByTestId('region-count')).toHaveText('1')
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  await expect(page.getByTestId('region-count')).toHaveText('2')
  await page.getByRole('button', { name: '모두 지우기', exact: true }).click()
  await expect(page.getByTestId('region-count')).toHaveText('0')
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  await expect(page.getByTestId('region-count')).toHaveText('2')
  // Leaving the tool locks regions again; stickers are back on the sticker tab.
  await page.keyboard.press('Escape')
  await expect(page.getByRole('tab', { name: '스티커', exact: true })).toHaveAttribute('aria-selected', 'true')
  expect(errors).toEqual([])
})

test('보정은 사진에만 적용되고 슬라이더 1회 undo·초기화·모든 사진에 적용·저장 결과가 일치한다', async () => {
  await writeFile(source, makePng(1200, 800, () => [100, 100, 100, 255]))
  const second = join(directory, '둘째.png')
  await writeFile(second, makePng(400, 300, () => [100, 100, 100, 255]))
  await select([source, second]); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await register(stickerPath)
  await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  await field('중심 X', 600); await field('중심 Y', 400); await field('스티커 너비', 80)
  await page.getByRole('tab', { name: /보정/ }).click()
  await expect(page.getByRole('button', { name: '초기화', exact: true })).toBeDisabled()
  const slider = page.getByRole('slider', { name: '노출 슬라이더' }), box = (await slider.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.65, box.y + box.height / 2, { steps: 6 })
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2, { steps: 6 }); await page.mouse.up()
  const dragged = await value('노출')
  expect(dragged).toBeGreaterThan(30)
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  expect(await value('노출')).toBe(0)
  await page.getByRole('button', { name: '다시 실행', exact: true }).click()
  expect(await value('노출')).toBe(dragged)
  await field('노출', 50); await field('색온도', -40)
  await expect(page.getByRole('tab', { name: /보정/ })).toContainText('보정')
  // Preview uses the same adjustment as export.
  await expect.poll(() => page.evaluate(() => {
    const canvas = document.querySelector('[data-testid=photo-content]') as HTMLCanvasElement
    return [...canvas.getContext('2d')!.getImageData(10, 10, 1, 1).data]
  })).not.toEqual([100, 100, 100, 255])

  await page.getByRole('button', { name: '모든 사진에 적용', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('1장에 적용')
  await expect(page.getByRole('button', { name: '사진 2: 둘째.png', exact: true })).toContainText('수정됨')

  await save()
  const result = await output()
  const photoPixel = pixel(result, 100, 100)
  expect(photoPixel[0]).toBeGreaterThan(115); expect(photoPixel[2]).toBeGreaterThan(photoPixel[0] + 15)
  // Sticker colours (red/green halves) are not adjusted.
  expect(pixel(result, 580, 395)).toEqual([255, 0, 0, 255])
  expect(pixel(result, 620, 395)).toEqual([0, 255, 0, 255])

  await page.getByRole('button', { name: '저장하고 다음' }).click()
  await expect(page.getByRole('button', { name: '사진 2: 둘째.png', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('tab', { name: /보정/ })).toHaveAttribute('aria-selected', 'true')
  expect(await value('노출')).toBe(50); expect(await value('색온도')).toBe(-40)
  await page.getByRole('button', { name: '초기화', exact: true }).click()
  expect(await value('노출')).toBe(0)
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  expect(await value('노출')).toBe(50)
  expect(errors).toEqual([])
})

test('자르기: C키·비율 프리셋·가로/세로·상자 끌기·Esc 취소·Enter 완료·undo, 모든 사진에 비율과 잘린 크기로 저장', async () => {
  // Quadrants: red/yellow on the left, blue/purple-ish on the right, so a saved pixel tells where it came from.
  await writeFile(source, makePng(1200, 800, (x, y) => [x < 600 ? 200 : 0, y < 400 ? 200 : 0, x >= 600 ? 200 : 0, 255]))
  const second = join(directory, '둘째.png')
  await writeFile(second, makePng(600, 900, (_x, y) => y < 50 ? [255, 255, 255, 255] : [0, 120, 0, 255]))
  await select([source, second]); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await register(stickerPath)
  await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  await field('중심 X', 600); await field('중심 Y', 400); await field('스티커 너비', 80)
  const frame = page.getByTestId('canvas-frame'), size = page.getByTestId('crop-size'), tab = page.getByRole('tab', { name: /자르기/ })
  await page.getByTestId('canvas-area').focus(); await page.keyboard.press('c')
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(frame).toHaveAttribute('data-frame', '0,0,1200,800')
  await expect(size).toHaveText('1200 × 800 px')
  await expect(page.getByRole('radio', { name: /자유/ })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('radio', { name: /^1:1/ }).click()
  await expect(size).toHaveText('800 × 800 px')
  await expect(page.getByRole('radio', { name: '▯ 세로', exact: true })).toBeDisabled()
  await page.getByRole('radio', { name: /^4:3/ }).click()
  await expect(size).toHaveText('1067 × 800 px')
  await page.getByRole('radio', { name: '▯ 세로', exact: true }).click()
  await expect(page.getByRole('radio', { name: /^3:4/ })).toHaveAttribute('aria-checked', 'true')
  await expect(size).toHaveText('600 × 800 px')
  // Drag the box 120 photo pixels left (it starts centered at x=300). The crop tool shows the photo with a 14px margin.
  const box = (await frame.boundingBox())!, scale = Number(await frame.getAttribute('data-scale'))
  const at = (x: number, y: number) => [box.x + 14 + x * scale, box.y + 14 + y * scale] as const
  await page.mouse.move(...at(600, 600)); await page.mouse.down()
  await page.mouse.move(...at(480, 600), { steps: 10 }); await page.mouse.up()
  await expect.poll(async () => Math.abs(Number(await size.getAttribute('data-x')) - 180)).toBeLessThan(3 / scale)
  await expect(size).toHaveAttribute('data-y', '0')
  await expect(size).toHaveText('600 × 800 px')
  // Free ratio: drag the bottom-right handle up-left by 100 photo pixels; the top-left corner stays.
  await page.getByRole('radio', { name: /자유/ }).click()
  await page.mouse.move(...at(780, 800)); await page.mouse.down()
  await page.mouse.move(...at(680, 700), { steps: 10 }); await page.mouse.up()
  const [w, h] = (await size.textContent())!.match(/\d+/g)!.map(Number)
  expect(Math.abs(w - 500)).toBeLessThan(3 / scale); expect(Math.abs(h - 700)).toBeLessThan(3 / scale)
  await expect(size).toHaveAttribute('data-y', '0')
  // Esc drops the edit; the photo is not cut yet.
  await page.keyboard.press('Escape')
  await expect(page.getByRole('tab', { name: '스티커', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(frame).toHaveAttribute('data-frame', '0,0,1200,800')

  await tab.click()
  await page.getByRole('radio', { name: /^4:3/ }).click()
  await page.getByRole('radio', { name: '▯ 세로', exact: true }).click()
  await page.getByTestId('canvas-area').focus()
  // Shift+arrow moves 10px and the box never leaves the photo: 40 steps left pin it at 0, 20 right give x=200.
  for (let i = 0; i < 40; i++) await page.keyboard.press('Shift+ArrowLeft')
  await expect(size).toHaveAttribute('data-x', '0')
  for (let i = 0; i < 20; i++) await page.keyboard.press('Shift+ArrowRight')
  await expect(size).toHaveAttribute('data-x', '200')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('tab', { name: '스티커', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(frame).toHaveAttribute('data-frame', '200,0,600,800')
  await expect(page.getByText(/자르기 600 × 800/)).toBeVisible()
  await expect(tab).toContainText('자르기')
  // The sticker keeps its photo position and stays selectable inside the cut area.
  await page.getByRole('button', { name: /^배치 1/ }).click()
  expect(await value('중심 X')).toBe(600)

  await tab.click()
  await page.getByRole('button', { name: '모든 사진에 이 비율', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('다른 사진 1장을 가로 사진 4:3, 세로 사진 3:4 비율로')
  await expect(page.getByRole('button', { name: '사진 2: 둘째.png', exact: true })).toContainText('수정됨')
  await page.getByRole('button', { name: '완료', exact: true }).click()

  await save()
  const result = await output()
  expect([result.width, result.height]).toEqual([600, 800])
  expect(pixel(result, 0, 0)).toEqual([200, 200, 0, 255])
  expect(pixel(result, 599, 799)).toEqual([0, 0, 200, 255])
  // Sticker at photo (600, 400) lands at (400, 400) in the cut image.
  expect(pixel(result, 380, 395)).toEqual([255, 0, 0, 255])
  expect(pixel(result, 420, 395)).toEqual([0, 255, 0, 255])

  // Undo/redo the crop as one step.
  await page.getByTestId('canvas-area').focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(frame).toHaveAttribute('data-frame', '0,0,1200,800')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(frame).toHaveAttribute('data-frame', '200,0,600,800')
  await save()

  await page.getByRole('button', { name: '저장하고 다음' }).click()
  await expect(page.getByRole('button', { name: '사진 2: 둘째.png', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(frame).toHaveAttribute('data-frame', '0,50,600,800')
  await save()
  const portrait = await output('둘째_kkumi.png')
  expect([portrait.width, portrait.height]).toEqual([600, 800])
  // The white top band (y < 50) was cut away.
  expect(pixel(portrait, 300, 0)).toEqual([0, 120, 0, 255])
  // 원래대로 + 완료 brings back the whole photo.
  await tab.click()
  await page.getByRole('button', { name: '원래대로', exact: true }).click()
  await expect(size).toHaveText('600 × 900 px')
  await page.getByRole('button', { name: '완료', exact: true }).click()
  await expect(frame).toHaveAttribute('data-frame', '0,0,600,900')
  expect(errors).toEqual([])
})
test('글자: T키·패널 입력·내장 글꼴·배경 상자·크기 undo·키보드 삭제와 미리보기·저장 픽셀이 일치한다', async () => {
  await select(source); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
  await page.getByTestId('canvas-area').click({ position: { x: 4, y: 4 } })
  await page.keyboard.press('t')
  const input = page.getByRole('textbox', { name: '글자 내용' })
  // The placeholder text is selected, so typing replaces it.
  await expect(input).toBeFocused()
  await page.keyboard.type('가나')
  await expect(input).toHaveValue('가나')
  await expect(page.getByTestId('text-count')).toHaveText('1')
  await expect(page.getByRole('tab', { name: /글자/ })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('combobox', { name: '글꼴' }).selectOption('blackhansans')
  await expect.poll(() => page.evaluate(() => document.fonts.check('400 20px "PK blackhansans"'))).toBe(true)
  await page.getByLabel('글자색', { exact: true }).fill('#ff0000')
  await page.getByLabel('배경 상자 색', { exact: true }).fill('#ff0000')
  await page.getByRole('slider', { name: '배경 불투명도' }).fill('100')
  await page.getByRole('slider', { name: '외곽선 두께', exact: true }).fill('0')
  // Default size is 8% of the short edge (800 px).
  expect(await value('글자 크기')).toBe(64)
  await field('글자 크기', 100)
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  expect(await value('글자 크기')).toBe(64)
  await page.getByRole('button', { name: '다시 실행', exact: true }).click()
  expect(await value('글자 크기')).toBe(100)
  await field('중심 X', 300); await field('중심 Y', 200)
  await expect(input).toHaveValue('가나')

  // Preview and export draw with the same function: the box center is solid red in both.
  await expect.poll(() => page.evaluate(() => {
    const canvas = document.querySelector('[data-testid=photo-content]') as HTMLCanvasElement
    const scale = Number((document.querySelector('[data-testid=canvas-frame]') as HTMLElement).dataset.scale), ratio = canvas.width / canvas.clientWidth
    return [...canvas.getContext('2d')!.getImageData(Math.round(300 * scale * ratio), Math.round(200 * scale * ratio), 1, 1).data]
  })).toEqual([255, 0, 0, 255])
  await save()
  const result = await output()
  expect(pixel(result, 300, 200)).toEqual([255, 0, 0, 255])
  expect(pixel(result, 300, 250)).toEqual([255, 0, 0, 255])
  expect(pixel(result, 300, 330)).toEqual([20, 40, 200, 255])
  expect(pixel(result, 900, 600)).toEqual([20, 40, 200, 255])

  await page.getByRole('button', { name: '글자 1: 가나', exact: true }).click()
  await page.keyboard.press('Delete')
  await expect(page.getByTestId('text-count')).toHaveText('0')
  // The chip that had focus is gone with the last text; editing shortcuts live on the canvas.
  await page.getByTestId('canvas-area').click({ position: { x: 4, y: 4 } })
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.getByTestId('text-count')).toHaveText('1')
  // Saving while still typing keeps the photo clean after the textarea loses focus.
  await page.getByRole('button', { name: '글자 1: 가나', exact: true }).click()
  await input.click(); await page.keyboard.press('End'); await page.keyboard.type('다')
  await save()
  await page.getByTestId('canvas-area').click({ position: { x: 4, y: 4 } })
  await expect(page.locator('.canvas-info b')).toHaveText('원본 / 저장됨')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.getByTestId('text-count')).toHaveText('1')
  await page.getByRole('button', { name: /^글자 1:/ }).click()
  await expect(input).toHaveValue('가나')
  // Icon-only buttons keep their icon centered at the normal and the narrow (≤960px) layout.
  const iconOffsets = () => page.evaluate(() => [...document.querySelectorAll('.text-panel .segmented.three button, .text-panel .bold-toggle')].map(button => {
    const box = button.getBoundingClientRect(), icon = button.firstElementChild!.getBoundingClientRect()
    return Math.round(Math.abs(icon.left + icon.width / 2 - (box.left + box.width / 2)))
  }))
  expect(Math.max(...await iconOffsets())).toBeLessThanOrEqual(1)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(760)
  expect(Math.max(...await iconOffsets())).toBeLessThanOrEqual(1)
  // Installed fonts are listed after the bundled ones.
  await expect(page.getByRole('combobox', { name: '글꼴' }).locator('optgroup').last()).toHaveAttribute('label', /^내 PC 글꼴 [1-9]\d*개$/)
  expect(errors).toEqual([])
})

test('글자 스타일: 빠른 스타일 21개·글꼴 템플릿·내 스타일 저장/적용/삭제, 마지막 스타일·크기가 재실행 후 유지된다', async () => {
  await select(source); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
  await page.getByRole('button', { name: '글자 넣기' }).click()
  await expect(page.getByRole('textbox', { name: '글자 내용' })).toBeFocused()
  await expect(page.getByRole('button', { name: /^스타일: / })).toHaveCount(21)
  // A template also picks its font; a color look keeps it.
  await page.getByRole('button', { name: '스타일: 예능 자막 (검은고딕)' }).click()
  await expect(page.getByRole('combobox', { name: '글꼴' })).toHaveValue('blackhansans')
  await page.getByRole('button', { name: '스타일: 빨강 + 흰 외곽선' }).click()
  await expect(page.getByRole('combobox', { name: '글꼴' })).toHaveValue('blackhansans')
  await expect(page.getByLabel('글자색', { exact: true })).toHaveValue('#ff3b30')
  await field('글자 크기', 120)
  await page.getByRole('button', { name: '지금 스타일을 내 스타일로 저장' }).click()
  await expect(page.getByRole('button', { name: '내 스타일 1', exact: true })).toBeVisible()
  // Saving the same look twice keeps one.
  await page.getByRole('button', { name: '지금 스타일을 내 스타일로 저장' }).click()
  await expect(page.getByRole('button', { name: /^내 스타일 \d+$/ })).toHaveCount(1)
  // Other look on the text, then the saved one brings back font, color and size.
  await page.getByRole('button', { name: '스타일: 말풍선 (동글)' }).click()
  await field('글자 크기', 60)
  await expect(page.getByRole('combobox', { name: '글꼴' })).toHaveValue('dongle')
  await page.getByRole('button', { name: '내 스타일 1', exact: true }).click()
  await expect(page.getByRole('combobox', { name: '글꼴' })).toHaveValue('blackhansans')
  await expect(page.getByLabel('글자색', { exact: true })).toHaveValue('#ff3b30')
  expect(await value('글자 크기')).toBe(120)

  await relaunch({})
  await page.getByRole('tab', { name: /글자/ }).click()
  // The hint beside the add button is not cut off.
  const hint = page.locator('.text-add .hint')
  await expect(hint).toHaveText('사진을 먼저 열어 주세요')
  expect(await hint.evaluate(element => element.scrollHeight <= element.clientHeight + 1 && element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  // Last look and size (relative to the photo) carry over; the content does not.
  await expect(page.getByRole('combobox', { name: '글꼴' })).toHaveValue('blackhansans')
  await expect(page.getByRole('slider', { name: '외곽선 두께', exact: true })).toHaveValue('10')
  await expect(page.getByRole('button', { name: '내 스타일 1', exact: true })).toBeVisible()
  await select(source); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
  await page.getByRole('button', { name: '글자 넣기' }).click()
  await expect(page.getByRole('textbox', { name: '글자 내용' })).toHaveValue('텍스트')
  await expect(page.getByLabel('글자색', { exact: true })).toHaveValue('#ff3b30')
  expect(await value('글자 크기')).toBe(120)
  await page.getByRole('button', { name: '내 스타일 1', exact: true }).hover()
  await page.getByRole('button', { name: '내 스타일 1 삭제' }).click()
  await expect(page.getByRole('button', { name: /^내 스타일 \d+$/ })).toHaveCount(0)
  expect(errors).toEqual([])
})

test('썸네일: 템플릿·편집 중 사진 배경·제목 유지 템플릿 바꾸기·색 테마·도형 undo·1080 JPG 저장·내 템플릿 재실행 유지·닫을 때 저장', async () => {
  await select(source); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
  await page.getByRole('tab', { name: '썸네일 만들기' }).click()
  const saveThumb = page.getByRole('button', { name: '썸네일 저장' })
  await expect(saveThumb).toBeEnabled()
  await expect(page.getByRole('button', { name: '템플릿: NEW POST 왼쪽' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('radio', { name: '누끼형' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^템플릿: / })).toHaveCount(44)
  await page.getByRole('radio', { name: '카드뉴스' }).click()
  await expect(page.getByRole('button', { name: /^템플릿: / })).toHaveCount(13)
  await page.getByRole('radio', { name: '전체' }).click()
  // The photo open in the editor becomes the background.
  await page.getByRole('tab', { name: '배경' }).click()
  await expect(page.getByRole('button', { name: '배경 사진: 한글 사진.png' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('tab', { name: /^글자/ }).click()
  await page.getByRole('button', { name: /^글자 2: / }).click()
  const content = page.getByRole('textbox', { name: '글자 내용' })
  await content.fill('나의 제주 여행'); await content.blur()
  // Swapping templates keeps the title (same slot) and the photo choice.
  await page.getByRole('tab', { name: '템플릿' }).click()
  await page.getByRole('button', { name: '템플릿: 테두리 카드' }).click()
  await page.getByRole('tab', { name: /^글자/ }).click()
  await expect(page.getByRole('button', { name: '글자 2: 나의 제주 여행' })).toBeVisible()
  await page.getByRole('tab', { name: '템플릿' }).click()
  await page.getByRole('button', { name: '템플릿: 가운데 색 상자' }).click()
  await expect(page.getByRole('button', { name: '템플릿: 가운데 색 상자' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('radio', { name: '테마: 초록' }).click()
  await expect(page.getByRole('radio', { name: '테마: 초록' })).toHaveAttribute('aria-checked', 'true')
  // A shape: switch to 도형 sub-tab, add, verify chip list, delete, undo brings it back, select via chip, delete again.
  await page.getByRole('tab', { name: '꾸미기' }).click()
  await page.getByRole('radio', { name: /^도형/ }).click()
  await page.getByRole('button', { name: '도형 넣기: 원' }).click()
  await expect(page.getByTestId('shape-count')).toHaveText('2')
  await expect(page.getByRole('button', { name: '도형 1: 사각형' })).toBeVisible()
  await expect(page.getByRole('button', { name: '도형 2: 원' })).toHaveAttribute('aria-pressed', 'true')
  const opacity = page.getByRole('slider', { name: '채우기 불투명도' })
  await expect(opacity).toHaveValue('100')
  // Deleting selects the template's box (95%) like stickers do; undo brings the circle back.
  await page.getByRole('button', { name: '선택 삭제' }).click()
  await expect(opacity).toHaveValue('95')
  await page.getByRole('button', { name: '실행 취소' }).click()
  await expect(opacity).toHaveValue('100')
  await page.getByRole('button', { name: '도형 1: 사각형' }).click()
  await expect(opacity).toHaveValue('95')
  await page.getByRole('button', { name: '도형 2: 원' }).click()
  await expect(opacity).toHaveValue('100')
  await page.getByRole('button', { name: '선택 삭제' }).click()
  await expect(opacity).toHaveValue('95')

  await select(directory)
  await saveThumb.click()
  await expect(page.getByRole('status')).toContainText('썸네일 저장 완료 · 한글 사진_thumb.jpg')
  const jpg = jpeg.decode(await readFile(join(directory, '한글 사진_thumb.jpg')))
  expect([jpg.width, jpg.height]).toEqual([1080, 1080])
  const at = (x: number, y: number) => [...jpg.data.subarray((y * 1080 + x) * 4, (y * 1080 + x) * 4 + 3)]
  const near = (actual: number[], expected: number[]) => actual.forEach((value, index) => expect(Math.abs(value - expected[index])).toBeLessThanOrEqual(10))
  // Outside the box: the photo (20,40,200) dimmed by 20%; inside: the green theme box at 95% over it.
  near(at(60, 60), [16, 32, 160])
  near(at(200, 200), [30, 167, 118])
  // The main process accepts only the canvas sizes of thumb-ratio.ts.
  const bad = await page.evaluate(async bytes => window.photokkumi.saveThumbnail({ photoId: null, png: new Uint8Array(bytes), format: 'png' }), [...makePng(10, 10, () => [0, 0, 0, 255])])
  expect(bad).toEqual({ ok: false, error: '썸네일 크기는 1080×1080·1440×1080·1920×1080·1080×1350 중 하나여야 합니다.' })
  await page.getByRole('button', { name: '클립보드 복사' }).click()
  await expect(page.getByRole('status')).toContainText('클립보드에 복사했습니다')
  const thumbClip = await app.evaluate(async ({ clipboard }) => {
    const items = await clipboard.read()
    const item = items.find(entry => entry.types.includes('image/png'))
    if (!item) return null
    return Array.from(new Uint8Array(await (await item.getType('image/png')).arrayBuffer()))
  })
  expect(thumbClip).not.toBeNull()
  const thumbClipPng = PNG.sync.read(Buffer.from(thumbClip!))
  expect([thumbClipPng.width, thumbClipPng.height]).toEqual([1080, 1080])

  await page.getByRole('tab', { name: '템플릿' }).click()
  await page.getByRole('radio', { name: '내 템플릿' }).click()
  await page.getByRole('button', { name: '지금 썸네일을 내 템플릿으로 저장' }).click()
  await expect(page.getByRole('button', { name: '템플릿: 내 템플릿 1' })).toBeVisible()
  // Unsaved thumbnail edits are offered for saving on close even from the photo editor.
  await page.getByRole('radio', { name: '전체' }).click()
  await page.getByRole('button', { name: '템플릿: 해시태그' }).click()
  await expect(page.getByRole('button', { name: '템플릿: 해시태그' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('tab', { name: '사진 편집' }).click()
  await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
  await requestClose()
  const dialog = page.getByRole('dialog', { name: '저장하지 않은 편집' })
  await expect(dialog).toBeVisible()
  const closed = page.waitForEvent('close')
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await closed
  expect(jpeg.decode(await readFile(join(directory, '한글 사진_thumb_1.jpg'))).width).toBe(1080)
  expect(errors).toEqual([])

  await closeApp(app)
  app = await launchApp()
  page = await app.firstWindow()
  page.on('pageerror', error => errors.push(error.message))
  await page.getByRole('tab', { name: '썸네일 만들기' }).click()
  await expect(page.getByRole('button', { name: '썸네일 저장' })).toBeEnabled()
  await page.getByRole('radio', { name: '내 템플릿' }).click()
  await page.getByRole('button', { name: '템플릿: 내 템플릿 1' }).click()
  await page.getByRole('tab', { name: /^글자/ }).click()
  await expect(page.getByRole('button', { name: '글자 2: 나의 제주 여행' })).toBeVisible()
  expect(errors).toEqual([])
})

test('썸네일 배경: 사진을 더 열면 배경만 바뀌고, 빈 곳 Delete로 배경 사진 빼기·되돌리기, 목록 Delete·×로 사진 제거(되돌리기로 안 돌아옴)', async () => {
  const second = join(directory, '두번째 배경.png')
  await writeFile(second, makePng(64, 48, () => [200, 60, 30, 255]))
  await select(source); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await page.getByRole('tab', { name: '썸네일 만들기' }).click()
  await expect(page.getByRole('button', { name: '썸네일 저장' })).toBeEnabled()
  await select(second); await page.getByRole('button', { name: '사진 넣기' }).click()
  await page.getByRole('tab', { name: '배경' }).click()
  const first = page.getByRole('button', { name: '배경 사진: 한글 사진.png' }), next = page.getByRole('button', { name: '배경 사진: 두번째 배경.png' })
  await expect(next).toHaveAttribute('aria-pressed', 'true')
  await expect(first).toHaveAttribute('aria-pressed', 'false')
  const takeOut = page.getByRole('button', { name: '사진 빼기' })
  // Nothing selected on the canvas: Delete takes the photo out of the background; undo puts it back.
  const area = page.getByTestId('canvas-area'), box = (await area.boundingBox())!
  await page.mouse.click(box.x + 6, box.y + 6)
  await page.keyboard.press('Delete')
  await expect(takeOut).toBeDisabled()
  await expect(next).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.press('Control+z')
  await expect(next).toHaveAttribute('aria-pressed', 'true')
  // Delete on a photo in the list removes it from the list; the background empties and undo cannot bring the removed photo back.
  await next.focus(); await page.keyboard.press('Delete')
  await expect(next).toHaveCount(0)
  await expect(takeOut).toBeDisabled()
  await expect(page.getByRole('status')).toContainText('두번째 배경.png을(를) 목록에서 제거했습니다')
  await area.focus()
  // Undo goes back to the first photo (still in the list), never to the removed one.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z')
  await expect(first).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByRole('button', { name: '한글 사진.png 목록에서 제거' }).click()
  await expect(first).toHaveCount(0)
  await expect(takeOut).toBeDisabled()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '썸네일 저장' })).toBeEnabled()
  expect(errors).toEqual([])
})

test('사진 회전: 자르기 탭에서 90° 돌리면 스티커·자르기가 함께 돌고, 돌린 크기·방향으로 저장, undo/redo, 원본 불변', async () => {
  // Quadrants: top-left yellow, top-right cyan, bottom-left red, bottom-right blue.
  await writeFile(source, makePng(1200, 800, (x, y) => [x < 600 ? 200 : 0, y < 400 ? 200 : 0, x >= 600 ? 200 : 0, 255]))
  const original = createHash('sha256').update(await readFile(source)).digest('hex')
  await select(source); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await register(stickerPath)
  await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  await field('중심 X', 300); await field('중심 Y', 200); await field('스티커 너비', 80)
  const frame = page.getByTestId('canvas-frame'), size = page.getByTestId('crop-size'), tab = page.getByRole('tab', { name: /자르기/ })
  await tab.click()
  await page.getByRole('radio', { name: /^4:3/ }).click()
  await expect(size).toHaveText('1067 × 800 px')
  await page.getByRole('button', { name: '오른쪽으로 90° 회전', exact: true }).click()
  // The 4:3 box turns with the photo into 3:4.
  await expect(size).toHaveText('800 × 1067 px')
  await expect(page.getByRole('radio', { name: /^3:4/ })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('button', { name: /^사진 1:/ }).locator('img')).toHaveAttribute('data-turn', '1')
  // Turn buttons fit the smallest window without making the crop panel scroll.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(760)
  expect(await page.locator('.crop-panel').evaluate(panel => panel.scrollHeight - panel.clientHeight)).toBeLessThanOrEqual(0)
  await page.getByRole('button', { name: '원래대로', exact: true }).click()
  await expect(size).toHaveText('800 × 1200 px')
  await page.getByRole('button', { name: '완료', exact: true }).click()
  await expect(frame).toHaveAttribute('data-frame', '0,0,800,1200')
  // The sticker moved with the photo: (x, y) → (H − y, x), turned 90°.
  await page.getByRole('button', { name: /^배치 1/ }).click()
  expect(await value('중심 X')).toBe(600); expect(await value('중심 Y')).toBe(300); expect(await value('회전')).toBe(90)

  await save()
  const result = await output()
  expect([result.width, result.height]).toEqual([800, 1200])
  expect(pixel(result, 0, 0)).toEqual([200, 0, 0, 255])
  expect(pixel(result, 799, 0)).toEqual([200, 200, 0, 255])
  expect(pixel(result, 799, 1199)).toEqual([0, 200, 200, 255])
  expect(pixel(result, 0, 1199)).toEqual([0, 0, 200, 255])
  // The sticker's red half now points up, the green half down.
  expect(pixel(result, 600, 280)).toEqual([255, 0, 0, 255])
  expect(pixel(result, 600, 320)).toEqual([0, 255, 0, 255])

  // Undo: 원래대로 → the turn (one step) → the 4:3 crop, then redo all three.
  await page.getByTestId('canvas-area').focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(frame).toHaveAttribute('data-frame', '0,66,800,1067')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(frame).toHaveAttribute('data-frame', '66,0,1067,800')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(frame).toHaveAttribute('data-frame', '0,0,1200,800')
  await expect(page.getByRole('button', { name: /^사진 1:/ }).locator('img')).not.toHaveAttribute('data-turn', /./)
  for (let i = 0; i < 3; i++) await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(frame).toHaveAttribute('data-frame', '0,0,800,1200')

  // Left turn brings it back upright; the saved photo is the original size again.
  await tab.click()
  await page.getByRole('button', { name: '왼쪽으로 90° 회전', exact: true }).click()
  await expect(size).toHaveText('1200 × 800 px')
  await page.getByRole('button', { name: '완료', exact: true }).click()
  await save()
  const upright = await output('한글 사진_kkumi_1.png')
  expect([upright.width, upright.height]).toEqual([1200, 800])
  expect(pixel(upright, 0, 0)).toEqual([200, 200, 0, 255])
  expect(pixel(upright, 280, 200)).toEqual([255, 0, 0, 255])
  expect(createHash('sha256').update(await readFile(source)).digest('hex')).toBe(original)
})

test('기울기: 눈금자·숫자·방향키로 0.1° 단위 조절, 빈 귀퉁이 없이 확대해 같은 크기로 저장, 스티커는 그대로, undo, 원본 불변', async () => {
  // Quadrants: top-left yellow, top-right cyan, bottom-left red, bottom-right blue.
  const color = (x: number, y: number) => [x < 600 ? 200 : 0, y < 400 ? 200 : 0, x >= 600 ? 200 : 0, 255]
  await writeFile(source, makePng(1200, 800, color))
  const original = createHash('sha256').update(await readFile(source)).digest('hex')
  await select(source); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await register(stickerPath)
  await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  await field('중심 X', 300); await field('중심 Y', 200); await field('스티커 너비', 80)
  const frame = page.getByTestId('canvas-frame'), tab = page.getByRole('tab', { name: /자르기/ })
  const angle = page.getByRole('spinbutton', { name: '기울기', exact: true }), ruler = page.getByRole('slider', { name: '기울기 슬라이더' })
  await tab.click()
  await expect(angle).toHaveValue('0')
  // Slider arrows move 0.1°, Shift+arrows 1°.
  await ruler.focus()
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Shift+ArrowLeft')
  await expect(angle).toHaveValue('-0.7')
  await ruler.dblclick()
  await expect(angle).toHaveValue('0')
  await angle.fill('8.25'); await angle.press('Tab')
  await expect(angle).toHaveValue('8.3')
  await angle.fill('60'); await angle.press('Tab')
  await expect(angle).toHaveValue('45')
  await angle.fill('10'); await angle.press('Tab')
  await expect(angle).toHaveValue('10')
  await page.getByRole('button', { name: '완료', exact: true }).click()
  // The frame and the sticker keep their size and place; only the photo tilts.
  await expect(frame).toHaveAttribute('data-frame', '0,0,1200,800')
  await page.getByRole('button', { name: /^배치 1/ }).click()
  expect(await value('중심 X')).toBe(300); expect(await value('회전')).toBe(0)

  await save()
  const result = await output()
  expect([result.width, result.height]).toEqual([1200, 800])
  // Each saved pixel comes from the photo turned back by 10° about the center and shrunk by the cover scale.
  const theta = 10 * Math.PI / 180, cos = Math.cos(theta), sin = Math.sin(theta)
  const scale = Math.max((1200 * cos + 800 * sin) / 1200, (1200 * sin + 800 * cos) / 800)
  let checked = 0
  for (let y = 0; y < 800; y += 37) for (let x = 0; x < 1200; x += 53) {
    if (Math.hypot(x - 300, y - 200) < 60) continue
    const dx = (x + 0.5 - 600) / scale, dy = (y + 0.5 - 400) / scale
    const sx = 600 + dx * cos + dy * sin, sy = 400 - dx * sin + dy * cos
    // Skip pixels near a color edge, where smoothing blends both sides.
    if (Math.abs(sx - 600) < 4 || Math.abs(sy - 400) < 4) continue
    expect(sx >= 0 && sx < 1200 && sy >= 0 && sy < 800, `${x},${y} inside the photo`).toBe(true)
    const actual = pixel(result, x, y), expected = color(sx, sy)
    expected.forEach((channel, index) => expect(Math.abs(actual[index] - channel), `${x},${y}: ${actual} ≈ ${expected}`).toBeLessThanOrEqual(3))
    checked++
  }
  expect(checked).toBeGreaterThan(300)
  // No empty corner: all four are opaque photo pixels.
  for (const [x, y] of [[0, 0], [1199, 0], [0, 799], [1199, 799]]) expect(pixel(result, x, y)[3]).toBe(255)
  // The sticker is not tilted: red left half, green right half on one row.
  expect(pixel(result, 280, 195)).toEqual([255, 0, 0, 255])
  expect(pixel(result, 320, 195)).toEqual([0, 255, 0, 255])

  // Undo goes back through the typed angles to level; redo restores 10°.
  await page.getByTestId('canvas-area').focus()
  await page.keyboard.press('ControlOrMeta+z')
  await tab.click()
  await expect(angle).toHaveValue('45')
  await page.getByRole('button', { name: '완료', exact: true }).click()
  await page.getByTestId('canvas-area').focus()
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await tab.click()
  await expect(angle).toHaveValue('10')
  await expect(tab.locator('.tab-dot')).toHaveCount(1)
  // Tilting while a crop box is being edited keeps the box.
  await page.getByRole('radio', { name: /^1:1/ }).click()
  await angle.fill('5'); await angle.press('Tab')
  await expect(page.getByTestId('crop-size')).toHaveText('800 × 800 px')
  await expect(page.getByRole('radio', { name: /^1:1/ })).toHaveAttribute('aria-checked', 'true')
  expect(createHash('sha256').update(await readFile(source)).digest('hex')).toBe(original)
})

test('자동 수평: 기울어진 수평선을 찾아 반대로 기울이고, 직선이 없으면 안내만 하며 값을 바꾸지 않는다', async () => {
  // Sky above, ground below a horizon whose right end is 4° lower; noise keeps it photo-like.
  let seed = 1
  const noise = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed / 2 ** 32 - 0.5) * 24 }
  const t = Math.tan(4 * Math.PI / 180)
  await writeFile(source, makePng(1200, 800, (x, y) => {
    const ground = Math.max(0, Math.min(1, y + 0.5 - (360 + (x + 0.5 - 600) * t) + 0.5))
    const v = 200 - 110 * ground + noise()
    return [v, v + 10, v + 25, 255]
  }))
  const flat = join(directory, '질감.png')
  await writeFile(flat, makePng(900, 600, () => { const v = 150 + noise() * 2; return [v, v, v, 255] }))
  await select([flat, source]); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  const angle = page.getByRole('spinbutton', { name: '기울기', exact: true }), tab = page.getByRole('tab', { name: /자르기/ })
  // No straight line: only a message, the angle and the photo stay as they were.
  await tab.click()
  await page.getByRole('button', { name: '자동 수평', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('직선')
  await expect(angle).toHaveValue('0')
  await expect(page.getByRole('button', { name: '사진 1: 질감.png', exact: true })).not.toContainText('수정됨')
  await page.getByRole('button', { name: '완료', exact: true }).click()

  await page.getByRole('button', { name: '사진 2: 한글 사진.png', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('한글 사진.png · 편집 중')
  await tab.click()
  await page.getByRole('button', { name: '자동 수평', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('수평을 맞췄습니다')
  expect(Math.abs(Number(await angle.inputValue()) + 4)).toBeLessThanOrEqual(0.3)
  // Pressing it again keeps the same angle.
  await page.getByRole('button', { name: '자동 수평', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('이미 자동 수평')
  // One undo step back to level.
  await page.getByTestId('canvas-area').focus(); await page.keyboard.press('ControlOrMeta+z')
  await expect(angle).toHaveValue('0')
})

/** Simple drawn faces (no real person): hair, skin oval, eyes with whites, brows, nose, mouth, neck and shoulders. */
function drawnFaces(width: number, height: number, faces: { cx: number; cy: number; r: number }[]) {
  const inside = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1
  return makePng(width, height, (x, y) => {
    let color = [120, 160, 200, 255]
    for (const { cx, cy, r } of faces) {
      if (inside(x, y, cx, cy + r * 1.9, r * 1.5, r * 0.9)) color = [60, 70, 140, 255]
      if (inside(x, y, cx, cy + r * 1.05, r * 0.35, r * 0.4)) color = [220, 175, 145, 255]
      if (inside(x, y, cx, cy - r * 0.15, r * 0.88, r * 1.12)) color = [60, 40, 30, 255]
      if (inside(x, y, cx, cy + r * 0.05, r * 0.75, r * 0.98) && y > cy - r * 0.55) color = [230, 185, 155, 255]
      for (const side of [-1, 1]) {
        if (inside(x, y, cx + side * r * 0.3, cy - r * 0.08, r * 0.17, r * 0.08)) color = [250, 250, 250, 255]
        if (inside(x, y, cx + side * r * 0.3, cy - r * 0.08, r * 0.075, r * 0.075)) color = [40, 30, 25, 255]
        if (inside(x, y, cx + side * r * 0.3, cy - r * 0.27, r * 0.2, r * 0.04)) color = [70, 50, 40, 255]
      }
      if (inside(x, y, cx, cy + r * 0.2, r * 0.09, r * 0.17)) color = [200, 150, 125, 255]
      if (inside(x, y, cx, cy + r * 0.5, r * 0.25, r * 0.07)) color = [170, 80, 80, 255]
    }
    return color
  })
}
test('얼굴 자동 가리기: 그린 얼굴 두 개를 오프라인에서 찾아 한 번에 가리고, 다시 눌러도 겹치지 않으며, 얼굴이 없으면 안내만 한다', async () => {
  await writeFile(source, drawnFaces(1200, 600, [{ cx: 350, cy: 260, r: 90 }, { cx: 850, cy: 260, r: 90 }]))
  const empty = join(directory, '풍경.png')
  await writeFile(empty, makePng(900, 600, (_x, y) => y < 300 ? [130, 180, 230, 255] : [90, 140, 70, 255]))
  const original = createHash('sha256').update(await readFile(source)).digest('hex')
  await select([empty, source]); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  const auto = page.getByRole('button', { name: '☺ 얼굴 자동 가리기', exact: true }), count = page.getByTestId('region-count')
  await page.getByRole('button', { name: '블러·모자이크', exact: true }).click()
  await auto.click()
  await expect(page.getByRole('status')).toContainText('얼굴을 찾지 못했습니다', { timeout: 20_000 })
  await expect(count).toHaveText('0')
  await expect(page.getByRole('button', { name: '사진 1: 풍경.png', exact: true })).not.toContainText('수정됨')

  await page.getByRole('button', { name: '사진 2: 한글 사진.png', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('한글 사진.png · 편집 중')
  await page.getByRole('radio', { name: '모자이크', exact: true }).click()
  await auto.click()
  await expect(page.getByRole('status')).toContainText('얼굴 2곳을 모자이크로 가렸습니다', { timeout: 20_000 })
  await expect(count).toHaveText('2')
  // Pressing again finds the same faces under the existing regions and adds nothing.
  await auto.click()
  await expect(page.getByRole('status')).toContainText('이미 가려져 있습니다')
  await expect(count).toHaveText('2')

  await save()
  const result = await output()
  // Each eye (pupil and white) is now part of a mosaic block; the sky far from the faces is untouched.
  for (const cx of [350, 850]) for (const side of [-1, 1]) {
    const x = Math.round(cx + side * 27), y = 253
    expect(pixel(result, x, y)).not.toEqual([40, 30, 25, 255])
  }
  expect(pixel(result, 20, 20)).toEqual([120, 160, 200, 255])
  expect(pixel(result, 600, 100)).toEqual([120, 160, 200, 255])
  // One undo step removes both regions.
  await page.getByTestId('canvas-area').focus(); await page.keyboard.press('ControlOrMeta+z')
  await expect(count).toHaveText('0')
  expect(createHash('sha256').update(await readFile(source)).digest('hex')).toBe(original)
})

function findFfmpeg() {
  const { spawnSync } = process.getBuiltinModule('node:child_process') as typeof import('node:child_process')
  for (const candidate of [process.env.FFMPEG_PATH, 'ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].filter(Boolean) as string[]) {
    const result = spawnSync(candidate, ['-hide_banner', '-version'], { encoding: 'utf8' })
    if (result.status === 0 && result.stdout.startsWith('ffmpeg version')) return candidate
  }
  return null
}
async function relaunch(env: Record<string, string>) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy()))
  await closeApp(app)
  app = await launchApp([], env)
  page = await app.firstWindow()
  page.on('pageerror', error => errors.push(error.message))
  // The title is hidden below 960px (small CI screens at 200%), so wait for a control that is always shown.
  await expect(page.getByRole('button', { name: '사진 열기', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '사진 열기', exact: true })).toBeEnabled()
  await app.context().setOffline(true)
}

test('동영상 GIF: ffmpeg 미설치 안내·위치 지정, 회전 HEVC MOV 드롭, [ ] 구간 선택, 원본 불변 GIF 저장', async () => {
  const ffmpeg = findFfmpeg()
  test.skip(!ffmpeg, 'ffmpeg가 설치되지 않은 환경')
  const { spawnSync } = process.getBuiltinModule('node:child_process') as typeof import('node:child_process')
  const raw = join(directory, 'raw.mov'), clip = join(directory, 'IMG_0001.MOV')
  // 4s 320×240 HEVC, then remuxed with a 90° display matrix like an iPhone portrait clip.
  expect(spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30', '-t', '4', '-c:v', 'libx265', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', raw]).status).toBe(0)
  expect(spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-display_rotation', '90', '-i', raw, '-c', 'copy', clip]).status).toBe(0)
  const originalHash = createHash('sha256').update(await readFile(clip)).digest('hex')

  await relaunch({ PHOTOKKUMI_FFMPEG_CANDIDATES: '' })
  await page.getByRole('tab', { name: '동영상' }).click()
  await expect(page.getByRole('heading', { name: '동영상 편집에는 ffmpeg가 필요합니다' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: '설치 명령' })).toHaveValue(/ffmpeg/i)
  await page.getByRole('button', { name: '다시 찾기' }).click()
  await expect(page.getByRole('status')).toContainText('찾지 못했습니다')
  await select(source); await page.getByRole('button', { name: 'ffmpeg 위치 선택' }).click()
  await expect(page.getByRole('alert')).toContainText('ffmpeg가 아닙니다')
  const { realpathSync } = process.getBuiltinModule('node:fs') as typeof import('node:fs')
  const absolute = ffmpeg!.includes('/') || ffmpeg!.includes('\\') ? ffmpeg! : spawnSync(process.platform === 'win32' ? 'where' : 'which', [ffmpeg!], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0]
  await select(realpathSync(absolute)); await page.getByRole('button', { name: 'ffmpeg 위치 선택' }).click()
  await expect(page.getByText('동영상을 이 창으로 끌어다 놓으세요')).toBeVisible()

  // The chosen location persists across restarts even with no search candidates.
  await relaunch({ PHOTOKKUMI_FFMPEG_CANDIDATES: '' })
  // Drop the video while in photo mode: the app switches to the GIF maker.
  await drop([clip])
  await expect(page.getByRole('tab', { name: '동영상' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('gif-frame')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('4.0초 · 240 × 320')).toBeVisible()
  await page.getByRole('radio', { name: 'GIF · 움짤' }).click()
  await expect(page.getByTestId('gif-span')).toHaveText('3.0초')
  await expect(page.getByTestId('gif-size')).toHaveText('240 × 320')

  // Keyboard: move 1s, set start; move to 3.5s, set end.
  await page.getByLabel('동영상 편집', { exact: true }).focus()
  await page.keyboard.press('Shift+ArrowRight'); await page.keyboard.press('[')
  await expect(page.getByRole('spinbutton', { name: '시작 시간' })).toHaveValue('1')
  await page.keyboard.press('Shift+ArrowRight'); await page.keyboard.press('Shift+ArrowRight')
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press(']')
  await expect(page.getByRole('spinbutton', { name: '끝 시간' })).toHaveValue('3.5')
  await expect(page.getByTestId('gif-span')).toHaveText('2.5초')
  // Dragging the end handle to the far right selects up to the end of the clip.
  const track = (await page.getByTestId('gif-track').boundingBox())!
  const handle = (await page.getByRole('button', { name: '끝 핸들' }).boundingBox())!
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2); await page.mouse.down()
  await page.mouse.move(track.x + track.width + 20, handle.y + handle.height / 2, { steps: 6 }); await page.mouse.up()
  await expect(page.getByRole('spinbutton', { name: '끝 시간' })).toHaveValue('4')
  await page.getByRole('spinbutton', { name: '끝 시간' }).fill('3')
  await page.getByRole('combobox', { name: 'GIF FPS' }).selectOption('10')

  await select(directory)
  await page.getByRole('button', { name: 'GIF로 저장' }).click()
  await expect(page.getByRole('status')).toContainText('GIF 저장 완료', { timeout: 30_000 })
  const gif = await readFile(join(directory, 'IMG_0001_kkumi.gif'))
  expect(gif.subarray(0, 6).toString('latin1')).toBe('GIF89a')
  expect([gif.readUInt16LE(6), gif.readUInt16LE(8)]).toEqual([240, 320])
  const frames = spawnSync(ffmpeg!, ['-hide_banner', '-i', join(directory, 'IMG_0001_kkumi.gif'), '-map', '0:v', '-f', 'null', '-'], { encoding: 'utf8' }).stderr
  expect(Number(/frame=\s*(\d+)/.exec(frames.split('frame=').length > 1 ? frames.slice(frames.lastIndexOf('frame=')) : '')?.[1])).toBe(20)
  // Saving again never overwrites the first result.
  await page.getByRole('button', { name: 'GIF로 저장' }).click()
  await expect(page.getByRole('status')).toContainText('IMG_0001_kkumi_1.gif', { timeout: 30_000 })
  expect(createHash('sha256').update(await readFile(clip)).digest('hex')).toBe(originalHash)
  expect((await readdir(join(directory, 'profile'))).includes('tools.json')).toBe(true)

  // Photo editing state is independent of the GIF mode.
  await page.getByRole('tab', { name: '사진 편집' }).click()
  await expect(page.getByText('사진을 이 창으로 끌어다 놓으세요')).toBeVisible()
  expect(errors).toEqual([])
})

test('동영상 MP4: 형식 선택, 3:4 자르기 상자 이동, 소리 유지/제거, 원본 불변', async () => {
  const ffmpeg = findFfmpeg()
  test.skip(!ffmpeg, 'ffmpeg가 설치되지 않은 환경')
  const { spawnSync } = process.getBuiltinModule('node:child_process') as typeof import('node:child_process')
  test.skip(!/^\s*V\S*\s+(libx264|h264_mf|h264_videotoolbox)\s/m.test(spawnSync(ffmpeg!, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout), 'H.264 인코더가 없는 ffmpeg')
  // 3s 640×480: a red strip (the stray hand) on the left 200px, blue elsewhere, with a tone.
  const clip = join(directory, '여름 영상.mp4')
  expect(spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=200x480:r=30:d=3[a];color=c=blue:s=440x480:r=30:d=3[b];[a][b]hstack',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip]).status).toBe(0)
  const originalHash = createHash('sha256').update(await readFile(clip)).digest('hex')
  const probe = (path: string) => spawnSync(ffmpeg!, ['-hide_banner', '-i', path], { encoding: 'utf8' }).stderr

  await drop([clip])
  await expect(page.getByTestId('gif-frame')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('radio', { name: 'MP4 · 동영상' }).click()
  await expect(page.getByRole('button', { name: 'MP4로 저장' })).toBeVisible()
  await expect(page.getByTestId('gif-size')).toHaveText('640 × 480')
  await expect(page.getByTestId('video-audio')).toHaveText('포함')
  await page.getByRole('combobox', { name: '자르기 비율' }).selectOption('3:4')
  const box = page.getByTestId('video-crop')
  await expect(box).toHaveAttribute('data-crop', '140,0,360,480')
  // Ratio crops have corner handles only; drag the box to the right edge to leave the red strip out.
  await expect(box.locator('.video-crop-handle')).toHaveCount(4)
  const area = (await box.boundingBox())!
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2); await page.mouse.down()
  await page.mouse.move(area.x + area.width * 2, area.y + area.height / 2, { steps: 6 }); await page.mouse.up()
  await expect(box).toHaveAttribute('data-crop', '280,0,360,480')
  await expect(page.getByTestId('gif-size')).toHaveText('360 × 480')

  await select(directory)
  await page.getByRole('button', { name: 'MP4로 저장' }).click()
  await expect(page.getByRole('status')).toContainText('MP4 저장 완료 · 여름 영상_kkumi.mp4', { timeout: 60_000 })
  const withSound = probe(join(directory, '여름 영상_kkumi.mp4'))
  expect(withSound).toMatch(/Video: h264[^\n]*360x480/); expect(withSound).toMatch(/Audio: aac/)
  // The kept part is all blue: the red strip was cut off.
  const pixel = spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-i', join(directory, '여름 영상_kkumi.mp4'), '-frames:v', '1', '-vf', 'crop=4:4:0:238,scale=1:1,format=rgb24', '-f', 'rawvideo', 'pipe:1']).stdout
  expect(pixel[2]).toBeGreaterThan(200); expect(pixel[0]).toBeLessThan(40)

  await page.getByRole('checkbox', { name: '소리 포함' }).uncheck()
  await expect(page.getByTestId('video-audio')).toHaveText('없음')
  await page.getByRole('button', { name: 'MP4로 저장' }).click()
  await expect(page.getByRole('status')).toContainText('여름 영상_kkumi_1.mp4', { timeout: 60_000 })
  const silent = probe(join(directory, '여름 영상_kkumi_1.mp4'))
  expect(silent).toMatch(/360x480/); expect(silent).not.toMatch(/Audio:/)
  expect(createHash('sha256').update(await readFile(clip)).digest('hex')).toBe(originalHash)
  // No hidden temporary file is left next to the results.
  expect((await readdir(directory)).filter(name => name.endsWith('.tmp'))).toEqual([])
  expect(errors).toEqual([])
})

test('동영상 가리기·스티커: 영상 위에 모자이크 영역 그리기·undo, 라이브러리 스티커 올리기, MP4 전 구간 적용', async () => {
  const ffmpeg = findFfmpeg()
  test.skip(!ffmpeg, 'ffmpeg가 설치되지 않은 환경')
  const { spawnSync } = process.getBuiltinModule('node:child_process') as typeof import('node:child_process')
  test.skip(!/^\s*V\S*\s+(libx264|h264_mf|h264_videotoolbox)\s/m.test(spawnSync(ffmpeg!, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout), 'H.264 인코더가 없는 ffmpeg')
  await register(stickerPath)
  // 2s 320×240 of 8px black/white vertical stripes: hidden parts turn flat grey.
  const clip = join(directory, '번호판 영상.mp4')
  expect(spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', "color=c=white:s=320x240:r=10:d=2,geq=lum='if(mod(floor(X/8),2),235,16)':cb=128:cr=128",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '10', clip]).status).toBe(0)
  await drop([clip])
  await expect(page.getByTestId('gif-frame')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('radio', { name: 'MP4 · 동영상' }).click()

  await page.getByRole('tab', { name: '가리기', exact: true }).click()
  await page.getByRole('radio', { name: '모자이크' }).click()
  const frame = page.getByTestId('canvas-frame')
  await expect(frame).toBeVisible()
  const box = (await frame.boundingBox())!
  // Rectangle-ish drag over the left third of the frame (video x 40–120, y 80–160).
  await page.getByRole('radio', { name: '▭ 사각형' }).click()
  await page.mouse.move(box.x + box.width * 0.125, box.y + box.height / 3); await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.375, box.y + box.height * 2 / 3, { steps: 8 }); await page.mouse.up()
  await expect(page.getByTestId('video-region-count')).toHaveText('1')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.getByTestId('video-region-count')).toHaveText('0')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(page.getByTestId('video-region-count')).toHaveText('1')

  await page.getByRole('tab', { name: '스티커', exact: true }).click()
  await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  await expect(page.getByRole('tab', { name: /스티커1/ })).toBeVisible()
  await page.getByRole('tab', { name: /^저장/ }).click()
  await expect(page.getByTestId('video-placed')).toHaveText('가림 1개 · 스티커 1개를 넣어 저장합니다.')
  await expect(page.getByTestId('video-overlay-preview')).toBeVisible()

  await select(directory)
  await page.getByRole('button', { name: 'MP4로 저장' }).click()
  await expect(page.getByRole('status')).toContainText('MP4 저장 완료 · 번호판 영상_kkumi.mp4', { timeout: 60_000 })
  const out = join(directory, '번호판 영상_kkumi.mp4')
  for (const time of ['0.2', '1.8']) {
    const gray = spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-ss', time, '-i', out, '-frames:v', '1', '-vf', 'format=gray', '-f', 'rawvideo', 'pipe:1']).stdout
    const row = (y: number, from: number, to: number) => Array.from({ length: to - from }, (_, i) => gray[y * 320 + from + i])
    const spread = (values: number[]) => Math.max(...values) - Math.min(...values)
    // Inside the region: 10px mosaic blocks (80px region × 50% × 0.25) on a grid from the video origin, each one flat;
    // any 10px of the 8px stripes would hold both black and white. Outside, the stripes stay.
    for (const block of [50, 60, 70, 80, 90, 100]) expect(spread(row(120, block, block + 10)), `${time}s block ${block}`).toBeLessThan(40)
    expect(spread(row(120, 200, 240)), `${time}s outside`).toBeGreaterThan(150)
    // The sticker (red left half of an 80×40 PNG) sits at the centre: 40×20 video px around (160, 120).
    const rgb = spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-ss', time, '-i', out, '-frames:v', '1', '-vf', 'crop=4:4:146:112,scale=1:1,format=rgb24', '-f', 'rawvideo', 'pipe:1']).stdout
    expect(rgb[0], `${time}s sticker ${[...rgb]}`).toBeGreaterThan(180); expect(rgb[1]).toBeLessThan(80)
  }
  expect((await readdir(directory)).filter(name => name.endsWith('.tmp'))).toEqual([])
  expect(errors).toEqual([])
})

test('동영상 따라가기: 움직이는 그린 얼굴을 찾아 모자이크가 따라가고, 스티커가 얼굴을 따라다니며, 직접 움직이기 지점 기록·삭제·되돌리기', async () => {
  const ffmpeg = findFfmpeg()
  test.skip(!ffmpeg, 'ffmpeg가 설치되지 않은 환경')
  const { spawnSync } = process.getBuiltinModule('node:child_process') as typeof import('node:child_process')
  test.skip(!/^\s*V\S*\s+(libx264|h264_mf|h264_videotoolbox)\s/m.test(spawnSync(ffmpeg!, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout), 'H.264 인코더가 없는 ffmpeg')
  await register(stickerPath)
  // 2 s at 10 fps, 640×360: one drawn face (r 50) walking right from x 140 to 500 at y 140.
  const frames = join(directory, '얼굴 프레임'); await mkdir(frames, { recursive: true })
  const faceX = (k: number) => 140 + 360 * k / 19
  for (let k = 0; k < 20; k++) await writeFile(join(frames, `f${String(k).padStart(2, '0')}.png`), drawnFaces(640, 360, [{ cx: faceX(k), cy: 140, r: 50 }]))
  const clip = join(directory, '얼굴 영상.mp4')
  expect(spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-framerate', '10', '-i', join(frames, 'f%02d.png'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '12', clip]).status).toBe(0)
  const original = createHash('sha256').update(await readFile(clip)).digest('hex')
  await drop([clip])
  await expect(page.getByTestId('gif-frame')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('radio', { name: 'MP4 · 동영상' }).click()

  await page.getByRole('tab', { name: '가리기', exact: true }).click()
  await page.getByRole('radio', { name: '모자이크' }).click()
  await page.getByRole('button', { name: '☺ 얼굴 따라 가리기', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('얼굴 1개를 모자이크로 따라가며 가립니다', { timeout: 60_000 })
  await expect(page.getByTestId('video-region-count')).toHaveText('1')
  // Pressing again finds the same face under its region.
  await page.getByRole('button', { name: '☺ 얼굴 따라 가리기', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('이미 가려져 있습니다')
  await expect(page.getByTestId('video-region-count')).toHaveText('1')

  // Sticker at 1.0 s (face at x ≈ 330): placed at the centre (320, 180), then told to ride the face.
  const track = (await page.getByTestId('gif-track').boundingBox())!
  const seek = async (time: number) => { await page.mouse.click(track.x + track.width * (time + 0.02) / 2, track.y + track.height / 2); await expect(page.getByTestId('gif-playhead')).toHaveText(`${time.toFixed(1)}s`) }
  await page.getByRole('tab', { name: '스티커', exact: true }).click()
  await seek(1)
  await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  await page.getByRole('button', { name: '☺ 얼굴 따라가기', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('스티커가 얼굴을 따라갑니다')
  await expect(page.getByTestId('motion-span')).toBeVisible()

  // A second sticker moved by hand: a point at 1.0 s, another at 1.9 s; deleting the second and undoing it.
  await page.getByRole('button', { name: '투명 스티커 배치', exact: true }).click()
  await page.getByRole('button', { name: '↝ 움직이기', exact: true }).click()
  await expect(page.locator('.motion-key')).toHaveCount(1)
  await seek(1.9)
  const frame = (await page.getByTestId('canvas-frame').boundingBox())!, k = frame.width / 640
  await page.mouse.move(frame.x + 322 * k, frame.y + 192 * k); await page.mouse.down()
  await page.mouse.move(frame.x + 522 * k, frame.y + 312 * k, { steps: 8 }); await page.mouse.up()
  await expect(page.locator('.motion-key')).toHaveCount(2)
  await page.getByRole('button', { name: '◆ 지점 삭제', exact: true }).click()
  await expect(page.locator('.motion-key')).toHaveCount(1)
  // The button turned off under the focus; the shortcut must still reach the editor.
  await expect(page.locator('.gif-workspace')).toBeFocused()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('.motion-key')).toHaveCount(2)
  await page.screenshot({ path: test.info().outputPath('video-follow.png') })

  await page.getByRole('tab', { name: /^저장/ }).click()
  await expect(page.getByTestId('video-placed')).toHaveText('가림 1개 · 스티커 2개를 넣어 저장합니다. 그중 3개는 움직입니다.')
  await select(directory)
  await page.getByRole('button', { name: 'MP4로 저장' }).click()
  await expect(page.getByRole('status')).toContainText('MP4 저장 완료 · 얼굴 영상_kkumi.mp4', { timeout: 90_000 })
  const out = join(directory, '얼굴 영상_kkumi.mp4')
  const rgbAt = (time: number) => {
    const rgb = spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-ss', String(time), '-i', out, '-frames:v', '1', '-vf', 'format=rgb24', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 16 << 20 }).stdout
    return (x: number, y: number) => [0, 1, 2].map(c => rgb[(Math.round(y) * 640 + Math.round(x)) * 3 + c])
  }
  const darkest = (pixel: ReturnType<typeof rgbAt>, cx: number, cy: number) => {
    let low = 255
    for (let y = cy - 6; y <= cy + 6; y++) for (let x = cx - 6; x <= cx + 6; x++) low = Math.min(low, ...pixel(x, y))
    return low
  }
  const red = (rgb: number[]) => rgb[0] > 170 && rgb[1] < 90
  for (const [time, index] of [[0.3, 3], [1.7, 17]]) {
    const pixel = rgbAt(time), cx = faceX(index)
    // Both pupils (dark, ~4 px) are averaged into the mosaic blocks wherever the face is.
    for (const side of [-1, 1]) expect(darkest(pixel, Math.round(cx + side * 15), 136), `${time}s pupil ${side}`).toBeGreaterThan(80)
    // The riding sticker keeps its offset from the face: about (−10, +40), red left half 40 px wide.
    expect(red(pixel(cx - 30, 180)), `${time}s sticker`).toBe(true)
    expect(pixel(620, 20)[2], `${time}s background`).toBeGreaterThan(170)
  }
  // At 1.7 s the place the face had at 0.3 s is plain background again, without the sticker.
  const late = rgbAt(1.7)
  expect(red(late(faceX(3) - 30, 180))).toBe(false)
  // The hand-moved sticker: held at its 1.0 s point at 0.3 s, near its 1.9 s point at 1.85 s.
  expect(red(rgbAt(0.3)(312, 192))).toBe(true)
  expect(red(rgbAt(1.85)(503, 304))).toBe(true)
  expect(createHash('sha256').update(await readFile(clip)).digest('hex')).toBe(original)
  expect(errors).toEqual([])
})

test('동영상 얼굴 스티커: 모자이크를 스티커로 바꾸고 크기를 조절해 GIF로 저장하면 얼굴을 따라 덮는다, 760×580 레이아웃', async () => {
  const ffmpeg = findFfmpeg()
  test.skip(!ffmpeg, 'ffmpeg가 설치되지 않은 환경')
  const { spawnSync } = process.getBuiltinModule('node:child_process') as typeof import('node:child_process')
  await register(stickerPath)
  const frames = join(directory, '스티커 프레임'); await mkdir(frames, { recursive: true })
  const faceX = (k: number) => 140 + 360 * k / 19
  for (let k = 0; k < 20; k++) await writeFile(join(frames, `f${String(k).padStart(2, '0')}.png`), drawnFaces(640, 360, [{ cx: faceX(k), cy: 140, r: 50 }]))
  const clip = join(directory, '스티커 영상.mp4')
  expect(spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-framerate', '10', '-i', join(frames, 'f%02d.png'), '-c:v', 'mpeg4', '-q:v', '2', '-pix_fmt', 'yuv420p', clip]).status).toBe(0)
  await drop([clip])
  await expect(page.getByTestId('gif-frame')).toBeVisible({ timeout: 20_000 })
  const hideTab = page.getByRole('tab', { name: /^가리기/ }), stickerTab = page.getByRole('tab', { name: /^스티커\s*\d*$/ }).last()
  await hideTab.click()
  await page.getByRole('radio', { name: '모자이크' }).click()
  await page.getByRole('button', { name: '☺ 얼굴 따라 가리기', exact: true }).click()
  await expect(page.getByTestId('video-region-count')).toHaveText('1', { timeout: 60_000 })

  // 방식 → 스티커: a sticker must be chosen first; the mosaic on the face is then replaced, not doubled.
  await page.getByRole('radio', { name: '스티커', exact: true }).click()
  const wear = page.getByRole('button', { name: '☺ 얼굴에 스티커 붙이기', exact: true })
  await expect(wear).toBeDisabled()
  await page.getByRole('button', { name: '투명 스티커 선택', exact: true }).click()
  await expect(page.getByRole('button', { name: '투명 스티커 선택', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByLabel('스티커 크기', { exact: true }).fill('200')
  await wear.click()
  await expect(page.getByRole('status')).toContainText('얼굴 1개에 스티커를 붙여', { timeout: 60_000 })
  await expect(stickerTab).toContainText('1')
  await expect(hideTab).not.toContainText('1')
  await wear.click()
  await expect(page.getByRole('status')).toContainText('이미 스티커가 있습니다')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(hideTab).toContainText('1')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(hideTab).not.toContainText('1')

  // Smallest window: the sticker list scrolls inside the panel, nothing sticks out.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 580))
  const side = page.locator('.gif-side')
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(760)
  expect(await side.evaluate(node => [node.scrollWidth - node.clientWidth, node.scrollHeight - node.clientHeight])).toEqual([0, 0])
  const edge = (await side.boundingBox())!
  for (const item of [page.getByRole('radio', { name: '스티커', exact: true }), page.getByLabel('스티커 크기', { exact: true }), wear]) {
    const box = (await item.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(edge.x + edge.width - 8)
  }
  await expect(page.getByRole('button', { name: '투명 스티커 선택', exact: true })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: test.info().outputPath('video-face-sticker-small.png') })

  await page.getByRole('tab', { name: /^저장/ }).click()
  await page.getByRole('radio', { name: /^GIF/ }).click()
  await select(directory)
  await page.getByRole('button', { name: 'GIF로 저장' }).click()
  await expect(page.getByRole('status')).toContainText('GIF 저장 완료 · 스티커 영상_kkumi.gif', { timeout: 60_000 })
  for (const [time, index] of [[0.35, 3], [1.75, 17]]) {
    const rgb = spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-ss', String(time), '-i', join(directory, '스티커 영상_kkumi.gif'), '-frames:v', '1', '-vf', 'scale=640:360:flags=neighbor,format=rgb24', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 16 << 20 }).stdout
    const pixel = (x: number, y: number) => [0, 1, 2].map(c => rgb[(Math.round(y) * 640 + Math.round(x)) * 3 + c])
    // The two-colour sticker (red left, green right) lies over both eyes wherever the face is.
    const left = pixel(faceX(index) - 25, 136), right = pixel(faceX(index) + 25, 136)
    expect(left[0], `${time}s left ${left}`).toBeGreaterThan(170); expect(left[1]).toBeLessThan(90)
    expect(right[1], `${time}s right ${right}`).toBeGreaterThan(150); expect(right[0]).toBeLessThan(110)
  }
  expect(errors).toEqual([])
})

test('스티커 만들기: 문구·내용·색 고르기, 투명 PNG 저장·이름 충돌, 라이브러리 공정위 분류, 여러 문구 한 번에, 소제목, 내 스티커·재실행 유지', async () => {
  await page.getByRole('tab', { name: '스티커 만들기', exact: true }).click()
  const preview = page.locator('[data-testid=maker-preview] canvas')
  await expect(preview).toBeVisible()
  await expect(page.getByRole('button', { name: /^디자인: / })).toHaveCount(10)
  await expect(page.getByRole('button', { name: '디자인: 둥근 라벨' })).toHaveAttribute('aria-pressed', 'true')
  // A phrase fills the fields; the content tab edits them.
  await page.getByRole('tab', { name: '문구', exact: true }).click()
  await page.getByRole('button', { name: /^원고료 지원/ }).click()
  await page.getByRole('tab', { name: '내용', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '스티커 제목' })).toHaveValue('원고료 지원')
  await expect(page.getByRole('textbox', { name: '스티커 문장' })).toHaveValue('본 포스팅은 업체로부터\n[원고료]를 지원받아\n솔직하게 작성한 후기입니다')
  await page.getByRole('textbox', { name: '스티커 문장' }).fill('포토꾸미로부터 [원고료]를 지원받아\n솔직하게 작성했습니다')
  await page.getByRole('radio', { name: '아이콘: 하트' }).click()
  await page.getByRole('tab', { name: '스타일', exact: true }).click()
  await page.getByRole('radio', { name: '강조색: 분홍' }).click()
  await page.getByRole('radio', { name: '크게', exact: true }).click()
  await expect(page.getByTestId('maker-size')).toContainText('px')
  const [width, height] = (await page.getByTestId('maker-size').innerText()).match(/\d+/g)!.map(Number)
  // Save asks for the output folder once, then reuses it; the same name gets _1.
  const out = join(directory, '스티커 결과')
  await mkdir(out)
  await select(out)
  await page.getByRole('button', { name: 'PNG로 저장' }).click()
  await expect(page.getByRole('status')).toContainText('스티커 저장 완료 · 원고료 지원.png')
  await page.keyboard.press('ControlOrMeta+s')
  await expect(page.getByRole('status')).toContainText('원고료 지원_1.png')
  const png = PNG.sync.read(await readFile(join(out, '원고료 지원.png')))
  expect([png.width, png.height]).toEqual([width, height])
  const alpha = (x: number, y: number) => png.data[(y * png.width + x) * 4 + 3]
  expect([alpha(0, 0), alpha(png.width - 1, 0), alpha(0, png.height - 1), alpha(png.width - 1, png.height - 1)]).toEqual([0, 0, 0, 0])
  let pinkLabel = 0, darkText = 0, pinkText = 0
  for (let i = 0; i < png.data.length; i += 4) {
    const [r, g, b, a] = png.data.subarray(i, i + 4)
    if (a < 250) continue
    if (Math.abs(r - 250) < 4 && Math.abs(g - 225) < 4 && Math.abs(b - 238) < 4) pinkLabel++
    if (r < 90 && g < 90 && b < 100) darkText++
    if (r > 200 && g < 130 && b > 140 && b < 190) pinkText++
  }
  expect(pinkLabel).toBeGreaterThan(500)
  expect(darkText).toBeGreaterThan(200)
  expect(pinkText).toBeGreaterThan(30)
  // Copy to clipboard: main clipboard receives a transparent PNG of the exact sticker size.
  await page.getByRole('button', { name: '클립보드 복사' }).click()
  await expect(page.getByRole('status')).toContainText('클립보드에 복사했습니다')
  const clipBytes = await app.evaluate(async ({ clipboard }) => {
    const items = await clipboard.read()
    const item = items.find(entry => entry.types.includes('image/png'))
    if (!item) return null
    return Array.from(new Uint8Array(await (await item.getType('image/png')).arrayBuffer()))
  })
  expect(clipBytes).not.toBeNull()
  const clipPng = PNG.sync.read(Buffer.from(clipBytes!))
  expect([clipPng.width, clipPng.height]).toEqual([width, height])
  expect(clipPng.data[3]).toBe(0)
  // Add to the library: the sticker lands in the 공정위 category and is usable in the photo editor.
  await page.getByRole('button', { name: '라이브러리에 추가' }).click()
  await expect(page.getByRole('status')).toContainText("'공정위' 분류에 추가했습니다")
  const listed = await page.evaluate(async () => { const result = await window.photokkumi.listStickers(); return result.ok ? result.value.map(item => [item.name, item.category]) : [] })
  expect(listed).toEqual([['원고료 지원', '공정위']])
  // Several phrases at once with the current design and colors.
  await page.getByRole('button', { name: '여러 문구 한 번에…' }).click()
  const dialog = page.getByRole('dialog', { name: '여러 문구 한 번에 만들기' })
  await dialog.getByRole('checkbox', { name: '모두 선택' }).uncheck()
  await dialog.getByRole('checkbox', { name: '식사권 제공' }).check()
  await dialog.getByRole('checkbox', { name: '내돈내산' }).first().check()
  await dialog.getByRole('button', { name: 'PNG 2개 저장' }).click()
  await expect(page.getByRole('status')).toContainText('스티커 2개 저장 완료')
  expect((await readdir(out)).sort()).toEqual(['내돈내산.png', '식사권 제공.png', '원고료 지원.png', '원고료 지원_1.png'])
  // A heading design keeps its own content; switching back keeps the notice edits.
  await page.getByRole('tab', { name: '디자인', exact: true }).click()
  await page.getByRole('radio', { name: '소제목', exact: true }).click()
  await expect(page.getByRole('button', { name: /^디자인: / })).toHaveCount(6)
  await page.getByRole('button', { name: '디자인: 말풍선' }).click()
  await page.getByRole('tab', { name: '내용', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '스티커 제목' })).toHaveValue('[위치] 안내')
  await expect(page.getByRole('textbox', { name: '스티커 문장' })).toHaveCount(0)
  await page.getByRole('textbox', { name: '스티커 작은 글' }).fill('주차는 건물 뒤편')
  await page.getByRole('button', { name: 'PNG로 저장' }).click()
  await expect(page.getByRole('status')).toContainText('위치 안내.png')
  await page.getByRole('tab', { name: '디자인', exact: true }).click()
  await page.getByRole('radio', { name: '내 스티커' }).click()
  await page.getByRole('button', { name: /지금 스티커 저장/ }).click()
  await expect(page.getByRole('button', { name: '내 스티커 1: 위치 안내' })).toBeVisible()
  await page.getByRole('radio', { name: '공정위', exact: true }).click()
  await page.getByRole('button', { name: '디자인: 연한 카드' }).click()
  await page.getByRole('tab', { name: '내용', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '스티커 문장' })).toHaveValue('포토꾸미로부터 [원고료]를 지원받아\n솔직하게 작성했습니다')
  // Everything (design, both contents, colors, my stickers) survives a restart.
  await restartWithLibrary()
  await page.getByRole('tab', { name: '스티커 만들기', exact: true }).click()
  await expect(page.getByRole('button', { name: '디자인: 연한 카드' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('radio', { name: '내 스티커' }).click()
  await page.getByRole('button', { name: '내 스티커 1: 위치 안내' }).click()
  await page.getByRole('tab', { name: '내용', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '스티커 작은 글' })).toHaveValue('주차는 건물 뒤편')
  await page.getByRole('tab', { name: '스타일', exact: true }).click()
  await expect(page.getByRole('radio', { name: '강조색: 분홍' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('radio', { name: '크게', exact: true })).toHaveAttribute('aria-checked', 'true')
  // Back in the photo editor the made sticker is in the library under 공정위.
  await page.getByRole('tab', { name: '사진 편집' }).click()
  await select(source); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: '원고료 지원 배치', exact: true })).toBeVisible()
})

test('스티커 만들기 구분선: 가운데 글자 대칭 구분선, 파일 저장·클립보드 복사·라이브러리 분류·재실행 유지·760px (캐릭터 문구는 없음)', async () => {
  await page.getByRole('tab', { name: '스티커 만들기', exact: true }).click()
  // 캐릭터 문구 moved to 이모티콘 만들기; 스티커 만들기 keeps 블로그 문구 and 구분선 only.
  await expect(page.getByRole('radio', { name: '캐릭터 문구', exact: true })).toHaveCount(0)
  await expect(page.getByRole('radio', { name: '블로그 문구', exact: true })).toBeVisible()
  await expect(page.getByRole('radio', { name: '구분선', exact: true })).toBeVisible()

  // 구분선 with center text: hearts in two mirrored groups around it.
  await page.getByRole('radio', { name: '구분선', exact: true }).click()
  await expect(page.getByTestId('maker-size')).toContainText('720 × 92 px')
  await page.getByRole('button', { name: '구분선 프리셋: 하트 · 오늘의 레시피' }).click()
  await expect(page.getByRole('button', { name: '구분선 프리셋: 하트 · 오늘의 레시피' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('tab', { name: '글자', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '구분선 가운데 글자' })).toHaveValue('오늘의 레시피')
  const out = join(directory, '구분선 결과')
  await mkdir(out)
  await select(out)
  await page.getByRole('button', { name: 'PNG로 저장' }).click()
  await expect(page.getByRole('status')).toContainText('스티커 저장 완료 · 구분선 오늘의 레시피.png')
  const line = PNG.sync.read(await readFile(join(out, '구분선 오늘의 레시피.png')))
  expect([line.width, line.height]).toEqual([720, 92])
  const at = (image: PNG, x: number, y: number) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)]
  for (const [x, y] of [[0, 0], [719, 0], [0, 91], [719, 91]]) expect(at(line, x, y)[3]).toBe(0)
  const near = (pixel: number[], rgb: number[], tolerance = 12) => pixel[3] > 240 && rgb.every((value, index) => Math.abs(pixel[index] - value) <= tolerance)
  const count = (image: PNG, from: number, to: number, rgb: number[], top = 0, bottom = image.height, tolerance = 12) => {
    let total = 0
    for (let y = top; y < bottom; y++) for (let x = from; x < to; x++) if (near(at(image, x, y), rgb, tolerance)) total++
    return total
  }
  const leftPink = count(line, 0, 300, [247, 169, 184]), rightPink = count(line, 420, 720, [247, 169, 184])
  expect(leftPink).toBeGreaterThan(600)
  expect(Math.abs(leftPink - rightPink) / leftPink).toBeLessThan(0.05)
  expect(count(line, 300, 420, [247, 169, 184])).toBe(0)
  expect(count(line, 280, 440, [74, 46, 27])).toBeGreaterThan(150)
  await page.getByRole('button', { name: '라이브러리에 추가' }).click()
  await expect(page.getByRole('status')).toContainText("'구분선' 분류에 추가했습니다")
  await page.getByRole('button', { name: '클립보드 복사' }).click()
  await expect(page.getByRole('status')).toContainText('클립보드에 복사했습니다')
  const dividerClip = await app.evaluate(async ({ clipboard }) => {
    const item = (await clipboard.read()).find(entry => entry.types.includes('image/png'))
    return item ? [...new Uint8Array(await (await item.getType('image/png')).arrayBuffer())] : null
  })
  expect(dividerClip).not.toBeNull()
  const dividerClipPng = PNG.sync.read(Buffer.from(dividerClip!))
  expect([dividerClipPng.width, dividerClipPng.height]).toEqual([720, 92])
  expect(at(dividerClipPng, 0, 0)[3]).toBe(0)
  await page.getByRole('tab', { name: '내 스티커', exact: true }).click()
  await page.getByRole('button', { name: /지금 스티커 저장/ }).click()
  await expect(page.getByRole('button', { name: '내 스티커 1: 구분선 오늘의 레시피' })).toBeVisible()

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(760)
  const overflow = () => page.evaluate(() => [document.documentElement, ...document.querySelectorAll('.maker-side, .maker-panel')].filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className))
  for (const name of ['모양', '글자', '내 스티커']) {
    await page.getByRole('tab', { name, exact: true }).click()
    expect(await overflow(), `구분선 ${name}`).toEqual([])
  }
  await restartWithLibrary()
  await page.getByRole('tab', { name: '스티커 만들기', exact: true }).click()
  await expect(page.getByRole('radio', { name: '구분선', exact: true })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('tab', { name: '글자', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '구분선 가운데 글자' })).toHaveValue('오늘의 레시피')
  await page.getByRole('radio', { name: '블로그 문구', exact: true }).click()
  await expect(page.getByRole('button', { name: /^디자인: / })).toHaveCount(10)
})

test('이모티콘 만들기: 기본 프리셋·문구·PNG 저장·클립보드 복사·내 캐릭터 분리·760px 레이아웃', async () => {
  // Register a photo sticker in the photo library first to verify isolation from the emoticon pool.
  const photoStickerPath = join(directory, '사진스티커.png')
  await writeFile(photoStickerPath, makePng(120, 120, () => [30, 180, 90, 255]))
  await register(photoStickerPath)

  await page.getByRole('tab', { name: '이모티콘 만들기', exact: true }).click()
  const host = page.locator('[aria-label="이모티콘 만들기"]')
  // No "add to photo library" button in 이모티콘 만들기.
  await expect(host.getByRole('button', { name: '라이브러리에 추가' })).toHaveCount(0)

  // Bundled presets load and filter by character & theme.
  await expect(host.getByRole('radio', { name: /^프리셋: / }).first()).toBeVisible()
  // Filter 엄마+아빠 + 먹방 -> only matching cards appear.
  await host.getByRole('radio', { name: '엄마+아빠', exact: true }).click()
  const themeGroup = host.getByRole('radiogroup', { name: '주제 분류' })
  await themeGroup.getByRole('radio', { name: /^먹방/ }).click()
  const catRaccoonFoodTitles = await host.getByRole('radio', { name: /^프리셋: / }).evaluateAll(
    nodes => nodes.map(node => node.getAttribute('title') ?? '')
  )
  expect(catRaccoonFoodTitles.length).toBeGreaterThan(0)
  expect(catRaccoonFoodTitles.every(title => title.includes('엄마+아빠 · 먹방'))).toBe(true)

  await host.getByRole('radio', { name: '엄마 고양이', exact: true }).click()
  await themeGroup.getByRole('radio', { name: /^전체 주제/ }).click()
  await host.getByRole('radio', { name: '프리셋: 엄마 하트 뿅뿅', exact: true }).click()
  // Default output size is 120px, controlled from the top toolbar.
  const sizePresets = page.getByRole('radiogroup', { name: '출력 크기 프리셋' })
  await expect(sizePresets.getByRole('radio', { name: '120', exact: true })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('emoticon-size')).toContainText('120 × 120 px')
  // Pick another preset then back to 120 to verify toolbar preset switching.
  await sizePresets.getByRole('radio', { name: '240', exact: true }).click()
  await expect(page.getByTestId('emoticon-size')).toContainText('240 × 240 px')
  await sizePresets.getByRole('radio', { name: '120', exact: true }).click()
  await expect(page.getByTestId('emoticon-size')).toContainText('120 × 120 px')

  // Edit caption: text, bubble, position, drag + reset, white die-cut border.
  await host.getByRole('tab', { name: '글자', exact: true }).click()
  await host.getByRole('textbox', { name: '이모티콘 문구', exact: true }).fill('고마워요')
  await host.getByRole('radio', { name: '둥근 뱃지', exact: true }).click()
  await host.getByRole('button', { name: '하단', exact: true }).click()
  await expect(host.getByRole('button', { name: '하단', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const box = (await page.locator('[data-testid=emoticon-preview] canvas').boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.86)
  await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 25, box.y + box.height * 0.65, { steps: 4 }); await page.mouse.up()
  await expect(host.getByRole('button', { name: '하단', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await host.getByRole('button', { name: '하단', exact: true }).click()
  await host.getByRole('tab', { name: '배치', exact: true }).click()
  await host.getByRole('checkbox', { name: '흰 테두리(칼선)' }).check()

  // Save PNG to output folder & verify transparent corners and 120×120 dimensions.
  const out = join(directory, '이모티콘 결과')
  await mkdir(out)
  await select(out)
  await page.getByRole('button', { name: 'PNG로 저장', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('이모티콘 저장 완료 · 고마워요.png')
  const saved = PNG.sync.read(await readFile(join(out, '고마워요.png')))
  expect([saved.width, saved.height]).toEqual([120, 120])
  const at = (image: PNG, x: number, y: number) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)]
  for (const [x, y] of [[0, 0], [119, 0], [0, 119], [119, 119]]) expect(at(saved, x, y)[3]).toBe(0)

  // Copy to clipboard & verify transparent 120×120 PNG.
  await page.getByRole('button', { name: '클립보드 복사', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('클립보드에 복사했습니다')
  const clipBytes = await app.evaluate(async ({ clipboard }) => {
    const item = (await clipboard.read()).find(entry => entry.types.includes('image/png'))
    return item ? [...new Uint8Array(await (await item.getType('image/png')).arrayBuffer())] : null
  })
  expect(clipBytes).not.toBeNull()
  const clipPng = PNG.sync.read(Buffer.from(clipBytes!))
  expect([clipPng.width, clipPng.height]).toEqual([120, 120])
  expect(at(clipPng, 0, 0)[3]).toBe(0)

  // Set custom output size 90 -> save -> 90×90 PNG with transparent corners.
  const customSize = page.getByRole('spinbutton', { name: '직접 입력 크기', exact: true })
  await customSize.fill('90')
  await customSize.press('Enter')
  await expect(page.getByTestId('emoticon-size')).toContainText('90 × 90 px')
  await page.getByRole('button', { name: 'PNG로 저장', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('이모티콘 저장 완료 · 고마워요_1.png')
  const saved90 = PNG.sync.read(await readFile(join(out, '고마워요_1.png')))
  expect([saved90.width, saved90.height]).toEqual([90, 90])
  for (const [x, y] of [[0, 0], [89, 0], [0, 89], [89, 89]]) expect(at(saved90, x, y)[3]).toBe(0)

  // Add a 내 캐릭터 from a generated white-background PNG via 그림 가져오기 with character & theme.
  const whiteBgChar = join(directory, '내캐릭터그림.png')
  await writeFile(whiteBgChar, makePng(200, 200, (x, y) => (x - 100) ** 2 + (y - 100) ** 2 < 65 ** 2 ? [230, 70, 50, 255] : [255, 255, 255, 255]))
  await host.getByRole('tab', { name: '캐릭터', exact: true }).click()
  await host.getByRole('radio', { name: /^내 캐릭터/ }).click()
  // Photo-library sticker must NOT appear in 내 캐릭터.
  await expect(host.getByRole('radio', { name: /사진스티커/ })).toHaveCount(0)
  await select(whiteBgChar)
  await host.getByRole('button', { name: '+ 그림 가져오기', exact: true }).click()
  const dialog = page.locator('dialog[aria-label="내 캐릭터 그림 가져오기"]')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox', { name: '캐릭터 분류' }).selectOption('cat')
  await dialog.getByRole('combobox', { name: '주제 분류' }).selectOption('먹방')
  await dialog.getByRole('button', { name: '1개 내 캐릭터에 추가', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(host.getByRole('radio', { name: '내 캐릭터: 내캐릭터그림', exact: true })).toBeVisible()
  // Edit 내 캐릭터 theme via ✎ dialog, filter by the new theme, and verify 0-count theme chip is hidden.
  await host.getByRole('radio', { name: '내 캐릭터: 내캐릭터그림', exact: true }).hover()
  await host.getByRole('button', { name: '내 캐릭터 내캐릭터그림 편집', exact: true }).click()
  const editDialog = page.locator('dialog[aria-label="내 캐릭터 편집"]')
  await expect(editDialog).toBeVisible()
  await editDialog.getByRole('combobox', { name: '내 캐릭터 주제' }).selectOption('공부')
  await editDialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect(editDialog).toBeHidden()
  await expect(themeGroup.getByRole('radio', { name: /^먹방/ })).toHaveCount(0)
  await themeGroup.getByRole('radio', { name: /^공부/ }).click()
  await expect(host.getByRole('radio', { name: '내 캐릭터: 내캐릭터그림', exact: true })).toBeVisible()

  // Isolation check & invalid category IPC rejection.
  const pools = await page.evaluate(async () => {
    const lib = await window.photokkumi.listStickers()
    const emo = await window.photokkumi.listEmoticons()
    const firstId = emo.ok && emo.value[0] ? emo.value[0].id : ''
    const badUpdateChar = await window.photokkumi.updateEmoticon(firstId, { name: '테스트', character: 'dog' as 'other', theme: '범용' })
    const badUpdateTheme = await window.photokkumi.updateEmoticon(firstId, { name: '테스트', character: 'other', theme: '없는주제' as '범용' })
    const badAddTheme = await window.photokkumi.addEmoticons([{ name: 'a', png: new Uint8Array([1, 2, 3]) }], { theme: '없는주제' as '범용' })
    return {
      library: lib.ok ? lib.value.map(item => item.name) : [],
      emoticons: emo.ok ? emo.value.map(item => ({ name: item.name, character: item.character, theme: item.theme })) : [],
      rejected: [!badUpdateChar.ok, !badUpdateTheme.ok, !badAddTheme.ok]
    }
  })
  expect(pools.library).toEqual(['사진스티커'])
  expect(pools.emoticons).toEqual([{ name: '내캐릭터그림', character: 'cat', theme: '공부' }])
  expect(pools.rejected).toEqual([true, true, true])

  // Save to 내 이모티콘 and verify 760×580 fits with no horizontal overflow and no double scrollbars.
  await host.getByRole('tab', { name: '내 이모티콘', exact: true }).click()
  await host.getByRole('button', { name: /지금 이모티콘 저장/ }).click()
  await expect(host.getByRole('button', { name: '내 이모티콘 1: 고마워요' })).toBeVisible()

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(760)
  for (const tabName of ['캐릭터', '글자', '배치', '내 이모티콘']) {
    await host.getByRole('tab', { name: tabName, exact: true }).click()
    const check = await page.evaluate(() => {
      const root = document.querySelector('[aria-label="이모티콘 만들기"]')!
      const horiz = [document.documentElement, ...root.querySelectorAll('.maker-side, .maker-panel, .emoticon-grid')].filter(node => node.scrollWidth > node.clientWidth + 1).length
      const panel = root.querySelector('.maker-panel')
      const grid = root.querySelector('.emoticon-grid')
      const doubleScroll = !!panel && !!grid && (panel.scrollHeight > panel.clientHeight + 1) && (grid.scrollHeight > grid.clientHeight + 1)
      return { horiz, doubleScroll }
    })
    expect(check, `이모티콘 ${tabName}`).toEqual({ horiz: 0, doubleScroll: false })
  }

  // Survives restart: 내 캐릭터 (with edited category/theme), last text, and custom output size 90 are preserved.
  await restartWithLibrary()
  const reopened = page.locator('[aria-label="이모티콘 만들기"]')
  await page.getByRole('tab', { name: '이모티콘 만들기', exact: true }).click()
  await expect(page.getByRole('spinbutton', { name: '직접 입력 크기', exact: true })).toHaveValue('90')
  await expect(page.getByTestId('emoticon-size')).toContainText('90 × 90 px')
  await reopened.getByRole('radiogroup', { name: '캐릭터 분류' }).getByRole('radio', { name: /^내 캐릭터/ }).click()
  await reopened.getByRole('radiogroup', { name: '주제 분류' }).getByRole('radio', { name: /^공부/ }).click()
  await expect(reopened.getByRole('radio', { name: '내 캐릭터: 내캐릭터그림', exact: true })).toBeVisible()
  await reopened.getByRole('tab', { name: '글자', exact: true }).click()
  await expect(reopened.getByRole('textbox', { name: '이모티콘 문구', exact: true })).toHaveValue('고마워요')
})

test('왼쪽 모드 레일 탐색(위·아래 키)과 760×580·1024×768·1180×820 전 모드 툴바 여유 공간을 유지한다', async () => {
  const modes = ['사진 편집', '사진 합치기', '동영상', '썸네일 만들기', '스티커 만들기', '이모티콘 만들기', '요약 카드 만들기', 'AI 변환'] as const
  const rail = page.getByRole('tablist', { name: '작업 모드' })
  await expect(rail).toHaveAttribute('aria-orientation', 'vertical')
  const railWidth = await rail.evaluate(node => Math.round(node.getBoundingClientRect().width))
  expect(railWidth).toBe(64)

  // ArrowDown / ArrowUp move through the vertical rail in order and wrap around.
  const firstTab = rail.getByRole('tab', { name: modes[0], exact: true })
  await firstTab.focus()
  await page.keyboard.press('ArrowDown')
  await expect(rail.getByRole('tab', { name: modes[1], exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowUp')
  await expect(firstTab).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowUp')
  await expect(rail.getByRole('tab', { name: modes[modes.length - 1], exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(firstTab).toHaveAttribute('aria-selected', 'true')

  const spares: Record<string, Record<string, number>> = {}
  const heights: Record<string, Record<string, number>> = {}
  for (const [w, h] of [[760, 580], [1024, 768], [1180, 820]] as const) {
    await app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setContentSize(width, height), [w, h])
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    spares[`${w}x${h}`] = {}
    heights[`${w}x${h}`] = {}
    for (const name of modes) {
      const tab = page.getByRole('tab', { name, exact: true })
      await tab.click()
      await expect(tab).toHaveAttribute('aria-selected', 'true')
      const bar = await page.evaluate(() => {
        const toolbar = document.querySelector('.toolbar')!
        const railNode = document.querySelector('.mode-rail')!
        const spacer = [...toolbar.querySelectorAll('.toolbar-spacer')].find(item => (item as HTMLElement).offsetParent)
        let spare: number
        if (spacer) {
          spare = spacer.getBoundingClientRect().width
        } else {
          const visible = [...toolbar.children].filter(item => (item as HTMLElement).offsetParent)
          const last = visible[visible.length - 1]
          const paddingRight = parseFloat(getComputedStyle(toolbar).paddingRight) || 0
          spare = toolbar.getBoundingClientRect().right - paddingRight - last.getBoundingClientRect().right
        }
        const visibleButtons = [...toolbar.querySelectorAll('button')].filter(item => (item as HTMLElement).offsetParent)
        const clippedButton = visibleButtons.some(btn => btn.scrollWidth > btn.clientWidth + 1)
        return {
          wide: toolbar.scrollWidth > toolbar.clientWidth + 1,
          height: Math.round(toolbar.getBoundingClientRect().height * 10) / 10,
          tall: toolbar.getBoundingClientRect().height > 52,
          clippedButton,
          hasTitleHeading: !!toolbar.querySelector('h1'),
          railOverflow: railNode.scrollHeight > railNode.clientHeight + 1 || railNode.scrollWidth > railNode.clientWidth + 1,
          scrollLeft: document.scrollingElement?.scrollLeft ?? 0,
          spare: Math.round(spare)
        }
      })
      spares[`${w}x${h}`][name] = bar.spare
      heights[`${w}x${h}`][name] = bar.height
      expect({ wide: bar.wide, tall: bar.tall, clippedButton: bar.clippedButton, hasTitleHeading: bar.hasTitleHeading, railOverflow: bar.railOverflow, scrollLeft: bar.scrollLeft }, `${w}x${h} ${name}`).toEqual({ wide: false, tall: false, clippedButton: false, hasTitleHeading: false, railOverflow: false, scrollLeft: 0 })
      // Windows' Malgun Gothic is wider than macOS fonts: keep >=80px spare room on macOS so Windows fits too.
      if (process.platform === 'darwin') expect(bar.spare, `${w}x${h} ${name}`).toBeGreaterThanOrEqual(80)
    }
    // Toolbar height must be identical across all six modes at every viewport size.
    const uniqueHeights = new Set(Object.values(heights[`${w}x${h}`]))
    expect(uniqueHeights.size, `${w}x${h} toolbar heights ${JSON.stringify(heights[`${w}x${h}`])}`).toBe(1)
  }
  test.info().annotations.push({ type: 'toolbar-spare', description: JSON.stringify(spares) })
  test.info().annotations.push({ type: 'toolbar-heights', description: JSON.stringify(heights) })
})

test('전 모드 상단 툴바 출력 버튼 통일(클립보드 복사 → 저장), 사진 편집 클립보드 복사 및 Ctrl+Shift+C 단축키', async () => {
  // Verify toolbar output buttons order ([클립보드 복사] left of primary save) in all 5 image modes, and none duplicated in maker footers.
  const expected: [string, string][] = [
    ['사진 편집', '저장하고 다음'],
    ['사진 합치기', '합친 사진 저장'],
    ['썸네일 만들기', '썸네일 저장'],
    ['스티커 만들기', 'PNG로 저장'],
    ['이모티콘 만들기', 'PNG로 저장'],
    ['요약 카드 만들기', 'PNG로 저장']
  ]
  const toolbar = page.locator('.toolbar')
  for (const [modeName, saveName] of expected) {
    await page.getByRole('tab', { name: modeName, exact: true }).click()
    const copyBtn = toolbar.getByRole('button', { name: '클립보드 복사', exact: true })
    const saveBtn = toolbar.getByRole('button', { name: saveName, exact: true })
    await expect(copyBtn, `${modeName} copy`).toBeVisible()
    await expect(saveBtn, `${modeName} save`).toBeVisible()
    await expect(saveBtn, `${modeName} save primary`).toHaveClass(/\bprimary\b/)
    const [copyBox, saveBox] = await Promise.all([copyBtn.boundingBox(), saveBtn.boundingBox()])
    expect(copyBox!.x + copyBox!.width, `${modeName} copy left of save`).toBeLessThanOrEqual(saveBox!.x)
    expect(Math.abs(copyBox!.y - saveBox!.y), `${modeName} same toolbar row`).toBeLessThanOrEqual(2)
    // Right panel footer must not duplicate save/copy buttons.
    await expect(page.locator('.maker-footer').getByRole('button', { name: '클립보드 복사' })).toHaveCount(0)
    await expect(page.locator('.maker-footer').getByRole('button', { name: saveName })).toHaveCount(0)
  }

  // Photo editor: copy edited photo (sticker + resize setting) via button and via Ctrl+Shift+C, and verify input/dialog guards.
  await page.getByRole('tab', { name: '사진 편집', exact: true }).click()
  const photoPath = join(directory, '클립보드사진.png')
  const stickerPath = join(directory, '초록스티커.png')
  // 400×200 blue photo with transparent top-left corner to also check JPG white-fill handling.
  await writeFile(photoPath, makePng(400, 200, (x, y) => x < 40 && y < 40 ? [0, 0, 0, 0] : [30, 80, 220, 255]))
  await writeFile(stickerPath, makePng(80, 80, () => [20, 200, 70, 255]))
  await register(stickerPath)
  await select(photoPath)
  await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.getByRole('button', { name: '클립보드 복사', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '초록스티커 배치', exact: true }).click()

  // Enable resize to 200px wide (400×200 → 200×100) and select JPG format to verify PNG clipboard bytes get white background fill.
  await settings()
  await page.getByRole('combobox', { name: '출력 형식' }).selectOption('jpg')
  await page.getByRole('checkbox', { name: '블로그 크기로 리사이즈' }).check()
  await page.getByRole('spinbutton', { name: '가로 사진 길이' }).fill('200')
  await expect(page.getByTestId('output-size')).toHaveText('200 × 100 px')
  await page.keyboard.press('Escape')

  const readClipPng = async () => {
    const bytes = await app.evaluate(async ({ clipboard }) => {
      const item = (await clipboard.read()).find(entry => entry.types.includes('image/png'))
      return item ? [...new Uint8Array(await (await item.getType('image/png')).arrayBuffer())] : null
    })
    return bytes ? PNG.sync.read(Buffer.from(bytes)) : null
  }
  const pixelAt = (image: PNG, x: number, y: number) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)]

  await toolbar.getByRole('button', { name: '클립보드 복사', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('클립보드에 복사했습니다 · 블로그 에디터에서 Ctrl+V로 붙여넣으세요.')
  const copied = await readClipPng()
  expect(copied).not.toBeNull()
  expect([copied!.width, copied!.height]).toEqual([200, 100])
  // Center has green sticker, top-left transparent corner filled white because JPG format is selected, right area is blue photo.
  expect(pixelAt(copied!, 100, 50)[1]).toBeGreaterThan(170)
  expect(pixelAt(copied!, 5, 5)).toEqual([255, 255, 255, 255])
  expect(pixelAt(copied!, 190, 50)[2]).toBeGreaterThan(180)

  // Switch to PNG format, clear clipboard, and trigger copy via Ctrl/Cmd+Shift+C.
  await settings()
  await page.getByRole('combobox', { name: '출력 형식' }).selectOption('png')
  await page.keyboard.press('Escape')
  await app.evaluate(({ clipboard }) => clipboard.clear())
  await page.getByTestId('canvas-area').focus()
  await page.keyboard.press('ControlOrMeta+Shift+C')
  await expect.poll(async () => (await readClipPng())?.width ?? 0).toBe(200)
  const shortcutCopied = (await readClipPng())!
  expect([shortcutCopied.width, shortcutCopied.height]).toEqual([200, 100])
  expect(pixelAt(shortcutCopied, 5, 5)[3]).toBe(0) // PNG keeps corner transparent

  // Uncommitted crop draft is committed when copying from the toolbar (400×200 with 1:1 crop → 200×200).
  await page.getByRole('tab', { name: /자르기/ }).click()
  await page.getByRole('radio', { name: /^1:1/ }).click()
  await toolbar.getByRole('button', { name: '클립보드 복사', exact: true }).click()
  await expect.poll(async () => (await readClipPng())?.height ?? 0).toBe(200)
  const croppedCopied = (await readClipPng())!
  expect([croppedCopied.width, croppedCopied.height]).toEqual([200, 200])
  await page.getByRole('tab', { name: '스티커', exact: true }).click()

  // Ctrl/Cmd+Shift+C must NOT trigger while typing in a text input or when a modal dialog is open.
  await page.getByRole('tab', { name: '스티커 만들기', exact: true }).click()
  await page.getByRole('tab', { name: '내용', exact: true }).click()
  const titleInput = page.getByRole('textbox', { name: '스티커 제목' })
  await app.evaluate(({ clipboard }) => clipboard.clear())
  await titleInput.focus()
  await page.keyboard.press('ControlOrMeta+Shift+C')
  await page.waitForTimeout(200)
  expect(await readClipPng()).toBeNull()

  // Outside input in 스티커 만들기, Ctrl/Cmd+Shift+C copies the sticker.
  await page.getByTestId('maker-preview').click()
  await page.keyboard.press('ControlOrMeta+Shift+C')
  await expect.poll(async () => (await readClipPng())?.width ?? 0).toBeGreaterThan(0)
  await expect(page.getByRole('status')).toContainText('클립보드에 복사했습니다')

  // Open modal dialog -> Ctrl/Cmd+Shift+C must be ignored.
  await page.getByRole('button', { name: '여러 문구 한 번에…' }).click()
  await expect(page.getByRole('dialog', { name: '여러 문구 한 번에 만들기' })).toBeVisible()
  await app.evaluate(({ clipboard }) => clipboard.clear())
  await page.keyboard.press('ControlOrMeta+Shift+C')
  await page.waitForTimeout(200)
  expect(await readClipPng()).toBeNull()
  await page.getByRole('button', { name: '닫기' }).click()
})

test('단색 덮기와 마스킹 테이프: 완전 불투명 저장·색상 변경·재실행 유지·760×580 가림 패널 스크롤 없음', async () => {
  // High-contrast 4px black/magenta stripes so any bleed-through underneath a region is immediately obvious.
  await writeFile(source, makePng(1200, 800, x => Math.floor(x / 4) % 2 ? [255, 0, 255, 255] : [0, 0, 0, 255]))
  await select(source); await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await page.getByRole('tab', { name: /가림/ }).click()

  // 1. Solid color cover: strength slider replaced by swatches + color picker.
  await page.getByRole('radio', { name: '▭ 사각형' }).click()
  await page.getByRole('radio', { name: '단색', exact: true }).click()
  await expect(page.getByRole('slider', { name: '가림 강도 슬라이더' })).toHaveCount(0)
  await expect(page.getByRole('radiogroup', { name: '가림 색상' })).toBeVisible()
  await page.getByRole('radio', { name: '노랑', exact: true }).click()

  const frame = page.getByTestId('canvas-frame'), box = (await frame.boundingBox())!
  const scale = Number(await frame.getAttribute('data-scale'))
  const at = (x: number, y: number) => [box.x + x * scale, box.y + y * scale] as const

  await page.mouse.move(...at(100, 100)); await page.mouse.down()
  await page.mouse.move(...at(360, 260), { steps: 8 }); await page.mouse.up()
  await expect(page.getByTestId('region-count')).toHaveText('1')
  await expect(page.getByRole('button', { name: '가림 1: 단색', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await field('중심 X', 230); await field('중심 Y', 180); await field('영역 너비', 260); await field('영역 높이', 160)

  // Custom color input updates the region and undoes in one step.
  const picker = page.getByLabel('직접 색 고르기', { exact: true })
  await picker.fill('#1f2937')
  await expect(page.getByRole('radio', { name: '검정', exact: true })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('button', { name: '실행 취소', exact: true }).click()
  await expect(page.getByRole('radio', { name: '노랑', exact: true })).toHaveAttribute('aria-checked', 'true')

  // 2. Masking tape: auto-selects rect, defaults to kraft, then change to pink.
  await page.mouse.click(...at(1050, 700))
  await expect(page.getByTestId('region-target')).toContainText('다음에 그릴')
  await page.getByRole('radio', { name: '◯ 원형' }).click()
  await page.getByRole('radio', { name: '테이프', exact: true }).click()
  await expect(page.getByRole('radio', { name: '▭ 사각형' })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('radio', { name: '연분홍', exact: true }).click()

  await page.mouse.move(...at(500, 350)); await page.mouse.down()
  await page.mouse.move(...at(900, 510), { steps: 8 }); await page.mouse.up()
  await expect(page.getByTestId('region-count')).toHaveText('2')
  await expect(page.getByRole('button', { name: '가림 2: 테이프', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await field('중심 X', 700); await field('중심 Y', 430); await field('영역 너비', 400); await field('영역 높이', 160)

  // 3. Save and decode PNG: verify 100% opaque coverage and untouched outside pixels.
  await save()
  const saved = await output()
  // Solid (#fef08a = [254, 240, 138]): identical across both black & magenta stripes.
  for (const [x, y] of [[230, 180], [234, 180], [150, 140], [310, 220]]) {
    expect(pixel(saved, x, y)).toEqual([254, 240, 138, 255])
  }
  // Tape (#fbcfe8 = [251, 207, 232]): fully opaque pink family, zero bleed-through across adjacent 4px black/magenta stripes.
  const tapeBlackStripe = pixel(saved, 700, 430)
  const tapeMagentaStripe = pixel(saved, 704, 430)
  for (const p of [tapeBlackStripe, tapeMagentaStripe, pixel(saved, 640, 410), pixel(saved, 760, 450)]) {
    expect(p[3]).toBe(255)
    expect(Math.abs(p[0] - 251)).toBeLessThanOrEqual(30)
    expect(Math.abs(p[1] - 207)).toBeLessThanOrEqual(30)
    expect(Math.abs(p[2] - 232)).toBeLessThanOrEqual(30)
  }
  // Adjacent stripes underneath have 255 contrast, yet tape pixels over them are virtually identical (no bleed-through).
  expect(Math.abs(tapeBlackStripe[0] - tapeMagentaStripe[0])).toBeLessThanOrEqual(5)
  expect(Math.abs(tapeBlackStripe[2] - tapeMagentaStripe[2])).toBeLessThanOrEqual(5)
  // Outside pixels remain exact original black/magenta stripes.
  expect(pixel(saved, 1050, 700)).toEqual([0, 0, 0, 255])
  expect(pixel(saved, 1054, 700)).toEqual([255, 0, 255, 255])

  // 4. 760×580 minimum window: switching all 4 region styles never causes right panel scroll or clipping.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(580)
  for (const styleName of ['블러', '모자이크', '단색', '테이프'] as const) {
    await page.getByRole('radio', { name: styleName, exact: true }).click()
    const fit = await page.evaluate(() => {
      const aside = document.querySelector('aside')!
      const panel = document.querySelector('.region-panel')!
      const radios = [...document.querySelectorAll('.region-styles button')]
      return {
        page: document.documentElement.scrollHeight > window.innerHeight + 1 || document.documentElement.scrollWidth > window.innerWidth + 1,
        aside: aside.scrollHeight > aside.clientHeight + 1 || aside.scrollWidth > aside.clientWidth + 1,
        panel: panel.scrollHeight > panel.clientHeight + 1 || panel.scrollWidth > panel.clientWidth + 1,
        clipped: radios.some(item => item.scrollWidth > item.clientWidth + 1)
      }
    })
    expect(fit, `760×580 가림 탭 (${styleName})`).toEqual({ page: false, aside: false, panel: false, clipped: false })
  }

  // 5. Last chosen style & color persist across app restart (remember.ts).
  await page.getByRole('radio', { name: '테이프', exact: true }).click()
  await page.getByRole('radio', { name: '연분홍', exact: true }).click()
  await restartWithLibrary()
  await page.getByRole('tab', { name: /가림/ }).click()
  await expect(page.getByRole('radio', { name: '테이프', exact: true })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('radio', { name: '연분홍', exact: true })).toHaveAttribute('aria-checked', 'true')
  expect(errors).toEqual([])
})
