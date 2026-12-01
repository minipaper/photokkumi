// Bakes sticker effect layers (outline distance transform, shadow blur) off the main thread.
import { bakeStickerEffect, type StickerEffect } from '../shared/sticker-effects'
interface Request { id: number; data: Uint8ClampedArray; width: number; height: number; effect: StickerEffect }
const scope = self as unknown as { onmessage: ((event: MessageEvent<Request>) => void) | null; postMessage(message: unknown, transfer?: Transferable[]): void }
scope.onmessage = event => {
  const { id, data, width, height, effect } = event.data
  try {
    const baked = bakeStickerEffect({ data, width, height }, effect)
    const buffers = [baked.outline?.image.data.buffer, baked.shadow?.image.data.buffer, baked.ground?.data.buffer].filter((item): item is ArrayBuffer => !!item)
    scope.postMessage({ id, baked }, buffers)
  } catch { scope.postMessage({ id, error: true }) }
}
