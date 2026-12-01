import { addBorder, opaqueBox, type Box, type Rgba } from './picture-import'
import { blurPixels } from './effects'
import type { Placement } from './model'
/**
 * 스티커 효과 (docs/sticker-effects.md): die-cut outline, drop shadow and ground shadow under a sticker.
 * Pure pixel math (RGBA in, RGBA out, no DOM) shared by the editor preview and the exporter: both draw the same
 * baked layers with the same draw steps, so the saved picture matches the preview at any zoom.
 *
 * Units: every size is a percentage of the sticker's long side (outline thickness, blur, distance), so the look stays
 * the same when the sticker is resized. `angle` is in degrees in canvas space (0 = right, 90 = down) and does not turn
 * with the sticker. Missing `effect` = no effect.
 */
export interface OutlineEffect { size: number; color: string; themed?: boolean }
export type ShadowKind = 'drop' | 'ground'
export interface ShadowEffect { kind: ShadowKind; blur: number; distance: number; angle: number; opacity: number; color: string }
export interface StickerEffect { outline?: OutlineEffect; shadow?: ShadowEffect }

export const OUTLINE_SIZE = { min: 1, max: 12 } as const
export const SHADOW_BLUR = { min: 0, max: 20 } as const
export const SHADOW_DISTANCE = { min: 0, max: 30 } as const
export const SHADOW_OPACITY = { min: 1, max: 100 } as const
/** Long side of the sticker pixels the effects are baked from (small stickers are scaled up so thin outlines stay round). */
export const EFFECT_BASE_SIDE = { min: 384, max: 1024 } as const
/** Long side limit of a baked shadow layer (shadows are soft, so they are baked at a lower resolution). */
export const EFFECT_SHADOW_SIDE = 768
/** Size of the baked ground-shadow ellipse (stretched to the shadow's size when drawn). */
export const GROUND_SIZE = { width: 256, height: 64 } as const
/** Different sticker+effect looks in one picture (each is baked once and shared by its copies). */
export const MAX_EFFECT_LOOKS = 20
export const DEFAULT_OUTLINE: OutlineEffect = { size: 4, color: '#ffffff' }
export const DEFAULT_DROP: ShadowEffect = { kind: 'drop', blur: 3, distance: 3, angle: 60, opacity: 35, color: '#000000' }
export const DEFAULT_GROUND: ShadowEffect = { kind: 'ground', blur: 8, distance: 0, angle: 90, opacity: 45, color: '#000000' }

export type EffectPreset = 'none' | 'outline' | 'outline-shadow' | 'shadow' | 'ground'
export const EFFECT_PRESETS: readonly [EffectPreset, string][] = [
  ['none', '없음'], ['outline', '흰 테두리'], ['outline-shadow', '흰 테두리+그림자'], ['shadow', '그림자만'], ['ground', '바닥 그림자']
]
export function presetEffect(preset: EffectPreset): StickerEffect | undefined {
  switch (preset) {
    case 'outline': return { outline: { ...DEFAULT_OUTLINE } }
    case 'outline-shadow': return { outline: { ...DEFAULT_OUTLINE }, shadow: { ...DEFAULT_DROP } }
    case 'shadow': return { shadow: { ...DEFAULT_DROP } }
    case 'ground': return { shadow: { ...DEFAULT_GROUND } }
    default: return undefined
  }
}
/** The preset an effect looks like (by its parts), for showing which preset button is on. */
export function effectPreset(effect: StickerEffect | undefined): EffectPreset {
  if (effect?.shadow?.kind === 'ground') return 'ground'
  if (effect?.outline) return effect.shadow ? 'outline-shadow' : 'outline'
  return effect?.shadow ? 'shadow' : 'none'
}

const HEX = /^#[0-9a-f]{6}$/i
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
const inRange = (value: unknown, range: { min: number; max: number }) => Number.isInteger(value) && (value as number) >= range.min && (value as number) <= range.max
const onlyKeys = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).every(key => allowed.includes(key))
export function validOutline(value: unknown): value is OutlineEffect {
  return plain(value) && onlyKeys(value, ['size', 'color', 'themed']) && inRange(value.size, OUTLINE_SIZE)
    && typeof value.color === 'string' && HEX.test(value.color) && (value.themed === undefined || typeof value.themed === 'boolean')
}
export function validShadow(value: unknown): value is ShadowEffect {
  return plain(value) && Object.keys(value).sort().join() === 'angle,blur,color,distance,kind,opacity'
    && (value.kind === 'drop' || value.kind === 'ground') && inRange(value.blur, SHADOW_BLUR) && inRange(value.distance, SHADOW_DISTANCE)
    && inRange(value.angle, { min: 0, max: 359 }) && inRange(value.opacity, SHADOW_OPACITY) && typeof value.color === 'string' && HEX.test(value.color)
}
/** An effect with at least one part; every value an integer within its range and colors #rrggbb. */
export function validStickerEffect(value: unknown): value is StickerEffect {
  return plain(value) && onlyKeys(value, ['outline', 'shadow']) && (value.outline !== undefined || value.shadow !== undefined)
    && (value.outline === undefined || validOutline(value.outline)) && (value.shadow === undefined || validShadow(value.shadow))
}
/** Lower-case colors, no `themed: false`, no empty parts. */
export function normalizeEffect(effect: StickerEffect): StickerEffect {
  const next: StickerEffect = {}
  if (effect.outline) {
    next.outline = { size: effect.outline.size, color: effect.outline.color.toLowerCase() }
    if (effect.outline.themed) next.outline.themed = true
  }
  if (effect.shadow) next.shadow = { ...effect.shadow, color: effect.shadow.color.toLowerCase() }
  return next
}
/** Cache key of the baked layers. Distance and angle only move the shadow when it is drawn, so they are not part of it. */
export function stickerEffectKey(assetId: string, effect: StickerEffect): string {
  const { outline, shadow } = effect
  return `${assetId}|${outline ? `o${outline.size}${outline.color.toLowerCase()}` : '-'}|${shadow ? `${shadow.kind}${shadow.blur},${shadow.opacity}${shadow.color.toLowerCase()}` : '-'}`
}
/** Keys of every sticker with an effect in a scene. */
export function sceneEffectKeys(scene: { stickers: readonly { assetId: string; effect?: StickerEffect }[] }): string[] {
  return scene.stickers.flatMap(item => item.effect ? [stickerEffectKey(item.assetId, item.effect)] : [])
}

/** Pixel size of the sticker the effects are baked from: long side within EFFECT_BASE_SIDE, same aspect. */
export function effectBaseSize(width: number, height: number): { width: number; height: number } {
  const long = Math.max(width, height)
  const scale = Math.min(EFFECT_BASE_SIDE.max, Math.max(EFFECT_BASE_SIDE.min, long)) / long
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}
/** Outline thickness in pixels of an image `width × height` (the size is a % of its long side). */
export const outlinePixels = (size: number, width: number, height: number) => size / 100 * Math.max(width, height)
/** Blur sigma in pixels of an image `width × height` (blur is a % of its long side). */
export const shadowSigma = (blur: number, width: number, height: number) => blur / 100 * Math.max(width, height) / 2

const hex = (value: string): [number, number, number] => { const n = parseInt(value.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255] }
/** A baked layer and where it sits, in pixels of the base sticker image (its top-left is 0,0). */
export interface BakedLayer { image: Rgba; rect: Box }
export interface BakedEffect {
  base: { width: number; height: number }
  outline?: BakedLayer
  shadow?: BakedLayer
  ground?: Rgba
  /** Visible part of the sticker (with its outline) in base pixels; the ground shadow sits under its bottom. */
  opaque: Box | null
}

/** The outline layer alone: the sticker's silhouette grown by the thickness, in one color. The sticker is drawn over it. */
export function bakeOutline(base: Rgba, outline: OutlineEffect): BakedLayer {
  const color = hex(outline.color)
  const tinted = new Uint8ClampedArray(base.data.length)
  for (let i = 0; i < tinted.length; i += 4) { tinted[i] = color[0]; tinted[i + 1] = color[1]; tinted[i + 2] = color[2]; tinted[i + 3] = base.data[i + 3] }
  const image = addBorder({ data: tinted, width: base.width, height: base.height }, outlinePixels(outline.size, base.width, base.height), color)
  const grow = (image.width - base.width) / 2
  return { image, rect: { x: -grow, y: -grow, width: image.width, height: image.height } }
}
/**
 * Soft shadow of a silhouette: its alpha averaged down by a whole factor (so the layer stays within EFFECT_SHADOW_SIDE),
 * padded by 3σ, blurred and colored. `rect` is the silhouette's place in base pixels.
 */
export function bakeShadow(silhouette: Rgba, rect: Box, shadow: Pick<ShadowEffect, 'blur' | 'opacity' | 'color'>, baseSize: { width: number; height: number }): BakedLayer {
  const sigma = shadowSigma(shadow.blur, baseSize.width, baseSize.height)
  const layout = (step: number) => {
    const pad = Math.ceil(3 * sigma / step) + 2
    return { step, pad, width: Math.ceil(silhouette.width / step) + pad * 2, height: Math.ceil(silhouette.height / step) + pad * 2 }
  }
  let fit = layout(1)
  while (Math.max(fit.width, fit.height) > EFFECT_SHADOW_SIDE && fit.step < 64) fit = layout(fit.step + 1)
  const { step, pad, width, height } = fit
  const alpha = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height - pad * 2; y++) for (let x = 0; x < width - pad * 2; x++) {
    let sum = 0, count = 0
    for (let dy = 0; dy < step; dy++) for (let dx = 0; dx < step; dx++) {
      const sx = x * step + dx, sy = y * step + dy
      if (sx < silhouette.width && sy < silhouette.height) sum += silhouette.data[(sy * silhouette.width + sx) * 4 + 3]
      count++
    }
    alpha[((y + pad) * width + x + pad) * 4 + 3] = Math.round(sum / count)
  }
  const blurred = sigma / step >= 0.5 ? blurPixels({ data: alpha, width, height }, sigma / step) : alpha
  const color = hex(shadow.color), data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    const a = Math.round(blurred[i + 3] * shadow.opacity / 100)
    if (!a) continue
    data[i] = color[0]; data[i + 1] = color[1]; data[i + 2] = color[2]; data[i + 3] = a
  }
  return { image: { data, width, height }, rect: { x: rect.x - pad * step, y: rect.y - pad * step, width: width * step, height: height * step } }
}
/** Flattened soft ellipse for the ground shadow: opaque core fading out to the edge (more blur = longer fade). */
export function bakeGround(shadow: Pick<ShadowEffect, 'blur' | 'opacity' | 'color'>): Rgba {
  const { width, height } = GROUND_SIZE, color = hex(shadow.color), data = new Uint8ClampedArray(width * height * 4)
  const soft = 0.3 + 0.65 * shadow.blur / SHADOW_BLUR.max, core = 1 - soft
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const nx = (x + 0.5) / width * 2 - 1, ny = (y + 0.5) / height * 2 - 1, d = Math.hypot(nx, ny)
    const t = Math.min(1, Math.max(0, (d - core) / (1 - core))), fade = 1 - t * t * (3 - 2 * t)
    const a = Math.round(255 * shadow.opacity / 100 * fade), p = (y * width + x) * 4
    if (!a) continue
    data[p] = color[0]; data[p + 1] = color[1]; data[p + 2] = color[2]; data[p + 3] = a
  }
  return { data, width, height }
}
/** Every layer an effect needs, from the sticker pixels at effectBaseSize. */
export function bakeStickerEffect(base: Rgba, effect: StickerEffect): BakedEffect {
  const size = { width: base.width, height: base.height }
  const baked: BakedEffect = { base: size, opaque: null }
  if (effect.outline) baked.outline = bakeOutline(base, effect.outline)
  const silhouette = baked.outline ?? { image: base, rect: { x: 0, y: 0, width: base.width, height: base.height } }
  const box = opaqueBox(silhouette.image)
  baked.opaque = box && { x: box.x + silhouette.rect.x, y: box.y + silhouette.rect.y, width: box.width, height: box.height }
  if (effect.shadow?.kind === 'drop') baked.shadow = bakeShadow(silhouette.image, silhouette.rect, effect.shadow, size)
  if (effect.shadow?.kind === 'ground') baked.ground = bakeGround(effect.shadow)
  return baked
}

/** One drawImage: translate to (x, y), rotate by `rotation` degrees, draw the layer into (left, top, width, height). */
export interface DrawStep { layer: 'shadow' | 'ground' | 'outline'; x: number; y: number; rotation: number; left: number; top: number; width: number; height: number }
/** Where a sticker's baked layers go in picture coordinates, back to front (all of them under the sticker itself). */
export function effectDrawSteps(placement: Placement, effect: StickerEffect, baked: Pick<BakedEffect, 'base' | 'opaque'> & { outline?: { rect: Box }; shadow?: { rect: Box }; ground?: unknown }): DrawStep[] {
  const ux = placement.width / baked.base.width, uy = placement.height / baked.base.height
  const local = (rect: Box) => ({ left: -placement.width / 2 + rect.x * ux, top: -placement.height / 2 + rect.y * uy, width: rect.width * ux, height: rect.height * uy })
  const long = Math.max(placement.width, placement.height), steps: DrawStep[] = []
  const shadow = effect.shadow
  if (shadow?.kind === 'drop' && baked.shadow) {
    const angle = shadow.angle * Math.PI / 180, distance = shadow.distance / 100 * long
    steps.push({ layer: 'shadow', x: placement.x + distance * Math.cos(angle), y: placement.y + distance * Math.sin(angle), rotation: placement.rotation, ...local(baked.shadow.rect) })
  }
  if (shadow?.kind === 'ground' && baked.ground) {
    const ground = groundEllipse(placement, baked, shadow)
    if (ground) steps.push({ layer: 'ground', x: ground.x, y: ground.y, rotation: 0, left: -ground.rx, top: -ground.ry, width: ground.rx * 2, height: ground.ry * 2 })
  }
  if (effect.outline && baked.outline) steps.push({ layer: 'outline', x: placement.x, y: placement.y, rotation: placement.rotation, ...local(baked.outline.rect) })
  return steps
}
/** Ground shadow ellipse (center and radii, picture pixels): under the bottom of the visible sticker as it is turned on the picture. */
export function groundEllipse(placement: Placement, baked: Pick<BakedEffect, 'base' | 'opaque'>, shadow: Pick<ShadowEffect, 'distance'>): { x: number; y: number; rx: number; ry: number } | null {
  if (!baked.opaque) return null
  const ux = placement.width / baked.base.width, uy = placement.height / baked.base.height
  const angle = placement.rotation * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle)
  const { x, y, width, height } = baked.opaque
  const corners = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]].map(([cx, cy]) => {
    const lx = -placement.width / 2 + cx * ux, ly = -placement.height / 2 + cy * uy
    return [placement.x + lx * cos - ly * sin, placement.y + lx * sin + ly * cos]
  })
  const left = Math.min(...corners.map(point => point[0])), right = Math.max(...corners.map(point => point[0])), bottom = Math.max(...corners.map(point => point[1]))
  const rx = (right - left) / 2 * 0.95, ry = Math.max(1, rx * 0.2)
  return { x: (left + right) / 2, y: bottom - ry * 0.5 + shadow.distance / 100 * Math.max(placement.width, placement.height), rx, ry }
}
