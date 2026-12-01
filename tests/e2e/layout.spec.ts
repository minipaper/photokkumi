import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { PNG } from 'pngjs'
import { layoutProblems } from './layout-check'
import { killTree, removeDir } from './process-cleanup'

// Walks every mode and side-panel tab at the three reference window sizes and runs the shared layout lint.
// Set PHOTOKKUMI_LAYOUT_SHOTS=/some/dir to also save a screenshot of each stop (used for visual review).
const SHOTS = process.env.PHOTOKKUMI_LAYOUT_SHOTS ?? ''
const SIZES: [number, number][] = [[760, 580], [1024, 768], [1180, 820]]
let directory: string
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
  } else if (!child) await target.close().catch(() => undefined)
  launched.delete(target)
}
function makePng(width: number, height: number, pixel: (x: number, y: number) => number[]) {
  const image = new PNG({ width, height })
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) image.data.set(pixel(x, y), (y * width + x) * 4)
  return PNG.sync.write(image)
}

test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'photokkumi-layout-'))
  await writeFile(join(directory, '가로 사진.png'), makePng(480, 320, (x, y) => [x % 256, y % 256, 160, 255]))
  await writeFile(join(directory, '세로 사진.png'), makePng(320, 480, (x, y) => [200, x % 256, y % 256, 255]))
  // A sticker (orange disc with a darker center) for the 스티커 효과 controls.
  await writeFile(join(directory, '스티커.png'), makePng(240, 240, (x, y) => { const r = Math.hypot(x - 120, y - 120); return r < 50 ? [180, 70, 20, 255] : r < 100 ? [255, 150, 40, 255] : [0, 0, 0, 0] }))
  await writeFile(join(directory, '그림.png'), makePng(200, 160, (x, y) => (x - 100) ** 2 + (y - 80) ** 2 < 3600 ? [40, 40, 40, 255] : [255, 255, 255, 255]))
  if (SHOTS) await mkdir(SHOTS, { recursive: true })
})
// Each test closes its app in `finally`; anything still running (timeout, interrupted run) is killed here.
test.afterAll(async () => {
  for (const child of launched.values()) if (running(child)) killTree(child)
  await removeDir(directory)
})

for (const [width, height] of SIZES) test(`모든 모드·탭 패널 정렬 검사 ${width}×${height}`, async () => {
  test.setTimeout(150_000)
  const app = await electron.launch({ args: [resolve('out/main/index.js'), `--user-data-dir=${join(directory, `profile-${width}`)}`], env: { ...process.env, ELECTRON_RENDERER_URL: '', PHOTOKKUMI_DEFAULT_STICKERS: 'none' } })
  launched.set(app, app.process())
  try {
    const page: Page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
    await expect(page.getByRole('button', { name: '사진 열기', exact: true })).toBeVisible()
    const select = (paths: string[]) => app.evaluate(({ dialog }, selected) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: selected }) }, paths)
    const found: string[] = []
    const snap = async (name: string) => {
      if (!SHOTS) return
      await page.screenshot({ path: join(SHOTS, `${width}x${height}-${name}.png`) })
      // Panels that scroll get a second shot from the bottom so every row is reviewed.
      if (await page.evaluate(() => [...document.querySelectorAll('aside *, dialog[open] *')].filter(node => node.scrollHeight > node.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(node).overflowY))
        .map(node => { node.scrollTop = node.scrollHeight; return node }).length > 0)) {
        await delay(80)
        await page.screenshot({ path: join(SHOTS, `${width}x${height}-${name}-bottom.png`) })
        await page.evaluate(() => { for (const node of document.querySelectorAll('aside *, dialog[open] *')) node.scrollTop = 0 })
      }
    }
    const check = async (name: string, root = 'body') => {
      await delay(120)
      await snap(name)
      for (const problem of await layoutProblems(page, root)) found.push(`[${name}] ${problem}`)
      // Windows' Malgun Gothic sets Hangul at a full em, wider than macOS' Apple SD Gothic Neo (about 0.86em). Check again with
      // Malgun Gothic itself where installed, or AppleGothic (same full-em Hangul) on macOS.
      await page.evaluate(() => { const style = document.createElement('style'); style.id = 'layout-wide-font'; style.textContent = '* { font-family: "Malgun Gothic", AppleGothic, sans-serif !important; }'; document.head.append(style) })
      await snap(`${name}-wide`)
      for (const problem of await layoutProblems(page, root)) found.push(`[${name} · wide font] ${problem}`)
      await page.evaluate(() => document.getElementById('layout-wide-font')?.remove())
    }
    const tabs = async (list: string, name: string) => {
      const group = page.getByRole('tablist', { name: list, exact: true })
      for (const tab of await group.getByRole('tab').all()) {
        if (!await tab.isEnabled()) continue
        await tab.click()
        await check(`${name}-${(await tab.textContent() ?? '').replace(/\d+$/, '').trim()}`)
      }
    }
    const mode = (name: string) => page.getByRole('tab', { name, exact: true }).click()

    await select([join(directory, '가로 사진.png'), join(directory, '세로 사진.png')])
    await page.getByRole('button', { name: '사진 열기', exact: true }).click()
    await expect(page.getByRole('button', { name: /^사진 2:/ })).toBeVisible()
    await tabs('편집 패널', 'edit')
    await page.getByRole('tab', { name: '스티커', exact: true }).click()
    await page.getByRole('button', { name: /^저장 설정/ }).click()
    await tabs('저장 설정 탭', 'settings')
    await page.keyboard.press('Escape')

    await mode('사진 합치기'); await tabs('합치기 방식', 'collage')
    await mode('동영상'); await check('video')
    await mode('썸네일 만들기'); await tabs('썸네일 패널', 'thumb')
    // 캔버스 비율 16:9: the template tab shows the 1:1-only hint over the disabled list.
    const ratios = page.getByRole('radiogroup', { name: '캔버스 비율', exact: true })
    await page.getByRole('tab', { name: '배경', exact: true }).click()
    await ratios.getByRole('radio', { name: '16:9', exact: true }).click()
    await page.getByRole('tab', { name: '템플릿', exact: true }).click()
    await expect(page.getByRole('note')).toBeVisible()
    await check('thumb-template-16x9')
    await page.getByRole('tab', { name: '배경', exact: true }).click()
    await ratios.getByRole('radio', { name: '1:1', exact: true }).click()
    await page.getByRole('tab', { name: '꾸미기', exact: true }).click()
    // 스티커 효과: a placed sticker with 흰 테두리+그림자 and the detail rows open (썸네일 꾸미기, then the photo editor).
    await select([join(directory, '스티커.png')])
    await page.getByRole('button', { name: '스티커 관리', exact: true }).click()
    await page.getByRole('button', { name: 'PNG 등록', exact: true }).click()
    await expect(page.getByRole('button', { name: 'PNG 등록', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '관리 닫기', exact: true }).click()
    await page.getByRole('button', { name: '스티커 배치', exact: true }).click()
    await page.getByRole('radio', { name: '흰 테두리+그림자', exact: true }).click()
    await page.getByRole('button', { name: '세부 조정', exact: true }).click()
    await delay(800) // the effect layers bake in a worker; give the preview time to show them in the screenshots
    await check('thumb-sticker-effect')
    await page.getByRole('radio', { name: /^도형/ }).click()
    await page.getByRole('button', { name: '도형 넣기: 사각형' }).click()
    await check('thumb-deco-shapes')
    await mode('사진 편집')
    await page.getByRole('tab', { name: '스티커', exact: true }).click()
    await page.getByRole('button', { name: '스티커 배치', exact: true }).click()
    await page.getByRole('combobox', { name: '스티커 효과', exact: true }).selectOption('outline-shadow')
    await delay(400)
    await check('edit-sticker-effect')
    await mode('스티커 만들기')
    await page.getByRole('radio', { name: '블로그 문구', exact: true }).click(); await tabs('스티커 만들기 패널', 'sticker')
    await page.getByRole('radio', { name: '구분선', exact: true }).click(); await tabs('구분선 패널', 'divider')
    await mode('이모티콘 만들기'); await tabs('이모티콘 만들기 패널', 'emoticon')
    await page.getByRole('tab', { name: '캐릭터', exact: true }).click()
    await page.getByRole('radio', { name: /^내 캐릭터/ }).click()
    await select([join(directory, '그림.png')])
    await page.getByRole('button', { name: '+ 그림 가져오기', exact: true }).click()
    await expect(page.getByRole('region', { name: '그림 가져오기' })).toBeVisible()
    await check('emoticon-picture-import', 'dialog[open]')
    await page.keyboard.press('Escape')
    await mode('요약 카드 만들기'); await tabs('요약 카드 패널', 'card')

    if (found.length) console.log(found.join('\n'))
    expect(found).toEqual([])
  } finally { await closeApp(app) }
})
