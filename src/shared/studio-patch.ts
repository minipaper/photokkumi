import type { Rgba } from './picture-import'
import { softBlur } from './studio-harmony'

/**
 * 프롬프트로 수정: the engine redraws the whole picture at its own small size. Where it changed nothing, the photo's own
 * pixels are kept, so faces, letters and fine texture outside the edit stay as sharp as they were.
 */
/** Detail finer than this (share of the long side) is redrawn slightly differently everywhere and does not count as a change. */
const COMPARE_RADIUS = 4 / 1024
/** Average colour step (0~255) that counts as a change. */
const CHANGE_MIN = 13
/** How far around a change the new picture is used, so soft shadows and edges are not cut. */
const SPREAD_RADIUS = 12 / 1024
/** When this much of the picture changed, all of it is taken from the engine (a new mood, season or style). */
export const WHOLE_CHANGE = 0.55

/** A real edit fills at least one spot of about this radius; specks scattered over the picture are the engine's own noise. */
const SPOT_RADIUS = 16 / 1024
const SPOT_FILLED = 0.6
/** Tone drift the engine adds on its own; anything stronger was asked for. */
const DRIFT_GAIN = 0.2, DRIFT_OFFSET = 32

/** Per-channel gain and offset that take the engine's colours back to the photo's. Pixels that fit badly (the edit) are left out. */
export interface Tone { gain: number[]; offset: number[] }
export function matchTone(before: Rgba, after: Rgba): Tone {
  const tone: Tone = { gain: [1, 1, 1], offset: [0, 0, 0] }
  for (let c = 0; c < 3; c++) {
    let gain = 1, offset = 0, limit = Infinity
    for (let round = 0; round < 5; round++) {
      let n = 0, x = 0, y = 0, xx = 0, xy = 0, error = 0
      for (let i = c; i < before.data.length; i += 12) {
        const from = after.data[i], to = before.data[i], miss = Math.abs(from * gain + offset - to)
        if (miss > limit) continue
        n++; x += from; y += to; xx += from * from; xy += from * to; error += miss
      }
      const spread = n * xx - x * x
      if (n < 64 || spread < n * n) break
      gain = (n * xy - x * y) / spread; offset = (y - gain * x) / n
      limit = Math.max(8, error / n * 2)
    }
    if (Math.abs(gain - 1) > DRIFT_GAIN || Math.abs(offset) > DRIFT_OFFSET) return { gain: [1, 1, 1], offset: [0, 0, 0] }
    tone.gain[c] = gain; tone.offset[c] = offset
  }
  return tone
}
export function applyTone({ data }: Rgba, { gain, offset }: Tone) {
  for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) data[i + c] = data[i + c] * gain[c] + offset[c]
}

/**
 * Share (0~1) of the engine's picture to use for every pixel; `whole` when nearly all of it changed and `none` when nothing visible did.
 * Both images have the same size.
 */
export function changeMask(before: Rgba, after: Rgba): Float32Array | 'whole' | 'none' {
  const { width, height } = before, count = width * height, long = Math.max(width, height)
  const step = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) for (let c = 0; c < 3; c++) step[i * 3 + c] = after.data[i * 4 + c] - before.data[i * 4 + c]
  const smooth = softBlur(step, width, height, 3, COMPARE_RADIUS * long)
  const changed = new Float32Array(count)
  let total = 0
  for (let i = 0; i < count; i++) if (Math.max(Math.abs(smooth[i * 3]), Math.abs(smooth[i * 3 + 1]), Math.abs(smooth[i * 3 + 2])) >= CHANGE_MIN) { changed[i] = 1; total++ }
  if (total / count >= WHOLE_CHANGE) return 'whole'
  // The rim is left out here: blurring repeats it, which would make a speck in a corner look like a whole spot.
  const rim = Math.round(SPOT_RADIUS * long), inner = changed.map((value, i) => { const x = i % width, y = (i - x) / width; return x < rim || y < rim || x >= width - rim || y >= height - rim ? 0 : value })
  if (!softBlur(inner, width, height, 1, SPOT_RADIUS * long).some(share => share >= SPOT_FILLED)) return 'none'
  // Lone specks blur away below the floor; real changes grow by about the radius and end softly.
  const spread = softBlur(changed, width, height, 1, SPREAD_RADIUS * long)
  for (let i = 0; i < count; i++) { const t = Math.min(1, Math.max(0, (spread[i] - 0.06) / 0.24)); spread[i] = t * t * (3 - 2 * t) }
  return spread
}

/** Lays the changed parts of `edited` over `photo` in place. Both are final size; `mask` may be smaller and is sampled bilinearly. */
export function blendChanges(photo: Rgba, edited: Rgba, mask: Float32Array, maskWidth: number, maskHeight: number) {
  const { width, height } = photo
  for (let y = 0; y < height; y++) {
    const my = Math.min(maskHeight - 1, Math.max(0, (y + 0.5) * maskHeight / height - 0.5)), y0 = Math.floor(my), fy = my - y0, y1 = Math.min(maskHeight - 1, y0 + 1)
    for (let x = 0; x < width; x++) {
      const mx = Math.min(maskWidth - 1, Math.max(0, (x + 0.5) * maskWidth / width - 0.5)), x0 = Math.floor(mx), fx = mx - x0, x1 = Math.min(maskWidth - 1, x0 + 1)
      const share = (mask[y0 * maskWidth + x0] * (1 - fx) + mask[y0 * maskWidth + x1] * fx) * (1 - fy) + (mask[y1 * maskWidth + x0] * (1 - fx) + mask[y1 * maskWidth + x1] * fx) * fy
      if (share <= 0.002) continue
      const i = (y * width + x) * 4
      for (let c = 0; c < 3; c++) photo.data[i + c] = photo.data[i + c] * (1 - share) + edited.data[i + c] * share
    }
  }
}
