import { STUDIO_SIZES, type StudioRatio } from './ai-studio'
import { ILLUST_RATIOS } from './illust-compose'

/** Which part of a photo fills the canvas: 0 = left/top, 0.5 = centre, 1 = right/bottom of the part that is cut away. */
export interface StudioCrop { x: number; y: number }
export const CENTER_CROP: StudioCrop = { x: 0.5, y: 0.5 }
interface Size { width: number; height: number }

export const STUDIO_RATIOS = Object.keys(STUDIO_SIZES) as StudioRatio[]

/** The canvas ratio that cuts the least off the photo. */
export function nearestRatio(photo: Size, ratios: readonly StudioRatio[] = ILLUST_RATIOS): StudioRatio {
  const aspect = Math.log(photo.width / photo.height)
  const distance = (ratio: StudioRatio) => Math.abs(Math.log(STUDIO_SIZES[ratio].width / STUDIO_SIZES[ratio].height) - aspect)
  return ratios.reduce((best, ratio) => distance(ratio) < distance(best) ? ratio : best)
}

/** Source rectangle (photo pixels) that covers the canvas. */
export function cropWindow(photo: Size, canvas: Size, crop: StudioCrop) {
  const scale = Math.min(photo.width / canvas.width, photo.height / canvas.height)
  const width = canvas.width * scale, height = canvas.height * scale
  return { x: (photo.width - width) * crop.x, y: (photo.height - height) * crop.y, width, height }
}

/** Moves the photo under the canvas by `dx`, `dy` canvas pixels (dragging right shows more of the left side). */
export function moveCrop(photo: Size, canvas: Size, crop: StudioCrop, dx: number, dy: number): StudioCrop {
  const { width, height } = cropWindow(photo, canvas, crop), scale = width / canvas.width
  const shift = (value: number, slack: number, delta: number) => slack < 0.5 ? value : Math.min(1, Math.max(0, value - delta * scale / slack))
  return { x: shift(crop.x, photo.width - width, dx), y: shift(crop.y, photo.height - height, dy) }
}
