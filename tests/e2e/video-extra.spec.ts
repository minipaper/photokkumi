import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync, type ChildProcess } from 'node:child_process'
import { PNG } from 'pngjs'
import { killTree, removeDir } from './process-cleanup'

let app: ElectronApplication
let page: Page
let directory: string
const errors: string[] = []
const launched = new Map<ElectronApplication, ChildProcess>()
const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null
process.once('exit', () => { for (const child of launched.values()) if (running(child)) killTree(child) })

function findFfmpeg(): string | null {
  for (const candidate of [process.env.FFMPEG_PATH, 'ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].filter(Boolean) as string[]) {
    const result = spawnSync(candidate, ['-hide_banner', '-version'], { encoding: 'utf8' })
    if (result.status === 0 && result.stdout.startsWith('ffmpeg version')) return candidate
  }
  return null
}

async function launchApp() {
  const target = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${join(directory, 'profile')}`],
    env: { ...process.env, ELECTRON_RENDERER_URL: '', PHOTOKKUMI_DEFAULT_STICKERS: 'none' }
  })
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

async function relaunch() {
  if (page && !page.isClosed()) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy()))
  await closeApp(app)
  app = await launchApp()
  page = await app.firstWindow()
  page.on('pageerror', error => errors.push(error.message))
  await expect(page.getByRole('button', { name: '사진 열기', exact: true })).toBeVisible()
  await app.context().setOffline(true)
}

async function select(path: string | string[] | null) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({
      canceled: selected === null,
      filePaths: selected ? (Array.isArray(selected) ? selected : [selected]) : []
    })
  }, path)
}

async function drop(paths: string[], selector = 'main') {
  await page.evaluate(() => { const input = document.createElement('input'); input.type = 'file'; input.multiple = true; input.id = 'drop-source'; input.hidden = true; document.body.append(input) })
  await page.locator('#drop-source').setInputFiles(paths)
  await page.evaluate(sel => {
    const input = document.getElementById('drop-source') as HTMLInputElement, transfer = new DataTransfer()
    for (const file of Array.from(input.files ?? [])) transfer.items.add(file)
    const target = document.querySelector(sel)!
    target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    input.remove()
  }, selector)
}

test.beforeEach(async () => {
  errors.length = 0
  directory = await mkdtemp(join(tmpdir(), 'photokkumi-video-extra-'))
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

test('동영상 현재 장면 사진 추출, 목표 용량 5MB 이하 GIF 저장·재실행 유지, 760×580 레이아웃, 잘못된 IPC 거부', async () => {
  const ffmpeg = findFfmpeg()
  test.skip(!ffmpeg, 'ffmpeg가 설치되지 않은 환경')
  test.skip(!/^\s*V\S*\s+(libx264|h264_mf|h264_videotoolbox)\s/m.test(spawnSync(ffmpeg!, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout), 'H.264 인코더가 없는 ffmpeg')

  // 3s 640×480 video: 0–1s red, 1–2s green, 2–3s blue.
  const clip = join(directory, '장면 테스트.mp4')
  expect(spawnSync(ffmpeg!, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=red:s=640x480:r=10:d=1[r];color=c=green:s=640x480:r=10:d=1[g];color=c=blue:s=640x480:r=10:d=1[b];[r][g][b]concat=n=3:v=1:a=0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '14', clip
  ]).status).toBe(0)
  const originalHash = createHash('sha256').update(await readFile(clip)).digest('hex')

  // Before opening any video, extract button is disabled and invalid IPC is rejected.
  await page.getByRole('tab', { name: '동영상' }).click()
  const extractBtn = page.getByRole('button', { name: '현재 장면 사진으로', exact: true })
  await expect(extractBtn).toBeDisabled()
  expect((await page.evaluate(() => window.photokkumi.extractVideoFrame('../../etc/passwd', 0))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.extractVideoFrame('00000000-0000-4000-8000-000000000000', 0.5))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.extractVideoFrame('00000000-0000-4000-8000-000000000000', -1))).ok).toBe(false)
  expect((await page.evaluate(() => window.photokkumi.extractVideoFrame('00000000-0000-4000-8000-000000000000', Number.NaN))).ok).toBe(false)

  // Drop the synthetic MP4 video and wait for preview.
  await drop([clip])
  await expect(page.getByTestId('gif-frame')).toBeVisible({ timeout: 20_000 })
  await expect(extractBtn).toBeEnabled()

  // Invalid IPC against a real loaded video: negative time, beyond duration, out-of-bounds crop.
  await select(clip)
  const opened = await page.evaluate(() => window.photokkumi.openVideo())
  expect(opened.ok).toBe(true)
  const videoId = opened.ok && opened.value ? opened.value.id : ''
  expect(videoId).toBeTruthy()
  expect((await page.evaluate(id => window.photokkumi.extractVideoFrame(id, -0.5), videoId)).ok).toBe(false)
  expect((await page.evaluate(id => window.photokkumi.extractVideoFrame(id, 9.9), videoId)).ok).toBe(false)
  expect((await page.evaluate(id => window.photokkumi.extractVideoFrame(id, 1.5, { x: 0, y: 0, width: 9999, height: 100 }), videoId)).ok).toBe(false)
  expect((await page.evaluate(id => window.photokkumi.extractVideoFrame(id, 1.5, { x: 500, y: 0, width: 200, height: 100 }), videoId)).ok).toBe(false)
  expect((await page.evaluate(id => window.photokkumi.extractVideoFrame(id, 1.5, { x: -1, y: 0, width: 100, height: 100 }), videoId)).ok).toBe(false)

  // Seek to ~1.5s (green segment) on the timeline.
  const track = (await page.getByTestId('gif-track').boundingBox())!
  await page.mouse.click(track.x + track.width * 0.5, track.y + track.height / 2)
  await expect(page.getByTestId('gif-playhead')).toHaveText('1.5s')

  // Extract current frame to photo editor.
  await extractBtn.click()
  await expect(page.getByRole('tab', { name: '사진 편집' })).toHaveAttribute('aria-selected', 'true', { timeout: 15_000 })
  await expect(page.getByRole('status')).toContainText('동영상 장면을 사진 편집으로 가져왔습니다 · 장면 테스트_1.5s.png')
  await expect(page.getByRole('button', { name: '사진 1: 장면 테스트_1.5s.png', exact: true })).toHaveAttribute('aria-pressed', 'true')

  // Save the extracted frame as PNG and verify it matches the green 1.5s frame (640×480).
  await select(directory)
  await expect(page.getByRole('button', { name: '저장하고 다음' })).toBeEnabled()
  await page.keyboard.press('ControlOrMeta+s')
  await expect(page.getByRole('status')).toContainText('저장 완료 · 장면 테스트_1.5s_kkumi.png', { timeout: 15_000 })
  const savedFrame = PNG.sync.read(await readFile(join(directory, '장면 테스트_1.5s_kkumi.png')))
  expect([savedFrame.width, savedFrame.height]).toEqual([640, 480])
  const centerAt = (240 * 640 + 320) * 4
  expect(savedFrame.data[centerAt]).toBeLessThan(40)
  expect(savedFrame.data[centerAt + 1]).toBeGreaterThan(100)
  expect(savedFrame.data[centerAt + 2]).toBeLessThan(40)

  // Switch back to 동영상 mode, verify 760×580 minimum window layout (no overflow/scroll in panel or toolbar).
  await page.getByRole('tab', { name: '동영상' }).click()
  await page.getByRole('radio', { name: 'GIF · 움짤' }).click()
  const maxSizeSelect = page.getByRole('combobox', { name: '목표 용량' })
  await expect(maxSizeSelect).toHaveValue('0')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }))).toEqual({ w: 760, h: 580 })
  const layout = await page.evaluate(() => {
    const bar = document.querySelector('.toolbar')!
    const side = document.querySelector('.gif-side')!
    return {
      pageX: document.documentElement.scrollWidth > window.innerWidth + 1,
      pageY: document.documentElement.scrollHeight > window.innerHeight + 1,
      barX: bar.scrollWidth > bar.clientWidth + 1,
      barHeight: bar.getBoundingClientRect().height,
      sideY: side.scrollHeight > side.clientHeight + 1,
      sideX: side.scrollWidth > side.clientWidth + 1
    }
  })
  expect(layout).toMatchObject({ pageX: false, pageY: false, barX: false, sideY: false, sideX: false })
  expect(layout.barHeight).toBeLessThanOrEqual(52)

  // Select 5MB cap and save GIF.
  await maxSizeSelect.selectOption('5')
  await expect(maxSizeSelect).toHaveValue('5')
  await page.getByRole('button', { name: 'GIF로 저장' }).click()
  await expect(page.getByRole('status')).toContainText('GIF 저장 완료 · 장면 테스트_kkumi.gif', { timeout: 30_000 })
  const gif = await readFile(join(directory, '장면 테스트_kkumi.gif'))
  expect(gif.subarray(0, 6).toString('latin1')).toBe('GIF89a')
  expect(gif.length).toBeLessThanOrEqual(5 * 1024 * 1024)

  // Original video is completely untouched.
  expect(createHash('sha256').update(await readFile(clip)).digest('hex')).toBe(originalHash)

  // Relaunch and confirm 목표 용량 (5MB 이하) persists across restarts.
  await relaunch()
  await drop([clip])
  await expect(page.getByTestId('gif-frame')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('radio', { name: 'GIF · 움짤' }).click()
  await expect(page.getByRole('combobox', { name: '목표 용량' })).toHaveValue('5')
})

test('동영상 배속: 전체 배속(2×)·부분 배속 구간 추가·MP4 자동 무음 저장·타임라인 배지·760×580 레이아웃·잘못된 IPC 거부', async () => {
  const ffmpeg = findFfmpeg()
  test.skip(!ffmpeg, 'ffmpeg가 설치되지 않은 환경')
  test.skip(!/^\s*V\S*\s+(libx264|h264_mf|h264_videotoolbox)\s/m.test(spawnSync(ffmpeg!, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout), 'H.264 인코더가 없는 ffmpeg')

  // 4s video with audio track so we can verify speed mutes audio automatically.
  const clip = join(directory, '배속 테스트.mp4')
  expect(spawnSync(ffmpeg!, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=20:duration=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip
  ]).status).toBe(0)
  const originalHash = createHash('sha256').update(await readFile(clip)).digest('hex')

  await page.getByRole('tab', { name: '동영상' }).click()
  await drop([clip])
  await expect(page.getByTestId('gif-frame')).toBeVisible({ timeout: 20_000 })

  // Switch to MP4 so full 4.0s clip is selected and audio checkbox starts enabled.
  await page.getByRole('radio', { name: 'MP4 · 동영상' }).click()
  await page.getByRole('spinbutton', { name: '끝 시간' }).fill('4')
  await expect(page.getByTestId('video-audio')).toHaveText('포함')

  // Open 배속 tab: choose whole 2× speed first, verify output length halves (4.0초 → 2.0초) and audio becomes muted.
  await page.getByRole('tab', { name: '배속' }).click()
  await page.getByRole('radiogroup', { name: '기본 배속' }).getByRole('radio', { name: '2×' }).click()
  await expect(page.getByTestId('speed-output-span')).toContainText('4.0초 → 2.0초')

  // Reset to 1× and add a partial speed segment (1.0~3.0s at 4× -> output 2.5s).
  await page.getByRole('radiogroup', { name: '기본 배속' }).getByRole('radio', { name: '1×' }).click()
  await page.getByRole('button', { name: '+ 구간 추가' }).click()
  await expect(page.getByTestId('speed-segment-count')).toHaveText('1')
  await expect(page.getByTestId('speed-span')).toHaveCount(1)

  const segCard = page.getByTestId('speed-segment-0')
  await segCard.getByRole('spinbutton', { name: '구간 1 시작' }).fill('1')
  await segCard.getByRole('spinbutton', { name: '구간 1 끝' }).fill('3')
  await segCard.getByRole('radiogroup', { name: '구간 1 배속' }).getByRole('radio', { name: '4×' }).click()
  await expect(page.getByTestId('speed-output-span')).toContainText('4.0초 → 2.5초')
  await expect(page.getByTestId('speed-span')).toContainText('4×')

  // Check 760×580 minimum window layout on the speed tab (no horizontal overflow).
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 580))
  await expect.poll(() => page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }))).toEqual({ w: 760, h: 580 })
  const speedLayout = await page.evaluate(() => {
    const side = document.querySelector('.gif-side')!
    const panel = document.querySelector('.video-speed-panel')!
    return {
      pageX: document.documentElement.scrollWidth > window.innerWidth + 1,
      sideX: side.scrollWidth > side.clientWidth + 1,
      panelX: panel.scrollWidth > panel.clientWidth + 1
    }
  })
  expect(speedLayout).toEqual({ pageX: false, sideX: false, panelX: false })

  // Switch back to 저장 tab: verify muted status and save MP4.
  await page.getByRole('tab', { name: '저장' }).click()
  await expect(page.getByTestId('gif-span')).toContainText('4.0초 → 2.5초')
  await expect(page.getByTestId('video-audio')).toHaveText('무음 (배속)')
  await expect(page.getByRole('checkbox', { name: '소리 포함' })).toBeDisabled()

  await select(directory)
  await page.getByRole('button', { name: 'MP4로 저장' }).click()
  await expect(page.getByRole('status')).toContainText('MP4 저장 완료 · 배속 테스트_kkumi.mp4', { timeout: 30_000 })

  // Probe the saved MP4: duration ~2.5s and no audio stream.
  const outMp4 = join(directory, '배속 테스트_kkumi.mp4')
  const probeStderr = spawnSync(ffmpeg!, ['-hide_banner', '-i', outMp4], { encoding: 'utf8' }).stderr
  const durMatch = /Duration:\s*00:00:(\d+(?:\.\d+)?)/.exec(probeStderr)
  expect(durMatch).toBeTruthy()
  const outDuration = Number(durMatch![1])
  expect(outDuration).toBeGreaterThan(2.1)
  expect(outDuration).toBeLessThan(2.9)
  expect(/Stream #[^\n]*Audio:/.test(probeStderr)).toBe(false)

  // Invalid speed IPC values are rejected by main.
  await select(clip)
  const opened = await page.evaluate(() => window.photokkumi.openVideo())
  const videoId = opened.ok && opened.value ? opened.value.id : ''
  expect((await page.evaluate(id => window.photokkumi.exportMp4(id, { start: 0, end: 4, width: 0, audio: false, speed: 99 as never }, null), videoId)).ok).toBe(false)
  expect((await page.evaluate(id => window.photokkumi.exportMp4(id, { start: 0, end: 4, width: 0, audio: false, speedSegments: [{ start: 3, end: 1, speed: 2 }] }, null), videoId)).ok).toBe(false)

  // Original video SHA-256 unchanged.
  expect(createHash('sha256').update(await readFile(clip)).digest('hex')).toBe(originalHash)
})
