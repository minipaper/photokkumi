import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STUDIO_FILES, type StudioDownloadProgress } from '../src/shared/ai-studio'
import { StudioStore, isAllowedStudioUrl, parseStudioManifest } from '../src/main/studio-store'
import { StudioFixture, sha256, zipOf } from './studio-helpers'

let fixture: StudioFixture
beforeEach(async () => { fixture = await new StudioFixture().open() })
afterEach(() => fixture.close())
const create = (manifest = fixture.manifest()) => new StudioStore(fixture.directory, { manifest })
const root = (...path: string[]) => join(fixture.directory, 'ai-studio', ...path)
const ranges = (id: string) => fixture.requests.filter(item => item.id === id).map(item => item.range)
async function partial(name: string, bytes: Uint8Array) { await mkdir(root('models'), { recursive: true }); await writeFile(root(name), bytes) }

describe('AI 변환 다운로드 주소', () => {
  it('allows the pinned files and nothing else on github.com', () => {
    for (const file of STUDIO_FILES) expect(isAllowedStudioUrl(file.url)).toBe(true)
    expect(isAllowedStudioUrl('https://release-assets.githubusercontent.com/github-production-release-asset/1/x')).toBe(true)
    for (const url of [
      'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1227-0000000/x.zip',
      'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1226-8dfbec8/../master-1/x.zip',
      'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1226-8dfbec8/%2e%2e/x.zip',
      'https://github.com/minipaper/photokkumi/releases/download/models-esdnet-v1/x.onnx',
      'http://github.com/leejet/stable-diffusion.cpp/releases/download/master-1226-8dfbec8/x.zip',
      'https://a:b@github.com/leejet/stable-diffusion.cpp/releases/download/master-1226-8dfbec8/x.zip',
      'https://github.com.evil.com/leejet/stable-diffusion.cpp/releases/download/master-1226-8dfbec8/x.zip',
      'https://raw.githubusercontent.com/x', 'http://127.0.0.1/x', 'nonsense'
    ]) expect(isAllowedStudioUrl(url), url).toBe(false)
    expect(isAllowedStudioUrl('http://127.0.0.1:1/x', true)).toBe(true)
  })
  it('refuses a redirect to another host', async () => {
    fixture.handlers.engine = (_request, response) => { response.writeHead(302, { location: 'https://example.com/engine.zip' }); response.end() }
    await expect(create().download()).rejects.toThrow(/리다이렉트 주소/)
  })
})

describe('AI 변환 manifest', () => {
  it('accepts the documented format only', () => {
    const good = JSON.parse(JSON.stringify(fixture.manifest()))
    expect(parseStudioManifest(good)).toEqual(good)
    for (const change of [{ engine: '../x' }, { engine: undefined }, { runner: 'node' }, { files: good.files.slice(1) }, { files: [...good.files.slice(1), good.files[1]] },
      { files: [{ ...good.files[0], path: '/abs.zip' }, ...good.files.slice(1)] }, { files: [{ ...good.files[0], sha256: 'x' }, ...good.files.slice(1)] }]) {
      expect(() => parseStudioManifest({ ...good, ...change })).toThrow()
    }
    expect(() => parseStudioManifest(null)).toThrow()
  })
})

describe('AI 변환 설치', () => {
  it('downloads, verifies and unpacks everything, then stays installed without the network', async () => {
    const store = create(), progress: StudioDownloadProgress[] = []
    expect(await store.status()).toMatchObject({ installed: false, receivedBytes: 0 })
    await expect(store.ensureReady()).rejects.toThrow(/먼저 내려받으세요/)
    const running = store.download(item => progress.push(item))
    await expect(store.download()).rejects.toThrow(/이미/)
    await expect(store.remove()).rejects.toThrow(/취소/)
    await running
    expect(await store.status()).toEqual({ installed: true, receivedBytes: store.totalBytes, totalBytes: store.totalBytes, downloading: false })
    await store.ensureReady()
    expect(progress.at(-1)).toMatchObject({ received: store.totalBytes, total: store.totalBytes })
    expect(new Set(progress.map(item => item.phase))).toEqual(new Set(['downloading', 'verifying', 'unpacking']))
    expect(progress.every((item, i) => !i || item.received >= progress[i - 1].received)).toBe(true)
    expect((await readdir(root())).sort()).toEqual(['engine', 'models'])
    expect(await readFile(root('engine', 'licenses', 'note.txt'), 'utf8')).toBe('MIT')
    const count = fixture.requests.length
    await create().download()
    expect(fixture.requests).toHaveLength(count)
  })
  it('asks only for the engine again when antivirus removed the program, and replaces an old version', async () => {
    const store = create()
    await store.download()
    await unlink(root('engine', 'fake-studio-engine.mjs'))
    await expect(store.ensureReady()).rejects.toThrow(/Windows 보안/)
    fixture.requests = []
    await store.download()
    expect(fixture.requests.map(item => item.id)).toEqual(['engine'])
    await writeFile(root('engine', 'engine.sha256'), '0'.repeat(64)); await writeFile(root('engine', 'old.dll'), 'x')
    expect((await store.status()).installed).toBe(false)
    await store.download()
    expect(await readdir(root('engine'))).not.toContain('old.dll')
  })
  it('deletes everything it downloaded', async () => {
    const store = create()
    await store.download()
    await partial('models/d.gguf.part', Buffer.from('x'))
    await store.remove()
    expect(await readdir(root())).toEqual([])
    expect(await store.status()).toMatchObject({ installed: false, receivedBytes: 0 })
  })
  it('checks disk space for the rest of the download plus the unpacked engine', async () => {
    const GiB = 1024 ** 3, needed = (free: number) => new StudioStore(fixture.directory, { manifest: fixture.manifest(), freeBytes: async () => free })
    await expect(needed(1.1 * GiB).download()).rejects.toThrow(/여유 공간이 부족합니다\. 1\.3GB가 필요하고 지금 1\.1GB/)
    expect(fixture.requests).toEqual([])
    await needed(1.4 * GiB).download()
  })
})

describe('AI 변환 이어받기', () => {
  it('keeps partial data on cancel and resumes with Range', async () => {
    const body = fixture.bodies.diffusion, store = create()
    fixture.handlers.diffusion = (_request, response) => { response.writeHead(200, { 'content-length': body.length }); response.write(body.subarray(0, 120_000)) }
    const running = expect(store.download()).rejects.toThrow(/취소.*이어받/)
    await vi.waitFor(async () => expect((await stat(root('models', 'd.gguf.part'))).size).toBe(120_000))
    store.cancel()
    await running
    const info = await stat(root('models', 'd.gguf.part'))
    expect(info.size).toBe(120_000)
    if (process.platform !== 'win32') expect(info.mode & 0o777).toBe(0o600)
    expect(await store.status()).toMatchObject({ installed: false, downloading: false, receivedBytes: fixture.bodies.engine.length + 120_000 })
    fixture.handlers = {}; fixture.requests = []
    await store.download()
    expect(ranges('diffusion')).toEqual(['bytes=120000-'])
    expect(ranges('engine')).toEqual([])
    expect(await readFile(root('models', 'd.gguf'))).toEqual(body)
  })
  it('keeps partial data when the connection drops', async () => {
    const body = fixture.bodies.diffusion
    fixture.handlers.diffusion = (_request, response) => { response.writeHead(200, { 'content-length': body.length }); response.write(body.subarray(0, 50_000), () => setTimeout(() => response.destroy(), 50)) }
    await expect(create().download()).rejects.toThrow(/연결이 끊겼습니다/)
    expect((await stat(root('models', 'd.gguf.part'))).size).toBe(50_000)
  })
  it('starts over when the server ignores Range (200)', async () => {
    const body = fixture.bodies.diffusion
    await partial('models/d.gguf.part', Buffer.alloc(5000, 'wrong'))
    fixture.handlers.diffusion = (_request, response) => { response.writeHead(200, { 'content-length': body.length }); response.end(body) }
    await create().download()
    expect(await readFile(root('models', 'd.gguf'))).toEqual(body)
  })
  it.each([
    ['416', 416, {}],
    ['a 206 for another range', 206, { 'content-range': 'bytes 0-4999/300000' }]
  ])('starts over once on %s', async (_name, status, headers) => {
    const body = fixture.bodies.diffusion
    await partial('models/d.gguf.part', body.subarray(0, 5000))
    fixture.handlers.diffusion = (request, response) => {
      if (request.headers.range) { response.writeHead(status, headers as Record<string, string>); response.end(body.subarray(0, status === 206 ? 5000 : 0)) }
      else { response.writeHead(200, { 'content-length': body.length }); response.end(body) }
    }
    await create().download()
    expect(ranges('diffusion')).toEqual(['bytes=5000-', undefined])
    expect(await readFile(root('models', 'd.gguf'))).toEqual(body)
  })
  it('verifies a complete partial file without asking the server, and drops an oversized one', async () => {
    await partial('models/d.gguf.part', fixture.bodies.diffusion)
    await partial('models/l.gguf.part', Buffer.alloc(fixture.bodies.llm.length + 1))
    await create().download()
    expect(ranges('diffusion')).toEqual([])
    expect(ranges('llm')).toEqual([undefined])
  })
  it('deletes data that fails the hash or is too long, and keeps what was installed', async () => {
    await partial('models/d.gguf.part', Buffer.alloc(5000, 'tampered'))
    await expect(create().download()).rejects.toThrow(/SHA-256/)
    expect(await readdir(root('models'))).toEqual([])
    fixture.handlers.diffusion = (_request, response, body) => { response.writeHead(200); response.end(Buffer.concat([body, body])) }
    await expect(create().download()).rejects.toThrow(/예상보다 커서/)
    expect(await readdir(root('models'))).toEqual([])
    expect(await readdir(root('engine'))).toContain('engine.sha256')
  })
  it('refuses a different length and HTTP errors', async () => {
    fixture.handlers.vae = (_request, response) => { response.writeHead(200, { 'content-length': 5 }); response.end('abcde') }
    await expect(create().download()).rejects.toThrow(/크기가 예상과/)
    fixture.handlers.vae = (_request, response) => { response.writeHead(404); response.end() }
    await expect(create().download()).rejects.toThrow(/HTTP 404/)
  })
})

describe('엔진 ZIP 검증', () => {
  const engine = Buffer.from('x')
  // yazl refuses unsafe names itself, so write a harmless name of the same length and swap the bytes.
  const renamed = async (name: string) => {
    const placeholder = 'p'.repeat(name.length), zip = await zipOf([['fake-studio-engine.mjs', engine], [placeholder, engine]])
    return Buffer.from(zip.toString('latin1').replaceAll(placeholder, name), 'latin1')
  }
  it.each<[string, () => Promise<Buffer>]>([
    ['traversal', () => renamed('../../evil.txt')],
    ['an absolute path', () => renamed('/tmp/evil.txt')],
    ['a drive letter', () => renamed('C:/evil.txt')],
    ['a backslash path', () => renamed('..\\evil.txt')],
    ['a symlink', () => zipOf([['fake-studio-engine.mjs', engine], ['link', Buffer.from('/etc/passwd'), 0o120777]])],
    ['duplicate names', () => zipOf([['fake-studio-engine.mjs', engine], ['a.dll', engine], ['A.DLL', engine]])],
    ['too many entries', () => zipOf([['fake-studio-engine.mjs', engine], ...Array.from({ length: 60 }, (_, i): [string, Buffer] => [`${i}.dll`, engine])])],
    ['too much data', () => zipOf([['fake-studio-engine.mjs', engine], ['big.dll', Buffer.alloc(301 * 1024 * 1024)]])],
    ['no engine program', () => zipOf([['readme.txt', engine]])],
    ['a file that is not a ZIP', async () => Buffer.alloc(500, 'no')]
  ])('rejects %s and leaves nothing behind', async (_name, make) => {
    fixture.bodies.engine = await make()
    await expect(create().download()).rejects.toThrow(/묶음을 풀 수 없습니다/)
    expect(await readdir(root())).toEqual([])
  }, 20_000)
  it('keeps the previous engine when the new one is bad', async () => {
    await create().download()
    const before = sha256(await readFile(root('engine', 'fake-studio-engine.mjs')))
    fixture.bodies.engine = await zipOf([['readme.txt', engine]])
    await expect(create().download()).rejects.toThrow()
    expect(sha256(await readFile(root('engine', 'fake-studio-engine.mjs')))).toBe(before)
  })
})
