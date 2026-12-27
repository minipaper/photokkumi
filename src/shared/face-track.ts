/**
 * 얼굴 따라가기 on a video: YuNet finds faces on frames sampled from the chosen range (face-detect.ts), and this
 * file links them into one track per person by overlap from frame to frame — no face recognition, nothing is
 * compared to anything but the previous frame. Tracks become moving blur regions or the path a sticker follows.
 */
import type { FaceBox } from './faces'
import type { Placement } from './model'
import { placementAt, type Motion, type MotionKey } from './motion'

export interface FaceSample { t: number; faces: FaceBox[] }
/** One face over time: detections in frame pixels (top-left box, as YuNet gives them). */
export interface FaceTrack { boxes: (FaceBox & { t: number })[] }
/** A face missing for longer than this ends its track (seconds). */
export const MAX_GAP = 0.7
/** Broken tracks of one face are joined across at most this gap, unless another face passes in front (seconds). */
export const MAX_JOIN = 1.5
/** A face scoring at least this starts a track; an existing track also follows weaker ones (a bowed or turned head). */
export const START_SCORE = 0.6
export const FOLLOW_SCORE = 0.3
/** Tracks seen on fewer frames are dropped as stray detections. */
export const MIN_DETECTIONS = 3
/** Most analysed frames per run; a longer range is sampled more sparsely. */
export const MAX_TRACK_FRAMES = 1200
export const TRACK_FPS = 10
/** Long side of the analysed frames: small faces need detail; long ranges use less so the frames fit in memory. */
export const trackSide = (frames: number) => frames <= 400 ? 1280 : frames <= 800 ? 960 : 640
export const trackFps = (span: number) => Math.max(0.5, Math.min(TRACK_FPS, Math.floor(MAX_TRACK_FRAMES / Math.max(span, 0.1) * 10) / 10))

const center = (box: FaceBox) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })
function overlap(a: FaceBox, b: FaceBox) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x), h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  if (w <= 0 || h <= 0) return 0
  return w * h / (a.width * a.height + b.width * b.height - w * h)
}
/** Lower is a better match of a track's last box with a new face; null when they cannot be the same face. */
function cost(last: FaceBox, face: FaceBox) {
  const ratio = face.width / last.width
  if (ratio < 0.6 || ratio > 1.67) return null
  const iou = overlap(last, face)
  if (iou >= 0.15) return 1 - iou
  // Fast movement between samples: close centres still match, relative to the face size.
  const a = center(last), b = center(face), distance = Math.hypot(a.x - b.x, a.y - b.y) / Math.max(last.width, face.width)
  return distance < 0.8 ? 1 + distance : null
}
type Box = FaceTrack['boxes'][number]
/** Where the last boxes were heading at time t (constant velocity over up to 0.3 s), so fast faces and camera pans still match. */
function predicted(boxes: Box[], t: number): FaceBox {
  const last = boxes[boxes.length - 1]
  const from = boxes.find(box => Math.abs(last.t - box.t) <= 0.3 + 1e-9)!
  const span = last.t - from.t
  if (Math.abs(span) < 1e-9) return last
  // Not extrapolated further than 0.3 s: after that the face is as likely to have stopped.
  const k = Math.max(-0.3, Math.min(0.3, t - last.t)) / span
  const a = center(from), b = center(last)
  return { ...last, x: last.x + (b.x - a.x) * k, y: last.y + (b.y - a.y) * k }
}
/** The cheaper of matching the last position and the predicted one. */
function matchCost(boxes: Box[], face: FaceBox, t: number) {
  const costs = [cost(boxes[boxes.length - 1], face), cost(predicted(boxes, t), face)].filter(value => value !== null)
  return costs.length ? Math.min(...costs) : null
}
/**
 * Links the faces of time-ordered samples into tracks (greedy, best matches first). Clear faces are matched first
 * and may start a track; weaker ones only continue a track, forwards and then backwards from its first clear face.
 */
export function linkFaces(samples: FaceSample[]): FaceTrack[] {
  const ordered = [...samples].sort((a, b) => a.t - b.t)
  const used = new Set<FaceBox>()
  const tracks: Box[][] = []
  /** Adds at most one of `faces` to each open track. */
  const assign = (open: Box[][], faces: FaceBox[], t: number) => {
    const pairs = open.flatMap(boxes => faces.filter(face => !used.has(face)).flatMap(face => {
      const value = matchCost(boxes, face, t)
      return value === null ? [] : [{ boxes, face, value }]
    }))
    const matched = new Set<Box[]>()
    for (const pair of pairs.sort((a, b) => a.value - b.value)) {
      if (matched.has(pair.boxes) || used.has(pair.face)) continue
      matched.add(pair.boxes); used.add(pair.face)
      pair.boxes.push({ ...pair.face, t })
    }
    return open.filter(boxes => !matched.has(boxes))
  }
  for (const { t, faces } of ordered) {
    const open = tracks.filter(boxes => t - boxes[boxes.length - 1].t <= MAX_GAP + 1e-9)
    const strong = faces.filter(face => face.score >= START_SCORE)
    assign(assign(open, strong, t), faces.filter(face => face.score < START_SCORE), t)
    for (const face of strong) if (!used.has(face)) { used.add(face); tracks.push([{ ...face, t }]) }
  }
  // Backwards: weak faces before the first clear one. The reversed boxes predict into the past the same way.
  const reversed = tracks.map(boxes => boxes.reverse())
  for (const { t, faces } of [...ordered].reverse()) {
    const open = reversed.filter(boxes => { const gap = boxes[boxes.length - 1].t - t; return gap > 1e-9 && gap <= MAX_GAP + 1e-9 })
    assign(open, faces, t)
  }
  const enough = samples.length < MIN_DETECTIONS ? 1 : MIN_DETECTIONS
  return joinTracks(reversed.map(boxes => boxes.reverse()).filter(boxes => boxes.length >= enough)).map(boxes => ({ boxes }))
}
/** Joins a track with the one that starts where it was lost (same size, close by), nearest first. */
function joinTracks(tracks: Box[][]): Box[][] {
  const result = [...tracks].sort((a, b) => a[0].t - b[0].t)
  for (;;) {
    let best: { a: Box[]; b: Box[]; value: number } | null = null
    for (const a of result) for (const b of result) {
      const end = a[a.length - 1], start = b[0], gap = start.t - end.t
      if (a === b || gap <= 1e-9 || gap > MAX_JOIN + 1e-9) continue
      const ratio = start.width / end.width, p = center(end), q = center(start)
      const distance = Math.hypot(p.x - q.x, p.y - q.y) / Math.max(end.width, start.width)
      if (ratio < 0.6 || ratio > 1.67 || distance > 1 + gap) continue
      // Another face at that spot meanwhile hid this one: covering the spot would cover the wrong person.
      const hidden = gap > MAX_GAP && result.some(other => other !== a && other !== b && other.some(box => {
        const o = center(box)
        return box.t > end.t && box.t < start.t && Math.hypot(o.x - (p.x + q.x) / 2, o.y - (p.y + q.y) / 2) < 1.5 * Math.max(box.width, end.width)
      }))
      if (!hidden && (!best || distance + gap < best.value)) best = { a, b, value: distance + gap }
    }
    if (!best) return result
    best.a.push(...best.b)
    result.splice(result.indexOf(best.b), 1)
  }
}
/** Boxes at every sample: gaps filled along a straight line. */
function filled(boxes: Box[], interval: number): Box[] {
  return boxes.flatMap((box, i) => {
    const before = boxes[i - 1], steps = before ? Math.round((box.t - before.t) / interval) : 1
    const mix = (k: number, field: 't' | 'x' | 'y' | 'width' | 'height' | 'score') => before[field] + (box[field] - before[field]) * k
    return [...Array.from({ length: Math.max(0, steps - 1) }, (_, j) => {
      const k = (j + 1) / steps
      return { t: mix(k, 't'), x: mix(k, 'x'), y: mix(k, 'y'), width: mix(k, 'width'), height: mix(k, 'height'), score: mix(k, 'score') }
    }), box]
  })
}
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]
/**
 * Steadies a series: single-sample spikes go (median of 3), then a centred mean that leaves even movement as it is.
 * The mean stays within `slack` of the sample, so a sudden pan is not smeared off the face.
 */
function steady(values: number[], radius: number, slack: (i: number) => number = () => Infinity): number[] {
  const last = values.length - 1
  const calm = values.map((value, i) => i === 0 || i === last ? value : median([values[i - 1], value, values[i + 1]]))
  return calm.map((_, i) => {
    const r = Math.min(radius, i, last - i), near = calm.slice(i - r, i + r + 1)
    const mean = near.reduce((sum, value) => sum + value, 0) / near.length
    return Math.max(calm[i] - slack(i), Math.min(calm[i] + slack(i), mean))
  })
}
/**
 * The blur region of a track as a motion (frame pixels): an ellipse a little larger than the face like the photo's
 * 얼굴 자동 가리기, steadied against detector jitter (size more than position, so it does not pulse), shown from
 * two samples before the first box to two after the last (clamped to the clip).
 */
export function trackRegion(track: FaceTrack, interval: number, duration: number): Motion {
  const boxes = filled(track.boxes, interval)
  const slack = (i: number) => boxes[i].width * 0.12
  const x = steady(boxes.map(box => center(box).x), 1, slack), y = steady(boxes.map(box => center(box).y), 1, slack)
  // Followed by looks only (score 0) the face may be anywhere on the head: hide the whole head.
  const width = steady(boxes.map(box => box.width * (box.score ? 1.3 : 1.7)), 4), height = steady(boxes.map(box => box.height * (box.score ? 1.4 : 1.7)), 4)
  const keys: MotionKey[] = boxes.map((box, i) => ({ t: box.t, x: x[i], y: y[i], width: width[i], height: height[i], rotation: 0 }))
  return { keys, from: Math.max(0, keys[0].t - 2 * interval), to: Math.min(duration, keys[keys.length - 1].t + 2 * interval) }
}

/** A frame as brightness 0–255, row by row. */
export interface GrayFrame { width: number; height: number; data: Uint8Array | Uint8ClampedArray | Float32Array }
/** Longest that a head is followed by its looks once the face itself is no longer found (seconds). */
export const MAX_LOOK = 1.5
/** Correlation below which the head counts as lost. */
export const LOOK_MATCH = 0.55
const PATCH = 18
/** `size`² brightness samples (area averages) of the square with this centre and side, or null outside the frame. */
function patch(frame: GrayFrame, cx: number, cy: number, side: number, size: number): Float32Array {
  const out = new Float32Array(size * size), step = side / size, taps = Math.max(1, Math.min(4, Math.round(step)))
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    let sum = 0
    for (let v = 0; v < taps; v++) for (let u = 0; u < taps; u++) {
      const x = Math.floor(cx - side / 2 + (i + (u + 0.5) / taps) * step), y = Math.floor(cy - side / 2 + (j + (v + 0.5) / taps) * step)
      sum += frame.data[Math.max(0, Math.min(frame.height - 1, y)) * frame.width + Math.max(0, Math.min(frame.width - 1, x))]
    }
    out[j * size + i] = sum / (taps * taps)
  }
  return out
}
/** Best normalised correlation of `look` inside the square area around (cx, cy); positions in frame pixels. */
function findLook(frame: GrayFrame, look: Float32Array, cx: number, cy: number, side: number, reach: number) {
  const step = side / PATCH, extra = Math.ceil(reach / step), size = PATCH + 2 * extra
  const area = patch(frame, cx, cy, size * step, size)
  const n = look.length, mean = look.reduce((sum, value) => sum + value, 0) / n
  const zero = look.map(value => value - mean), norm = Math.sqrt(zero.reduce((sum, value) => sum + value * value, 0))
  let best = { x: cx, y: cy, score: -1 }
  for (let dy = 0; dy <= 2 * extra; dy++) for (let dx = 0; dx <= 2 * extra; dx++) {
    let sum = 0, squares = 0, dot = 0
    for (let j = 0; j < PATCH; j++) for (let i = 0, a = (dy + j) * size + dx, b = j * PATCH; i < PATCH; i++, a++, b++) {
      const value = area[a]
      sum += value; squares += value * value; dot += value * zero[b]
    }
    const spread = Math.sqrt(Math.max(0, squares - sum * sum / n)) * norm
    // A little less for far places, so equal looks prefer the nearest.
    const score = spread < 1e-3 ? -1 : dot / spread - 0.1 * Math.hypot(dx - extra, dy - extra) / Math.max(1, extra)
    if (score > best.score) best = { x: cx + (dx - extra) * step, y: cy + (dy - extra) * step, score }
  }
  return best
}
const COARSE = 80
/** The frame averaged down to COARSE columns. */
function coarse(frame: GrayFrame) {
  const step = frame.width / COARSE, width = COARSE, height = Math.max(1, Math.floor(frame.height / step)), data = new Float32Array(width * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const x0 = Math.floor(x * step), x1 = Math.max(x0 + 1, Math.floor((x + 1) * step)), y0 = Math.floor(y * step), y1 = Math.max(y0 + 1, Math.floor((y + 1) * step))
    let sum = 0
    for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) sum += frame.data[v * frame.width + u]
    data[y * width + x] = sum / ((x1 - x0) * (y1 - y0))
  }
  return { width, height, data, step }
}
/** How far the whole picture moved between two frames (a camera pan), to about 1/80 of the width. */
export function cameraShift(from: GrayFrame, to: GrayFrame): { x: number; y: number } {
  const a = coarse(from), b = coarse(to), maxX = Math.floor(a.width * 0.35), maxY = Math.floor(a.height * 0.3)
  let best = { x: 0, y: 0, value: Infinity }
  for (let dy = -maxY; dy <= maxY; dy++) for (let dx = -maxX; dx <= maxX; dx++) {
    let sum = 0, count = 0
    for (let y = Math.max(0, -dy); y < Math.min(a.height, a.height - dy); y++) for (let x = Math.max(0, -dx); x < Math.min(a.width, a.width - dx); x++) {
      sum += Math.abs(a.data[y * a.width + x] - b.data[(y + dy) * a.width + x + dx]); count++
    }
    // Standing still wins ties (plain walls match everywhere).
    const value = sum / count + 0.05 * Math.hypot(dx, dy)
    if (value < best.value) best = { x: dx, y: dy, value }
  }
  return { x: best.x * a.step, y: best.y * a.step }
}
/**
 * Continues a track where the face is no longer found (turned away, blurred by a pan) by looking for the head as it
 * last looked. `frames` yields the frames from the track's end outwards, first the end frame itself; it is asked
 * for the next frame only while the head is still found. It stops when a face of `others` covers the spot (the
 * head is behind that person). Returns the added boxes in that order.
 */
export async function followLook(track: FaceTrack, end: 'first' | 'last', frames: (step: number) => Promise<{ t: number; frame: GrayFrame } | null>, others: FaceTrack[] = []): Promise<Box[]> {
  const boxes = end === 'last' ? [...track.boxes] : [...track.boxes].reverse()
  const start = boxes[boxes.length - 1], first = await frames(0), added: Box[] = []
  if (!first) return added
  // The square holds the whole head: hair and outline stay recognisable when the face turns.
  const side = Math.max(start.width, start.height) * 1.7
  const place = (box: FaceBox) => ({ x: box.x + box.width / 2, y: box.y + box.height * 0.4 })
  let look = patch(first.frame, place(start).x, place(start).y, side, PATCH), before = first.frame
  let own = { x: 0, y: 0 }
  for (let step = 1; ; step++) {
    const next = await frames(step)
    if (!next || Math.abs(next.t - start.t) > MAX_LOOK + 1e-9) return added
    // Where the camera moved it, plus half of its own last movement.
    const last = place(boxes[boxes.length - 1]), shift = cameraShift(before, next.frame)
    before = next.frame
    const found = findLook(next.frame, look, last.x + shift.x + own.x / 2, last.y + shift.y + own.y / 2, side, 2 * start.width)
    if (found.score < LOOK_MATCH) return added
    own = { x: found.x - last.x - shift.x, y: found.y - last.y - shift.y }
    const hidden = others.some(other => other !== track && other.boxes.some(box => Math.abs(box.t - next.t) < 1e-3
      && Math.hypot(place(box).x - found.x, place(box).y - found.y) < 2 * Math.max(box.width, start.width)))
    if (hidden) return added
    const box: Box = { ...start, x: found.x - start.width / 2, y: found.y - start.height * 0.4, score: 0, t: next.t }
    if (found.x < 0 || found.y < 0 || found.x > next.frame.width || found.y > next.frame.height) return added
    boxes.push(box); added.push(box)
    // The head changes as it turns: half the new look, half the old.
    const seen = patch(next.frame, found.x, found.y, side, PATCH)
    look = look.map((value, i) => (value + seen[i]) / 2)
  }
}
/**
 * A sticker riding on a face: it keeps its offset from the face centre and its size relative to the face as placed
 * at time t, and follows the face's keys (shown while the face is). Null when the face is not on screen at t.
 */
export function followFace(face: Motion, sticker: Placement, t: number): Motion | null {
  if (t < face.from - 1e-6 || t > face.to + 1e-6) return null
  const anchor = placementAt(face, t)
  const dx = (sticker.x - anchor.x) / anchor.width, dy = (sticker.y - anchor.y) / anchor.height
  const keys = face.keys.map(key => {
    const scale = key.width / anchor.width
    return { t: key.t, x: key.x + dx * key.width, y: key.y + dy * key.height, width: sticker.width * scale, height: sticker.height * scale, rotation: sticker.rotation }
  })
  return { keys, from: face.from, to: face.to }
}
/**
 * A sticker worn over a face instead of a mosaic: centred on it and, at size 1, just large enough to contain the
 * hidden area whatever the sticker's proportions.
 */
export function coverFace(face: Motion, sticker: { width: number; height: number }, size: number): Motion {
  const aspect = sticker.width / sticker.height
  return { ...face, keys: face.keys.map(key => {
    const width = Math.max(key.width, key.height * aspect) * size
    return { ...key, width, height: width / aspect, rotation: 0 }
  }) }
}
/** The face shown at t nearest to a point (inside it first), or null. */
export function faceAt(faces: Motion[], t: number, point: { x: number; y: number }): Motion | null {
  let best: Motion | null = null, score = Infinity
  for (const face of faces) {
    if (t < face.from - 1e-6 || t > face.to + 1e-6) continue
    const at = placementAt(face, t)
    const distance = Math.hypot((point.x - at.x) / (at.width / 2), (point.y - at.y) / (at.height / 2))
    if (distance < score) { score = distance; best = face }
  }
  return best
}
