import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Readable } from 'node:stream'
import { PNG } from 'pngjs'
import { ZipFile } from 'yazl'
import type { StudioFileSpec } from '../src/shared/ai-studio'
import type { StudioManifest } from '../src/main/studio-store'

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export async function zipOf(entries: [name: string, bytes: Buffer, mode?: number][]): Promise<Buffer> {
  const zip = new ZipFile(), chunks: Buffer[] = []
  for (const [name, bytes, mode] of entries) zip.addBuffer(bytes, name, mode ? { mode } : {})
  zip.end()
  for await (const chunk of zip.outputStream as Readable) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}
export function picture(width: number, height: number): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) png.data.set([x % 256, y % 256, (x + y) % 256, 255], (y * width + x) * 4)
  return PNG.sync.write(png)
}
export const arrayBuffer = (bytes: Uint8Array) => { const copy = new Uint8Array(bytes.byteLength); copy.set(bytes); return copy.buffer }

export type Handler = (request: IncomingMessage, response: ServerResponse, body: Buffer) => void
/** Serves the fake engine ZIP and tiny models on loopback, with Range support unless a file has its own handler. */
export class StudioFixture {
  directory = ''
  bodies: Record<StudioFileSpec['id'], Buffer> = { engine: Buffer.alloc(0), diffusion: Buffer.alloc(0), llm: Buffer.alloc(0), vae: Buffer.alloc(0) }
  handlers: Partial<Record<string, Handler>> = {}
  requests: { id: string; range?: string }[] = []
  private server!: Server
  async open() {
    this.directory = await mkdtemp(join(tmpdir(), 'pk-studio-'))
    this.bodies = {
      engine: await zipOf([['fake-studio-engine.mjs', await readFile(resolve('tests/fixtures/fake-studio-engine.mjs'))], ['licenses/note.txt', Buffer.from('MIT')]]),
      diffusion: Buffer.alloc(300_000, 'diffusion'), llm: Buffer.alloc(200_000, 'llm'), vae: Buffer.alloc(1000, 'vae')
    }
    this.server = createServer((request, response) => {
      const id = request.url!.slice(1) as StudioFileSpec['id'], body = this.bodies[id], range = request.headers.range
      this.requests.push({ id, ...(range ? { range } : {}) })
      const handler = this.handlers[id]
      if (handler) { handler(request, response, body); return }
      const from = Number(/^bytes=(\d+)-$/.exec(range ?? '')?.[1] ?? 0)
      if (from) response.writeHead(206, { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}`, 'content-length': body.length - from })
      else response.writeHead(200, { 'content-length': body.length })
      response.end(body.subarray(from))
    })
    await new Promise<void>(done => this.server.listen(0, '127.0.0.1', done))
    return this
  }
  get url() { const address = this.server.address(); return `http://127.0.0.1:${typeof address === 'object' ? address!.port : 0}` }
  manifest(engine = 'fake-studio-engine.mjs'): StudioManifest {
    const paths = { engine: 'engine.zip', diffusion: 'models/d.gguf', llm: 'models/l.gguf', vae: 'models/v.safetensors' }
    return {
      engine, runner: process.execPath,
      files: (['engine', 'diffusion', 'llm', 'vae'] as const).map(id => ({ id, url: `${this.url}/${id}`, bytes: this.bodies[id].length, sha256: sha256(this.bodies[id]), path: paths[id] }))
    }
  }
  async close() {
    this.server.closeAllConnections()
    await new Promise(done => this.server.close(done))
    await rm(this.directory, { recursive: true, force: true, maxRetries: 3 })
  }
}
