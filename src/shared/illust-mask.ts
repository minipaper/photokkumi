export type MaskPoint = { x: number; y: number }

export type MaskStroke = {
  mode: 'add' | 'erase'
  points: readonly MaskPoint[]
  radius: number
  fill: boolean
}

const SELECTED = 128

/** Join an outline that ends near where it started, so a slightly open loop still encloses its inside. */
function closeLoop(
  points: readonly MaskPoint[], size: number, width: number, height: number,
): readonly MaskPoint[] {
  if (points.length < 8) return points
  const first = points[0]
  const last = points[points.length - 1]
  let length = 0
  for (let index = 1; index < points.length; index += 1) {
    length += Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y)
  }
  const gap = Math.hypot(last.x - first.x, last.y - first.y)
  const reach = Math.max(size * 1.5, Math.min(width, height) * 0.06, length * 0.1)
  if (gap === 0 || gap > reach || length < Math.max(gap * 4, size * 6)) return points
  return [...points, first]
}

/** Write the stroke into a caller-owned buffer: interpolated segments stamped with circular footprints, no fill. */
function paintMaskStroke(
  alpha: Uint8ClampedArray, width: number, height: number, stroke: MaskStroke,
): void {
  const points = stroke.points
  if (points.length === 0) return
  const value = stroke.mode === 'add' ? 255 : 0
  const radius = Math.max(1, Math.round(stroke.radius))
  const squared = radius * radius
  const step = Math.max(radius / 2, 1)

  const stamp = (x: number, y: number) => {
    const cx = Math.round(x)
    const cy = Math.round(y)
    for (let dy = -radius; dy <= radius; dy += 1) {
      const py = cy + dy
      if (py < 0 || py >= height) continue
      const span = Math.floor(Math.sqrt(squared - dy * dy))
      const left = Math.max(0, cx - span), right = Math.min(width - 1, cx + span)
      if (left <= right) alpha.fill(value, py * width + left, py * width + right + 1)
    }
  }

  stamp(points[0].x, points[0].y)
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1]
    const to = points[index]
    const distance = Math.hypot(to.x - from.x, to.y - from.y)
    const steps = Math.max(1, Math.ceil(distance / step))
    for (let s = 1; s <= steps; s += 1) {
      const t = s / steps
      stamp(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t)
    }
  }
}

/**
 * "Outline, then the inside fills itself": after painting onto `after`, unselected
 * regions that no longer reach the photo edge and touch a pixel this stroke
 * selected are filled. Holes the stroke did not touch stay open. Iterative
 * flood fill with flat queues, no per-pixel arrays or recursion.
 */
function fillEnclosed(
  after: Uint8ClampedArray, before: Uint8ClampedArray, width: number, height: number,
): void {
  const total = width * height
  // 0 = unvisited empty, 1 = selected, 2 = reaches the edge, 3+ = hole label.
  const state = new Int32Array(total)
  for (let index = 0; index < total; index += 1) if (after[index] >= SELECTED) state[index] = 1
  const queue = new Int32Array(total)

  const flood = (seed: number, label: number) => {
    let head = 0
    let tail = 0
    queue[tail++] = seed
    state[seed] = label
    while (head < tail) {
      const index = queue[head++]
      const x = index % width
      if (x > 0 && state[index - 1] === 0) { state[index - 1] = label; queue[tail++] = index - 1 }
      if (x < width - 1 && state[index + 1] === 0) { state[index + 1] = label; queue[tail++] = index + 1 }
      if (index >= width && state[index - width] === 0) { state[index - width] = label; queue[tail++] = index - width }
      if (index + width < total && state[index + width] === 0) { state[index + width] = label; queue[tail++] = index + width }
    }
  }

  for (let x = 0; x < width; x += 1) {
    if (state[x] === 0) flood(x, 2)
    const bottom = (height - 1) * width + x
    if (state[bottom] === 0) flood(bottom, 2)
  }
  for (let y = 0; y < height; y += 1) {
    if (state[y * width] === 0) flood(y * width, 2)
    if (state[y * width + width - 1] === 0) flood(y * width + width - 1, 2)
  }

  // Label the remaining holes, then keep those bordering a pixel this stroke selected.
  let label = 3
  for (let index = 0; index < total; index += 1) if (state[index] === 0) flood(index, label++)
  if (label === 3) return
  const keep = new Uint8Array(label)
  for (let index = 0; index < total; index += 1) {
    if (state[index] !== 1 || before[index] >= SELECTED) continue
    const x = index % width
    if (x > 0 && state[index - 1] >= 3) keep[state[index - 1]] = 1
    if (x < width - 1 && state[index + 1] >= 3) keep[state[index + 1]] = 1
    if (index >= width && state[index - width] >= 3) keep[state[index - width]] = 1
    if (index + width < total && state[index + width] >= 3) keep[state[index + width]] = 1
  }
  for (let index = 0; index < total; index += 1) {
    if (state[index] >= 3 && keep[state[index]]) after[index] = 255
  }
}

/** Paint one stroke into a fresh buffer (the input stays untouched for undo) and fill enclosed regions when asked. */
export function applyMaskStroke(
  alpha: Uint8ClampedArray, width: number, height: number, stroke: MaskStroke,
): Uint8ClampedArray {
  const filling = stroke.mode === 'add' && stroke.fill
  const points = filling
    ? closeLoop(stroke.points, stroke.radius, width, height)
    : stroke.points
  const after = new Uint8ClampedArray(alpha)
  paintMaskStroke(after, width, height, { ...stroke, points })
  if (filling) fillEnclosed(after, alpha, width, height)
  return after
}
