import { parentPort } from 'node:worker_threads'
import { decodeHeic, inspectHeic } from './heic-decode'

interface WorkerRequest {
  id: number
  op: 'decode' | 'inspect'
  bytes: Uint8Array
}

// Reusable worker: handles inspect (header + embedded thumbnail) or full decode, transferring decoded pixel buffers without copy.
parentPort?.on('message', (message: WorkerRequest | Uint8Array) => {
  const req: WorkerRequest = message instanceof Uint8Array ? { id: 0, op: 'decode', bytes: message } : message
  if (req.op === 'inspect') {
    inspectHeic(req.bytes).then(
      value => {
        const transfer = value.thumbnail ? [value.thumbnail.pixels.buffer as ArrayBuffer] : []
        parentPort!.postMessage({ id: req.id, ok: true, value }, transfer)
      },
      (error: unknown) => parentPort!.postMessage({ id: req.id, ok: false, error: error instanceof Error ? error.message : 'HEIC 사진을 읽지 못했습니다.' })
    )
    return
  }
  decodeHeic(req.bytes).then(
    value => parentPort!.postMessage({ id: req.id, ok: true, value }, [value.pixels.buffer as ArrayBuffer]),
    (error: unknown) => parentPort!.postMessage({ id: req.id, ok: false, error: error instanceof Error ? error.message : 'HEIC 사진을 읽지 못했습니다.' })
  )
})
