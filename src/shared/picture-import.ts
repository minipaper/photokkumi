/**
 * 그림 가져오기: pure pixel logic for turning a white-background drawing (or a sheet of several)
 * into transparent sticker pieces. Everything works on RGBA bytes + width/height so it runs in
 * unit tests and in the renderer alike (no DOM).
 */
export interface Rgba { data: Uint8ClampedArray; width: number; height: number }
export interface Box { x: number; y: number; width: number; height: number }
export type SplitMode = 'single' | 'grid' | 'auto'
export type PreviewBackground = 'checker' | 'white' | 'dark'

export const TOLERANCE_RANGE = { min: 10, max: 80, default: 34 } as const
export const BORDER_RANGE = { min: 0, max: 24 } as const
export const GRID_PRESETS: readonly { cols: number; rows: number }[] = [
  { cols: 2, rows: 2 }, { cols: 3, rows: 2 }, { cols: 2, rows: 3 }, { cols: 3, rows: 3 }, { cols: 4, rows: 2 }
]
export const MAX_GRID = 6
/** Matches the sticker maker library request limit (one add = one validated maker:library call). */
export const MAX_PIECES = 40
/** Transparent padding kept around a trimmed piece (px of the final piece). */
export const TRIM_PADDING = 8
/** Pieces are scaled before processing so the bordered result stays inside the 4 MP sticker limit. */
export const PIECE_MAX_PIXELS = 3_800_000
export const PIECE_MAX_SIDE = 8000

const clampInt = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number.isFinite(value) ? value : min)))

/** rows × cols boxes; margin trims the whole sheet edge, padding insets each cell (both % of the size). */
export function gridBoxes(width: number, height: number, cols: number, rows: number, marginPct = 0, paddingPct = 0): Box[] {
  cols = clampInt(cols, 1, MAX_GRID); rows = clampInt(rows, 1, MAX_GRID)
  const margin = Math.min(40, Math.max(0, marginPct)) / 100, padding = Math.min(40, Math.max(0, paddingPct)) / 100
  const mx = width * margin, my = height * margin
  const cellW = Math.max(1, width - mx * 2) / cols, cellH = Math.max(1, height - my * 2) / rows
  const ix = cellW * padding, iy = cellH * padding
  const boxes: Box[] = []
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x = Math.round(mx + c * cellW + ix), y = Math.round(my + r * cellH + iy)
    const right = Math.round(mx + (c + 1) * cellW - ix), bottom = Math.round(my + (r + 1) * cellH - iy)
    boxes.push({ x, y, width: Math.max(1, Math.min(width, right) - x), height: Math.max(1, Math.min(height, bottom) - y) })
  }
  return boxes
}

/** Foreground for detection: visible and not near-white. */
function foreground(image: Rgba, tolerance: number) {
  const { data, width, height } = image, mask = new Uint8Array(width * height), limit = 255 - tolerance
  for (let i = 0; i < mask.length; i++) {
    const p = i * 4
    if (data[p + 3] > 30 && (data[p] < limit || data[p + 1] < limit || data[p + 2] < limit)) mask[i] = 1
  }
  return mask
}
/** Square (Chebyshev) dilation by `radius`, separable so it stays O(pixels). */
function dilate(mask: Uint8Array, width: number, height: number, radius: number) {
  if (radius <= 0) return mask.slice()
  const temp = new Uint8Array(mask.length), out = new Uint8Array(mask.length)
  for (let y = 0; y < height; y++) {
    const row = y * width
    let last = -Infinity
    for (let x = 0; x < width; x++) { if (mask[row + x]) last = x; if (x - last <= radius) temp[row + x] = 1 }
    last = Infinity
    for (let x = width - 1; x >= 0; x--) { if (mask[row + x]) last = x; if (last - x <= radius) temp[row + x] = 1 }
  }
  for (let x = 0; x < width; x++) {
    let last = -Infinity
    for (let y = 0; y < height; y++) { if (temp[y * width + x]) last = y; if (y - last <= radius) out[y * width + x] = 1 }
    last = Infinity
    for (let y = height - 1; y >= 0; y--) { if (temp[y * width + x]) last = y; if (last - y <= radius) out[y * width + x] = 1 }
  }
  return out
}

/**
 * Finds separate drawings on a white (or transparent) sheet. Foreground closer than `mergeDistance`
 * px (sparkles, hearts next to a character) joins the same box. Boxes are tight around the real
 * foreground, sorted in reading order (rows top→bottom, then left→right). Coordinates are in `image`.
 */
export function detectBoxes(image: Rgba, options: { tolerance: number; mergeDistance: number; minSize?: number; minPixels?: number }): Box[] {
  const { width, height } = image
  const fg = foreground(image, clampInt(options.tolerance, 1, 254))
  const grown = dilate(fg, width, height, Math.max(1, Math.round(options.mergeDistance)))
  const seen = new Uint8Array(width * height), queue = new Int32Array(width * height)
  const minSize = options.minSize ?? 4, minPixels = options.minPixels ?? 12
  const found: (Box & { cy: number })[] = []
  for (let start = 0; start < grown.length; start++) {
    if (!grown[start] || seen[start]) continue
    let head = 0, tail = 0, count = 0, minX = width, minY = height, maxX = -1, maxY = -1
    queue[tail++] = start; seen[start] = 1
    while (head < tail) {
      const pos = queue[head++], x = pos % width, y = (pos - x) / width
      if (fg[pos]) { count++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y }
      if (x > 0 && grown[pos - 1] && !seen[pos - 1]) { seen[pos - 1] = 1; queue[tail++] = pos - 1 }
      if (x < width - 1 && grown[pos + 1] && !seen[pos + 1]) { seen[pos + 1] = 1; queue[tail++] = pos + 1 }
      if (y > 0 && grown[pos - width] && !seen[pos - width]) { seen[pos - width] = 1; queue[tail++] = pos - width }
      if (y < height - 1 && grown[pos + width] && !seen[pos + width]) { seen[pos + width] = 1; queue[tail++] = pos + width }
    }
    const w = maxX - minX + 1, h = maxY - minY + 1
    if (count >= minPixels && w >= minSize && h >= minSize) found.push({ x: minX, y: minY, width: w, height: h, cy: minY + h / 2 })
  }
  // A box starts a new row when its top is below the previous row's middle.
  found.sort((a, b) => a.y - b.y)
  const rows: (typeof found)[] = []
  for (const box of found) {
    const row = rows[rows.length - 1]
    if (row && box.y < Math.max(...row.map(item => item.cy))) row.push(box); else rows.push([box])
  }
  return rows.flatMap(row => row.sort((a, b) => a.x - b.x)).map(({ x, y, width: w, height: h }) => ({ x, y, width: w, height: h }))
}

/** Maps boxes found on a downscaled copy back to the full image, adding `pad` px and clamping. */
export function scaleBoxes(boxes: Box[], factor: number, width: number, height: number, pad = 0): Box[] {
  return boxes.map(box => {
    const x = Math.max(0, Math.floor(box.x * factor) - pad), y = Math.max(0, Math.floor(box.y * factor) - pad)
    const right = Math.min(width, Math.ceil((box.x + box.width) * factor) + pad), bottom = Math.min(height, Math.ceil((box.y + box.height) * factor) + pad)
    return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) }
  })
}

/**
 * Removes the background connected to the image edge (flood fill from all four sides).
 * Near-white enclosed by an outline (cream fur, white belly) stays. The background colour is the
 * average of the opaque corners (white when none). Pixels touching removed background get a 1 px
 * alpha feather. `innerWhite` additionally clears enclosed pure neutral white (≥249, R≈B) and keeps
 * warm cream. Returns a new image; the input is untouched.
 */
export function cutout(image: Rgba, options: { tolerance: number; innerWhite: boolean }): Rgba {
  const { width: w, height: h } = image
  const data = new Uint8ClampedArray(image.data)
  const corners = [0, (w - 1) * 4, (h - 1) * w * 4, ((h - 1) * w + w - 1) * 4]
  let r = 0, g = 0, b = 0, n = 0
  for (const p of corners) if (data[p + 3] > 200) { r += data[p]; g += data[p + 1]; b += data[p + 2]; n++ }
  const bg = n ? [r / n, g / n, b / n] : [255, 255, 255]
  const tolerance = clampInt(options.tolerance, 1, 255)
  const hard = tolerance * tolerance * 3, soft = (tolerance + 22) * (tolerance + 22) * 3
  const distance = (p: number) => { const dr = data[p] - bg[0], dg = data[p + 1] - bg[1], db = data[p + 2] - bg[2]; return dr * dr + dg * dg + db * db }
  const near = (pos: number) => data[pos * 4 + 3] < 20 || distance(pos * 4) <= hard
  const seen = new Uint8Array(w * h), background = new Uint8Array(w * h), queue = new Int32Array(w * h)
  let head = 0, tail = 0
  const visit = (pos: number) => { if (seen[pos]) return; seen[pos] = 1; if (near(pos)) { background[pos] = 1; queue[tail++] = pos } }
  for (let x = 0; x < w; x++) { visit(x); visit((h - 1) * w + x) }
  for (let y = 1; y < h - 1; y++) { visit(y * w); visit(y * w + w - 1) }
  while (head < tail) {
    const pos = queue[head++], x = pos % w, y = (pos - x) / w
    if (x > 0) visit(pos - 1)
    if (x < w - 1) visit(pos + 1)
    if (y > 0) visit(pos - w)
    if (y < h - 1) visit(pos + w)
  }
  for (let pos = 0; pos < w * h; pos++) {
    const p = pos * 4
    if (background[pos]) { data[p + 3] = 0; continue }
    const x = pos % w, y = (pos - x) / w
    const touches = (x > 0 && background[pos - 1]) || (x < w - 1 && background[pos + 1]) || (y > 0 && background[pos - w]) || (y < h - 1 && background[pos + w])
    if (touches) { const d = distance(p); if (d < soft) data[p + 3] = Math.round(data[p + 3] * Math.max(0, (d - hard) / (soft - hard))) }
  }
  if (options.innerWhite) for (let pos = 0; pos < w * h; pos++) {
    const p = pos * 4
    if (!background[pos] && data[p] >= 249 && data[p + 1] >= 249 && data[p + 2] >= 249 && Math.abs(data[p] - data[p + 2]) <= 4) data[p + 3] = 0
  }
  return { data, width: w, height: h }
}

/** Bounds of pixels with alpha > 20, or null when nothing is visible. */
export function opaqueBox(image: Rgba): Box | null {
  const { data, width, height } = image
  let minX = width, minY = height, maxX = -1, maxY = -1
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3] > 20) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y }
  }
  return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
}
export function crop(image: Rgba, box: Box): Rgba {
  const data = new Uint8ClampedArray(box.width * box.height * 4)
  for (let y = 0; y < box.height; y++) {
    const from = ((box.y + y) * image.width + box.x) * 4
    data.set(image.data.subarray(from, from + box.width * 4), y * box.width * 4)
  }
  return { data, width: box.width, height: box.height }
}
/** Crops away transparent edges, keeping `pad` px around the visible part. Null when fully transparent. */
export function trimTransparent(image: Rgba, pad: number): Rgba | null {
  const box = opaqueBox(image)
  if (!box) return null
  const x = Math.max(0, box.x - pad), y = Math.max(0, box.y - pad)
  return crop(image, { x, y, width: Math.min(image.width, box.x + box.width + pad) - x, height: Math.min(image.height, box.y + box.height + pad) - y })
}

const FAR = 1e20
/** 1-D squared Euclidean distance transform (Felzenszwalb & Huttenlocher); FAR marks "no source". */
function edt1d(f: Float64Array, n: number, out: Float64Array, v: Int32Array, z: Float64Array) {
  let k = 0
  v[0] = 0; z[0] = -Infinity; z[1] = Infinity
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
    while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]) }
    k++; v[k] = q; z[k] = s; z[k + 1] = Infinity
  }
  k = 0
  for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; const d = q - v[k]; out[q] = d * d + f[v[k]] }
}
/** Squared distance from every pixel to the nearest pixel where `inside` is set. */
export function distanceSquared(inside: Uint8Array, width: number, height: number): Float64Array {
  const size = Math.max(width, height)
  const grid = new Float64Array(width * height), f = new Float64Array(size), out = new Float64Array(size), v = new Int32Array(size), z = new Float64Array(size + 1)
  for (let i = 0; i < grid.length; i++) grid[i] = inside[i] ? 0 : FAR
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) f[y] = grid[y * width + x]
    edt1d(f, height, out, v, z)
    for (let y = 0; y < height; y++) grid[y * width + x] = out[y]
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) f[x] = grid[y * width + x]
    edt1d(f, width, out, v, z)
    for (let x = 0; x < width; x++) grid[y * width + x] = out[x]
  }
  return grid
}

/**
 * Die-cut border: the canvas grows by `thickness` + 1 on each side and a `color` outline of that
 * thickness (soft 1 px edge) is painted under the picture. thickness 0 returns a copy.
 */
export function addBorder(image: Rgba, thickness: number, color: readonly [number, number, number]): Rgba {
  const t = clampInt(thickness, BORDER_RANGE.min, BORDER_RANGE.max * 64)
  if (!t) return { data: new Uint8ClampedArray(image.data), width: image.width, height: image.height }
  const grow = t + 1, width = image.width + grow * 2, height = image.height + grow * 2
  const inside = new Uint8Array(width * height)
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) if (image.data[(y * image.width + x) * 4 + 3] >= 128) inside[(y + grow) * width + x + grow] = 1
  const dist = distanceSquared(inside, width, height)
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const pos = y * width + x, p = pos * 4
    const ring = Math.max(0, Math.min(1, t + 0.5 - Math.sqrt(dist[pos])))
    const sx = x - grow, sy = y - grow
    let sr = 0, sg = 0, sb = 0, sa = 0
    if (sx >= 0 && sy >= 0 && sx < image.width && sy < image.height) {
      const q = (sy * image.width + sx) * 4
      sr = image.data[q]; sg = image.data[q + 1]; sb = image.data[q + 2]; sa = image.data[q + 3] / 255
    }
    // source over border colour
    const a = sa + ring * (1 - sa)
    if (a <= 0) continue
    data[p] = Math.round((sr * sa + color[0] * ring * (1 - sa)) / a)
    data[p + 1] = Math.round((sg * sa + color[1] * ring * (1 - sa)) / a)
    data[p + 2] = Math.round((sb * sa + color[2] * ring * (1 - sa)) / a)
    data[p + 3] = Math.round(a * 255)
  }
  return { data, width, height }
}

export interface PieceOptions { removeBackground: boolean; tolerance: number; innerWhite: boolean; border: number; borderColor: string }
export const DEFAULT_PIECE_OPTIONS: PieceOptions = { removeBackground: true, tolerance: TOLERANCE_RANGE.default, innerWhite: false, border: 0, borderColor: '#ffffff' }
export function hexColor(value: string): [number, number, number] {
  const match = /^#([0-9a-f]{6})$/i.exec(value)
  if (!match) return [255, 255, 255]
  const n = parseInt(match[1], 16)
  return [n >> 16 & 255, n >> 8 & 255, n & 255]
}
/**
 * One cropped piece → sticker pixels. `scale` is the piece's size relative to the final output
 * (1 for the real add, smaller for previews) so padding and border look the same in both.
 * Null when nothing is left after removing the background.
 */
export function processPiece(piece: Rgba, options: PieceOptions, scale = 1): Rgba | null {
  let image = piece
  if (options.removeBackground) {
    const trimmed = trimTransparent(cutout(image, { tolerance: options.tolerance, innerWhite: options.innerWhite }), Math.round(TRIM_PADDING * scale))
    if (!trimmed) return null
    image = trimmed
  }
  const border = Math.round(clampInt(options.border, BORDER_RANGE.min, BORDER_RANGE.max) * scale)
  return border ? addBorder(image, border, hexColor(options.borderColor)) : image
}

/** Size a piece is drawn at before processing so trim padding + border keep it within the sticker limit. */
export function pieceScale(width: number, height: number, border: number, maxPixels = PIECE_MAX_PIXELS, maxSide = PIECE_MAX_SIDE) {
  const extra = 2 * (Math.max(0, border) + 1 + TRIM_PADDING)
  let scale = Math.min(1, (maxSide - extra) / width, (maxSide - extra) / height)
  while (scale > 0.01 && (width * scale + extra) * (height * scale + extra) > maxPixels) scale *= 0.98
  return scale
}

/** `<base>` for one piece, `<base>_1 … _N` for several (names fit the 60-character request limit). */
export function pieceNames(base: string, count: number): string[] {
  const clean = base.replace(/[\p{Cc}\\/:*?"<>|]/gu, '').trim().slice(0, 50) || '그림'
  return count === 1 ? [clean] : Array.from({ length: count }, (_, i) => `${clean}_${i + 1}`)
}
