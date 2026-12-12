export const ILLUST_SIZES = {
  '3:4': { width: 1200, height: 1600 },
  '1:1': { width: 1600, height: 1600 },
  '4:3': { width: 1600, height: 1200 }
} as const

export type IllustRatio = keyof typeof ILLUST_SIZES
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
