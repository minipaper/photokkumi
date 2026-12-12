import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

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
/** `pixel_values` [1,3,1024,1024] → `alphas` [1,1,1024,1024] = mean of RGB (same model as ai-tools.spec.ts). */
function makeSyntheticOrmbgOnnx(): Buffer {
  const axes = Buffer.concat([fBytes(1, 'axes'), fVarint(8, 1), fVarint(20, 7)])
  const keep = Buffer.concat([fBytes(1, 'keepdims'), fVarint(3, 1), fVarint(20, 2)])
  const node = Buffer.concat([fBytes(1, 'pixel_values'), fBytes(2, 'alphas'), fBytes(4, 'ReduceMean'), fBytes(5, axes), fBytes(5, keep)])
  const graph = Buffer.concat([fBytes(1, node), fBytes(2, 'synthetic_ormbg'), fBytes(11, valueInfo('pixel_values', [1, 3, 1024, 1024])), fBytes(12, valueInfo('alphas', [1, 1, 1024, 1024]))])
  return Buffer.concat([fVarint(1, 8), fBytes(7, graph), fBytes(8, Buffer.concat([fBytes(1, ''), fVarint(2, 17)]))])
}

/** Serves the model from a local address and writes the manifest for PHOTOKKUMI_AI_MODEL_MANIFEST; the caller closes the server. */
export async function serveSyntheticOrmbg(directory: string) {
  const model = makeSyntheticOrmbgOnnx()
  const server = createServer((req, res) => {
    if (req.url !== '/ormbg.onnx') { res.writeHead(404); res.end(); return }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(model.length) }); res.end(model)
  })
  await new Promise<void>((done, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); done() })
  })
  const port = (server.address() as { port: number }).port, manifest = join(directory, 'ai-manifest.json')
  await writeFile(manifest, JSON.stringify({ ormbg: { url: `http://127.0.0.1:${port}/ormbg.onnx`, bytes: model.length, sha256: createHash('sha256').update(model).digest('hex') } }))
  return { server, manifest }
}
