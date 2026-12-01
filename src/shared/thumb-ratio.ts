import { THUMB_SIZE } from './shapes'
/**
 * Thumbnail canvas ratios (docs/thumbnail.md, 캔버스 비율). The short side is always THUMB_SIZE (1080):
 * 1:1 1080×1080 · 4:3 1440×1080 · 16:9 1920×1080 · 4:5 1080×1350. Preview, save, clipboard copy and the main-side
 * size check all read this table. Built-in templates are laid out for 1:1 only.
 */
export type ThumbRatio = '1:1' | '4:3' | '16:9' | '4:5'
export interface ThumbRatioInfo { id: ThumbRatio; width: number; height: number }
export const THUMB_RATIOS: readonly ThumbRatioInfo[] = [
  { id: '1:1', width: THUMB_SIZE, height: THUMB_SIZE },
  { id: '4:3', width: THUMB_SIZE * 4 / 3, height: THUMB_SIZE },
  { id: '16:9', width: THUMB_SIZE * 16 / 9, height: THUMB_SIZE },
  { id: '4:5', width: THUMB_SIZE, height: THUMB_SIZE * 5 / 4 }
]
export const DEFAULT_THUMB_RATIO: ThumbRatio = '1:1'
export const validThumbRatio = (value: unknown): value is ThumbRatio => THUMB_RATIOS.some(item => item.id === value)
/** Canvas size in pixels; undefined (scenes and saved templates from before ratios) is 1:1. */
export function thumbCanvasSize(ratio: ThumbRatio | undefined): { width: number; height: number } {
  const found = THUMB_RATIOS.find(item => item.id === (ratio ?? DEFAULT_THUMB_RATIO))
  if (!found) throw new Error('썸네일 비율을 확인하세요.')
  return { width: found.width, height: found.height }
}
/** The only image sizes a saved thumbnail may have. */
export const validThumbOutputSize = (width: number, height: number) => THUMB_RATIOS.some(item => item.width === width && item.height === height)
export const THUMB_SIZES_LABEL = THUMB_RATIOS.map(item => `${item.width}×${item.height}`).join('·')
