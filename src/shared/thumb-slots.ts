import type { Placement, StickerInstance } from './model'
import { THUMB_SIZE } from './shapes'
import { isCutoutAssetId } from './cutout'
import { EFFECT_PRESETS, normalizeEffect, presetEffect, type EffectPreset, type StickerEffect } from './sticker-effects'

/**
 * 누끼 자리 (cutout slots) of a thumbnail template, in the 1080-square template space.
 * x/y is the box's top-left corner before rotation; `rot` turns the box (and the cutout) around its center, degrees clockwise.
 * `effect` is the default sticker effect a cutout gets when it lands here; `align` puts it at the box's center (default)
 * or its bottom (objects standing on a ground shadow). `z` orders cutouts of the same template back to front (default = index).
 */
export interface TemplateSlot { x: number; y: number; w: number; h: number; rot?: number; effect?: Exclude<EffectPreset, 'none'>; align?: 'center' | 'bottom'; z?: number }
export const MAX_TEMPLATE_SLOTS = 6
export const MIN_SLOT_SIDE = 80
export const MAX_SLOT_ROTATION = 30

const corners = (slot: TemplateSlot) => {
  const angle = (slot.rot ?? 0) * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle)
  const cx = slot.x + slot.w / 2, cy = slot.y + slot.h / 2
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
    const dx = sx * slot.w / 2, dy = sy * slot.h / 2
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos }
  })
}
/** Axis-aligned bounds of a (possibly rotated) slot box. */
export function slotBounds(slot: TemplateSlot) {
  const points = corners(slot), xs = points.map(point => point.x), ys = points.map(point => point.y)
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
}
/** A slot box: finite sizes of at least 80 px, small rotation, a known effect preset, and wholly inside the 1080 canvas (rotation included). */
export function validTemplateSlot(slot: TemplateSlot): boolean {
  if (![slot.x, slot.y, slot.w, slot.h, slot.rot ?? 0].every(Number.isFinite)) return false
  if (slot.w < MIN_SLOT_SIDE || slot.h < MIN_SLOT_SIDE || Math.abs(slot.rot ?? 0) > MAX_SLOT_ROTATION) return false
  if (slot.effect !== undefined && (slot.effect as string === 'none' || !EFFECT_PRESETS.some(([id]) => id === slot.effect))) return false
  if (slot.align !== undefined && slot.align !== 'center' && slot.align !== 'bottom') return false
  if (slot.z !== undefined && !(Number.isInteger(slot.z) && slot.z >= 0 && slot.z < MAX_TEMPLATE_SLOTS)) return false
  const box = slotBounds(slot)
  return box.left >= -0.5 && box.top >= -0.5 && box.right <= THUMB_SIZE + 0.5 && box.bottom <= THUMB_SIZE + 0.5
}
/** `StickerInstance.slot`: absent, or the index of a slot of the current template. */
export const validSlotIndex = (value: unknown) => value === undefined || (Number.isInteger(value) && (value as number) >= 0 && (value as number) < MAX_TEMPLATE_SLOTS)

/**
 * The placement of a `size` picture fitted inside a slot keeping its ratio (contain), centered across,
 * and centered or bottom-aligned along the slot's (rotated) height.
 */
export function fitInSlot(size: { width: number; height: number }, slot: TemplateSlot): Placement {
  const scale = Math.min(slot.w / size.width, slot.h / size.height)
  const width = size.width * scale, height = size.height * scale, rotation = slot.rot ?? 0
  const down = slot.align === 'bottom' ? (slot.h - height) / 2 : 0, angle = rotation * Math.PI / 180
  return { x: slot.x + slot.w / 2 - down * Math.sin(angle), y: slot.y + slot.h / 2 + down * Math.cos(angle), width, height, rotation }
}
export const slotEffect = (slot: TemplateSlot | undefined): StickerEffect | undefined => slot?.effect ? presetEffect(slot.effect) : undefined
const effectText = (effect: StickerEffect | undefined) => JSON.stringify(effect ? normalizeEffect(effect) : null)
/**
 * Effect of a sticker that moves from slot `from` (undefined = not in a slot) into `to`: the new slot's default,
 * unless the user changed the effect (it no longer equals the default it got from `from`; no effect is the default outside a slot).
 */
export function slotEffectFor(effect: StickerEffect | undefined, from: TemplateSlot | undefined, to: TemplateSlot | undefined): StickerEffect | undefined {
  return effectText(effect) === effectText(slotEffect(from)) ? slotEffect(to) : effect
}
/** Indices of the template's slots no sticker sits in, in order. */
export function emptySlots(stickers: readonly Pick<StickerInstance, 'slot'>[], slots: readonly TemplateSlot[] | undefined): number[] {
  const taken = new Set(stickers.map(item => item.slot))
  return (slots ?? []).map((_, index) => index).filter(index => !taken.has(index))
}
const withSlot = (item: StickerInstance, slot: number | undefined, effect: StickerEffect | undefined): StickerInstance => {
  const next: StickerInstance = { ...item }
  if (slot === undefined) delete next.slot; else next.slot = slot
  if (effect === undefined) delete next.effect; else next.effect = effect
  return next
}
/**
 * Back-to-front order of slotted stickers by their slot's `z` (default: slot index). Only the places they already hold
 * in the sticker list are reshuffled; unslotted stickers keep their place in the stack.
 */
export function orderSlotted(stickers: readonly StickerInstance[], slots: readonly TemplateSlot[] | undefined): StickerInstance[] {
  if (!slots?.length) return [...stickers]
  const places = stickers.flatMap((item, index) => item.slot !== undefined ? [index] : [])
  const key = (item: StickerInstance) => slots[item.slot!]?.z ?? item.slot!
  const sorted = places.map(index => stickers[index]).sort((a, b) => key(a) - key(b))
  const next = [...stickers]
  places.forEach((place, order) => { next[place] = sorted[order] })
  return next
}
/**
 * Stickers after switching from a template with `before` slots to one with `after` slots (both may be undefined):
 * 1. a slotted sticker is fitted into the new slot of the same index (keeping its ratio) and takes that slot's default
 *    effect unless the user changed it; without such a slot it stays where it is and loses `slot` (and the old slot's
 *    default effect, unless the user changed it);
 * 2. empty slots are then filled, in order, by cutouts that were not in a slot, in z order (bottom first);
 * 3. library stickers without a slot never move.
 */
export function fitStickersToSlots(stickers: readonly StickerInstance[], before: readonly TemplateSlot[] | undefined, after: readonly TemplateSlot[] | undefined): StickerInstance[] {
  const slots = after ?? []
  let next = stickers.map(item => {
    if (item.slot === undefined) return item
    const target = slots[item.slot]
    // Leaving the slots: the slot's default effect goes with it; an effect the user changed stays.
    if (!target) return withSlot(item, undefined, slotEffectFor(item.effect, before?.[item.slot], undefined))
    return { ...withSlot(item, item.slot, slotEffectFor(item.effect, before?.[item.slot], target)), ...fitInSlot(item, target) }
  })
  const free = emptySlots(next, slots)
  // Only cutouts that were loose before the switch; a sticker that just lost its slot keeps its place.
  const loose = stickers.filter(item => item.slot === undefined && isCutoutAssetId(item.assetId)).sort((a, b) => a.zOrder - b.zOrder)
  const fill = new Map(loose.slice(0, free.length).map((item, order) => [item.id, free[order]]))
  next = next.map(item => {
    const index = fill.get(item.id)
    if (index === undefined) return item
    return { ...withSlot(item, index, slotEffectFor(item.effect, undefined, slots[index])), ...fitInSlot(item, slots[index]) }
  })
  return orderSlotted(next, slots)
}
/**
 * Where new cutouts go when the template has slots: the first ones fill the empty slots in order (fitted, with the
 * slot's default effect); the rest get `null` and are placed the usual staggered way by the caller.
 */
export function cutoutSlotPlaces(sizes: readonly { width: number; height: number }[], stickers: readonly Pick<StickerInstance, 'slot'>[], slots: readonly TemplateSlot[] | undefined) {
  const free = emptySlots(stickers, slots)
  return sizes.map((size, order) => {
    const index = free[order]
    if (index === undefined) return null
    const slot = slots![index]
    return { placement: fitInSlot(size, slot), slot: index, effect: slotEffect(slot) }
  })
}
