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
/** Tracks seen on fewer frames are dropped as stray detections. */
export const MIN_DETECTIONS = 3
/** Most analysed frames per run; a longer range is sampled more sparsely. */
export const MAX_TRACK_FRAMES = 1200
export const TRACK_FPS = 10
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
/** Links the faces of time-ordered samples into tracks (greedy, best matches first). */
export function linkFaces(samples: FaceSample[]): FaceTrack[] {
  const tracks: (FaceTrack & { lastT: number })[] = []
  for (const sample of [...samples].sort((a, b) => a.t - b.t)) {
    const open = tracks.filter(track => sample.t - track.lastT <= MAX_GAP + 1e-9)
    const pairs: { track: typeof tracks[number]; face: number; cost: number }[] = []
    for (const track of open) sample.faces.forEach((face, index) => {
      const value = cost(track.boxes[track.boxes.length - 1], face)
      if (value !== null) pairs.push({ track, face: index, cost: value })
    })
    const usedTracks = new Set<object>(), usedFaces = new Set<number>()
    for (const pair of pairs.sort((a, b) => a.cost - b.cost)) {
      if (usedTracks.has(pair.track) || usedFaces.has(pair.face)) continue
      usedTracks.add(pair.track); usedFaces.add(pair.face)
      pair.track.boxes.push({ ...sample.faces[pair.face], t: sample.t }); pair.track.lastT = sample.t
    }
    sample.faces.forEach((face, index) => { if (!usedFaces.has(index)) tracks.push({ boxes: [{ ...face, t: sample.t }], lastT: sample.t }) })
  }
  const enough = samples.length < MIN_DETECTIONS ? 1 : MIN_DETECTIONS
  return tracks.filter(track => track.boxes.length >= enough).map(track => ({ boxes: track.boxes }))
}
/**
 * The blur region of a track as a motion (frame pixels): an ellipse a little larger than the face like the photo's
 * 얼굴 자동 가리기, smoothed over neighbouring samples against detector jitter, shown from one sample interval
 * before the first detection to one after the last (clamped to the clip).
 */
export function trackRegion(track: FaceTrack, interval: number, duration: number): Motion {
  const boxes = track.boxes
  const raw = boxes.map(box => ({ t: box.t, ...center(box), width: box.width * 1.3, height: box.height * 1.4 }))
  const keys: MotionKey[] = raw.map((item, i) => {
    const before = raw[i - 1], after = raw[i + 1]
    const near = (other?: typeof item) => !!other && Math.abs(other.t - item.t) <= interval * 1.5 + 1e-9
    if (!near(before) || !near(after)) return { t: item.t, x: item.x, y: item.y, width: item.width, height: item.height, rotation: 0 }
    const mix = (field: 'x' | 'y' | 'width' | 'height') => (before![field] + 2 * item[field] + after![field]) / 4
    return { t: item.t, x: mix('x'), y: mix('y'), width: mix('width'), height: mix('height'), rotation: 0 }
  })
  return { keys, from: Math.max(0, keys[0].t - interval), to: Math.min(duration, keys[keys.length - 1].t + interval) }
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
