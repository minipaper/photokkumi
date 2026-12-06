import { applyAdjustments, type Adjustments } from '../shared/filters'

interface FilterRequest {
  id: number
  buffer: ArrayBuffer
  adjust: Adjustments
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<FilterRequest>) => void) | null
  postMessage(message: unknown, transfer?: Transferable[]): void
}

scope.onmessage = event => {
  const { id, buffer, adjust } = event.data
  try {
    const data = new Uint8ClampedArray(buffer)
    applyAdjustments(data, adjust)
    scope.postMessage({ id, buffer: data.buffer }, [data.buffer])
  } catch {
    scope.postMessage({ id, error: true })
  }
}
