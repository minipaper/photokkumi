import { erodeAlpha } from './cutout'
import type { Rgba } from './picture-import'
import type { SceneRect, StudioSubject } from './studio-scene'

/**
 * Puts the original product back over the AI scene: pixels stay original, only the AI's soft light and colour are carried over.
 * All inputs share one size (STUDIO_SIZES); `product` has straight alpha and is transparent outside the product.
 */
const RELIGHT_RADIUS = 14 / 1024
/** The AI may leave out cover text; light is taken over more broadly on flat products so that does not leave halos around the letters. */
const FLAT_SPREAD = 4
const RELIGHT_STRENGTH = 0.75
const RELIGHT_MIN = 0.55, RELIGHT_MAX = 1.7
const FEATHER_SIGMA = 0.7

/** Outlines: how far (share of the product's long side) an edge may be searched for, and how far it may have moved. */
export const EDGE_SEARCH = 0.06
export const EDGE_TOLERANCE = 0.012
/** A line in the right place counts when it is at least this strong next to any other new line nearby. */
export const EDGE_RIVAL = 0.5
/** Average grey-level step a line needs to count as an edge. Real engine pictures: kept edges 18 and up, plain surfaces under 4. */
export const EDGE_MIN_STEP = 5
/** Attempts with new seeds before giving up. */
export const STUDIO_MAX_ATTEMPTS = 3
/** Products with less detail than this (mean grey-level step per pixel) are compared by outline instead. */
const MIN_DETAIL = 1.2

const clampIndex = (value: number, size: number) => value < 0 ? 0 : value >= size ? size - 1 : value

/** Two passes of a box blur (edges repeated) on `channels` interleaved planes. */
export function softBlur(input: Float32Array, width: number, height: number, channels: number, radius: number): Float32Array {
  const r = Math.max(1, Math.round(radius)), span = 2 * r + 1
  let from: Float32Array = input, to: Float32Array = new Float32Array(input.length)
  const pass = (lines: number, length: number, lineStep: number, step: number) => {
    for (let line = 0; line < lines; line++) for (let channel = 0; channel < channels; channel++) {
      const base = line * lineStep + channel
      let sum = 0
      for (let i = -r; i <= r; i++) sum += from[base + clampIndex(i, length) * step]
      for (let i = 0; i < length; i++) {
        to[base + i * step] = sum / span
        sum += from[base + clampIndex(i + r + 1, length) * step] - from[base + clampIndex(i - r, length) * step]
      }
    }
    const next = from === input ? new Float32Array(input.length) : from
    from = to; to = next
  }
  for (let round = 0; round < 2; round++) {
    pass(height, width, width * channels, channels)
    pass(width, height, channels, width * channels)
  }
  return from
}

export const alphaPlane = ({ data }: Rgba) => { const alpha = new Uint8ClampedArray(data.length / 4); for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3]; return alpha }

/** A real opening (a mug handle) is clearly empty; the inside of a pale product that the cutout model missed is half there. */
const OPENING_MAX = 24
/** Soft edge kept around the filled product, as a share of its long side. */
const SOFT_EDGE = 0.004
/** Opacity with the gaps inside the product closed, so nothing the AI draws there (a second label) shows through. Openings stay open. */
export function closeGaps(alpha: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray {
  const solid = new Uint8ClampedArray(alpha.length), seen = new Uint8Array(alpha.length), stack = new Int32Array(alpha.length)
  for (let i = 0; i < alpha.length; i++) solid[i] = alpha[i] < 128 ? 0 : 255
  for (let first = 0; first < alpha.length; first++) {
    if (solid[first] || seen[first]) continue
    let top = 0, count = 0, sum = 0, outside = false
    stack[top++] = first; seen[first] = 1
    const visit = (i: number) => { if (!seen[i] && alpha[i] < 128) { seen[i] = 1; stack[top++] = i } }
    const region: number[] = []
    while (top) {
      const i = stack[--top], x = i % width, y = (i - x) / width
      count++; sum += alpha[i]
      if (!x || !y || x === width - 1 || y === height - 1) outside = true
      if (outside) region.length = 0; else region.push(i)
      if (x) visit(i - 1)
      if (x < width - 1) visit(i + 1)
      if (y) visit(i - width)
      if (y < height - 1) visit(i + width)
    }
    if (!outside && sum / count > OPENING_MAX) for (const i of region) solid[i] = 255
  }
  const core = erodeAlpha(solid, width, height, Math.max(2, Math.round(Math.max(width, height) * SOFT_EDGE)))
  return alpha.map((value, i) => core[i] ? 255 : value)
}

const HAZE = 48
/** The product without gaps inside and without the faint haze a cutout can leave around it, trimmed to what is really there, so it stands on the surface and not on the haze. */
export function solidProduct({ data, width, height }: Rgba): Rgba | null {
  const closed = closeGaps(alphaPlane({ data, width, height }), width, height)
  const alpha = (i: number) => Math.max(0, (closed[i] - HAZE) * 255 / (255 - HAZE))
  let left = width, right = -1, top = height, bottom = -1
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (alpha(y * width + x) > 127) {
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y)
  }
  if (right < 0) return null
  // One pixel of soft edge is kept on every side.
  left = Math.max(0, left - 1); top = Math.max(0, top - 1); right = Math.min(width - 1, right + 1); bottom = Math.min(height - 1, bottom + 1)
  const out = { data: new Uint8ClampedArray((right - left + 1) * (bottom - top + 1) * 4), width: right - left + 1, height: bottom - top + 1 }
  for (let y = 0; y < out.height; y++) for (let x = 0; x < out.width; x++) {
    const from = (y + top) * width + x + left, to = (y * out.width + x) * 4
    out.data.set(data.subarray(from * 4, from * 4 + 3), to)
    out.data[to + 3] = alpha(from)
  }
  return out
}

/** Product opacity (0~1) pulled in by `erode` px and softened, so no old background shows at the edge. */
export function productMask(product: Rgba, scale = 1): Float32Array {
  const { width, height } = product
  const alpha = erodeAlpha(alphaPlane(product), width, height, Math.max(1, Math.round(scale)))
  const sigma = FEATHER_SIGMA * scale, r = Math.ceil(sigma * 3)
  const kernel = Array.from({ length: r * 2 + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)))
  const total = kernel.reduce((sum, value) => sum + value, 0) * 255
  const row = new Float32Array(alpha.length), out = new Float32Array(alpha.length)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let sum = 0
    for (let i = -r; i <= r; i++) sum += alpha[y * width + clampIndex(x + i, width)] * kernel[i + r]
    row[y * width + x] = sum / total
  }
  const norm = total / 255
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let sum = 0
    for (let i = -r; i <= r; i++) sum += row[clampIndex(y + i, height) * width + x] * kernel[i + r]
    out[y * width + x] = sum / norm
  }
  return out
}

/** Per-channel gain (interleaved RGB) that gives the original product the AI picture's soft light. */
export function relightGains(scene: Rgba, product: Rgba, subject: StudioSubject): Float32Array {
  const { width, height } = product, count = width * height, radius = RELIGHT_RADIUS * Math.max(width, height) * (subject === 'flat' ? FLAT_SPREAD : 1)
  const weight = new Float32Array(count), lit = new Float32Array(count * 3), flat = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const a = product.data[i * 4 + 3] / 255
    weight[i] = a
    for (let c = 0; c < 3; c++) { lit[i * 3 + c] = scene.data[i * 4 + c] * a; flat[i * 3 + c] = product.data[i * 4 + c] * a }
  }
  const w = softBlur(weight, width, height, 1, radius), target = softBlur(lit, width, height, 3, radius), original = softBlur(flat, width, height, 3, radius)
  const gains = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const share = w[i] + 1e-3
    for (let c = 0; c < 3; c++) {
      const gain = (target[i * 3 + c] / share + 12) / (original[i * 3 + c] / share + 12)
      gains[i * 3 + c] = 1 + (Math.min(RELIGHT_MAX, Math.max(RELIGHT_MIN, gain)) - 1) * RELIGHT_STRENGTH
    }
  }
  return gains
}

/** Draws the relit product over `scene` in place. Both are final size; `gains` may be smaller and is sampled bilinearly. */
export function blendProduct(scene: Rgba, product: Rgba, mask: Float32Array, gains: Float32Array, gainsWidth: number, gainsHeight: number) {
  const { width, height } = scene, sx = gainsWidth / width, sy = gainsHeight / height
  for (let y = 0; y < height; y++) {
    const gy = Math.min(gainsHeight - 1, Math.max(0, (y + 0.5) * sy - 0.5)), y0 = Math.floor(gy), fy = gy - y0, y1 = Math.min(gainsHeight - 1, y0 + 1)
    for (let x = 0; x < width; x++) {
      const i = y * width + x, m = mask[i]
      if (m <= 0.002) continue
      const gx = Math.min(gainsWidth - 1, Math.max(0, (x + 0.5) * sx - 0.5)), x0 = Math.floor(gx), fx = gx - x0, x1 = Math.min(gainsWidth - 1, x0 + 1)
      for (let c = 0; c < 3; c++) {
        const top = gains[(y0 * gainsWidth + x0) * 3 + c] * (1 - fx) + gains[(y0 * gainsWidth + x1) * 3 + c] * fx
        const bottom = gains[(y1 * gainsWidth + x0) * 3 + c] * (1 - fx) + gains[(y1 * gainsWidth + x1) * 3 + c] * fx
        const lit = Math.min(255, product.data[i * 4 + c] * (top * (1 - fy) + bottom * fy))
        scene.data[i * 4 + c] = scene.data[i * 4 + c] * (1 - m) + lit * m
      }
    }
  }
}

function greys({ data, width, height }: Rgba) {
  const grey = new Float32Array(width * height)
  for (let i = 0; i < grey.length; i++) grey[i] = (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3
  return grey
}
/** Strength of grey-level changes, lightly blurred so a one-pixel shift still matches. */
function detail(image: Rgba): Float32Array {
  const { width, height } = image, grey = greys(image), out = new Float32Array(grey.length)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const left = clampIndex(x - 1, width), right = clampIndex(x + 1, width), up = clampIndex(y - 1, height), down = clampIndex(y + 1, height)
    out[y * width + x] = Math.hypot((grey[y * width + right] - grey[y * width + left]) / Math.max(1, right - left), (grey[down * width + x] - grey[up * width + x]) / Math.max(1, down - up))
  }
  return softBlur(out, width, height, 1, 1)
}

/** Correlation (-1~1) of fine detail inside the product; null when the product is too plain to tell. */
export function objectMatch(scene: Rgba, product: Rgba): number | null {
  const { width, height } = product, core = erodeAlpha(alphaPlane(product), width, height, 4)
  const a = detail(scene), b = detail(product)
  let count = 0, sumA = 0, sumB = 0
  for (let i = 0; i < core.length; i++) if (core[i] > 250) { count++; sumA += a[i]; sumB += b[i] }
  if (count < 64 || sumB / count < MIN_DETAIL) return null
  const meanA = sumA / count, meanB = sumB / count
  let cross = 0, varA = 0, varB = 0
  for (let i = 0; i < core.length; i++) if (core[i] > 250) { const da = a[i] - meanA, db = b[i] - meanB; cross += da * db; varA += da * da; varB += db * db }
  return varA && varB ? cross / Math.sqrt(varA * varB) : 0
}

/**
 * Where each side of a flat product ended up: signed distance from its place as a share of the product's long side (Infinity: no edge found).
 * Only the outline decides. Lines already printed on the cover next to its edge (a frame, the spine fold) are not mistaken for a moved edge.
 */
export function edgeShifts(scene: Rgba, product: Rgba, rect: SceneRect) {
  const { width, height } = scene, grey = greys(scene), cover = greys(product), long = Math.max(rect.width, rect.height)
  const reach = Math.ceil(long * EDGE_SEARCH)
  /** `inward` is +1 where the cover lies after the edge (left, top). */
  const find = (vertical: boolean, at: number, inward: 1 | -1, from: number, length: number) => {
    const limit = vertical ? width : height
    // Corners are left out: shadows and rounded covers blur them.
    const start = Math.round(from + length * 0.1), end = Math.round(from + length * 0.9)
    const step = (plane: Float32Array, line: number) => {
      let sum = 0
      for (let k = start; k < end; k++) sum += vertical ? plane[k * width + line] - plane[k * width + line - 1] : plane[line * width + k] - plane[(line - 1) * width + k]
      return Math.abs(sum) / (end - start)
    }
    const printed = (line: number) => {
      let most = 0
      for (let k = line - 2; k <= line + 2; k++) if ((k - at) * inward > 2 && k >= 1 && k < limit) most = Math.max(most, step(cover, k))
      return most * 1.25
    }
    let best = 0, shift = Infinity, near = 0, nearShift = 0
    for (let offset = -reach; offset <= reach; offset++) {
      const line = Math.round(at) + offset
      if (line < 1 || line >= limit) continue
      const strength = step(grey, line), moved = (line - at) / long
      if (Math.abs(moved) <= EDGE_TOLERANCE) { if (strength > near) { near = strength; nearShift = moved } }
      else if (strength - printed(line) > best) { best = strength - printed(line); shift = moved }
    }
    if (near >= EDGE_MIN_STEP && near >= best * EDGE_RIVAL) return nearShift
    return best >= EDGE_MIN_STEP ? shift : Infinity
  }
  return {
    left: find(true, rect.x, 1, rect.y, rect.height), right: find(true, rect.x + rect.width, -1, rect.y, rect.height),
    top: find(false, rect.y, 1, rect.x, rect.width), bottom: find(false, rect.y + rect.height, -1, rect.x, rect.width)
  }
}

/** A cover whose print is clearly found this far from its place is brought near first, so that its own print is not taken for its edges. */
const COVER_FOUND = 0.65
/** The scene moved and resized about the middle of `rect`, so that what was found by `findObject` stands in its place. */
function undoMove(scene: Rgba, rect: SceneRect, { dx, dy, scale }: { dx: number; dy: number; scale: number }): Rgba {
  const { width, height, data } = scene, out = new Uint8ClampedArray(data.length), cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const from = (clampIndex(Math.round(cy + (y - cy) * scale + dy), height) * width + clampIndex(Math.round(cx + (x - cx) * scale + dx), width)) * 4, to = (y * width + x) * 4
    for (let c = 0; c < 4; c++) out[to + c] = data[from + c]
  }
  return { data: out, width, height }
}

/** Canvas lines that bring the AI's copy of a flat product back to its place: `from` in the scene lands on `to`. null when a side was not found. */
export function flatGuides(scene: Rgba, product: Rgba, rect: SceneRect): { x: GuideLines; y: GuideLines } | null {
  const long = Math.max(rect.width, rect.height), print = findObject(scene, product, rect)
  const slip = Math.max(Math.abs(print.dx), Math.abs(print.dy)) + Math.abs(print.scale - 1) * long / 2
  const moved = print.score >= COVER_FOUND && slip > long * EDGE_TOLERANCE ? print : { dx: 0, dy: 0, scale: 1 }
  const { left, right, top, bottom } = edgeShifts(moved === print ? undoMove(scene, rect, print) : scene, product, rect)
  if (![left, right, top, bottom].every(Number.isFinite)) return null
  const guide = (size: number, start: number, length: number, first: number, last: number, move: number): GuideLines => {
    const end = start + length, middle = start + length / 2, line = (at: number) => middle + (at - middle) * moved.scale + move
    return { to: [0, Math.round(start), Math.round(end), size], from: [0, line(start + first * long), line(end + last * long), size] }
  }
  const x = guide(scene.width, rect.x, rect.width, left, right, moved.dx), y = guide(scene.height, rect.y, rect.height, top, bottom, moved.dy)
  return inOrder(x) && inOrder(y) ? { x, y } : null
}
/** Guide lines must stay in order inside the canvas, whatever was found. */
const inOrder = ({ from }: GuideLines) => from.every((line, i) => !i || line > from[i - 1])
export interface GuideLines { from: number[]; to: number[] }

/** Distance (share of the product's long side) by which a plain product's outline has to slide to fit the scene best. */
export function outlineShift(scene: Rgba, product: Rgba, rect: SceneRect): number {
  const { width, height } = scene, long = Math.max(rect.width, rect.height), reach = Math.ceil(long * EDGE_SEARCH)
  const strength = detail(scene), alpha = alphaPlane(product), outline: number[] = []
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x
    if (alpha[i] >= 128 && (alpha[i - 1] < 128 || alpha[i + 1] < 128 || alpha[i - width] < 128 || alpha[i + width] < 128)) outline.push(x, y)
  }
  let best = -1, shift = 0
  for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
    let sum = 0
    for (let k = 0; k < outline.length; k += 4) {
      const x = outline[k] + dx, y = outline[k + 1] + dy
      if (x >= 0 && y >= 0 && x < width && y < height) sum += strength[y * width + x]
    }
    if (sum > best) { best = sum; shift = Math.hypot(dx, dy) / long }
  }
  return shift
}

/** How far an object may have slid (share of the canvas' long side) and grown or shrunk before another picture is made. */
const OBJECT_REACH = 0.05
/** How far one half of a stretched product is looked for. */
const STRETCH_REACH = 0.08
const OBJECT_SCALES = [0.94, 0.96, 0.98, 1, 1.02, 1.04, 1.06, 1.08]

/**
 * Where the AI's copy of an object stands: the best match of softened detail over small moves and sizes. Glass changes with the light of
 * its set, so the place is found first and the likeness judged there. The outline is left out: against an empty layer it always looks strong. `score` is a correlation (-1~1).
 * `stretch`: how much better the upper or lower half alone matches somewhere else, which tells a product drawn longer or shorter.
 */
export function findObject(scene: Rgba, product: Rgba, rect: SceneRect): { score: number; dx: number; dy: number; scale: number; stretch: number } {
  const { width, height } = product, long = Math.max(width, height), alpha = erodeAlpha(alphaPlane(product), width, height, 4)
  const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2
  const planes = (blur: number) => [softBlur(detail(scene), width, height, 1, blur), softBlur(detail(product), width, height, 1, blur)]
  const search = ([drawn, own]: Float32Array[], step: number, at: { dx: number; dy: number }, reach: number, scales: number[], from = rect.y, to = rect.y + rect.height) => {
    const every = Math.max(1, Math.round(Math.sqrt(rect.width * rect.height / 6000))), points: number[] = []
    for (let y = Math.max(0, Math.round(from)); y < Math.min(height, to); y += every) for (let x = Math.max(0, Math.round(rect.x)); x < Math.min(width, rect.x + rect.width); x += every) {
      if (alpha[y * width + x] > 250) points.push(x, y)
    }
    let best = { score: -1, dx: 0, dy: 0, scale: 1 }
    const count = points.length / 2
    if (count < 64) return best
    for (const scale of scales) for (let dy = at.dy - reach; dy <= at.dy + reach; dy += step) for (let dx = at.dx - reach; dx <= at.dx + reach; dx += step) {
      let a = 0, b = 0, aa = 0, bb = 0, ab = 0
      for (let i = 0; i < points.length; i += 2) {
        const x = clampIndex(Math.round(cx + (points[i] - cx) * scale + dx), width), y = clampIndex(Math.round(cy + (points[i + 1] - cy) * scale + dy), height)
        const p = drawn[y * width + x], q = own[points[i + 1] * width + points[i]]
        a += p; b += q; aa += p * p; bb += q * q; ab += p * q
      }
      const spread = (aa - a * a / count) * (bb - b * b / count), score = spread > 0 ? (ab - a * b / count) / Math.sqrt(spread) : 0
      // Ties go to the smaller move.
      if (score > best.score + 1e-6) best = { score, dx, dy, scale }
    }
    return best
  }
  const step = Math.max(1, Math.round(long / 256)), reach = Math.ceil(long * OBJECT_REACH / step) * step
  const soft = planes(long * 5 / 1024), rough = search(soft, step, { dx: 0, dy: 0 }, reach, OBJECT_SCALES)
  const fine = search(planes(Math.max(1, long * 2 / 1024)), 1, rough, step, [-0.01, -0.005, 0, 0.005, 0.01].map(value => rough.scale + value))
  const far = Math.ceil(long * STRETCH_REACH / step) * step
  const gain = (from: number, to: number) => search(soft, step, rough, far, [rough.scale], from, to).score - search(soft, step, rough, 0, [rough.scale], from, to).score
  return { ...fine, score: rough.score, stretch: Math.max(gain(rect.y, cy), gain(cy, rect.y + rect.height)) }
}

/** Scores of real engine pictures: the right product 0.64 and up (glass lying flat is lowest), another product 0.48 and only at the edge of the reach. */
export const OBJECT_FOUND = 0.55
/** A larger move needs clearer proof. */
const OBJECT_FOUND_MOVED = 0.65
/** Real engine pictures: products kept in shape stay under 0.15, stretched ones reach 0.37 and up. */
const STRETCH_MAX = 0.25
const SMALL_MOVE = 0.012, SMALL_GROWTH = 0.02

/** Canvas lines that bring the AI's copy of an object back to its place, as for flat products; null when it was redrawn or went too far. */
export function objectGuides(scene: Rgba, product: Rgba, rect: SceneRect): { x: GuideLines; y: GuideLines } | null {
  const { width, height } = scene, long = Math.max(width, height)
  const guide = (size: number, start: number, length: number, move: number, scale: number): GuideLines => {
    const middle = start + length / 2, to = [0, Math.round(start), Math.round(start + length), size]
    return { to, from: to.map((line, i) => i % 3 ? middle + (line - middle) * scale + move : line) }
  }
  const lines = (dx: number, dy: number, scale: number) => ({ x: guide(width, rect.x, rect.width, dx, scale), y: guide(height, rect.y, rect.height, dy, scale) })
  // Too plain to compare by detail: only its outline tells.
  if (objectMatch(scene, product) === null) return outlineShift(scene, product, rect) <= EDGE_TOLERANCE ? lines(0, 0, 1) : null
  const { score, dx, dy, scale, stretch } = findObject(scene, product, rect), move = Math.max(Math.abs(dx), Math.abs(dy)) / long
  const small = move <= SMALL_MOVE && Math.abs(scale - 1) <= SMALL_GROWTH
  if (score < (small ? OBJECT_FOUND : OBJECT_FOUND_MOVED) || move >= OBJECT_REACH || stretch > STRETCH_MAX) return null
  const found = lines(dx, dy, scale)
  return inOrder(found.x) && inOrder(found.y) ? found : null
}
