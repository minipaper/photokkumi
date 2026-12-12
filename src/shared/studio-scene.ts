import type { StudioSceneId } from './ai-studio'

/** Scene sketches: where the product stands on the canvas and what is drawn behind it before the AI turns it into a set (docs/ai-studio.md). */
interface Size { width: number; height: number }
export interface SceneRect extends Size { x: number; y: number }
export type StudioSubject = 'object' | 'flat'

/** The surface the product stands on, as a share of the canvas height. */
export const SCENE_BASE = 0.74
export const PRODUCT_SCALE = { min: 0.5, max: 1.4, step: 0.05, default: 1 } as const
/** Product size at scale 1, as shares of the canvas. */
const FIT = { object: { width: 0.6, height: 0.5 }, flat: { width: 0.56, height: 0.5 } } as const
const MARGIN = 0.04

/** Flat lays start from the colour of what the product lies on. */
const FLAT_LAYS: Partial<Record<StudioSceneId, string>> = {
  linen_flatlay: 'rgb(232,224,210)', linen_plain: 'rgb(232,224,210)', marble_flatlay: 'rgb(232,232,232)', wood_flatlay: 'rgb(205,170,128)', leaf_flatlay: 'rgb(206,216,198)'
}
/** Tables and worktops are drawn in roughly; without them the AI often moves or stretches the product to fit a table of its own. */
export const COUNTERS: Partial<Record<StudioSceneId, { wall: string; top: string }>> = {
  kitchen: { wall: 'rgb(222,222,218)', top: 'rgb(200,196,188)' }, wood_table: { wall: 'rgb(196,176,150)', top: 'rgb(170,130,92)' }
}
/** Far edge of the table, as a share of the canvas height. */
export const COUNTER_LINE = 0.62
/** Seen from straight above, so the product lies in the middle instead of standing on the surface. */
export const isFlatLay = (scene: StudioSceneId) => scene in FLAT_LAYS
/** Books and boxes lie better than they stand, so their list starts with the flat lays. */
export const scenesFirstFor = <Item extends { id: StudioSceneId }>(subject: StudioSubject, scenes: readonly Item[]): readonly Item[] =>
  subject === 'flat' ? [...scenes].sort((a, b) => Number(isFlatLay(b.id)) - Number(isFlatLay(a.id))) : scenes
export const hasPodium = (scene: StudioSceneId) => scene === 'stone_podium' || scene === 'oak_podium' || scene === 'pastel_arch'
export const defaultScene = (subject: StudioSubject): StudioSceneId => subject === 'flat' ? 'linen_flatlay' : 'stone_podium'

export function productRect(product: Size, canvas: Size, scene: StudioSceneId, subject: StudioSubject, scale: number): SceneRect {
  const room = isFlatLay(scene) ? 1 - MARGIN * 2 : SCENE_BASE - MARGIN
  const factor = Math.min(
    Math.min(canvas.width * FIT[subject].width / product.width, canvas.height * FIT[subject].height / product.height) * scale,
    canvas.width * (1 - MARGIN * 2) / product.width, canvas.height * room / product.height
  )
  const width = product.width * factor, height = product.height * factor
  return { x: (canvas.width - width) / 2, y: isFlatLay(scene) ? (canvas.height - height) / 2 : canvas.height * SCENE_BASE - height, width, height }
}

export interface Podium { cx: number; top: number; rx: number; ry: number; depth: number }
/** A round podium a little wider than the product; the product's base sits just in front of the middle of its top. */
export function podiumFor(product: SceneRect, canvas: Size): Podium {
  const rx = Math.min(canvas.width * 0.47, Math.max(canvas.width * 0.16, product.width * 0.68))
  const ry = rx * 0.19
  return { cx: canvas.width / 2, top: canvas.height * SCENE_BASE - ry * 0.29, rx, ry, depth: canvas.height * 0.117 }
}

export const backdrop = (scene: StudioSceneId) => hasPodium(scene) ? SKETCH.wall : FLAT_LAYS[scene] ?? COUNTERS[scene]?.wall ?? SKETCH.plain
export const SKETCH = {
  /** White, dark, colour and water sets start from plain grey: the AI replaces it without inventing a surface. */
  plain: 'rgb(205,205,205)',
  wall: 'rgb(226,203,172)', floor: 'rgb(233,212,184)', floorLine: 0.04, podiumSide: 'rgb(196,176,150)', podiumTop: 'rgb(224,208,186)'
} as const
