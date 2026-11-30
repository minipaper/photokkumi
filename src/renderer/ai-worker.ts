/**
 * Runs on-demand local AI ONNX models (LaMa inpainting & ORMBG background removal)
 * off the main thread via onnxruntime-web WASM. Model weights are fetched strictly
 * from the app-managed local protocol (`/ai-models/<id>.onnx`); nothing leaves the PC.
 */
import * as ort from 'onnxruntime-web/wasm'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import type { AiModelId } from '../shared/ai-models'
import { LAMA_INPUT_SIZE, ORMBG_INPUT_SIZE } from '../shared/ai-edit'

type InpaintRequest = {
  id: number
  kind: 'inpaint'
  image: ArrayBuffer
  mask: ArrayBuffer
  size: number
}

type MatteRequest = {
  id: number
  kind: 'matte'
  image: ArrayBuffer
  size: number
}

type DemoireRequest = {
  id: number
  kind: 'demoire'
  image: ArrayBuffer
  width: number
  height: number
}

type ResetRequest = {
  id: number
  kind: 'reset'
  modelId?: AiModelId
}

type WorkerRequest = InpaintRequest | MatteRequest | DemoireRequest | ResetRequest

type WorkerResponse =
  | { id: number; ok: true; kind: 'inpaint'; rgba: ArrayBuffer }
  | { id: number; ok: true; kind: 'matte'; alpha: ArrayBuffer }
  | { id: number; ok: true; kind: 'demoire'; rgba: ArrayBuffer }
  | { id: number; ok: true; kind: 'reset' }
  | { id: number; ok: false; error: string }

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void
}

ort.env.wasm.numThreads = 1
ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href }

const sessions = new Map<AiModelId, Promise<ort.InferenceSession>>()

async function loadSession(modelId: AiModelId): Promise<ort.InferenceSession> {
  const existing = sessions.get(modelId)
  if (existing) return existing
  const promise = (async () => {
    const response = await fetch(new URL(`/ai-models/${modelId}.onnx`, self.location.href), { cache: 'no-store' })
    if (!response.ok) {
      const msg = modelId === 'lama'
        ? 'AI 지우개 모델이 설치되어 있지 않습니다. 먼저 모델을 다운로드하세요.'
        : modelId === 'ormbg'
          ? 'AI 배경 제거 모델이 설치되어 있지 않습니다. 먼저 모델을 다운로드하세요.'
          : '모아레 지우기 모델이 설치되어 있지 않습니다. 먼저 모델을 다운로드하세요.'
      throw new Error(msg)
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    return ort.InferenceSession.create(bytes, {
      executionProviders: ['wasm'],
      enableCpuMemArena: false,
      enableMemPattern: false
    })
  })().catch(error => {
    sessions.delete(modelId)
    throw error
  })
  sessions.set(modelId, promise)
  return promise
}

async function releaseSession(modelId?: AiModelId) {
  const ids: AiModelId[] = modelId ? [modelId] : ['lama', 'ormbg', 'esdnet']
  for (const id of ids) {
    const pending = sessions.get(id)
    sessions.delete(id)
    if (pending) {
      try { await (await pending).release() } catch { /* ignore */ }
    }
  }
}

async function runInpaint(req: InpaintRequest): Promise<ArrayBuffer> {
  const size = req.size || LAMA_INPUT_SIZE
  const session = await loadSession('lama')
  const rgba = new Uint8ClampedArray(req.image)
  const maskAlpha = new Uint8ClampedArray(req.mask)
  const plane = size * size

  const imageTensorData = new Float32Array(3 * plane)
  const maskTensorData = new Float32Array(plane)

  for (let i = 0; i < plane; i++) {
    const o = i * 4
    imageTensorData[i] = rgba[o] / 255
    imageTensorData[plane + i] = rgba[o + 1] / 255
    imageTensorData[2 * plane + i] = rgba[o + 2] / 255
    maskTensorData[i] = maskAlpha[i] > 127 ? 1 : 0
  }

  const imageName = session.inputNames.includes('image') ? 'image' : session.inputNames[0]
  const maskName = session.inputNames.includes('mask') ? 'mask' : session.inputNames[1]
  const feeds: Record<string, ort.Tensor> = {
    [imageName]: new ort.Tensor('float32', imageTensorData, [1, 3, size, size])
  }
  if (maskName) {
    feeds[maskName] = new ort.Tensor('float32', maskTensorData, [1, 1, size, size])
  }

  const results = await session.run(feeds)
  try {
    const outputTensor = results[session.outputNames[0]]
    const data = outputTensor.data as Float32Array
    // LaMa outputs [0..255] float32 RGB; guard against normalized [0..1] models as well.
    let peak = 0
    for (let i = 0; i < Math.min(data.length, 4096); i += 17) {
      if (data[i] > peak) peak = data[i]
    }
    const scale = peak <= 1.5 ? 255 : 1
    const out = new Uint8ClampedArray(plane * 4)
    for (let i = 0; i < plane; i++) {
      const o = i * 4
      out[o] = Math.max(0, Math.min(255, Math.round(data[i] * scale)))
      out[o + 1] = Math.max(0, Math.min(255, Math.round(data[plane + i] * scale)))
      out[o + 2] = Math.max(0, Math.min(255, Math.round(data[2 * plane + i] * scale)))
      out[o + 3] = 255
    }
    return out.buffer
  } finally {
    for (const tensor of Object.values(feeds)) tensor.dispose()
    for (const tensor of Object.values(results)) tensor.dispose()
  }
}

async function runMatte(req: MatteRequest): Promise<ArrayBuffer> {
  const size = req.size || ORMBG_INPUT_SIZE
  const session = await loadSession('ormbg')
  const rgba = new Uint8ClampedArray(req.image)
  const plane = size * size

  const inputData = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    const o = i * 4
    inputData[i] = rgba[o] / 255
    inputData[plane + i] = rgba[o + 1] / 255
    inputData[2 * plane + i] = rgba[o + 2] / 255
  }

  const inputName = session.inputNames[0]
  const inputTensor = new ort.Tensor('float32', inputData, [1, 3, size, size])
  const results = await session.run({ [inputName]: inputTensor })
  try {
    const outputTensor = results[session.outputNames[0]]
    const data = outputTensor.data as Float32Array
    const out = new Uint8ClampedArray(plane)
    // ORMBG outputs [0..1] alpha directly; clamp safely to [0, 255].
    for (let i = 0; i < plane; i++) {
      const value = data[i]
      out[i] = Math.max(0, Math.min(255, Math.round(value * 255)))
    }
    return out.buffer
  } finally {
    inputTensor.dispose()
    for (const tensor of Object.values(results)) tensor.dispose()
  }
}

async function runDemoire(req: DemoireRequest): Promise<ArrayBuffer> {
  const { width, height } = req
  const session = await loadSession('esdnet')
  const rgba = new Uint8ClampedArray(req.image)
  const plane = width * height

  const inputData = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    const o = i * 4
    inputData[i] = rgba[o] / 255
    inputData[plane + i] = rgba[o + 1] / 255
    inputData[2 * plane + i] = rgba[o + 2] / 255
  }

  const inputName = session.inputNames[0]
  const inputTensor = new ort.Tensor('float32', inputData, [1, 3, height, width])
  const results = await session.run({ [inputName]: inputTensor })
  try {
    const outputTensor = results[session.outputNames[0]]
    const data = outputTensor.data as Float32Array
    const out = new Uint8ClampedArray(plane * 4)
    for (let i = 0; i < plane; i++) {
      const o = i * 4
      out[o] = Math.max(0, Math.min(255, Math.round(data[i] * 255)))
      out[o + 1] = Math.max(0, Math.min(255, Math.round(data[plane + i] * 255)))
      out[o + 2] = Math.max(0, Math.min(255, Math.round(data[2 * plane + i] * 255)))
      out[o + 3] = 255
    }
    return out.buffer
  } finally {
    inputTensor.dispose()
    for (const tensor of Object.values(results)) tensor.dispose()
  }
}

scope.onmessage = async ({ data }) => {
  try {
    if (data.kind === 'reset') {
      await releaseSession(data.modelId)
      scope.postMessage({ id: data.id, ok: true, kind: 'reset' })
      return
    }
    if (data.kind === 'inpaint') {
      const rgba = await runInpaint(data)
      scope.postMessage({ id: data.id, ok: true, kind: 'inpaint', rgba }, [rgba])
      return
    }
    if (data.kind === 'matte') {
      const alpha = await runMatte(data)
      scope.postMessage({ id: data.id, ok: true, kind: 'matte', alpha }, [alpha])
      return
    }
    if (data.kind === 'demoire') {
      const rgba = await runDemoire(data)
      scope.postMessage({ id: data.id, ok: true, kind: 'demoire', rgba }, [rgba])
      return
    }
  } catch (error) {
    scope.postMessage({
      id: data.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    })
  }
}
