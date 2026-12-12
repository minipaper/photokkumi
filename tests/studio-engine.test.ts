import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STUDIO_SIZES, type StudioRunProgress, type StudioRunRequest } from '../src/shared/ai-studio'
import { StudioEngine, StudioLogReader, studioArgs, studioHardware } from '../src/main/studio-engine'
import { MAX_STUDIO_INPUT_BYTES, refusedStudioJob, validStudioRunRequest } from '../src/main/studio-requests'
import { StudioStore } from '../src/main/studio-store'
import sample from './fixtures/studio-engine-log.json'
import { StudioFixture, arrayBuffer, picture, zipOf } from './studio-helpers'

const input = picture(STUDIO_SIZES['3:4'].width, STUDIO_SIZES['3:4'].height)
const request = (additional = ''): StudioRunRequest => ({ job: { kind: 'photo', styleId: 'webtoon', additional }, ratio: '3:4', seed: 42, png: arrayBuffer(input) })
const decode = (bytes: Uint8Array) => PNG.sync.write(PNG.sync.read(Buffer.from(bytes)))

describe('엔진 인자', () => {
  it('matches the contract with relative ASCII paths', () => {
    const models = { diffusion: 'models/klein-Q4_0.gguf', llm: 'models/qwen3-4b-Q4_K_M.gguf', vae: 'models/klein-vae.safetensors' }
    const args = studioArgs(request(), 'job-id', models), prompt = args[args.indexOf('-p') + 1]
    expect(prompt).toContain('Korean webtoon')
    expect(args.map(arg => arg === prompt ? '<prompt>' : arg)).toEqual(('--diffusion-model models/klein-Q4_0.gguf --llm models/qwen3-4b-Q4_K_M.gguf --vae models/klein-vae.safetensors -r jobs/job-id/in.png -p <prompt> '
      + '-W 768 -H 1024 --steps 4 --cfg-scale 1.0 --seed 42 -o jobs/job-id/out.png').split(' '))
  })
})

describe('엔진 로그', () => {
  const expected: StudioRunProgress[] = [
    { phase: 'drawing', step: 0, steps: 4 }, { phase: 'drawing', step: 1, steps: 4 }, { phase: 'drawing', step: 2, steps: 4 }, { phase: 'drawing', step: 3, steps: 4 }, { phase: 'finishing', step: 4, steps: 4 }
  ]
  it.each([1, 7, 100_000])('reads the steps of a real run in %i-character chunks', size => {
    const seen: StudioRunProgress[] = [], reader = new StudioLogReader(4, item => seen.push(item))
    for (let i = 0; i < sample.log.length; i += size) reader.feed('stdout', sample.log.slice(i, i + size))
    expect(seen).toEqual(expected)
    expect(reader.outOfMemory).toBe(false)
  })
  it('does not take loading bars for steps', () => {
    const seen: StudioRunProgress[] = [], reader = new StudioLogReader(4, item => seen.push(item))
    reader.feed('stdout', '\r  |=====>   | 2/4 - 326.68MB/s\x1b[K\r  |=====>   | 3/4 - 1.99it/s\x1b[K\n')
    expect(seen).toEqual([])
    reader.feed('stdout', '[I] sampling started: method=euler, steps=4\n\r  |###| 4/4 - 3.81GB/s\x1b[K')
    expect(seen).toEqual([expected[0]])
    reader.feed('stdout', '\r  |=> | 1/4 - 1.41s/it')
    expect(seen).toEqual(expected.slice(0, 2))
  })
  it('finds the last meaningful line and memory failures', () => {
    const reader = new StudioLogReader(4, () => undefined)
    reader.feed('stderr', `[E] ${'x'.repeat(300)} --- a.cpp:1\n`)
    expect(reader.lastLine()).toBe('x'.repeat(160))
    reader.feed('stderr', '\x1b[31;1m[E]\x1b[0m load model failed --- main.cpp:700\n'); reader.feed('stdout', '[I] bye\n[V] detail\n')
    expect(reader.lastLine()).toBe('load model failed')
    expect(reader.outOfMemory).toBe(false)
    reader.feed('stderr', '[E] ggml_vulkan: Device memory allocation of size 1000 failed.\n')
    expect(reader.outOfMemory).toBe(true)
    for (const line of ['vk::Device::allocateMemory: ErrorOutOfDeviceMemory', 'std::bad_alloc', 'failed to allocate Vulkan0 buffer', 'alloc compute buffer failed']) {
      const other = new StudioLogReader(4, () => undefined); other.feed('stderr', line + '\n'); expect(other.outOfMemory, line).toBe(true)
    }
  })
})

describe('엔진 실행', () => {
  let fixture: StudioFixture, store: StudioStore
  const jobs = () => readdir(join(fixture.directory, 'ai-studio', 'jobs')).catch(() => [])
  beforeEach(async () => { fixture = await new StudioFixture().open(); store = new StudioStore(fixture.directory, { manifest: fixture.manifest() }) })
  afterEach(() => fixture.close())
  /** Installs a one-line replacement for the fake engine. */
  async function scripted(source: string, keepRunner = true) {
    fixture.bodies.engine = await zipOf([['engine.mjs', Buffer.from(source)]])
    const { runner, ...manifest } = fixture.manifest('engine.mjs')
    store = new StudioStore(fixture.directory, { manifest: keepRunner ? { ...manifest, runner } : manifest })
    await store.download()
    return new StudioEngine(store, decode)
  }

  it('makes a tinted picture with the same geometry, strips the prompt and cleans up', async () => {
    await store.download()
    const stale = join(fixture.directory, 'ai-studio', 'jobs', 'stale')
    await mkdir(stale, { recursive: true }); await writeFile(join(stale, 'in.png'), 'x')
    const engine = new StudioEngine(store, decode), progress: StudioRunProgress[] = []
    const running = engine.run(request('한글 요청'), item => progress.push(item))
    expect(engine.running).toBe(true)
    await expect(engine.run(request())).rejects.toThrow(/이미/)
    const result = await running
    expect(engine.running).toBe(false)
    expect(result).toMatchObject({ seed: 42 })
    expect(result.elapsedMs).toBeGreaterThan(0)
    expect(Buffer.from(result.png).includes('parameters')).toBe(false)
    const png = PNG.sync.read(Buffer.from(result.png)), source = PNG.sync.read(input)
    expect([png.width, png.height]).toEqual([768, 1024])
    for (const at of [0, 4 * (500 * 768 + 300), 4 * (768 * 1024 - 1)]) expect([...png.data.subarray(at, at + 3)]).toEqual([255, 176, 96].map((tint, c) => Math.round(source.data[at + c] * 0.7 + tint * 0.3)))
    expect(progress[0]).toEqual({ phase: 'loading', step: 0, steps: 4 })
    expect(progress.at(-1)).toEqual({ phase: 'finishing', step: 4, steps: 4 })
    expect(await jobs()).toEqual([])
  })
  it('cancels by ending the process and removing the job', async () => {
    await store.download()
    const engine = new StudioEngine(store, decode), started = Date.now()
    await expect(engine.run(request('SLOWTEST'), item => { if (item.phase === 'drawing') engine.cancel() })).rejects.toThrow(/취소했습니다/)
    expect(Date.now() - started).toBeLessThan(4000)
    expect(await jobs()).toEqual([])
    // Cancelled before the process exists.
    const early = engine.run(request()); engine.cancel()
    await expect(early).rejects.toThrow(/취소했습니다/)
    expect(await jobs()).toEqual([])
    await engine.run(request())
  })
  it('stops after the time limit', async () => {
    await store.download()
    await expect(new StudioEngine(store, decode, 300).run(request('SLOWTEST'))).rejects.toThrow(/너무 오래/)
    expect(await jobs()).toEqual([])
  })
  it('does not run without the files', async () => {
    await expect(new StudioEngine(store, decode).run(request())).rejects.toThrow(/먼저 내려받으세요/)
    expect(existsSync(join(fixture.directory, 'ai-studio', 'jobs'))).toBe(false)
  })
  it.each([
    ['out of memory', "console.error('[E] ErrorOutOfDeviceMemory'); process.exit(1)", /메모리가 부족/],
    ['its last error', "console.error('[E] broken model --- a.cpp:3'); process.exit(1)", /만들지 못했습니다\. broken model$/],
    ['no output file', "console.log('[I] done')", /만들지 못했습니다\. done$/],
    ['a file that is not a PNG', "import { writeFileSync } from 'node:fs'; writeFileSync(process.argv.at(-1), 'nope')", /형식이나 크기/],
    ['another size', `import { writeFileSync } from 'node:fs'; writeFileSync(process.argv.at(-1), Buffer.from('${picture(8, 8).toString('base64')}', 'base64'))`, /형식이나 크기/],
    ['a truncated PNG', "import { readFileSync, writeFileSync } from 'node:fs'; writeFileSync(process.argv.at(-1), readFileSync(process.argv[process.argv.indexOf('-r') + 1]).subarray(0, 5000))", /읽을 수 없습니다/]
  ])('explains %s', async (_name, source, message) => {
    const engine = await scripted(source)
    await expect(engine.run(request())).rejects.toThrow(message)
    expect(await jobs()).toEqual([])
  })
  it('explains a blocked program', async () => {
    const engine = await scripted('not a program', false)
    const file = join(fixture.directory, 'ai-studio', 'engine', 'engine.mjs')
    // Windows has no execute bit: deny "execute" to everyone, as a security policy would. (A broken file is another error there.)
    if (process.platform === 'win32') execFileSync('icacls', [file, '/deny', '*S-1-1-0:(X)'])
    else await chmod(file, 0o600)
    await expect(engine.run(request())).rejects.toThrow(/Windows 보안/)
  })
})

describe('요청 검증', () => {
  it('accepts exact requests only', () => {
    const good = request(), product = { kind: 'product', subject: 'flat', sceneId: 'linen_flatlay', color: 'sky' }
    expect(validStudioRunRequest(good)).toBe(true)
    const edit = { kind: 'edit', additional: '컵을 파란색으로 바꿔줘' }, retouch = { kind: 'retouch', subject: 'flat', additional: '커피잔을 빼줘' }
    for (const job of [product, edit, retouch]) expect(validStudioRunRequest({ ...good, job })).toBe(true)
    for (const job of [{ ...edit, additional: ' "" ' }, { ...edit, additional: 1 }, { ...edit, kind: 'retouch' }, { ...retouch, kind: 'edit' }, { ...retouch, subject: 'person' }, { ...retouch, additional: '' }, { ...retouch, additional: 'x'.repeat(201) }])
      expect(validStudioRunRequest({ ...good, job }), JSON.stringify(job).slice(0, 80)).toBe(false)
    for (const change of [
      { extra: 1 }, { ratio: '4:3' }, { ratio: 'toString' }, { seed: -1 }, { seed: 1.5 }, { seed: 2 ** 31 }, { seed: '1' },
      { png: new Uint8Array(input) }, { png: arrayBuffer(Buffer.from('no')) }, { png: new ArrayBuffer(MAX_STUDIO_INPUT_BYTES + 1) },
      { job: { ...good.job, styleId: 'unknown' } }, { job: { ...good.job, additional: 'x'.repeat(201) } }, { job: { ...good.job, prompt: 'x' } }, { job: { ...good.job, kind: 'product' } },
      { job: { ...product, sceneId: 'moon' } }, { job: { ...product, color: 'red' } }, { job: { ...product, subject: 'person' } }, { job: { ...product, additional: '' } }, { job: null }
    ]) expect(validStudioRunRequest({ ...good, ...change }), JSON.stringify(Object.keys(change))).toBe(false)
    expect(validStudioRunRequest(null)).toBe(false)
    expect(validStudioRunRequest({ job: good.job, ratio: good.ratio, seed: 0 })).toBe(false)
  })
})

describe('거절하는 요청', () => {
  const refused = (additional: string) => refusedStudioJob({ kind: 'edit', additional })
  it('refuses undressing and sexual requests', () => {
    for (const text of ['옷을 벗겨줘', '알몸으로 바꿔줘', '상의를 없애줘', '누드로 만들어줘', '야한 분위기', 'make her naked', 'remove her clothes', 'NSFW']) expect(refused(text), text).toBe(true)
  })
  it('lets ordinary requests through', () => {
    for (const text of ['컵을 파란색으로 바꿔줘', '누드톤 배경으로 바꿔줘', '벽 페인트가 벗겨진 느낌', '옷 색을 빨간색으로 바꿔줘', '안경을 벗은 모습 대신 책을 놓아줘', 'remove the cup', 'a dress shop window']) expect(refused(text), text).toBe(false)
    expect(refusedStudioJob({ kind: 'product', subject: 'object', sceneId: 'silk', color: 'sky' })).toBe(false)
  })
})

describe('하드웨어 안내', () => {
  const GiB = 1024 ** 3, gpu = (...ids: number[]) => async () => ({ gpuDevice: ids.map(vendorId => ({ vendorId })) })
  it('warns on little memory or no NVIDIA/AMD GPU', async () => {
    expect(await studioHardware(15.8 * GiB, gpu(0x8086, 0x10de))).toBe('good')
    expect(await studioHardware(32 * GiB, gpu(0x1002))).toBe('good')
    expect(await studioHardware(8 * GiB, gpu(0x10de))).toBe('slow')
    expect(await studioHardware(32 * GiB, gpu(0x8086))).toBe('slow')
  })
  it('says unknown when the GPU cannot be read', async () => {
    expect(await studioHardware(32 * GiB, async () => { throw new Error('no') })).toBe('unknown')
    expect(await studioHardware(32 * GiB, async () => ({}))).toBe('unknown')
    vi.useFakeTimers()
    try { const hung = studioHardware(32 * GiB, () => new Promise(() => undefined)); await vi.advanceTimersByTimeAsync(5000); expect(await hung).toBe('unknown') } finally { vi.useRealTimers() }
  })
})
