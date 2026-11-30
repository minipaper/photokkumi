import { createHash } from 'node:crypto'
import { createServer, type RequestListener, type Server } from 'node:http'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AiModelStore } from '../src/main/ai-models'
import { isAllowedModelUrl, validAiModelId, validAiModelProgress, type AiModelProgress } from '../src/shared/ai-models'

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

async function startServer(handler: RequestListener): Promise<{ server: Server; url: string }> {
  const server = createServer(handler)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('unexpected address')
  return { server, url: `http://127.0.0.1:${address.port}` }
}

describe('ai-models shared validators', () => {
  it('allows only official HTTPS Hugging Face / PhotoKkumi GitHub Release hosts by default', () => {
    expect(isAllowedModelUrl('https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx')).toBe(true)
    expect(isAllowedModelUrl('https://us.aws.cdn.hf.co/xet-bridge-us/abc/def')).toBe(true)
    expect(isAllowedModelUrl('https://cdn-lfs.hf.co/repos/foo')).toBe(true)
    expect(isAllowedModelUrl('https://github.com/minipaper/photokkumi/releases/download/models-esdnet-v1/esdnet-mix-fp32.onnx')).toBe(true)
    expect(isAllowedModelUrl('https://release-assets.githubusercontent.com/github-production-release-asset/12345/asset')).toBe(true)
    expect(isAllowedModelUrl('https://objects.githubusercontent.com/github-production-release-asset-2e65be/12345')).toBe(true)

    expect(isAllowedModelUrl('http://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx')).toBe(false)
    expect(isAllowedModelUrl('http://github.com/minipaper/photokkumi/releases/download/models-esdnet-v1/esdnet-mix-fp32.onnx')).toBe(false)
    expect(isAllowedModelUrl('https://github.com/other/repo/releases/download/v1/model.onnx')).toBe(false)
    expect(isAllowedModelUrl('https://github.com/minipaper/photokkumi/blob/main/esdnet.onnx')).toBe(false)
    expect(isAllowedModelUrl('https://github.com/minipaper/photokkumi/releases/download/../../../other/repo/releases/download/v1/x.onnx')).toBe(false)
    expect(isAllowedModelUrl('https://gist.github.com/minipaper/12345')).toBe(false)
    expect(isAllowedModelUrl('https://gist.githubusercontent.com/minipaper/12345/raw/model.onnx')).toBe(false)
    expect(isAllowedModelUrl('https://raw.githubusercontent.com/minipaper/photokkumi/main/model.onnx')).toBe(false)
    expect(isAllowedModelUrl('https://evil.githubusercontent.com/model.onnx')).toBe(false)
    expect(isAllowedModelUrl('https://user:pass@github.com/minipaper/photokkumi/releases/download/models-esdnet-v1/esdnet-mix-fp32.onnx')).toBe(false)
    expect(isAllowedModelUrl('https://evil-huggingface.co/model.onnx')).toBe(false)
    expect(isAllowedModelUrl('https://example.com/model.onnx')).toBe(false)
    expect(isAllowedModelUrl('https://user:pass@huggingface.co/model.onnx')).toBe(false)
    expect(isAllowedModelUrl('http://127.0.0.1:8080/model.onnx')).toBe(false)
    expect(isAllowedModelUrl('http://127.0.0.1:8080/model.onnx', true)).toBe(true)
  })

  it('validates model IDs and progress payloads', () => {
    expect(validAiModelId('lama')).toBe(true)
    expect(validAiModelId('ormbg')).toBe(true)
    expect(validAiModelId('esdnet')).toBe(true)
    expect(validAiModelId('../lama')).toBe(false)
    expect(validAiModelId('unknown')).toBe(false)
    expect(validAiModelProgress({ id: 'lama', received: 50, total: 100, ratio: 0.5, phase: 'downloading' })).toBe(true)
    expect(validAiModelProgress({ id: 'ormbg', received: 100, total: 100, ratio: 1, phase: 'verifying' })).toBe(true)
    expect(validAiModelProgress({ id: 'esdnet', received: 25, total: 100, ratio: 0.25, phase: 'downloading' })).toBe(true)
    expect(validAiModelProgress({ id: 'lama', received: -1, total: 100, ratio: 0, phase: 'downloading' })).toBe(false)
    expect(validAiModelProgress({ id: 'lama', received: 50, total: 100, ratio: 1.5, phase: 'downloading' })).toBe(false)
  })
})

describe('AiModelStore', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    while (cleanups.length) {
      const fn = cleanups.pop()!
      await fn().catch(() => undefined)
    }
  })

  async function makeDir() {
    const dir = await mkdtemp(join(tmpdir(), 'pk-ai-models-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    return dir
  }

  it('downloads via redirect, reports progress, verifies SHA-256, persists offline, and deletes cleanly', async () => {
    const payload = Buffer.alloc(64 * 1024, 0xab)
    payload[0] = 0x42
    payload[payload.length - 1] = 0x99
    const digest = sha256(payload)

    const { server, url } = await startServer((req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, { Location: '/blob' })
        res.end()
        return
      }
      if (req.url === '/blob') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(payload.length) })
        res.end(payload)
        return
      }
      res.writeHead(404)
      res.end()
    })
    cleanups.push(() => new Promise(resolve => server.close(() => resolve())))

    const userData = await makeDir()
    const store = new AiModelStore(userData, {
      allowLoopback: true,
      overrides: { lama: { url: `${url}/start`, bytes: payload.length, sha256: digest } }
    })

    const initial = await store.status()
    expect(initial.find(item => item.id === 'lama')?.installed).toBe(false)

    const events: AiModelProgress[] = []
    const after = await store.download('lama', progress => events.push(progress))
    expect(after.find(item => item.id === 'lama')).toMatchObject({ installed: true, installedBytes: payload.length, downloading: false })
    expect(events.some(event => event.phase === 'downloading')).toBe(true)
    expect(events.some(event => event.phase === 'verifying' && event.ratio === 1)).toBe(true)

    // Survives restart / offline read without any network
    const reloaded = new AiModelStore(userData, {
      allowLoopback: true,
      overrides: { lama: { url: `${url}/start`, bytes: payload.length, sha256: digest } }
    })
    const bytes = await reloaded.readModelBytes('lama')
    expect(bytes).not.toBeNull()
    expect(Buffer.compare(Buffer.from(bytes!), payload)).toBe(0)

    // Delete removes only the model file
    const removed = await reloaded.remove('lama')
    expect(removed.find(item => item.id === 'lama')?.installed).toBe(false)
    expect(await reloaded.readModelBytes('lama')).toBeNull()
  })

  it('rejects SHA-256 mismatch, cleans up temp files, and preserves any existing model', async () => {
    const valid = Buffer.from('good-model-bytes-1234')
    const corrupt = Buffer.from('evil-model-bytes-1234')
    expect(valid.length).toBe(corrupt.length)

    const { server, url } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Length': String(corrupt.length) })
      res.end(corrupt)
    })
    cleanups.push(() => new Promise(resolve => server.close(() => resolve())))

    const userData = await makeDir()
    const store = new AiModelStore(userData, {
      allowLoopback: true,
      overrides: { ormbg: { url: `${url}/ormbg`, bytes: valid.length, sha256: sha256(valid) } }
    })
    await writeFile(join(userData, 'sentinel.txt'), 'keep')

    await expect(store.download('ormbg')).rejects.toThrow(/SHA-256/)
    expect((await store.status()).find(item => item.id === 'ormbg')?.installed).toBe(false)
    const entries = await readdir(join(userData, 'models'))
    expect(entries).toEqual([])
    expect(await readFile(join(userData, 'sentinel.txt'), 'utf8')).toBe('keep')
  })

  it('blocks redirects to untrusted hosts', async () => {
    const { server, url } = await startServer((_req, res) => {
      res.writeHead(302, { Location: 'https://evil.example.com/model.onnx' })
      res.end()
    })
    cleanups.push(() => new Promise(resolve => server.close(() => resolve())))

    const userData = await makeDir()
    const store = new AiModelStore(userData, {
      allowLoopback: true,
      overrides: { lama: { url: `${url}/redirect`, bytes: 10, sha256: '0'.repeat(64) } }
    })
    await expect(store.download('lama')).rejects.toThrow(/허용되지 않은 리다이렉트/)
  })

  it('cancels an in-flight download and cleans up temporary files', async () => {
    const total = 1024 * 1024
    let hold: (() => void) | null = null
    const { server, url } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Length': String(total) })
      res.write(Buffer.alloc(16 * 1024, 1))
      hold = () => res.destroy()
    })
    cleanups.push(() => new Promise(resolve => { hold?.(); server.close(() => resolve()) }))

    const userData = await makeDir()
    const store = new AiModelStore(userData, {
      allowLoopback: true,
      overrides: { lama: { url: `${url}/slow`, bytes: total, sha256: '0'.repeat(64) } }
    })

    const promise = store.download('lama', progress => {
      if (progress.received > 0) store.cancel('lama')
    })
    await expect(promise).rejects.toThrow(/취소/)
    const entries = await readdir(join(userData, 'models'))
    expect(entries).toEqual([])
  })
})
