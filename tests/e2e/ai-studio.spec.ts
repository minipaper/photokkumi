import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { STUDIO_TOTAL_BYTES, type StudioRunRequest } from '../../src/shared/ai-studio'
import { layoutProblems } from './layout-check'
import { closeServer, killTree, removeDir } from './process-cleanup'
import { serveSyntheticOrmbg } from './synthetic-ormbg'
import { StudioFixture } from '../studio-helpers'

// AI 변환 with the engine replaced in the main process: every "generated" picture is a tinted copy of the input, so pixels can be checked.
// PHOTOKKUMI_STUDIO_SHOTS=/dir saves screenshots; PHOTOKKUMI_STUDIO_PHOTOS=/dir uses real photos (cafe1.jpg, cup.jpg, book.jpg) in them.
const SHOTS = process.env.PHOTOKKUMI_STUDIO_SHOTS ?? ''
const PHOTOS = process.env.PHOTOKKUMI_STUDIO_PHOTOS ?? ''
const SIZES: [number, number][] = [[760, 580], [1024, 768], [1180, 820]]
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const makePng = (width: number, height: number, fill: (x: number, y: number) => number[]) => {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) png.data.set(fill(x, y), (y * width + x) * 4)
  return PNG.sync.write(png)
}
const pixel = (image: { width: number; data: Uint8Array }, x: number, y: number) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)]
const near = (actual: number[], expected: number[], tolerance = 4) =>
  expect(actual.every((value, i) => Math.abs(value - expected[i]) <= tolerance), `${actual} ≈ ${expected}`).toBe(true)

let directory = '', server: Server | undefined
const launched = new Set<ChildProcess>()
test.beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'pk-e2e-studio-')) })
test.afterEach(async () => {
  for (const child of launched) if (child.exitCode === null && child.signalCode === null) killTree(child)
  launched.clear()
  if (server) { await closeServer(server); server = undefined }
  await removeDir(directory)
})

/** Three tries are drawn and checked before a failure shows; CI machines need more than the usual 5 s. */
const THREE_TRIES = 20_000

test('가짜 엔진으로 실제 경로 전체: 내려받기 → 변환 → 저장 → 삭제', async () => {
  const fixture = await new StudioFixture().open(), manifest = join(directory, 'studio-manifest.json'), source = join(directory, '풍경.png')
  await writeFile(manifest, JSON.stringify(fixture.manifest()))
  await writeFile(source, makePng(800, 600, x => x < 400 ? [200, 60, 100, 255] : [60, 180, 100, 255]))
  const app = await electron.launch({ args: [resolve('out/main/index.js'), `--user-data-dir=${join(directory, '한글 프로필')}`],
    env: { ...process.env, ELECTRON_RENDERER_URL: '', PHOTOKKUMI_DEFAULT_STICKERS: 'none', PHOTOKKUMI_AI_STUDIO_MANIFEST: manifest } })
  launched.add(app.process())
  try {
    const page = await app.firstWindow()
    await page.getByRole('tab', { name: 'AI 변환', exact: true }).click()
    await app.evaluate(({ dialog }, paths) => { let call = 0; dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths[Math.min(call++, 1)]] }) }, [source, directory])
    await page.getByRole('button', { name: '내려받기', exact: true }).click()
    await expect(primary(page, '그림으로 바꾸기')).toBeVisible()
    await page.getByRole('button', { name: '사진 고르기' }).click()
    await page.getByLabel('추가 요청').fill('SLOWTEST')
    await primary(page, '그림으로 바꾸기').click()
    // Unpacking and starting the engine takes longer on a busy CI machine.
    await expect(page.getByText(/[1-4]\/4단계/)).toBeVisible({ timeout: 20_000 })
    await page.getByRole('button', { name: '취소', exact: true }).click()
    await expect(primary(page, '그림으로 바꾸기')).toBeEnabled()
    await page.getByLabel('추가 요청').fill('따뜻한 빛')
    await primary(page, '그림으로 바꾸기').click()
    await expect(results(page)).toHaveCount(1)
    await saveButton(page).click()
    await expect(status(page)).toContainText('풍경_illust_result.png')
    const saved = PNG.sync.read(await readFile(join(directory, '풍경_illust_result.png')))
    expect([saved.width, saved.height]).toEqual([1600, 1200])
    const left = pixel(saved, 300, 600), right = pixel(saved, 1300, 600)
    expect(left[0]).toBeGreaterThan(left[1] + 40); expect(right[1]).toBeGreaterThan(right[0] + 40)
    page.once('dialog', prompt => void prompt.accept())
    await page.getByRole('button', { name: 'AI 파일 삭제' }).click()
    await expect(page.getByRole('button', { name: '내려받기', exact: true })).toBeVisible()
  } finally { await quit(app); await fixture.close() }
})

interface MockState {
  calls: (Omit<StudioRunRequest, 'png'> & { width: number; height: number })[]
  /** How many of the next pictures come back with everything moved sideways. */
  shifts: number
  /** How many of the next edits come back unchanged. */
  same: number
  hang: boolean
  supported: boolean; installed: boolean; received: number; hardware: 'good' | 'slow'
  finishDownload?(): void
}
type MockGlobal = typeof globalThis & { studio: MockState }

async function start(options: { installed?: boolean; supported?: boolean; manifest?: string } = {}) {
  const app = await electron.launch({ args: [resolve('out/main/index.js'), `--user-data-dir=${join(directory, 'profile')}`],
    env: { ...process.env, ELECTRON_RENDERER_URL: '', PHOTOKKUMI_DEFAULT_STICKERS: 'none', ...(options.manifest ? { PHOTOKKUMI_AI_MODEL_MANIFEST: options.manifest } : {}) } })
  launched.add(app.process())
  const page = await app.firstWindow()
  await app.evaluate(({ ipcMain, nativeImage }, { total, installed, supported }) => {
    const state: MockState = (globalThis as MockGlobal).studio = { calls: [], shifts: 0, same: 0, hang: false, supported, installed, received: 0, hardware: 'good' }
    const status = () => ({ supported: state.supported, installed: state.installed, downloading: false, running: false, totalBytes: total, receivedBytes: state.installed ? total : state.received, hardware: state.hardware })
    const ok = (value: unknown) => ({ ok: true, value })
    let stopRun: (() => void) | null = null, stopDownload: (() => void) | null = null
    const handle = (channel: string, run: Parameters<typeof ipcMain.handle>[1]) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, run) }
    handle('studio:status', () => ok(status()))
    handle('studio:download', event => new Promise(done => {
      state.received = total * 0.4
      event.sender.send('studio:download-progress', { received: state.received, total, phase: 'downloading' })
      stopDownload = () => done({ ok: false, error: '취소했습니다.' })
      state.finishDownload = () => { state.installed = true; done(ok(status())) }
    }))
    handle('studio:download-cancel', () => { stopDownload?.(); return ok(null) })
    handle('studio:delete', () => { state.installed = false; state.received = 0; return ok(status()) })
    handle('studio:run', async (event, request: StudioRunRequest) => {
      const input = nativeImage.createFromBuffer(Buffer.from(request.png)), { width, height } = input.getSize()
      state.calls.push({ job: request.job, ratio: request.ratio, seed: request.seed, width, height })
      event.sender.send('studio:run-progress', { phase: 'drawing', step: 2, steps: 4 })
      if (state.hang) { await new Promise<void>(done => { stopRun = done }); await new Promise(done => setTimeout(done, 150)) }
      const from = input.toBitmap(), out = Buffer.alloc(from.length), dx = state.shifts-- > 0 ? 40 : 0
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const source = (y * width + Math.max(0, x - dx)) * 4, target = (y * width + x) * 4
        // BGRA: blue falls to 80 %, red and green stay.
        out[target] = from[source] * 0.8; out[target + 1] = from[source + 1]; out[target + 2] = from[source + 2]; out[target + 3] = 255
      }
      // 수정: only the top left quarter changes, to plain green; the rest is redrawn as it was.
      if (request.job.kind === 'edit' || request.job.kind === 'retouch') {
        from.copy(out)
        if (state.same-- <= 0) for (let y = 0; y < height / 4; y++) for (let x = 0; x < width / 4; x++) out.set([40, 200, 40, 255], (y * width + x) * 4)
      }
      return ok({ png: nativeImage.createFromBitmap(out, { width, height }).toPNG(), seed: request.seed, elapsedMs: 5 })
    })
    handle('studio:run-cancel', () => { stopRun?.(); return ok(null) })
  }, { total: STUDIO_TOTAL_BYTES, installed: options.installed ?? true, supported: options.supported ?? true })
  await page.reload()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.getByRole('tab', { name: 'AI 변환', exact: true }).click()
  return {
    app, page, errors,
    choose: (paths: string[]) => app.evaluate(({ dialog }, chosen) => { dialog.showOpenDialog = async () => ({ canceled: !chosen.length, filePaths: chosen }) }, paths),
    set: (patch: Partial<MockState>) => app.evaluate((_electron, value) => { Object.assign((globalThis as MockGlobal).studio, value) }, patch),
    calls: () => app.evaluate(() => (globalThis as MockGlobal).studio.calls),
    resize: (width: number, height: number) => app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size[0], size[1]), [width, height]),
    requestClose: () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  }
}
const quit = async (app: ElectronApplication) => {
  const child = app.process()
  // Skips the unsaved-results question, which would keep the app open.
  await app.evaluate(({ app }) => { setTimeout(() => app.exit(0), 0) }).catch(() => undefined)
  await Promise.race([app.close().catch(() => undefined), new Promise(done => setTimeout(done, 5_000))])
  if (child.exitCode === null && child.signalCode === null) killTree(child)
}
const primary = (page: Page, name: string) => page.getByRole('complementary', { name: 'AI 변환 설정' }).getByRole('button', { name, exact: true })
const results = (page: Page) => page.getByRole('group', { name: '결과', exact: true }).getByRole('button', { name: /^결과 \d+( · 저장됨)?$/ })
const status = (page: Page) => page.locator('.statusbar [role=status]')
const saveButton = (page: Page) => page.getByRole('button', { name: '저장', exact: true }).first()

test('사진 한 장: 화풍 고르기 → 변환 → 비교 → 타이틀 → PNG·JPG 저장, 원본 불변, 닫기 확인', async () => {
  // Red left half, green right half; 4:3 is the nearest ratio of 1000×700.
  const source = join(directory, '풍경.png'), original = makePng(1000, 700, x => x < 500 ? [200, 60, 100, 255] : [60, 180, 100, 255])
  await writeFile(source, original)
  const { app, page, choose, calls, requestClose, errors } = await start()
  try {
    await expect(saveButton(page)).toBeDisabled()
    await expect(primary(page, '그림으로 바꾸기')).toBeDisabled()
    await choose([source])
    await page.getByRole('button', { name: '사진 고르기' }).click()
    const stage = page.getByRole('img', { name: /바꿀 사진/ })
    await expect(stage).toBeVisible()
    await expect(page.getByLabel('캔버스 비율')).toHaveValue('4:3')
    // Every style shows its bundled preview; a blocked file would fall back to a text tile.
    const previews = page.getByRole('group', { name: '화풍' }).locator('img')
    await expect(previews).toHaveCount(15)
    await expect.poll(() => previews.evaluateAll(list => list.every(node => (node as HTMLImageElement).naturalWidth === 192))).toBe(true)
    await page.getByRole('group', { name: '화풍' }).getByRole('button', { name: '수채화' }).click()
    await page.getByLabel('추가 요청').fill('따뜻한 빛')
    await primary(page, '그림으로 바꾸기').click()
    await expect(results(page)).toHaveCount(1)
    await expect(primary(page, '다시 바꾸기')).toBeEnabled()
    expect(await calls()).toMatchObject([{ job: { kind: 'photo', styleId: 'watercolor', additional: '따뜻한 빛' }, ratio: '4:3', width: 1024, height: 768 }])

    // The before picture shows only while the button is held.
    const box = (await page.getByRole('button', { name: '원본 보기' }).boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await expect(page.getByRole('img', { name: '바꾸기 전' })).toBeVisible()
    await page.mouse.up()
    await expect(page.getByTestId('studio-result')).toBeVisible()

    await choose([])
    await saveButton(page).click()
    await expect(status(page)).toContainText('저장을 취소했습니다')
    await choose([directory])
    await saveButton(page).click()
    await expect(status(page)).toContainText('풍경_illust_result.png')
    const saved = PNG.sync.read(await readFile(join(directory, '풍경_illust_result.png')))
    expect([saved.width, saved.height]).toEqual([1600, 1200])
    near(pixel(saved, 300, 600), [200, 60, 80]); near(pixel(saved, 1300, 600), [60, 180, 80])

    await expect(page.getByRole('checkbox', { name: '타이틀 넣기' })).not.toBeChecked()
    await page.getByRole('checkbox', { name: '타이틀 넣기' }).check()
    await page.getByRole('textbox', { name: '제목', exact: true }).fill('카페 산책')
    await page.getByLabel('타이틀 템플릿').selectOption('ribbon')
    await page.getByLabel('타이틀 팔레트').selectOption({ label: '바다 남색' })
    await page.getByLabel('타이틀 크기').fill('1.25')
    const font = page.getByLabel('타이틀 글꼴')
    await expect(font).toHaveValue('gowunbatang')
    await expect(font.locator('option')).toHaveCount(19)
    const preview = page.getByTestId('studio-result')
    const ink = (x: number, y: number) => preview.locator('canvas').evaluate((node, [px, py]) => {
      const canvas = node as HTMLCanvasElement
      return [...canvas.getContext('2d')!.getImageData(canvas.width * px, canvas.height * py, 1, 1).data.slice(0, 3)]
    }, [x, y])
    await expect.poll(async () => (await ink(0.4, 0.82)).join()).toBe('31,78,121')
    const shown = () => preview.locator('canvas').evaluate(node => (node as HTMLCanvasElement).toDataURL())
    const firstFont = await shown()
    await font.selectOption('gaegu')
    await expect.poll(shown).not.toBe(firstFont)
    const area = (await preview.boundingBox())!
    await page.mouse.move(area.x + area.width * 0.5, area.y + area.height * 0.85)
    await page.mouse.down()
    await page.mouse.move(area.x + area.width * 0.65, area.y + area.height * 0.7, { steps: 10 })
    await page.mouse.up()
    await expect.poll(async () => (await ink(0.55, 0.67)).join()).toBe('31,78,121')
    await page.getByLabel('저장 형식').selectOption('jpg')
    await page.getByRole('checkbox', { name: '타이틀 넣기' }).focus()
    await page.keyboard.press(`${mod}+s`)
    await expect(status(page)).toContainText('풍경_illust_result_title.jpg')
    const titledBytes = await readFile(join(directory, '풍경_illust_result_title.jpg')), titled = jpeg.decode(titledBytes)
    expect([titled.width, titled.height]).toEqual([1600, 1200])
    expect(titledBytes.includes(Buffer.from('Exif\0\0', 'latin1'))).toBe(false)
    near(pixel(titled, 880, 804), [31, 78, 121], 12)
    near(pixel(titled, 100, 300), [200, 60, 80], 8)
    await page.keyboard.press(`${mod}+Shift+c`)
    await expect(status(page)).toContainText('클립보드에 복사했습니다')
    const copied = PNG.sync.read(Buffer.from(await app.evaluate(async ({ clipboard }) => {
      const item = (await clipboard.read()).find(entry => entry.types.includes('image/png'))!
      return [...new Uint8Array(await (await item.getType('image/png')).arrayBuffer())]
    })))
    await page.getByLabel('저장 형식').selectOption('png')
    await saveButton(page).click()
    await expect(status(page)).toContainText('풍경_illust_result_title.png')
    expect(copied.data.equals(PNG.sync.read(await readFile(join(directory, '풍경_illust_result_title.png'))).data)).toBe(true)
    await saveButton(page).click()
    await expect(status(page)).toContainText('풍경_illust_result_title_1.png')
    // Switching the title off gives the plain picture back; switching it on again keeps what was typed.
    await page.getByRole('checkbox', { name: '타이틀 넣기' }).uncheck()
    await expect(page.getByRole('textbox', { name: '제목', exact: true })).toBeHidden()
    await expect.poll(async () => (await ink(0.55, 0.67)).join()).not.toBe('31,78,121')
    await expect(primary(page, '다시 바꾸기')).toBeVisible()
    await page.getByRole('checkbox', { name: '타이틀 넣기' }).check()
    await expect(page.getByRole('textbox', { name: '제목', exact: true })).toHaveValue('카페 산책')
    await expect.poll(async () => (await ink(0.55, 0.67)).join()).toBe('31,78,121')
    // Arrow keys nudge the title, which makes the result unsaved again.
    await preview.focus()
    await page.keyboard.press('Shift+ArrowDown')
    await expect(page.getByText(/1600 × 1200 px · 저장 전/)).toBeVisible()
    await saveButton(page).click()
    await expect(page.getByText(/1600 × 1200 px · 저장됨/)).toBeVisible()
    expect(await calls()).toHaveLength(1)

    // The title belongs to its own result; a new result starts without one.
    await page.getByRole('button', { name: '접기' }).click()
    await primary(page, '다시 바꾸기').click()
    await expect(results(page)).toHaveCount(2)
    await expect(page.getByRole('checkbox', { name: '타이틀 넣기' })).not.toBeChecked()
    await page.getByRole('checkbox', { name: '타이틀 넣기' }).check()
    await expect(page.getByRole('textbox', { name: '제목', exact: true })).toHaveValue('')
    await results(page).first().click()
    await expect(page.getByRole('textbox', { name: '제목', exact: true })).toHaveValue('카페 산책')

    // Closing asks only because of the unsaved second result; cancelling keeps the work, saving writes it.
    await requestClose()
    const close = page.getByRole('dialog', { name: '저장하지 않은 그림' })
    await expect(close).toContainText('AI로 만든 그림 1장을 저장하지 않았습니다. 저장하지 않고 닫으면 삭제됩니다.')
    await close.getByRole('button', { name: '취소' }).click()
    await expect(close).toBeHidden()
    await expect(results(page)).toHaveCount(2)
    await page.getByRole('tab', { name: '사진 편집', exact: true }).click()
    await page.getByRole('tab', { name: 'AI 변환', exact: true }).click()
    await expect(results(page)).toHaveCount(2)
    expect(errors).toEqual([])
    await requestClose()
    const closed = page.waitForEvent('close')
    await close.getByRole('button', { name: '모두 저장하고 닫기' }).click()
    await closed
    expect((await readdir(directory)).filter(name => name.startsWith('풍경_')).sort()).toEqual(['풍경_illust_result.png', '풍경_illust_result_1.png', '풍경_illust_result_title.jpg', '풍경_illust_result_title.png', '풍경_illust_result_title_1.png', '풍경_illust_result_title_2.png'])
    expect(hash(await readFile(source))).toBe(hash(original))
  } finally { await quit(app) }
})

test('닫기에서 저장이 취소되거나 실패하면 앱과 작업이 그대로 남는다', async () => {
  const source = join(directory, '풍경.png')
  await writeFile(source, makePng(600, 800, () => [120, 160, 90, 255]))
  const { app, page, choose, requestClose } = await start()
  try {
    await choose([source])
    await page.getByRole('button', { name: '사진 고르기' }).click()
    await primary(page, '그림으로 바꾸기').click()
    await expect(results(page)).toHaveCount(1)
    const close = page.getByRole('dialog', { name: '저장하지 않은 그림' })
    for (const folder of [[], [join(directory, '없는 폴더')]]) {
      await choose(folder)
      await requestClose()
      await close.getByRole('button', { name: '모두 저장하고 닫기' }).click()
      await expect(close).toBeHidden()
      await expect(results(page)).toHaveCount(1)
    }
    await expect(page.getByRole('alert')).toContainText('저장하지 못했습니다')
  } finally { await quit(app) }
})

test('여러 장 합치기: 마스크 보정·레이어·실행 취소 뒤 저장 없이 바로 변환, 배치만 있으면 닫을 때 묻지 않는다', async () => {
  const served = await serveSyntheticOrmbg(directory); server = served.server
  const cup = join(directory, '컵.png'), ball = join(directory, '공.png')
  const cupBytes = makePng(400, 200, (x, y) => (x >= 40 && x < 140 && y >= 50 && y < 150) || (x >= 260 && x < 350 && y >= 55 && y < 145) ? [255, 255, 255, 255] : [0, 0, 0, 255])
  await writeFile(cup, cupBytes)
  await writeFile(ball, makePng(200, 200, (x, y) => (x - 100) ** 2 + (y - 100) ** 2 <= 72 ** 2 ? [250, 244, 220, 255] : [0, 0, 0, 255]))
  const { app, page, choose, calls, requestClose, errors } = await start({ manifest: served.manifest })
  try {
    await page.getByRole('button', { name: '여러 장 합치기' }).click()
    const dialog = page.getByRole('dialog', { name: '사진 누끼 넣기' })
    await choose([cup])
    await dialog.getByRole('button', { name: '＋ 사진 열기' }).click()
    const stage = dialog.getByTestId('cutout-stage')
    await expect(stage).toBeVisible()
    const target = (await stage.boundingBox())!
    await page.mouse.move(target.x + target.width * 0.04, target.y + target.height * 0.1)
    await page.mouse.down()
    await page.mouse.move(target.x + target.width * 0.44, target.y + target.height * 0.9)
    await page.mouse.up()
    await dialog.getByRole('button', { name: /AI 모델 다운로드/ }).click()
    await dialog.getByRole('button', { name: '누끼 만들기 (1장)' }).click()
    await dialog.getByRole('button', { name: '콜라주에 넣기 (1개)' }).click()
    await expect(dialog).toBeHidden()
    const layer = page.getByLabel('누끼 레이어'), undo = page.getByRole('button', { name: '실행 취소' })
    await expect(layer.locator('option')).toHaveCount(1)

    // Second cutout with a brushed mask.
    await page.getByRole('button', { name: '사진 누끼 넣기' }).click()
    await choose([ball])
    await dialog.getByRole('button', { name: '＋ 사진 열기' }).click()
    await dialog.getByRole('button', { name: '누끼 만들기 (1장)' }).click()
    await dialog.getByRole('button', { name: '마스크 보정' }).click()
    const editor = page.getByRole('dialog', { name: '누끼 마스크 보정' }), mask = editor.getByRole('img', { name: '마스크 보정 캔버스' })
    expect(await layoutProblems(page, 'dialog[open]')).toEqual([])
    const maskAlpha = () => mask.evaluate(node => { const canvas = node as HTMLCanvasElement; return canvas.getContext('2d')!.getImageData(canvas.width * 0.4, canvas.height * 0.5, 1, 1).data[3] })
    await editor.getByRole('button', { name: '지우기 브러시' }).click()
    const area = (await mask.boundingBox())!
    await page.mouse.click(area.x + area.width * 0.4, area.y + area.height * 0.5)
    await expect.poll(maskAlpha).toBe(0)
    await editor.getByRole('button', { name: '실행 취소' }).click()
    await expect.poll(maskAlpha).toBeGreaterThan(50)
    await editor.getByRole('button', { name: '마스크 적용' }).click()
    await dialog.getByRole('button', { name: '콜라주에 넣기 (1개)' }).click()
    await expect(layer.locator('option:checked')).toHaveText('2. 공.png')

    // Each tool is one undo step.
    const board = page.getByRole('group', { name: '일러스트 콜라주 캔버스' })
    const snap = () => board.locator('canvas').evaluate(node => (node as HTMLCanvasElement).toDataURL())
    const settle = () => page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    await settle()
    const initial = await snap()
    const place = (await board.boundingBox())!
    await page.mouse.move(place.x + place.width * 0.58, place.y + place.height * 0.56)
    await page.mouse.down()
    await page.mouse.move(place.x + place.width * 0.3, place.y + place.height * 0.3, { steps: 8 })
    await page.mouse.up()
    await settle()
    expect(await snap()).not.toBe(initial)
    await page.keyboard.press(`${mod}+z`)
    await expect.poll(snap).toBe(initial)
    await page.getByRole('button', { name: '뒤로', exact: true }).click()
    await expect(layer.locator('option:checked')).toHaveText('1. 공.png')
    const flip = page.getByRole('button', { name: '좌우 반전' })
    await flip.click()
    await expect(flip).toHaveAttribute('aria-pressed', 'true')
    await settle()
    const crisp = await snap()
    await page.getByLabel('가장자리 페더링').selectOption('4')
    await expect(page.getByLabel('가장자리 페더링')).toHaveValue('4')
    await expect.poll(snap).not.toBe(crisp)
    await page.getByLabel('캔버스 비율').selectOption('1:1')
    await expect(page.getByText(/1:1 · 1600 × 1600 px/)).toBeVisible()
    await page.getByRole('button', { name: '선택 누끼 삭제' }).click()
    await expect(layer.locator('option')).toHaveCount(1)
    await undo.click(); await expect(layer.locator('option')).toHaveCount(2)
    await undo.click(); await expect(page.getByLabel('캔버스 비율')).toHaveValue('3:4')
    await undo.click(); await undo.click(); await undo.click()
    await expect.poll(snap).toBe(initial)
    await page.keyboard.press(`${mod}+Shift+z`)
    await expect(layer.locator('option').first()).toHaveText('1. 공.png')
    await undo.click()

    // A layout alone never prompts: 취소 is not needed, so the next close request must succeed straight away (checked at the end).
    await primary(page, '그림으로 바꾸기').click()
    await expect(results(page)).toHaveCount(1)
    expect((await calls())[0]).toMatchObject({ job: { kind: 'collage', styleId: 'travel_poster' }, ratio: '3:4', width: 768, height: 1024 })
    page.once('dialog', prompt => { expect(prompt.message()).toContain('저장하지 않은 결과'); void prompt.accept() })
    await page.getByRole('button', { name: '결과 1 지우기' }).click()
    await expect(results(page)).toHaveCount(0)
    await expect(board).toBeVisible()
    expect(hash(await readFile(cup))).toBe(hash(cupBytes))
    expect(errors).toEqual([])
    const closed = page.waitForEvent('close')
    await requestClose()
    await closed
  } finally { await quit(app) }
})

test('여러 장 합치기: 옮기기·마스크·반전·페더링·비율·회전·잘림이 AI 입력과 저장 결과에 그대로 반영되고 8개까지 넣는다', async () => {
  test.setTimeout(120_000)
  const served = await serveSyntheticOrmbg(directory); server = served.server
  // A cup with coffee on top and a handle; another bright subject lies outside the target box.
  const cup = join(directory, '피사체.png'), ball = join(directory, '원형.png')
  await writeFile(cup, makePng(400, 200, (x, y) => {
    const rim = ((x - 86) / 40) ** 2 + ((y - 63) / 13) ** 2 <= 1, base = ((x - 86) / 36) ** 2 + ((y - 130) / 11) ** 2 <= 1
    const side = y >= 63 && y <= 130 && Math.abs(x - 86) < 40 - (y - 63) / 17, handle = ((x - 126) / 23) ** 2 + ((y - 94) / 22) ** 2
    if (rim && ((x - 86) / 34) ** 2 + ((y - 63) / 9) ** 2 <= 1) return [236, 197, 164, 255]
    return rim || base || side || (handle >= 0.42 && handle <= 1) || (y >= 55 && y < 145 && x >= 260 && x < 350) ? [255, 255, 255, 255] : [0, 0, 0, 255]
  }))
  await writeFile(ball, makePng(200, 200, (x, y) => (x - 100) ** 2 + (y - 100) ** 2 <= 72 ** 2 ? [250, 244, 220, 255] : [0, 0, 0, 255]))
  const extra = Array.from({ length: 8 }, (_, i) => join(directory, `작은 ${i}.png`))
  for (const path of extra) await writeFile(path, makePng(80, 80, (x, y) => x > 20 && x < 60 && y > 20 && y < 60 ? [255, 255, 255, 255] : [0, 0, 0, 255]))
  const { app, page, choose, errors } = await start({ manifest: served.manifest })
  const dialog = page.getByRole('dialog', { name: '사진 누끼 넣기' }), board = page.getByRole('group', { name: '일러스트 콜라주 캔버스' })
  const add = async (paths: string[]) => { await choose(paths); await dialog.getByRole('button', { name: '＋ 사진 열기' }).click() }
  const dragBoard = async (from: [number, number], to: [number, number]) => {
    const area = (await board.boundingBox())!
    await page.mouse.move(area.x + area.width * from[0], area.y + area.height * from[1])
    await page.mouse.down()
    await page.mouse.move(area.x + area.width * to[0], area.y + area.height * to[1], { steps: 12 })
    await page.mouse.up()
  }
  let made = 0
  /** Makes a picture from the current layout, saves it and returns to the layout. */
  const convert = async () => {
    await primary(page, made ? '다시 바꾸기' : '그림으로 바꾸기').click()
    await expect(results(page)).toHaveCount(made + 1)
    await choose([directory])
    const name = `피사체_illust_result${made ? `_${made}` : ''}.png`
    await saveButton(page).click()
    await expect(status(page)).toContainText(name)
    made++
    await page.getByRole('button', { name: '배치', exact: true }).click()
    await expect(board).toBeVisible()
    return PNG.sync.read(await readFile(join(directory, name)))
  }
  try {
    await page.getByRole('button', { name: '여러 장 합치기' }).click()
    await add([cup])
    const stage = dialog.getByTestId('cutout-stage')
    await expect(stage).toBeVisible()
    const target = (await stage.boundingBox())!
    await page.mouse.move(target.x + target.width * 0.04, target.y + target.height * 0.1)
    await page.mouse.down()
    await page.mouse.move(target.x + target.width * 0.44, target.y + target.height * 0.9)
    await page.mouse.up()
    await dialog.getByRole('button', { name: /AI 모델 다운로드/ }).click()
    await dialog.getByRole('button', { name: '누끼 만들기 (1장)' }).click()
    await dialog.getByRole('button', { name: '콜라주에 넣기 (1개)' }).click()
    await expect(board).toBeVisible()
    await dragBoard([0.5, 0.5], [0.75, 0.5])
    const portrait = await convert()
    expect([portrait.width, portrait.height]).toEqual([1200, 1600])
    near(pixel(portrait, 900, 800), [255, 255, 204])
    near(pixel(portrait, 600, 800), pixel(portrait, 10, 800), 2)

    // The hole brushed into the left of the ball is on its right after flipping.
    await page.getByRole('button', { name: '사진 누끼 넣기' }).click()
    await add([ball])
    await dialog.getByRole('button', { name: '누끼 만들기 (1장)' }).click()
    await dialog.getByRole('button', { name: '마스크 보정' }).click()
    const editor = page.getByRole('dialog', { name: '누끼 마스크 보정' })
    await editor.getByRole('button', { name: '지우기 브러시' }).click()
    await editor.getByRole('slider', { name: '브러시 크기' }).fill('20')
    const mask = (await editor.getByRole('img', { name: '마스크 보정 캔버스' }).boundingBox())!
    await page.mouse.click(mask.x + mask.width * 0.4, mask.y + mask.height * 0.5)
    await editor.getByRole('button', { name: '마스크 적용' }).click()
    await dialog.getByRole('button', { name: '콜라주에 넣기 (1개)' }).click()
    await expect(page.getByLabel('누끼 레이어').locator('option')).toHaveCount(2)
    await dragBoard([0.58, 0.56], [0.36, 0.56])
    await page.getByRole('button', { name: '좌우 반전' }).click()
    await page.getByLabel('가장자리 페더링').selectOption('2')
    await page.getByLabel('캔버스 비율').selectOption('1:1')
    await page.getByRole('checkbox', { name: '타이틀 안전 영역' }).check()
    await expect(page.getByText(/1:1 · 1600 × 1600 px/)).toBeVisible()
    const square = await convert(), red = (x: number, y: number) => pixel(square, x, y)[0]
    expect([square.width, square.height]).toEqual([1600, 1600])
    expect(red(480, 895)).toBeGreaterThan(red(645, 895) + 5)
    expect(red(50, 50)).toBeGreaterThan(red(50, 1550) + 12)
    expect(Math.abs(red(128, 1320) - red(48, 1320))).toBeLessThanOrEqual(1)

    // A quarter turn with the rotation handle brings the coffee from the top of the cup to its right.
    await page.getByRole('button', { name: '선택 누끼 삭제' }).click()
    await page.getByLabel('캔버스 비율').selectOption('4:3')
    await page.waitForTimeout(200)
    const handleY = await board.locator('canvas').evaluate(node => {
      const canvas = node as HTMLCanvasElement, center = Math.round(canvas.width * 0.75)
      const { data } = canvas.getContext('2d')!.getImageData(center - 8, 0, 16, Math.floor(canvas.height / 2))
      for (let i = 0; i < data.length; i += 4) if (data[i + 2] - data[i] > 54 && data[i + 2] > 210) return (Math.floor(i / 64) + 3) / canvas.height
      return -1
    })
    expect(handleY).toBeGreaterThan(0)
    await dragBoard([0.75, handleY], [0.94, 0.5])
    const turned = await convert()
    let count = 0, sumX = 0
    for (let y = 0; y < turned.height; y += 4) for (let x = 0; x < turned.width; x += 4) { const [r, g, b] = pixel(turned, x, y); if (r - g > 22 && g - b > 40) { count++; sumX += x } }
    expect(count).toBeGreaterThan(30)
    expect(sumX / count).toBeGreaterThan(1280)
    await dragBoard([0.75, 0.5], [0.97, 0.5])
    expect(pixel(await convert(), 1599, 600)[0]).toBeGreaterThan(232)

    await page.getByRole('button', { name: '사진 누끼 넣기' }).click()
    await add(extra)
    await dialog.getByRole('button', { name: '누끼 만들기 (8장)' }).click()
    await dialog.getByRole('button', { name: '콜라주에 넣기 (8개)' }).click({ timeout: 60_000 })
    await expect(dialog.getByRole('alert')).toContainText('최대 8개')
    await dialog.getByRole('button', { name: '닫기' }).click()
    await expect(page.getByLabel('누끼 레이어').locator('option')).toHaveCount(1)
    expect(errors).toEqual([])
  } finally { await quit(app) }
})

test('제품 스튜디오 물건: 오려내기 → 배경 → 위치 재시도·실패 안내·취소', async () => {
  const served = await serveSyntheticOrmbg(directory); server = served.server
  const source = join(directory, '병.png'), bytes = makePng(300, 400, (x, y) => x >= 100 && x < 200 && y >= 80 && y < 320 ? [255, 255, 255, 255] : [0, 0, 0, 255])
  await writeFile(source, bytes)
  const { app, page, choose, calls, set, errors } = await start({ manifest: served.manifest })
  try {
    await page.getByRole('radio', { name: '제품 스튜디오' }).click()
    await choose([source])
    await page.getByRole('button', { name: '사진 고르기' }).click()
    const dialog = page.getByRole('dialog', { name: '제품 오려내기' })
    await dialog.getByRole('button', { name: /AI 모델 다운로드/ }).click()
    await dialog.getByRole('button', { name: '누끼 만들기', exact: true }).click()
    await dialog.getByRole('button', { name: '제품으로 쓰기', exact: true }).click()
    await expect(page.getByRole('img', { name: '제품 배치 밑그림' })).toBeVisible()
    await page.getByRole('group', { name: '배경' }).getByRole('button', { name: '단색 배경' }).click()
    await page.getByRole('radiogroup', { name: '배경색' }).getByRole('radio', { name: '세이지' }).click()

    // The first picture has moved, so a second one is made with another seed.
    await set({ shifts: 1 })
    await primary(page, '배경 만들기').click()
    await expect(results(page)).toHaveCount(1)
    const runs = await calls()
    expect(runs).toHaveLength(2)
    expect(runs[0].job).toEqual({ kind: 'product', subject: 'object', sceneId: 'solid_color', color: 'sage' })
    expect(runs[0].seed).not.toBe(runs[1].seed)
    await choose([directory])
    await saveButton(page).click()
    await expect(status(page)).toContainText('병_illust_result.png')
    const saved = PNG.sync.read(await readFile(join(directory, '병_illust_result.png')))
    expect([saved.width, saved.height]).toEqual([1200, 1600])
    near(pixel(saved, 60, 60), [205, 205, 164])
    // The product keeps its own pixels with only part of the AI's blue loss (strength 0.75).
    const [r, g, b] = pixel(saved, 600, 900)
    expect(r).toBeGreaterThan(250); expect(g).toBeGreaterThan(250)
    expect(b).toBeGreaterThan(210); expect(b).toBeLessThan(225)

    await set({ shifts: 3 })
    await primary(page, '배경 만들기').click()
    await expect(page.getByRole('alert')).toContainText('제품 위치가 맞지 않았습니다. 다른 배경을 고르거나 다시 시도하세요.', { timeout: THREE_TRIES })
    expect(await calls()).toHaveLength(5)
    await expect(results(page)).toHaveCount(1)

    await set({ hang: true, shifts: 0 })
    await primary(page, '배경 만들기').click()
    await expect(page.getByRole('status', { name: '만들기 상태' })).toHaveText('그리는 중')
    await expect(page.getByText(/2\/4단계/)).toBeVisible()
    await page.getByRole('button', { name: '취소', exact: true }).click()
    await expect(status(page)).toContainText('취소했습니다')
    // The late answer of the cancelled run is dropped.
    await page.waitForTimeout(400)
    await expect(results(page)).toHaveCount(1)
    await set({ hang: false })
    await primary(page, '배경 만들기').click()
    await expect(results(page)).toHaveCount(2)
    expect(hash(await readFile(source))).toBe(hash(bytes))
    expect(errors).toEqual([])
  } finally { await quit(app) }
})

test('제품 스튜디오 요청사항: 배경을 만든 뒤 반영하고, 보이는 사진만 다시 고친다', async () => {
  const source = join(directory, '책.png')
  await writeFile(source, makePng(400, 500, (x, y) => x > 60 && x < 340 && y > 70 && y < 430 ? [30, 90, 200, 255] : [220, 210, 200, 255]))
  const { app, page, choose, calls, set, errors } = await start()
  try {
    await page.getByRole('radio', { name: '제품 스튜디오' }).click()
    await page.getByRole('radio', { name: '책·상자' }).click()
    await choose([source])
    await page.getByRole('button', { name: '사진 고르기' }).click()
    await page.getByRole('dialog', { name: '모서리 맞추기' }).getByRole('button', { name: '제품으로 쓰기' }).click()
    await page.getByRole('group', { name: '배경' }).getByRole('button', { name: '책상 플랫레이' }).click()
    await page.getByLabel('요청사항').fill('커피잔 대신 화분을 놓아줘')
    await primary(page, '배경 만들기').click()
    await expect(results(page)).toHaveCount(1)
    expect((await calls()).map(call => call.job)).toEqual([{ kind: 'product', subject: 'flat', sceneId: 'wood_flatlay', color: 'coral' }, { kind: 'retouch', subject: 'flat', additional: '커피잔 대신 화분을 놓아줘' }])

    // A picture without any change is made again; the new one joins the strip and the old one stays.
    await page.getByLabel('요청사항').fill('연필을 빼줘')
    await set({ same: 1 })
    await choose([directory])
    await saveButton(page).click()
    await expect(status(page)).toContainText('책_illust_result.png')
    const saved = PNG.sync.read(await readFile(join(directory, '책_illust_result.png')))
    near(pixel(saved, 60, 60), [40, 200, 40], 8)
    near(pixel(saved, 1140, 1540), [205, 170, 102], 8)
    await expect(primary(page, '이 사진 고치기')).toBeEnabled()
    // The corner is already green, so every further try changes nothing.
    await primary(page, '이 사진 고치기').click()
    await expect(page.getByRole('alert')).toContainText('요청을 반영하지 못했습니다.', { timeout: THREE_TRIES })
    expect(await calls()).toHaveLength(5)
    await expect(results(page)).toHaveCount(1)
    await page.getByLabel('요청사항').fill('')
    await expect(primary(page, '이 사진 고치기')).toBeDisabled()
    await expect(primary(page, '배경 만들기')).toBeEnabled()
    expect(errors).toEqual([])
  } finally { await quit(app) }
})

test('프롬프트로 수정: 사진 비율 그대로, 바뀐 곳만 새 그림, 이어서 수정·원본에서 다시', async () => {
  const source = join(directory, '풍경.png'), bytes = makePng(1500, 1000, (x, y) => [(x >> 2) % 2 ? 180 : 90, (y >> 2) % 2 ? 170 : 110, 140, 255])
  await writeFile(source, bytes)
  const { app, page, choose, calls, set, errors } = await start()
  try {
    await page.getByRole('radio', { name: '프롬프트로 수정' }).click()
    await choose([source])
    await page.getByRole('button', { name: '사진 고르기' }).click()
    await expect(page.getByRole('img', { name: /바꿀 사진/ })).toBeVisible()
    await expect(page.getByLabel('캔버스 비율')).toHaveValue('3:2')
    await expect(primary(page, '수정하기')).toBeDisabled()
    await page.getByRole('button', { name: '컵을 파란색으로 바꿔줘' }).click()
    await expect(page.getByLabel('수정할 내용')).toHaveValue('컵을 파란색으로 바꿔줘')
    // The first answer changed nothing, so another one is made.
    await set({ same: 1 })
    await primary(page, '수정하기').click()
    await expect(results(page)).toHaveCount(1)
    const runs = await calls()
    expect(runs).toHaveLength(2)
    expect(runs[1]).toMatchObject({ job: { kind: 'edit', additional: '컵을 파란색으로 바꿔줘' }, ratio: '3:2', width: 1056, height: 704 })
    await choose([directory])
    await saveButton(page).click()
    await expect(status(page)).toContainText('풍경_illust_result.png')
    const saved = PNG.sync.read(await readFile(join(directory, '풍경_illust_result.png')))
    expect([saved.width, saved.height]).toEqual([1596, 1064])
    near(pixel(saved, 100, 100), [40, 200, 40], 8)
    // Fine stripes far from the edit are the photo's own.
    const far = [...Array(40).keys()].map(i => pixel(saved, 1200 + i, 900)[0])
    expect(Math.max(...far) - Math.min(...far)).toBeGreaterThan(70)

    // 이어서 수정 starts from the result (nothing new here); the original can be edited again from the strip.
    await primary(page, '이어서 수정하기').click()
    await expect(page.getByRole('alert')).toContainText('요청을 반영하지 못했습니다.', { timeout: THREE_TRIES })
    await page.getByRole('button', { name: '원본', exact: true }).click()
    await primary(page, '수정하기').click()
    await expect(results(page)).toHaveCount(2)
    expect(hash(await readFile(source))).toBe(hash(bytes))
    expect(errors).toEqual([])
  } finally { await quit(app) }
})

test('제품 스튜디오 책·상자: 네 모서리를 맞춰 정면으로 펴고 원본 표지를 되돌려 놓는다', async () => {
  // A tilted cover whose four quarters have their own colors.
  const corners = [[90, 60], [310, 100], [290, 420], [70, 380]], colors = [[220, 40, 40], [40, 170, 60], [50, 70, 200], [230, 200, 40]]
  const side = (a: number[], b: number[], x: number, y: number) => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])
  const mid = (a: number[], b: number[]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  const source = join(directory, '책.png'), bytes = makePng(400, 500, (x, y) => {
    if (!corners.every((corner, i) => side(corner, corners[(i + 1) % 4], x, y) >= 0)) return [235, 235, 235, 255]
    const right = side(mid(corners[0], corners[1]), mid(corners[3], corners[2]), x, y) < 0, low = side(mid(corners[0], corners[3]), mid(corners[1], corners[2]), x, y) > 0
    return [...colors[(low ? 2 : 0) + (right ? 1 : 0)], 255]
  })
  await writeFile(source, bytes)
  const { app, page, choose, calls, errors } = await start()
  try {
    await page.getByRole('radio', { name: '제품 스튜디오' }).click()
    await page.getByRole('radio', { name: '책·상자' }).click()
    await choose([source])
    await page.getByRole('button', { name: '사진 고르기' }).click()
    const dialog = page.getByRole('dialog', { name: '모서리 맞추기' }), names = ['왼쪽 위', '오른쪽 위', '오른쪽 아래', '왼쪽 아래']
    await expect(dialog.getByRole('img', { name: '정면으로 편 모습' })).toBeVisible()
    const stage = (await dialog.locator('.studio-corners').boundingBox())!
    for (const [index, name] of names.entries()) {
      const handle = dialog.getByRole('button', { name: `${name} 모서리` }), box = (await handle.boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(stage.x + corners[index][0] / 400 * stage.width, stage.y + corners[index][1] / 500 * stage.height, { steps: 4 })
      await page.mouse.up()
    }
    const first = dialog.getByRole('button', { name: '왼쪽 위 모서리' }), left = () => first.evaluate(node => parseFloat((node as HTMLElement).style.left))
    const before = await left()
    await first.press('ArrowRight')
    expect(await left()).toBeCloseTo(before + 0.2, 4)
    await first.press('ArrowLeft')
    expect(await layoutProblems(page, 'dialog[open]')).toEqual([])
    await dialog.getByRole('button', { name: '제품으로 쓰기' }).click()
    await expect(page.getByRole('group', { name: '배경' }).getByRole('button', { name: '린넨 플랫레이' })).toHaveAttribute('aria-pressed', 'true')
    await primary(page, '배경 만들기').click()
    await expect(results(page)).toHaveCount(1)
    expect(await calls()).toMatchObject([{ job: { kind: 'product', subject: 'flat', sceneId: 'linen_flatlay' }, ratio: '3:4' }])
    await choose([directory])
    await saveButton(page).click()
    await expect(status(page)).toContainText('책_illust_result.png')
    const saved = PNG.sync.read(await readFile(join(directory, '책_illust_result.png')))
    for (const [index, [x, y]] of [[440, 600], [760, 600], [440, 1000], [760, 1000]].entries()) near(pixel(saved, x, y).slice(0, 2), colors[index].slice(0, 2), 10)
    near(pixel(saved, 60, 60), [232, 224, 168])
    expect(hash(await readFile(source))).toBe(hash(bytes))
    expect(errors).toEqual([])
  } finally { await quit(app) }
})

test('내려받기 전에도 사진을 고를 수 있고, 내려받기·취소·이어받기·삭제와 지원하지 않는 PC를 안내한다', async () => {
  const source = join(directory, '풍경.png')
  await writeFile(source, makePng(600, 800, () => [120, 160, 90, 255]))
  const { app, page, choose, set } = await start({ installed: false })
  const side = page.getByRole('complementary', { name: 'AI 변환 설정' })
  try {
    await expect(side).toContainText('처음 한 번 AI 파일 4.80 GB를 내려받습니다. 사진은 이 PC 밖으로 나가지 않습니다.')
    await choose([source])
    await page.getByRole('button', { name: '사진 고르기' }).click()
    await expect(page.getByRole('img', { name: /바꿀 사진/ })).toBeVisible()
    await page.getByRole('button', { name: '내려받기', exact: true }).click()
    await expect(side.getByText(/4\.80 GB · 40%/)).toBeVisible()
    await side.getByRole('button', { name: '취소' }).click()
    await expect(page.getByRole('button', { name: '이어받기', exact: true })).toBeVisible()
    await expect(page.locator('.statusbar [role=alert]')).toHaveCount(0)
    await page.getByRole('button', { name: '이어받기', exact: true }).click()
    await expect(side.getByText(/40%/)).toBeVisible()
    await app.evaluate(() => (globalThis as MockGlobal).studio.finishDownload!())
    await expect(primary(page, '그림으로 바꾸기')).toBeEnabled()
    page.once('dialog', prompt => void prompt.accept())
    await page.getByRole('button', { name: 'AI 파일 삭제' }).click()
    await expect(page.getByRole('button', { name: '내려받기', exact: true })).toBeVisible()
    await set({ hardware: 'slow' }); await page.reload()
    await page.getByRole('tab', { name: 'AI 변환', exact: true }).click()
    await expect(side).toContainText('그래픽카드가 없거나 메모리가 적은 PC에서는 한 장에 여러 분 걸릴 수 있습니다.')
    await set({ supported: false }); await page.reload()
    await page.getByRole('tab', { name: 'AI 변환', exact: true }).click()
    await expect(side).toContainText('AI 변환은 Windows용 앱에서 쓸 수 있습니다.')
    await expect(page.getByRole('button', { name: '내려받기', exact: true })).toHaveCount(0)
  } finally { await quit(app) }
})

test('결과는 개수 제한 없이 쌓이고 다시 열면 그대로이며, 새로 만들기와 닫기는 잃을 그림이 있을 때만 묻는다', async () => {
  const source = join(directory, '풍경.png')
  await writeFile(source, makePng(600, 800, () => [120, 160, 90, 255]))
  const { app, page, choose, requestClose, errors } = await start()
  try {
    const restart = page.getByRole('button', { name: '새로 만들기' }), shown = page.locator('.illust-canvas-host canvas').first()
    await expect(restart).toBeDisabled()
    await choose([source])
    await page.getByRole('button', { name: '사진 고르기' }).click()
    await primary(page, '그림으로 바꾸기').click()
    for (let count = 2; count <= 20; count++) { await expect(results(page)).toHaveCount(count - 1); await primary(page, '다시 바꾸기').click() }
    await expect(results(page)).toHaveCount(20)
    await expect(primary(page, '다시 바꾸기')).toBeEnabled()
    // The newest one is scrolled into view; the strip scrolls, the window does not.
    await expect(results(page).last()).toBeInViewport()
    await expect(results(page).first()).not.toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    // An old result is unpacked again and saved exactly as it was made.
    await results(page).first().click()
    await expect(page.getByRole('img', { name: '결과를 여는 중' })).toHaveCount(0)
    await expect(shown).toBeVisible()
    await choose([directory])
    await saveButton(page).click()
    await expect(status(page)).toContainText('풍경_illust_result.png')
    const saved = PNG.sync.read(await readFile(join(directory, '풍경_illust_result.png')))
    expect([saved.width, saved.height]).toEqual([1200, 1600])
    near(pixel(saved, 600, 800), [120, 160, 72])
    page.once('dialog', prompt => void prompt.dismiss())
    await restart.click()
    await expect(results(page)).toHaveCount(20)
    const close = page.getByRole('dialog', { name: '저장하지 않은 그림' })
    await requestClose()
    await expect(close).toContainText('AI로 만든 그림 19장을 저장하지 않았습니다.')
    await close.getByRole('button', { name: '취소' }).click()
    page.once('dialog', prompt => { expect(prompt.message()).toContain('저장하지 않은 결과 19개'); void prompt.accept() })
    await restart.click()
    await expect(page.getByRole('button', { name: '사진 고르기' })).toBeVisible()
    await expect(restart).toBeDisabled()
    expect(errors).toEqual([])
    // Nothing made, nothing asked.
    const closed = page.waitForEvent('close')
    await requestClose()
    await closed
    expect((await readdir(directory)).filter(name => name.startsWith('풍경_'))).toEqual(['풍경_illust_result.png'])
  } finally { await quit(app) }
})

test('저장하지 않고 닫기를 고르면 만든 그림을 남기지 않고 닫는다', async () => {
  const source = join(directory, '풍경.png')
  await writeFile(source, makePng(600, 800, () => [120, 160, 90, 255]))
  const { app, page, choose, requestClose } = await start()
  try {
    await choose([source])
    await page.getByRole('button', { name: '사진 고르기' }).click()
    await primary(page, '그림으로 바꾸기').click()
    await expect(results(page)).toHaveCount(1)
    await requestClose()
    const closed = page.waitForEvent('close')
    await page.getByRole('dialog', { name: '저장하지 않은 그림' }).getByRole('button', { name: '저장하지 않고 닫기' }).click()
    await closed
    expect((await readdir(directory)).filter(name => name.startsWith('풍경'))).toEqual(['풍경.png'])
  } finally { await quit(app) }
})

test('760×580·1024×768·1180×820에서 두 화면 모두 넘침·잘림·어긋남이 없다', async () => {
  test.setTimeout(150_000)
  const served = await serveSyntheticOrmbg(directory); server = served.server
  if (SHOTS) await mkdir(SHOTS, { recursive: true })
  const real = (name: string) => PHOTOS && existsSync(join(PHOTOS, name)) ? join(PHOTOS, name) : ''
  const scenery = real('cafe1.jpg') || join(directory, '이름이 아주 긴 여행 사진 파일 2026-12-12.png'), book = real('book.jpg') || join(directory, '책.png'), bottle = join(directory, '병.png')
  if (!real('cafe1.jpg')) await writeFile(scenery, makePng(900, 1200, (x, y) => [x / 4, y / 5, 150, 255]))
  if (!real('book.jpg')) await writeFile(book, makePng(400, 500, (x, y) => x > 60 && x < 340 && y > 70 && y < 430 ? [30, 90, 80, 255] : [220, 210, 200, 255]))
  await writeFile(bottle, makePng(300, 400, (x, y) => x >= 100 && x < 200 && y >= 80 && y < 320 ? [255, 255, 255, 255] : [0, 0, 0, 255]))
  const { app, page, choose, resize, set } = await start({ manifest: served.manifest, installed: false })
  const found: string[] = []
  const check = async (name: string, root = 'body') => {
    for (const [width, height] of SIZES) {
      await resize(width, height)
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height])
      await page.waitForTimeout(150)
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${width}x${height}.png`) })
      const problems = await layoutProblems(page, root)
      problems.push(...await page.evaluate(() => {
        const list: string[] = [], bar = document.querySelector('.toolbar')!.getBoundingClientRect()
        if (document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight) list.push('page scrolls')
        for (const node of document.querySelectorAll<HTMLElement>('.toolbar button, .toolbar select, .studio button, .studio .field-row > span, .studio-caption')) {
          const rect = node.getBoundingClientRect(), label = (node.getAttribute('aria-label') ?? node.textContent ?? '').slice(0, 20)
          if (!rect.width) continue
          if (node.scrollWidth > node.clientWidth + 1 && !node.matches('.studio-version, .cutout-cell')) list.push(`"${label}" is clipped`)
          if (rect.right > innerWidth + 0.5 || rect.left < -0.5) list.push(`"${label}" leaves the window`)
          if (node.closest('.toolbar') && (rect.top < bar.top || rect.bottom > bar.bottom)) list.push(`"${label}" wraps out of the toolbar`)
        }
        // One scrolling area at most in the side panel, and the action below it always in view.
        const scrolling = [...document.querySelectorAll('.studio-side *')].filter(node => node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY))
        if (scrolling.length > 1) list.push(`${scrolling.length} scrollbars in the side panel`)
        const action = document.querySelector('.studio-make')?.getBoundingClientRect()
        if (action && action.bottom > innerHeight) list.push('the action is cut off')
        return list
      }))
      for (const problem of problems) found.push(`[${name} ${width}×${height}] ${problem}`)
    }
  }
  try {
    await check('draw-empty-install')
    await page.getByRole('button', { name: '내려받기', exact: true }).click()
    await check('draw-downloading')
    await app.evaluate(() => (globalThis as MockGlobal).studio.finishDownload!())
    await choose([scenery])
    await page.getByRole('button', { name: '사진 고르기' }).click()
    await expect(page.getByRole('img', { name: /바꿀 사진/ })).toBeVisible()
    await check('draw-ready')
    await set({ hang: true })
    await primary(page, '그림으로 바꾸기').click()
    await expect(page.getByText(/2\/4단계/)).toBeVisible()
    await check('draw-running')
    await page.getByRole('button', { name: '취소', exact: true }).click()
    await expect(primary(page, '그림으로 바꾸기')).toBeEnabled()
    await set({ hang: false })
    await primary(page, '그림으로 바꾸기').click()
    for (let count = 1; count <= 7; count++) { await expect(results(page)).toHaveCount(count); await primary(page, '다시 바꾸기').click() }
    await expect(results(page)).toHaveCount(8)
    await check('draw-result')
    await page.getByRole('checkbox', { name: '타이틀 넣기' }).check()
    await page.getByRole('textbox', { name: '제목', exact: true }).fill('오후의 카페')
    await page.getByRole('textbox', { name: '부제', exact: true }).fill('골목의 작은 쉼표')
    await page.getByLabel('날짜', { exact: true }).fill('2026-12-12')
    await page.waitForTimeout(600)
    await check('draw-title')
    await page.getByRole('button', { name: '접기' }).click()

    await page.getByRole('radio', { name: '여러 장', exact: true }).click()
    await page.getByRole('button', { name: '여러 장 합치기' }).click()
    const cutout = page.getByRole('dialog', { name: '사진 누끼 넣기' })
    await choose([bottle])
    await cutout.getByRole('button', { name: '＋ 사진 열기' }).click()
    await cutout.getByRole('button', { name: /AI 모델 다운로드/ }).click()
    await cutout.getByRole('button', { name: '누끼 만들기 (1장)' }).click()
    await cutout.getByRole('button', { name: '콜라주에 넣기 (1개)' }).click()
    await expect(page.getByLabel('누끼 레이어')).toBeVisible()
    await check('draw-collage')

    await page.getByRole('radio', { name: '제품 스튜디오' }).click()
    await check('product-empty')
    await page.getByRole('button', { name: '사진 고르기' }).click()
    const object = page.getByRole('dialog', { name: '제품 오려내기' })
    await object.getByRole('button', { name: '누끼 사진: 병.png' }).click()
    await object.getByRole('button', { name: '누끼 만들기', exact: true }).click()
    await expect(object.getByRole('button', { name: '제품으로 쓰기', exact: true })).toBeEnabled()
    await check('product-cutout', 'dialog[open]')
    await object.getByRole('button', { name: '제품으로 쓰기', exact: true }).click()
    await page.getByRole('group', { name: '배경' }).getByRole('button', { name: '단색 배경' }).click()
    await check('product-object')
    await page.getByRole('radio', { name: '책·상자' }).click()
    await page.getByRole('button', { name: '사진 고르기' }).click()
    await check('picker', 'dialog[open]')
    await choose([book])
    await page.getByRole('dialog', { name: '사진 고르기' }).getByRole('button', { name: '＋ 사진 열기' }).click()
    const corners = page.getByRole('dialog', { name: '모서리 맞추기' })
    await expect(corners.getByRole('img', { name: '정면으로 편 모습' })).toBeVisible()
    await check('product-corners', 'dialog[open]')
    await corners.getByRole('button', { name: '제품으로 쓰기' }).click()
    await expect(page.getByRole('img', { name: '제품 배치 밑그림' })).toBeVisible()
    await check('product-ready')
    await primary(page, '배경 만들기').click()
    await expect(results(page)).toHaveCount(1)
    await check('product-result')

    await page.getByRole('radio', { name: '프롬프트로 수정' }).click()
    await check('edit-empty')
    await page.getByRole('button', { name: '사진 고르기' }).click()
    await page.getByRole('dialog', { name: '사진 고르기' }).getByRole('button').filter({ has: page.locator('img') }).first().click()
    await expect(page.getByRole('img', { name: /바꿀 사진/ })).toBeVisible()
    await page.getByLabel('수정할 내용').fill('컵을 파란색으로 바꾸고 옆에 작은 포크를 하나 놓아줘')
    await check('edit-ready')
    await primary(page, '수정하기').click()
    await expect(results(page)).toHaveCount(1)
    await check('edit-result')
    if (found.length) console.log(found.join('\n'))
    expect(found).toEqual([])
  } finally { await quit(app) }
})
