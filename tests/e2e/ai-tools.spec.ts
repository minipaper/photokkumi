import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { PNG } from 'pngjs'
import { removeDir, closeServer } from './process-cleanup'

const hash = (bytes: Buffer | Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function makePng(width: number, height: number, fill: (x: number, y: number) => [number, number, number, number]): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fill(x, y)
      const i = (y * width + x) * 4
      png.data[i] = r
      png.data[i + 1] = g
      png.data[i + 2] = b
      png.data[i + 3] = a
    }
  }
  return PNG.sync.write(png)
}

function rgbaAt(png: PNG, x: number, y: number): [number, number, number, number] {
  const i = (y * png.width + x) * 4
  return [png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3]]
}

/** Minimal protobuf encoder for tiny synthetic ONNX models (~200 bytes) used in offline E2E tests. */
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
const fFloat = (field: number, val: number) => {
  const b = Buffer.alloc(4)
  b.writeFloatLE(val, 0)
  return Buffer.concat([tag(field, 5), b])
}
function tensorType(dims: (number | string)[], elemType = 1): Buffer {
  const shape = Buffer.concat(dims.map(d => fBytes(1, typeof d === 'string' ? fBytes(2, d) : fVarint(1, d))))
  const tensor = Buffer.concat([fVarint(1, elemType), fBytes(2, shape)])
  return fBytes(1, tensor)
}
function valueInfo(name: string, dims: (number | string)[], elemType = 1): Buffer {
  return Buffer.concat([fBytes(1, name), fBytes(2, tensorType(dims, elemType))])
}
function tensorProto(name: string, dims: number[], floats?: number[], int64s?: number[]): Buffer {
  const parts: Buffer[] = []
  for (const d of dims) parts.push(fVarint(1, d))
  if (floats) {
    parts.push(fVarint(2, 1)) // FLOAT
    for (const v of floats) parts.push(fFloat(4, v))
  } else if (int64s) {
    parts.push(fVarint(2, 7)) // INT64
    for (const v of int64s) parts.push(fVarint(7, v))
  }
  parts.push(fBytes(8, name))
  return Buffer.concat(parts)
}
function nodeProto(opType: string, inputs: string[], outputs: string[], attrs: Buffer[] = []): Buffer {
  return Buffer.concat([
    ...inputs.map(i => fBytes(1, i)),
    ...outputs.map(o => fBytes(2, o)),
    fBytes(4, opType),
    ...attrs.map(a => fBytes(5, a))
  ])
}
function attrInts(name: string, vals: number[]): Buffer {
  return Buffer.concat([fBytes(1, name), ...vals.map(v => fVarint(8, v)), fVarint(20, 7)]) // INTS (field 8)
}
function attrInt(name: string, val: number): Buffer {
  return Buffer.concat([fBytes(1, name), fVarint(3, val), fVarint(20, 2)]) // INT
}
function attrTensor(name: string, tensor: Buffer): Buffer {
  return Buffer.concat([fBytes(1, name), fBytes(5, tensor), fVarint(20, 4)]) // TENSOR
}
function wrapOnnxModel(graph: Buffer): Buffer {
  const opset = Buffer.concat([fBytes(1, ''), fVarint(2, 17)])
  return Buffer.concat([fVarint(1, 8), fBytes(7, graph), fBytes(8, opset)])
}

/**
 * Tiny valid ONNX model for LaMa E2E:
 * Takes `image` [1,3,512,512] and `mask` [1,1,512,512]; outputs `output` [1,3,512,512] filled with constant 200.0.
 */
function makeSyntheticLamaOnnx(): Buffer {
  const shapeNode = nodeProto('Shape', ['image'], ['img_shape'])
  const constVal = tensorProto('v', [1], [200.0])
  const cosNode = nodeProto('ConstantOfShape', ['img_shape'], ['filled'], [attrTensor('value', constVal)])
  // Touch `mask` cleanly with Mul(mask, 0) + Add so both inputs are consumed by the graph
  const zeroInit = tensorProto('zero', [1], [0.0])
  const mulNode = nodeProto('Mul', ['mask', 'zero'], ['m0'])
  const addNode = nodeProto('Add', ['filled', 'm0'], ['output'])
  const graph = Buffer.concat([
    fBytes(1, shapeNode),
    fBytes(1, cosNode),
    fBytes(1, mulNode),
    fBytes(1, addNode),
    fBytes(2, 'synthetic_lama'),
    fBytes(5, zeroInit),
    fBytes(11, valueInfo('image', [1, 3, 512, 512])),
    fBytes(11, valueInfo('mask', [1, 1, 512, 512])),
    fBytes(12, valueInfo('output', [1, 3, 512, 512]))
  ])
  return wrapOnnxModel(graph)
}

/**
 * Tiny valid ONNX model for ORMBG E2E:
 * Takes `pixel_values` [1,3,1024,1024]; outputs `alphas` [1,1,1024,1024] = mean across RGB channels (white=1, black=0).
 */
function makeSyntheticOrmbgOnnx(): Buffer {
  // Opset 17 ReduceMean uses `axes` as an INTS attribute rather than a second input.
  const reduce = nodeProto('ReduceMean', ['pixel_values'], ['alphas'], [attrInts('axes', [1]), attrInt('keepdims', 1)])
  const graph = Buffer.concat([
    fBytes(1, reduce),
    fBytes(2, 'synthetic_ormbg'),
    fBytes(11, valueInfo('pixel_values', [1, 3, 1024, 1024])),
    fBytes(12, valueInfo('alphas', [1, 1, 1024, 1024]))
  ])
  return wrapOnnxModel(graph)
}

/**
 * Tiny valid ONNX model for ESDNet E2E:
 * Takes dynamic `input` [1,3,height,width] in [0..1]; outputs `output` = input * 0.5 + 0.25
 * (damps high-frequency stripe contrast by 50% while colorFix preserves the mean background color).
 */
function makeSyntheticEsdnetOnnx(): Buffer {
  const halfInit = tensorProto('half', [1], [0.5])
  const biasInit = tensorProto('bias', [1], [0.25])
  const mulNode = nodeProto('Mul', ['input', 'half'], ['scaled'])
  const addNode = nodeProto('Add', ['scaled', 'bias'], ['output'])
  const graph = Buffer.concat([
    fBytes(1, mulNode),
    fBytes(1, addNode),
    fBytes(2, 'synthetic_esdnet'),
    fBytes(5, halfInit),
    fBytes(5, biasInit),
    fBytes(11, valueInfo('input', [1, 3, 'height', 'width'])),
    fBytes(12, valueInfo('output', [1, 3, 'height', 'width']))
  ])
  return wrapOnnxModel(graph)
}

let app: ElectronApplication | undefined
let page: Page
let directory = ''
let server: Server | undefined
let errors: string[] = []

async function launch(userDataDir: string, manifestPath: string) {
  errors = []
  app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: {
      ...process.env,
      PHOTOKKUMI_DEFAULT_STICKERS: 'none',
      PHOTOKKUMI_AI_MODEL_MANIFEST: manifestPath
    }
  })
  page = await app.firstWindow()
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`))
  page.on('console', msg => { if (msg.type() === 'error') errors.push(`console: ${msg.text()}`) })
  await page.waitForLoadState('domcontentloaded')
}

async function closeApp(instance: ElectronApplication) {
  const child = instance.process()
  const exited = child.exitCode !== null ? Promise.resolve() : new Promise<void>(resolve => child.once('exit', () => resolve()))
  await instance.close()
  await exited
}

async function select(paths: string | string[]) {
  await app!.evaluate(({ dialog }, value) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: Array.isArray(value) ? value : [value] })
  }, paths)
}

test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pk-e2e-ai-'))
})

test.afterEach(async () => {
  if (app) {
    if (page && !page.isClosed()) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy()))
    await closeApp(app)
    app = undefined
  }
  if (server) {
    await closeServer(server!)
    server = undefined
  }
  await removeDir(directory)
  expect(errors).toEqual([])
})

test('온디맨드 AI 모델 다운로드·AI 지우개·AI 배경 제거(투명·단색·흐림)·그림 가져오기·모델 삭제·보안 IPC 거부', async () => {
  const lamaBytes = makeSyntheticLamaOnnx()
  const ormbgBytes = makeSyntheticOrmbgOnnx()
  const esdnetBytes = makeSyntheticEsdnetOnnx()
  let serveCorruptLama = false

  server = createServer((req, res) => {
    if (req.url === '/lama.onnx') {
      const body = serveCorruptLama ? Buffer.alloc(lamaBytes.length, 0xee) : lamaBytes
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(body.length) })
      res.end(body)
      return
    }
    if (req.url === '/ormbg.onnx') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(ormbgBytes.length) })
      res.end(ormbgBytes)
      return
    }
    if (req.url === '/esdnet.onnx') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(esdnetBytes.length) })
      res.end(esdnetBytes)
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as { port: number }).port

  const userData = join(directory, 'userdata')
  const manifestPath = join(directory, 'ai-manifest.json')
  await writeFile(manifestPath, JSON.stringify({
    lama: { url: `http://127.0.0.1:${port}/lama.onnx`, bytes: lamaBytes.length, sha256: hash(lamaBytes) },
    ormbg: { url: `http://127.0.0.1:${port}/ormbg.onnx`, bytes: ormbgBytes.length, sha256: hash(ormbgBytes) },
    esdnet: { url: `http://127.0.0.1:${port}/esdnet.onnx`, bytes: esdnetBytes.length, sha256: hash(esdnetBytes) }
  }))

  // Test photo: dark outer background with subtle stripes on bottom-left (for ESDNet demoire test)
  // and bright white center subject (so synthetic ORMBG matte separates center=1, corner=0)
  const photoPath = join(directory, 'subject.png')
  const outDir = join(directory, '결과')
  await mkdir(outDir)
  await writeFile(photoPath, makePng(300, 300, (x, y) => {
    if (x >= 90 && x < 210 && y >= 90 && y < 210) return [255, 255, 255, 255]
    if (y >= 240 && x < 80) {
      const band = (y % 4) < 2 ? 120 : 40
      return [band, band, band, 255]
    }
    return [10, 20, 40, 255]
  }))
  const originalHash = hash(await readFile(photoPath))

  await launch(userData, manifestPath)

  // 1. 잘못된 AI 모델 ID IPC 거부 확인
  const badIpc = await page.evaluate(async () => ({
    dl: await window.photokkumi.downloadAiModel('../etc/passwd' as 'lama'),
    del: await window.photokkumi.deleteAiModel('unknown' as 'lama')
  }))
  expect(badIpc.dl).toEqual({ ok: false, error: '유효하지 않은 AI 모델 요청입니다.' })
  expect(badIpc.del).toEqual({ ok: false, error: '유효하지 않은 AI 모델 요청입니다.' })

  // 2. 사진 열기 → 출력 형식 PNG로 설정
  await select([photoPath])
  await page.getByRole('button', { name: '사진 열기', exact: true }).click()
  await expect(page.locator('.photo-item')).toHaveCount(1)

  await page.getByRole('button', { name: /저장 설정/ }).click()
  await page.getByLabel('출력 형식').selectOption('png')
  await page.getByRole('button', { name: /저장 설정/ }).click()

  // 3. AI 탭 → SHA-256 변조 파일 거부 확인 후 정상 다운로드
  await page.getByRole('tab', { name: /^AI(?! 변환)/ }).click()
  await expect(page.getByTestId('ai-model-card-lama')).toBeVisible()

  serveCorruptLama = true
  await page.getByTestId('ai-model-card-lama').getByRole('button', { name: /모델 다운로드/ }).click()
  await expect(page.getByRole('alert')).toContainText('SHA-256')
  await expect(page.getByTestId('ai-model-card-lama')).toBeVisible()

  serveCorruptLama = false
  await page.getByTestId('ai-model-card-lama').getByRole('button', { name: /모델 다운로드/ }).click()
  await expect(page.getByTestId('ai-eraser-controls')).toBeVisible()

  // 4. 캔버스 중앙에 브러시 드래그 → AI 지우개 실행 → 저장 픽셀 검증 (중앙은 200 근방, 바깥은 원본 유지)
  const stageBox = await page.locator('[data-testid=canvas-frame]').boundingBox()
  expect(stageBox).not.toBeNull()
  await page.mouse.move(stageBox!.x + stageBox!.width * 0.45, stageBox!.y + stageBox!.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(stageBox!.x + stageBox!.width * 0.55, stageBox!.y + stageBox!.height * 0.5, { steps: 5 })
  await page.mouse.up()

  await page.getByRole('button', { name: '지우기 실행', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('AI 지우개를 적용했습니다')

  await select(outDir)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await expect(page.getByRole('status')).toContainText('저장 완료 · subject_kkumi.png')

  const erasedPng = PNG.sync.read(await readFile(join(outDir, 'subject_kkumi.png')))
  const centerAfterErase = rgbaAt(erasedPng, 150, 150)
  const cornerAfterErase = rgbaAt(erasedPng, 15, 15)
  expect(centerAfterErase[0]).toBeGreaterThan(180)
  expect(centerAfterErase[0]).toBeLessThan(220)
  expect(cornerAfterErase).toEqual([10, 20, 40, 255])

  // Ctrl+Z로 지우개 되돌리기
  await page.locator('[data-testid=canvas-area]').focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  await expect(page.getByText('적용된 지우개')).toHaveCount(0)

  // 5. 배경 제거 서브탭 → ORMBG 다운로드 → 배경 제거 실행 → 투명 PNG 저장 + 단색 배경 저장 검증
  await page.getByRole('radio', { name: /^배경 제거/ }).click()
  await expect(page.getByTestId('ai-model-card-ormbg')).toBeVisible()
  await page.getByTestId('ai-model-card-ormbg').getByRole('button', { name: /모델 다운로드/ }).click()
  await expect(page.getByTestId('ai-bg-controls')).toBeVisible()

  await page.getByRole('button', { name: '배경 제거 실행', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('AI 배경 제거를 완료했습니다')

  // 투명 배경 저장
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await expect(page.getByRole('status')).toContainText('저장 완료 · subject_kkumi_1.png')
  const transparentPng = PNG.sync.read(await readFile(join(outDir, 'subject_kkumi_1.png')))
  // Outer background alpha should be near-transparent (~23 due to dark RGB 10,20,40 mean), center fully opaque 255
  expect(rgbaAt(transparentPng, 15, 15)[3]).toBeLessThan(40)
  expect(rgbaAt(transparentPng, 150, 150)[3]).toBeGreaterThan(240)

  // 단색 배경(연분홍 #fce7f3)으로 즉시 전환 후 저장
  await page.getByRole('radio', { name: '단색 배경', exact: true }).click()
  await page.getByRole('radio', { name: '연분홍', exact: true }).click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await expect(page.getByRole('status')).toContainText('저장 완료 · subject_kkumi_2.png')
  const solidPng = PNG.sync.read(await readFile(join(outDir, 'subject_kkumi_2.png')))
  const solidCorner = rgbaAt(solidPng, 15, 15)
  expect(solidCorner[0]).toBeGreaterThan(220)
  expect(solidCorner[1]).toBeGreaterThan(200)
  expect(solidCorner[2]).toBeGreaterThan(210)
  expect(solidCorner[3]).toBe(255)

  // 6. 그림 가져오기(PictureImport)에서 AI 배경 제거로 실사 스티커 등록 확인
  await page.getByRole('tab', { name: '스티커', exact: true }).click()
  await page.getByRole('button', { name: '스티커 관리', exact: true }).click()
  await select(photoPath)
  await page.getByRole('button', { name: '그림 가져오기', exact: true }).click()
  await page.getByRole('radio', { name: 'AI 배경 제거', exact: true }).click()
  await page.getByRole('button', { name: 'AI로 배경 지우기', exact: true }).click()
  await expect(page.getByTestId('picture-ai-bg')).toContainText('AI 배경 제거가 적용되었습니다')
  await page.getByRole('button', { name: /라이브러리에 추가/ }).click()
  await expect(page.getByRole('dialog')).toContainText('그림 1개를 스티커 라이브러리')
  await page.getByRole('dialog').getByRole('button', { name: '관리 닫기', exact: true }).click()

  // 7. 모델 삭제 → 다시 다운로드 카드 표시
  await page.getByRole('tab', { name: /^AI(?! 변환)/ }).click()
  await page.getByRole('button', { name: '모델 삭제', exact: true }).click()
  await expect(page.getByTestId('ai-model-card-ormbg')).toBeVisible()

  // 8. 모아레 지우기 서브탭 → ESDNet 다운로드 → 모아레 지우기 실행(전체 + 영역 지정) → 저장 픽셀 → Ctrl+Z 되돌리기
  await page.getByRole('radio', { name: /^모아레/ }).click()
  await expect(page.getByTestId('ai-model-card-esdnet')).toBeVisible()
  await page.getByTestId('ai-model-card-esdnet').getByRole('button', { name: /모델 다운로드/ }).click()
  await expect(page.getByTestId('ai-demoire-controls')).toBeVisible()
  // 처리 방식·적용 범위 버튼이 패널 밖으로 삐져나오지 않는다(Windows 글꼴은 더 넓음 — 글자 넘침도 함께 검사)
  const demoireOverflow = await page.getByTestId('ai-demoire-controls').evaluate(root => {
    const box = root.getBoundingClientRect()
    const buttons = [...root.querySelectorAll('[role=radiogroup] button')]
    return {
      outside: [...root.querySelectorAll('*')].filter(el => el.getBoundingClientRect().right > box.right + 0.5).length,
      clipped: buttons.filter(button => button.scrollWidth > button.clientWidth + 1).length
    }
  })
  expect(demoireOverflow).toEqual({ outside: 0, clipped: 0 })
  await expect(page.getByRole('radio', { name: '기본', exact: true })).toHaveAttribute('title', /1024px/)
  await expect(page.getByRole('radio', { name: '정밀', exact: true })).toHaveAttribute('title', /원해상도/)

  // 이전 배경 제거를 되돌려 순수 모아레 출력 픽셀 검증
  await page.locator('[data-testid=canvas-area]').focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')

  await page.getByRole('button', { name: '모아레 지우기', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('모아레 지우기를 적용했습니다')
  await expect(page.getByRole('button', { name: '모아레 복원', exact: true })).toBeVisible()

  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await expect(page.getByRole('status')).toContainText('저장 완료 · subject_kkumi_3.png')
  const demoirePng = PNG.sync.read(await readFile(join(outDir, 'subject_kkumi_3.png')))
  // Stripe contrast in bottom-left (original 120 vs 40 = 80 diff) is reduced by synthetic ESDNet + colorFix
  const bandHigh = rgbaAt(demoirePng, 40, 260)[0]
  const bandLow = rgbaAt(demoirePng, 40, 262)[0]
  expect(Math.abs(bandHigh - bandLow)).toBeLessThan(45)
  // Flat dark corner preserves original color [10, 20, 40] via low-frequency colorFix (no global shift)
  const demoireCorner = rgbaAt(demoirePng, 15, 15)
  expect(Math.abs(demoireCorner[0] - 10)).toBeLessThan(8)
  expect(Math.abs(demoireCorner[1] - 20)).toBeLessThan(8)
  expect(Math.abs(demoireCorner[2] - 40)).toBeLessThan(8)
  expect(demoireCorner[3]).toBe(255)

  // Ctrl+Z로 전체 모아레 되돌리기 후, 영역 지정 모드로 하단 좌측 줄무늬 영역만 처리 검증
  await page.locator('[data-testid=canvas-area]').focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  await expect(page.getByRole('button', { name: '모아레 복원', exact: true })).toHaveCount(0)

  await page.getByRole('radio', { name: '영역 지정', exact: true }).click()
  await expect(page.getByTestId('demoire-region-status')).toContainText('드래그')
  await expect(page.getByRole('button', { name: '모아레 지우기', exact: true })).toBeDisabled()

  // 사진 하단 좌측 줄무늬 영역(x: 0..90, y: 210..300)만 드래그 선택
  const demoireFrame = await page.locator('[data-testid=canvas-frame]').boundingBox()
  expect(demoireFrame).not.toBeNull()
  await page.mouse.move(demoireFrame!.x + demoireFrame!.width * 0.02, demoireFrame!.y + demoireFrame!.height * 0.72)
  await page.mouse.down()
  await page.mouse.move(demoireFrame!.x + demoireFrame!.width * 0.30, demoireFrame!.y + demoireFrame!.height * 0.98, { steps: 5 })
  await page.mouse.up()
  await expect(page.getByTestId('demoire-region-status')).toContainText('선택 영역')
  await expect(page.getByRole('button', { name: '모아레 지우기', exact: true })).toBeEnabled()

  await page.getByRole('button', { name: '모아레 지우기', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('선택한 화면 영역의 모아레 지우기를 적용했습니다')

  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await expect(page.getByRole('status')).toContainText('저장 완료 · subject_kkumi_4.png')
  const regionPng = PNG.sync.read(await readFile(join(outDir, 'subject_kkumi_4.png')))
  // Selected bottom-left striped region has reduced contrast
  const regHigh = rgbaAt(regionPng, 40, 260)[0]
  const regLow = rgbaAt(regionPng, 40, 262)[0]
  expect(Math.abs(regHigh - regLow)).toBeLessThan(45)
  // Outside the selected region: 100% pixel-identical to original!
  expect(rgbaAt(regionPng, 15, 15)).toEqual([10, 20, 40, 255])
  expect(rgbaAt(regionPng, 150, 150)).toEqual([255, 255, 255, 255])

  // 초기화 버튼으로 선택 영역 해제 후 Ctrl+Z로 모아레 되돌리기
  await page.getByTestId('demoire-region-status').getByRole('button', { name: '초기화', exact: true }).click()
  await expect(page.getByTestId('demoire-region-status')).toContainText('드래그')
  await page.locator('[data-testid=canvas-area]').focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  await expect(page.getByRole('button', { name: '모아레 복원', exact: true })).toHaveCount(0)

  // 원본 파일 SHA-256 불변 확인
  expect(hash(await readFile(photoPath))).toBe(originalHash)
})
