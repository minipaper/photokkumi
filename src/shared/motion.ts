/**
 * Movement of a video item (동영상 → 따라가기·움직이기, docs/video.md). An item with `motion` is drawn at the
 * placement interpolated from its keys instead of its own x/y/size: linear between keys, held before the first
 * and after the last, and only shown between `from` and `to`. Times are seconds in the source video; sizes are
 * those of the item (preview-frame pixels while editing, video pixels on export).
 */
import type { Placement } from './model'

export interface MotionKey extends Placement { t: number }
export interface Motion { keys: MotionKey[]; from: number; to: number }
export const MAX_MOTION_KEYS = 3000
/** Largest side of the mask/sticker image sent for a moving item; ffmpeg scales it to the size of each frame. */
export const MOTION_IMAGE_SIDE = 2048

const lerp = (a: number, b: number, k: number) => a + (b - a) * k
/** Index of the last key at or before t (-1 when t is before the first key). */
function keyBefore(keys: MotionKey[], t: number) {
  let low = 0, high = keys.length - 1, found = -1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (keys[middle].t <= t) { found = middle; low = middle + 1 } else high = middle - 1
  }
  return found
}
export function placementAt(motion: Motion, t: number): Placement {
  const { keys } = motion
  const i = keyBefore(keys, t)
  const a = keys[Math.max(0, i)], b = keys[Math.min(keys.length - 1, i + 1)]
  const k = i < 0 || b === a ? 0 : (t - a.t) / (b.t - a.t)
  const at = i < 0 ? keys[0] : a
  return { x: lerp(at.x, b.x, k), y: lerp(at.y, b.y, k), width: lerp(at.width, b.width, k), height: lerp(at.height, b.height, k), rotation: lerp(at.rotation, b.rotation, k) }
}
export const visibleAt = (motion: Motion, t: number) => t >= motion.from - 1e-6 && t <= motion.to + 1e-6
/** The key within `tolerance` seconds of t, if any. */
export function keyNear(motion: Motion, t: number, tolerance: number): MotionKey | undefined {
  let best: MotionKey | undefined
  for (const key of motion.keys) if (Math.abs(key.t - t) <= tolerance && (!best || Math.abs(key.t - t) < Math.abs(best.t - t))) best = key
  return best
}
/** Records `placement` at t: replaces a key within `tolerance`, otherwise adds one. The shown span grows to include t. */
export function setKey(motion: Motion, t: number, placement: Placement, tolerance: number): Motion {
  const near = keyNear(motion, t, tolerance)
  const key: MotionKey = { t: near?.t ?? t, x: placement.x, y: placement.y, width: placement.width, height: placement.height, rotation: placement.rotation }
  const keys = [...motion.keys.filter(item => item !== near), key].sort((a, b) => a.t - b.t)
  if (keys.length > MAX_MOTION_KEYS) throw new Error(`움직임 지점은 ${MAX_MOTION_KEYS}개까지 넣을 수 있습니다.`)
  return { keys, from: Math.min(motion.from, key.t), to: Math.max(motion.to, key.t) }
}
/** Removes the key near t; null when it was the only one (the item would have nothing to follow). */
export function removeKey(motion: Motion, t: number, tolerance: number): Motion | null {
  const near = keyNear(motion, t, tolerance)
  if (!near) return motion
  const keys = motion.keys.filter(item => item !== near)
  return keys.length ? { ...motion, keys } : null
}
/** A still item starts moving: one key where it is now, shown for the whole clip. */
export const startMotion = (placement: Placement, t: number, duration: number): Motion =>
  ({ keys: [{ t, x: placement.x, y: placement.y, width: placement.width, height: placement.height, rotation: placement.rotation }], from: 0, to: duration })

type Moving = Placement & { motion?: Motion }
/** The items as they look at time t: moving items at their interpolated placement, hidden outside their span. */
export function sceneAt<S extends { regions: Moving[]; stickers: Moving[] }>(scene: S, t: number): S {
  const at = <T extends Moving>(items: T[]) => items.flatMap(item => !item.motion ? [item] : visibleAt(item.motion, t) ? [{ ...item, ...placementAt(item.motion, t) }] : [])
  return { ...scene, regions: at(scene.regions), stickers: at(scene.stickers) }
}
/** Preview pixels → video pixels (x and y scale apart, rotation stays). */
export const scaleMotion = (motion: Motion, kx: number, ky: number): Motion => ({
  ...motion, keys: motion.keys.map(key => ({ t: key.t, x: key.x * kx, y: key.y * ky, width: key.width * kx, height: key.height * ky, rotation: key.rotation }))
})
export function largestSize(motion: Motion) {
  return { width: Math.max(...motion.keys.map(key => key.width)), height: Math.max(...motion.keys.map(key => key.height)) }
}
export const rotates = (motion: Motion) => motion.keys.some(key => Math.abs(key.rotation % 360) > 0.01)
/** Size of the image sent for a moving item: its largest size, fitted into MOTION_IMAGE_SIDE. */
export function motionImageSize(motion: Motion) {
  const size = largestSize(motion), scale = Math.min(1, MOTION_IMAGE_SIDE / Math.max(size.width, size.height))
  return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) }
}

/** Runtime check of a motion in video pixels (main runs it on renderer data). */
export function validMotion(value: unknown, video: { width: number; height: number; duration: number }): value is Motion {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  if (Object.keys(item).sort().join() !== 'from,keys,to' || !Array.isArray(item.keys) || !item.keys.length || item.keys.length > MAX_MOTION_KEYS) return false
  if (typeof item.from !== 'number' || typeof item.to !== 'number' || !Number.isFinite(item.from) || !Number.isFinite(item.to)) return false
  if (item.from < -1 || item.to > video.duration + 1 || item.from > item.to) return false
  let last = -Infinity
  for (const key of item.keys as unknown[]) {
    if (!key || typeof key !== 'object' || Array.isArray(key) || Object.keys(key).sort().join() !== 'height,rotation,t,width,x,y') return false
    const { t, x, y, width, height, rotation } = key as MotionKey
    if (![t, x, y, width, height, rotation].every(v => typeof v === 'number' && Number.isFinite(v))) return false
    if (t <= last || t < -1 || t > video.duration + 1) return false
    if (width < 1 || height < 1 || width > video.width * 4 || height > video.height * 4 || Math.abs(x) > video.width * 4 || Math.abs(y) > video.height * 4 || Math.abs(rotation) > 36000) return false
    last = t
  }
  return true
}

/**
 * Drops keys that linear interpolation of their neighbours already reproduces within `pixels` (position and size)
 * and `degrees` (rotation), so ffmpeg gets short expressions. Ramer–Douglas–Peucker over time.
 */
export function simplifyKeys(keys: MotionKey[], pixels = 0.5, degrees = 0.25): MotionKey[] {
  if (keys.length <= 2) return keys
  const keep = new Array<boolean>(keys.length).fill(false)
  keep[0] = keep[keys.length - 1] = true
  const stack: [number, number][] = [[0, keys.length - 1]]
  while (stack.length) {
    const [first, last] = stack.pop()!
    let worst = -1, error = 0
    for (let i = first + 1; i < last; i++) {
      const k = (keys[i].t - keys[first].t) / (keys[last].t - keys[first].t)
      const off = (field: 'x' | 'y' | 'width' | 'height' | 'rotation') => Math.abs(lerp(keys[first][field], keys[last][field], k) - keys[i][field]) / (field === 'rotation' ? degrees : pixels)
      const e = Math.max(off('x'), off('y'), off('width'), off('height'), off('rotation'))
      if (e > error) { error = e; worst = i }
    }
    if (error > 1) { keep[worst] = true; stack.push([first, worst], [worst, last]) }
  }
  return keys.filter((_, i) => keep[i])
}
const number = (value: number) => (Math.round(value * 1000) / 1000).toFixed(3)
/**
 * ffmpeg expression of one field over the frame time `t` (seconds from `start`, where the trimmed clip begins):
 * piecewise linear between the keys and held outside them, as a balanced if-tree so the depth stays small.
 */
export function motionExpression(keys: MotionKey[], field: keyof Placement, start: number): string {
  const time = (key: MotionKey) => number(key.t - start)
  const piece = (a: MotionKey, b: MotionKey) => {
    const span = b.t - a.t
    return span <= 0 ? number(b[field]) : `(${number(a[field])}+(${number(b[field] - a[field])})*clip((t-${time(a)})/${number(span)},0,1))`
  }
  const tree = (low: number, high: number): string => {
    if (high - low <= 1) return piece(keys[low], keys[high])
    const middle = (low + high) >> 1
    return `if(lt(t,${time(keys[middle])}),${tree(low, middle)},${tree(middle, high)})`
  }
  return keys.length === 1 ? number(keys[0][field]) : tree(0, keys.length - 1)
}
