// Pixel work for 제품 스튜디오, off the main thread: flattening a book photo and laying the original product back over the AI scene.
import type { Rgba } from '../shared/picture-import'
import { flattenQuad, scaleQuad, type Quad } from '../shared/homography'
import type { SceneRect, StudioSubject } from '../shared/studio-scene'
import { blendProduct, flatGuides, productInPlace, productMask, relightGains } from '../shared/studio-harmony'
import { applyTone, blendChanges, changeMask, matchTone } from '../shared/studio-patch'

export type StudioWorkerRequest =
  | { kind: 'flatten'; photo: ImageBitmap; quad: Quad; size: { width: number; height: number } }
  | { kind: 'compose'; scene: ImageBitmap; product: ImageBitmap; rect: SceneRect; subject: StudioSubject; size: { width: number; height: number } }
  | { kind: 'patch'; scene: ImageBitmap; photo: ImageBitmap }
/** `bitmap` is missing when the AI moved the product, or changed nothing (patch). */
export type StudioWorkerReply = { ok: true; bitmap?: ImageBitmap } | { ok: false }

const scope = self as unknown as { onmessage: ((event: MessageEvent<StudioWorkerRequest>) => void) | null; postMessage(message: StudioWorkerReply, transfer?: Transferable[]): void }

function pixels(width: number, height: number, draw: (context: OffscreenCanvasRenderingContext2D) => void): Rgba {
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!
  context.imageSmoothingQuality = 'high'
  draw(context)
  return { data: context.getImageData(0, 0, width, height).data, width, height }
}
const toBitmap = (image: Rgba) => createImageBitmap(new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height))

/** Only the part of the photo under the quad is read, shrunk first when the result is smaller, so large photos stay cheap and smooth. */
function flatten(photo: ImageBitmap, quad: Quad, size: { width: number; height: number }) {
  const xs = quad.map(point => point.x), ys = quad.map(point => point.y)
  const x = Math.max(0, Math.floor(Math.min(...xs)) - 1), y = Math.max(0, Math.floor(Math.min(...ys)) - 1)
  const width = Math.min(photo.width, Math.ceil(Math.max(...xs)) + 1) - x, height = Math.min(photo.height, Math.ceil(Math.max(...ys)) + 1) - y
  const scale = Math.min(1, Math.max(size.width / width, size.height / height) * 1.5)
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale))
  const source = pixels(w, h, context => context.drawImage(photo, x, y, width, height, 0, 0, w, h))
  const local = quad.map(point => ({ x: point.x - x, y: point.y - y })) as Quad
  return flattenQuad(source, scaleQuad(local, w / width, h / height), size.width, size.height)
}

function slide(scene: ImageBitmap, { x, y }: NonNullable<ReturnType<typeof flatGuides>>) {
  const canvas = new OffscreenCanvas(scene.width, scene.height), context = canvas.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) {
    context.drawImage(scene, x.from[column], y.from[row], x.from[column + 1] - x.from[column], y.from[row + 1] - y.from[row],
      x.to[column], y.to[row], x.to[column + 1] - x.to[column], y.to[row + 1] - y.to[row])
  }
  return canvas
}

function compose({ scene, product, rect, subject, size }: Extract<StudioWorkerRequest, { kind: 'compose' }>): Rgba | null {
  const place = (k: number) => (context: OffscreenCanvasRenderingContext2D) => context.drawImage(product, rect.x * k, rect.y * k, rect.width * k, rect.height * k)
  let generated = pixels(scene.width, scene.height, context => context.drawImage(scene, 0, 0))
  const placed = pixels(scene.width, scene.height, place(1))
  const scale = size.width / scene.width
  let source: ImageBitmap | OffscreenCanvas = scene
  if (subject === 'flat') {
    // Covers may lose their small print in the AI picture, so only the four sides count. A small slip is undone by sliding the scene under the cover.
    const guides = flatGuides(generated, placed, rect)
    if (!guides) return null
    source = slide(scene, guides)
    generated = pixels(scene.width, scene.height, context => context.drawImage(source, 0, 0))
  } else if (!productInPlace(generated, placed, rect)) return null
  const final = pixels(size.width, size.height, context => context.drawImage(source, 0, 0, size.width, size.height))
  const original = pixels(size.width, size.height, place(scale))
  blendProduct(final, original, productMask(original, scale), relightGains(generated, placed, subject), scene.width, scene.height)
  return final
}

/** The AI's edit laid over the photo: what it did not change keeps the photo's own pixels. */
function patch({ scene, photo }: Extract<StudioWorkerRequest, { kind: 'patch' }>): Rgba | null {
  const whole = (bitmap: ImageBitmap, width: number, height: number) => pixels(width, height, context => context.drawImage(bitmap, 0, 0, width, height))
  const edited = whole(scene, scene.width, scene.height), before = whole(photo, scene.width, scene.height), tone = matchTone(before, edited)
  const raw = changeMask(before, edited)
  if (raw === 'none') return null
  applyTone(edited, tone)
  const mask = changeMask(before, edited), final = whole(scene, photo.width, photo.height)
  // Nothing left once the tone is matched: the tone itself was the edit ("조금 따뜻하게").
  if (typeof mask === 'string') return final
  applyTone(final, tone)
  const out = whole(photo, photo.width, photo.height)
  blendChanges(out, final, mask, scene.width, scene.height)
  return out
}

scope.onmessage = async ({ data }) => {
  try {
    const image = data.kind === 'flatten' ? flatten(data.photo, data.quad, data.size) : data.kind === 'patch' ? patch(data) : compose(data)
    if (!image) { scope.postMessage({ ok: true }); return }
    const bitmap = await toBitmap(image)
    scope.postMessage({ ok: true, bitmap }, [bitmap])
  } catch { scope.postMessage({ ok: false }) }
}
