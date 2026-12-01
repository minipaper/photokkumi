import { effectBaseSize, effectDrawSteps, stickerEffectKey, type BakedEffect, type StickerEffect } from '../shared/sticker-effects'
import type { Placement } from '../shared/model'
import type { Box, Rgba } from '../shared/picture-import'
/**
 * Baked sticker effect layers as ImageBitmaps, keyed by asset id + effect look (shared/sticker-effects.ts).
 * The editor preview and the exporter both draw from here with drawStickerEffect, so they place the same pixels.
 * Bitmaps are closed when no scene (present, undo, redo, saved checkpoint) uses their look any more, and old looks
 * beyond MAX_CACHE_PIXELS are dropped (baked again if undo brings them back).
 */
export interface EffectEntry {
  key: string
  base: { width: number; height: number }
  opaque: Box | null
  outline?: { bitmap: ImageBitmap; rect: Box }
  shadow?: { bitmap: ImageBitmap; rect: Box }
  ground?: ImageBitmap
  pixels: number
  used: number
  closed: boolean
}
interface Item { assetId: string; effect?: StickerEffect }
const MAX_CACHE_PIXELS = 40_000_000
const cache = new Map<string, EffectEntry>()
const pending = new Map<string, Promise<EffectEntry>>()
const listeners = new Set<() => void>()
let keep: Set<string> | null = null
let present = new Set<string>()
let clock = 0
/** Looks a running save is drawing: never dropped until it finishes. */
const pins = new Map<string, number>()
const held = (key: string) => present.has(key) || (pins.get(key) ?? 0) > 0

let worker: Worker | null = null, nextId = 0
const waiting = new Map<number, { resolve(value: BakedEffect): void; reject(error: Error): void }>()
function bakeInWorker(base: Rgba, effect: StickerEffect): Promise<BakedEffect> {
  if (!worker) {
    worker = new Worker(new URL('./sticker-effect-worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<{ id: number; baked?: BakedEffect; error?: boolean }>) => {
      const job = waiting.get(event.data.id)
      waiting.delete(event.data.id)
      if (event.data.baked) job?.resolve(event.data.baked); else job?.reject(new Error('스티커 효과를 만들지 못했습니다.'))
    }
    worker.onerror = () => { for (const job of waiting.values()) job.reject(new Error('스티커 효과를 만들지 못했습니다.')); waiting.clear(); worker?.terminate(); worker = null }
  }
  const id = ++nextId
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject })
    worker!.postMessage({ id, data: base.data, width: base.width, height: base.height, effect }, [base.data.buffer])
  })
}
/** The sticker's pixels at the bake size (EFFECT_BASE_SIDE). */
function basePixels(bitmap: ImageBitmap): Rgba {
  const size = effectBaseSize(bitmap.width, bitmap.height)
  const canvas = new OffscreenCanvas(size.width, size.height), context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('스티커 효과용 Canvas를 만들 수 없습니다.')
  context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, 0, 0, size.width, size.height)
  const image = context.getImageData(0, 0, size.width, size.height)
  canvas.width = 0; canvas.height = 0
  return { data: image.data, width: size.width, height: size.height }
}
const toBitmap = (image: Rgba) => createImageBitmap(new ImageData(new Uint8ClampedArray(image.data.buffer as ArrayBuffer), image.width, image.height))
function close(entry: EffectEntry) {
  // A frame being drawn (or a save that just got this entry) may still use the bitmaps; close them a moment later.
  setTimeout(() => { entry.closed = true; entry.outline?.bitmap.close(); entry.shadow?.bitmap.close(); entry.ground?.close() }, 1000)
}
function trim() {
  let total = [...cache.values()].reduce((sum, entry) => sum + entry.pixels, 0)
  for (const entry of [...cache.values()].sort((a, b) => a.used - b.used)) {
    if (total <= MAX_CACHE_PIXELS) break
    if (held(entry.key)) continue
    cache.delete(entry.key); close(entry); total -= entry.pixels
  }
}
const notify = () => { for (const listener of listeners) listener() }

export const effectKeyOf = (item: Item) => item.effect ? stickerEffectKey(item.assetId, item.effect) : null
/** The baked layers for an item's current look, if ready. */
export function bakedStickerEffect(item: Item): EffectEntry | undefined {
  const key = effectKeyOf(item), entry = key ? cache.get(key) : undefined
  if (entry) entry.used = ++clock
  return entry
}
/** Bakes (once) the layers for an item's look from its sticker bitmap. */
export function requestStickerEffect(item: Item, bitmap: ImageBitmap): Promise<EffectEntry> {
  const key = effectKeyOf(item)
  if (!key || !item.effect) return Promise.reject(new Error('효과가 없는 스티커입니다.'))
  const cached = cache.get(key)
  if (cached) { cached.used = ++clock; return Promise.resolve(cached) }
  const running = pending.get(key)
  if (running) return running
  const effect = item.effect
  const job = (async () => {
    const baked = await bakeInWorker(basePixels(bitmap), effect)
    const [outline, shadow, ground] = await Promise.all([baked.outline && toBitmap(baked.outline.image), baked.shadow && toBitmap(baked.shadow.image), baked.ground && toBitmap(baked.ground)])
    const entry: EffectEntry = {
      key, base: baked.base, opaque: baked.opaque, used: ++clock, closed: false,
      outline: outline && baked.outline ? { bitmap: outline, rect: baked.outline.rect } : undefined,
      shadow: shadow && baked.shadow ? { bitmap: shadow, rect: baked.shadow.rect } : undefined,
      ground: ground ?? undefined,
      pixels: (outline ? outline.width * outline.height : 0) + (shadow ? shadow.width * shadow.height : 0) + (ground ? ground.width * ground.height : 0)
    }
    // A look dropped while it was baking (pruned, not shown) is not kept.
    if (keep && !keep.has(key) && !held(key)) { close(entry); return entry }
    cache.set(key, entry)
    trim()
    notify()
    return entry
  })().finally(() => pending.delete(key))
  pending.set(key, job)
  return job
}
/**
 * Bakes every look the items need (saving waits for this). The looks stay pinned (not dropped) until `release`;
 * `entries` maps each look key to its layers.
 */
export async function ensureStickerEffects(items: readonly Item[], assets: ReadonlyMap<string, { bitmap: ImageBitmap }>): Promise<{ entries: Map<string, EffectEntry>; release(): void }> {
  const keys = [...new Set(items.map(effectKeyOf).filter((key): key is string => !!key))]
  for (const key of keys) pins.set(key, (pins.get(key) ?? 0) + 1)
  const release = () => { for (const key of keys) { const count = (pins.get(key) ?? 1) - 1; if (count > 0) pins.set(key, count); else pins.delete(key) } }
  try {
    const entries = new Map<string, EffectEntry>()
    await Promise.all(keys.map(async key => {
      const item = items.find(candidate => effectKeyOf(candidate) === key)!
      const bitmap = assets.get(item.assetId)?.bitmap
      if (!bitmap) throw new Error('스티커 이미지가 없습니다.')
      entries.set(key, await requestStickerEffect(item, bitmap))
    }))
    return { entries, release }
  } catch (error) { release(); throw error }
}
/** Draws an item's shadow and outline (back to front) in picture coordinates; the sticker itself goes on top. */
export function drawStickerEffect(context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, placement: Placement, effect: StickerEffect, entry: EffectEntry) {
  if (entry.closed) return
  for (const step of effectDrawSteps(placement, effect, entry)) {
    const image = step.layer === 'outline' ? entry.outline?.bitmap : step.layer === 'shadow' ? entry.shadow?.bitmap : entry.ground
    if (!image) continue
    context.save()
    context.translate(step.x, step.y)
    context.rotate(step.rotation * Math.PI / 180)
    context.drawImage(image, step.left, step.top, step.width, step.height)
    context.restore()
  }
}
/**
 * Closes looks no scene uses. `all` = every look in any present/undo/redo/checkpoint scene; `shown` = looks of the
 * scenes on screen (never dropped to save memory).
 */
export function pruneStickerEffects(all: Iterable<string>, shown: Iterable<string>) {
  keep = new Set(all); present = new Set(shown)
  for (const [key, entry] of cache) if (!keep.has(key) && !held(key)) { cache.delete(key); close(entry) }
  trim()
}
export function subscribeStickerEffects(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
