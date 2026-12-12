export const ILLUST_SIZES = {
  '3:4': { width: 1200, height: 1600 },
  '1:1': { width: 1600, height: 1600 },
  '4:3': { width: 1600, height: 1200 },
  '2:3': { width: 1064, height: 1596 },
  '3:2': { width: 1596, height: 1064 },
  '9:16': { width: 900, height: 1600 },
  '16:9': { width: 1600, height: 900 }
} as const

export type IllustRatio = keyof typeof ILLUST_SIZES
/** Ratios for layouts; the others are for editing a whole photo. */
export const ILLUST_RATIOS = ['3:4', '1:1', '4:3'] as const satisfies readonly IllustRatio[]

export interface IllustSize {
  width: number
  height: number
}

export interface IllustPlacement {
  x: number
  y: number
  width: number
  height: number
  rotation: number
}

export const ILLUST_BACKDROP = [
  [0, '#f7f5f1'], [0.25, '#f3f1ed'], [0.5, '#ebe9e5'], [0.75, '#e3e1dc'], [1, '#dfddd8']
] as const

export function initialIllustPlacement(source: IllustSize, canvas: IllustSize, index: number): IllustPlacement {
  const scale = Math.min(canvas.width * 0.34 / source.width, canvas.height * 0.45 / source.height)
  const offset = index % 4
  return {
    x: canvas.width * (0.5 + offset * 0.08),
    y: canvas.height * (0.5 + offset * 0.06),
    width: source.width * scale,
    height: source.height * scale,
    rotation: 0
  }
}

/** Rows of cutouts for a first layout, top to bottom. */
const SPREAD_ROWS: Record<'portrait' | 'landscape', readonly (readonly number[])[]> = {
  portrait: [[], [1, 1], [1, 2], [2, 2], [2, 1, 2], [2, 2, 2], [2, 3, 2], [3, 2, 3]],
  landscape: [[], [2], [3], [2, 2], [3, 2], [3, 3], [4, 3], [4, 4]]
}
/** A first layout that fills the canvas with little overlap, so cutouts need not be pulled apart by hand. */
export function spreadIllustPlacements(sources: readonly IllustSize[], canvas: IllustSize): IllustPlacement[] {
  // One cutout starts in the middle with room around it for the next ones.
  const rows = sources.length > 1 && SPREAD_ROWS[canvas.width > canvas.height ? 'landscape' : 'portrait'][sources.length - 1]
  if (!rows) return sources.map((source, index) => initialIllustPlacement(source, canvas, index))
  const margin = 0.05, height = canvas.height * (1 - margin * 2) / rows.length
  const places = rows.flatMap((count, row) => Array.from({ length: count }, (_, column) => {
    const width = canvas.width * (1 - margin * 2) / count
    // Two single rows lean to opposite sides.
    const lean = count === 1 && rows.length === 2 && rows[1] === 1 ? (row ? 0.08 : -0.08) * canvas.width : 0
    return { x: canvas.width * margin + width * (column + 0.5) + lean, y: canvas.height * margin + height * (row + 0.5), width, height }
  }))
  return sources.map((source, index) => {
    const place = places[index], scale = Math.min(place.width * 0.96 / source.width, place.height * 0.96 / source.height)
    return { x: place.x, y: place.y, width: source.width * scale, height: source.height * scale, rotation: 0 }
  })
}

export function resizeIllustPlacement(placement: IllustPlacement, before: IllustSize, after: IllustSize): IllustPlacement {
  const scale = Math.min(after.width, after.height) / Math.min(before.width, before.height)
  return {
    ...placement,
    x: placement.x * after.width / before.width,
    y: placement.y * after.height / before.height,
    width: placement.width * scale,
    height: placement.height * scale
  }
}

export function validIllustOutputSize(width: number, height: number): boolean {
  return Object.values(ILLUST_SIZES).some(size => size.width === width && size.height === height)
}

export type IllustSaveRequest = {
  sourceName: string
  png: Uint8Array
} & (
  { kind?: 'result'; format?: 'png' | 'jpg' }
  | { kind: 'title' | 'result-title'; format: 'png' | 'jpg' }
)

export function validIllustSaveRequest(value: unknown): value is IllustSaveRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const request = value as Partial<IllustSaveRequest>
  const count = Object.keys(value).length
  const format = request.format === 'png' || request.format === 'jpg'
  const kindValid = request.kind === 'title' || request.kind === 'result-title' ? count === 4 && format
    : request.kind === 'result' ? count === 3 && !('format' in request) || count === 4 && format
      : !('kind' in request) && !('format' in request) && count === 2
  return kindValid && typeof request.sourceName === 'string'
    && request.sourceName.trim().length > 0 && request.sourceName.length <= 512
    && !request.sourceName.includes('/') && !request.sourceName.includes('\\')
    && request.png instanceof Uint8Array && request.png.byteLength > 0
}
