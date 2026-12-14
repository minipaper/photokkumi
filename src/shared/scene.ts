import type { BlurRegion, Placement, StickerInstance } from './model'
import { REGION_STYLES, validPlacement, validRegionColor } from './model'
import { NEUTRAL_ADJUSTMENTS, validAdjustments, type Adjustments } from './filters'
import { MAX_TEXTS, scaleText, validTextItem, type TextItem } from './text'
import type { Crop } from './crop'
import type { Turn } from './turn'
import { isNoFrame, validPhotoFrame, type PhotoFrame } from './frame'
import { MAX_SHAPES, SHAPE_STYLE_KEYS, validBackground, validShapeItem, type Palette, type ShapeItem, type ShapeStyle, type ThumbBackground } from './shapes'
import { thumbCanvasSize, validThumbRatio, type ThumbRatio } from './thumb-ratio'
import { MAX_ANNOTATIONS, moveAnnotation, offsetAnnotation, validAnnotation, type AnnotationItem } from './annotations'
import { MAX_EFFECT_LOOKS, normalizeEffect, stickerEffectKey, validStickerEffect, type StickerEffect } from './sticker-effects'
import { fitStickersToSlots, orderSlotted, validSlotIndex, type TemplateSlot } from './thumb-slots'
import { MAX_INPAINT_PATCHES, validBgRemoval, validDemoireEdit, validInpaintPatch, type BgRemoval, type DemoireEdit, type InpaintPatch } from './ai-edit'
export const MAX_INSTANCES = 200
export const MAX_DECODED_STICKER_PIXELS = 32_000_000
export const MAX_REGIONS = 50
/**
 * Draw order: photo (adjusted) → blur/mosaic regions → shapes (array order) → stickers (zOrder) → annotations (loupe → callout → arrow → badge) → texts (array order, always on top).
 * A thumbnail scene also has a background (it replaces the photo) and the applied template/color theme.
 */
export interface Scene {
  stickers: StickerInstance[]; regions: BlurRegion[]; shapes: ShapeItem[]; texts: TextItem[]; adjust: Adjustments; selectedId: string | null
  /** Explanation annotations (arrows, callouts, numbered badges, loupes); optional for backward compatibility. */
  annotations?: AnnotationItem[]
  background?: ThumbBackground
  template?: string
  /** Palette id chosen by the user; undefined = each template's own colors. */
  theme?: string
  /** Thumbnail canvas ratio (see thumb-ratio.ts); undefined = 1:1. Thumbnail only. */
  ratio?: ThumbRatio
  /** Saved part of the photo (original pixels); undefined = the whole photo. Photo editor only. */
  crop?: Crop
  /** Quarter turns clockwise of the photo (see turn.ts); undefined = upright. Photo editor only. */
  turn?: Turn
  /** Tilt of the photo alone in degrees clockwise (see straighten.ts); undefined = level. Photo editor only. */
  straighten?: number
  /** Photo border / Polaroid / EXIF frame (see frame.ts); undefined = no frame. Photo editor only. */
  frame?: PhotoFrame
  /** Non-destructive AI Eraser (LaMa) patches applied onto the photo before adjustments/regions. */
  inpaintPatches?: InpaintPatch[]
  /** Non-destructive AI Background Removal (ORMBG) matte & mode. */
  bgRemoval?: BgRemoval
  /** Non-destructive AI Moire Removal (ESDNet) full-resolution photo layer. */
  demoire?: DemoireEdit
}
export interface SceneHistory { present: Scene; past: Scene[]; future: Scene[] }
export const emptyHistory = (): SceneHistory => ({ present: { stickers: [], regions: [], shapes: [], texts: [], annotations: [], adjust: { ...NEUTRAL_ADJUSTMENTS }, selectedId: null }, past: [], future: [] })
const sceneAnnotations = (scene: Scene): AnnotationItem[] => scene.annotations ?? []
export function setAdjustments(scene: Scene, adjust: Adjustments): Scene {
  if (!validAdjustments(adjust)) throw new Error('보정 값은 -100~100 정수입니다.')
  return { ...scene, adjust: { ...adjust } }
}
export function setFrame(scene: Scene, frame: PhotoFrame | undefined): Scene {
  if (frame !== undefined && !validPhotoFrame(frame)) throw new Error('프레임 설정을 확인하세요.')
  if (isNoFrame(frame)) {
    if (!scene.frame) return scene
    const next: Scene = { ...scene }
    delete next.frame
    return next
  }
  return { ...scene, frame: { ...frame!, color: frame!.color.toLowerCase() } }
}
export function addInpaintPatch(scene: Scene, patch: InpaintPatch): Scene {
  const list = scene.inpaintPatches ?? []
  if (list.length >= MAX_INPAINT_PATCHES) throw new Error(`사진 한 장에는 AI 지우개를 최대 ${MAX_INPAINT_PATCHES}번 적용할 수 있습니다.`)
  if (!validInpaintPatch(patch) || list.some(item => item.id === patch.id)) throw new Error('잘못된 AI 지우개 영역입니다.')
  return { ...scene, inpaintPatches: [...list, patch] }
}
export function clearInpaintPatches(scene: Scene): Scene {
  if (!scene.inpaintPatches?.length) return scene
  const next: Scene = { ...scene }
  delete next.inpaintPatches
  return next
}
export function setBgRemoval(scene: Scene, bgRemoval: BgRemoval | undefined): Scene {
  if (bgRemoval === undefined) {
    if (!scene.bgRemoval) return scene
    const next: Scene = { ...scene }
    delete next.bgRemoval
    return next
  }
  if (!validBgRemoval(bgRemoval)) throw new Error('배경 제거 설정을 확인하세요.')
  return { ...scene, bgRemoval: { ...bgRemoval, color: bgRemoval.color.toLowerCase() } }
}
export function setDemoire(scene: Scene, demoire: DemoireEdit | undefined): Scene {
  if (demoire === undefined) {
    if (!scene.demoire) return scene
    const next: Scene = { ...scene }
    delete next.demoire
    return next
  }
  if (!validDemoireEdit(demoire)) throw new Error('모아레 지우기 설정을 확인하세요.')
  return { ...scene, demoire: { ...demoire } }
}
export const validStrength = (value: number) => Number.isInteger(value) && value >= 1 && value <= 100
const validOptionalColor = (color: unknown) => color === undefined || validRegionColor(color)
export function addRegion(scene: Scene, region: BlurRegion): Scene {
  if (scene.regions.length >= MAX_REGIONS) throw new Error('사진 한 장에는 블러·모자이크 영역을 최대 50개 만들 수 있습니다.')
  if (!validPlacement(region) || !validStrength(region.strength) || !REGION_STYLES.includes(region.style) || !validShape(region.shape) || !validOptionalColor(region.color)
    || allItems(scene).some(old => old.id === region.id)) throw new Error('잘못된 블러 영역입니다.')
  const normalized: BlurRegion = region.color !== undefined ? { ...region, color: region.color.toLowerCase() } : region
  return { ...scene, regions: [...scene.regions, normalized], selectedId: normalized.id }
}
const allItems = (scene: Scene) => [...scene.regions, ...scene.stickers, ...scene.shapes, ...sceneAnnotations(scene), ...scene.texts]
const validShape = (shape: unknown) => shape === undefined || shape === 'ellipse' || shape === 'rect'
export function updateSelectedRegion(scene: Scene, effect: Pick<BlurRegion, 'style' | 'strength' | 'shape' | 'color'>): Scene {
  if (!validStrength(effect.strength) || !REGION_STYLES.includes(effect.style) || !validShape(effect.shape) || !validOptionalColor(effect.color)) throw new Error('잘못된 블러 설정입니다.')
  return {
    ...scene,
    regions: scene.regions.map(item => item.id === scene.selectedId ? {
      ...item,
      style: effect.style,
      strength: effect.strength,
      shape: effect.shape ?? item.shape,
      color: effect.color !== undefined ? effect.color.toLowerCase() : item.color
    } : item)
  }
}
const ordered = (stickers: StickerInstance[]) => stickers.map((item, index) => ({ ...item, zOrder: index }))
export function addInstance(scene: Scene, item: StickerInstance): Scene {
  if (scene.stickers.length >= MAX_INSTANCES) throw new Error('사진 한 장에는 스티커를 최대 200개 배치할 수 있습니다.')
  if (!validPlacement(item) || (item.effect !== undefined && !validStickerEffect(item.effect)) || !validSlotIndex(item.slot)
    || (item.slot !== undefined && scene.stickers.some(old => old.slot === item.slot)) || allItems(scene).some(old => old.id === item.id)) throw new Error('잘못된 스티커 배치입니다.')
  const added: StickerInstance = item.effect ? { ...item, effect: normalizeEffect(item.effect) } : item
  const stickers = ordered([...scene.stickers, added])
  checkEffectLooks(stickers)
  return { ...scene, stickers, selectedId: item.id }
}
function checkEffectLooks(stickers: StickerInstance[]) {
  const looks = new Set(stickers.flatMap(item => item.effect ? [stickerEffectKey(item.assetId, item.effect)] : []))
  if (looks.size > MAX_EFFECT_LOOKS) throw new Error(`효과는 서로 다른 모양 ${MAX_EFFECT_LOOKS}가지까지 넣을 수 있습니다. 같은 스티커·같은 효과는 몇 개든 됩니다.`)
}
/**
 * Sets (or with undefined removes) the selected sticker's outline/shadow. An outline color the caller does not mark
 * `themed` keeps the theme link only while it stays the same color (a picked color breaks it, like shapes).
 */
export function setStickerEffect(scene: Scene, effect: StickerEffect | undefined): Scene {
  const current = scene.stickers.find(item => item.id === scene.selectedId)
  if (!current) return scene
  if (effect !== undefined && !validStickerEffect(effect)) throw new Error('잘못된 스티커 효과입니다.')
  const next: StickerInstance = { ...current }
  if (effect === undefined) delete next.effect
  else {
    const normalized = normalizeEffect(effect)
    if (normalized.outline && effect.outline?.themed === undefined && current.effect?.outline?.themed && current.effect.outline.color === normalized.outline.color) normalized.outline.themed = true
    next.effect = normalized
  }
  if (JSON.stringify(next.effect) === JSON.stringify(current.effect)) return scene
  const stickers = scene.stickers.map(item => item.id === current.id ? next : item)
  checkEffectLooks(stickers)
  return { ...scene, stickers }
}
export function updateSelected(scene: Scene, placement: Placement): Scene {
  if (!validPlacement(placement)) throw new Error('잘못된 스티커 변환입니다.')
  const apply = <T extends Placement & { id: string }>(item: T): T => item.id === scene.selectedId ? { ...item, x: placement.x, y: placement.y, width: placement.width, height: placement.height, rotation: placement.rotation } : item
  const annotations = scene.annotations
    ? scene.annotations.map(item => item.id === scene.selectedId && item.kind === 'callout'
      ? { ...item, x: placement.x, y: placement.y, width: placement.width, height: placement.height, rotation: placement.rotation }
      : item)
    : undefined
  return {
    ...scene,
    stickers: scene.stickers.map(apply),
    regions: scene.regions.map(apply),
    shapes: scene.shapes.map(apply),
    texts: scene.texts.map(item => item.id === scene.selectedId ? scaleText(item, placement) : item),
    ...(annotations !== undefined ? { annotations } : {})
  }
}
export function addAnnotation(scene: Scene, item: AnnotationItem): Scene {
  const list = sceneAnnotations(scene)
  if (list.length >= MAX_ANNOTATIONS) throw new Error('사진 한 장에는 주석을 최대 50개 넣을 수 있습니다.')
  if (!validAnnotation(item) || allItems(scene).some(old => old.id === item.id)) throw new Error('잘못된 주석입니다.')
  const normalized: AnnotationItem = { ...item, color: item.color.toLowerCase() }
  return { ...scene, annotations: [...list, normalized], selectedId: normalized.id }
}
export function updateAnnotation(scene: Scene, item: AnnotationItem): Scene {
  if (!validAnnotation(item)) throw new Error('잘못된 주석 설정입니다.')
  const list = sceneAnnotations(scene)
  if (!list.some(old => old.id === item.id)) return scene
  const normalized: AnnotationItem = { ...item, color: item.color.toLowerCase() }
  return { ...scene, annotations: list.map(old => old.id === normalized.id ? normalized : old) }
}
/** Removes every annotation of the photo as one undoable step. */
export function clearAnnotations(scene: Scene): Scene {
  const list = sceneAnnotations(scene)
  return { ...scene, annotations: [], selectedId: list.some(item => item.id === scene.selectedId) ? null : scene.selectedId }
}
export function addText(scene: Scene, item: TextItem): Scene {
  if (scene.texts.length >= MAX_TEXTS) throw new Error('사진 한 장에는 글자를 최대 50개 넣을 수 있습니다.')
  if (!validTextItem(item) || allItems(scene).some(old => old.id === item.id)) throw new Error('잘못된 글자입니다.')
  return { ...scene, texts: [...scene.texts, item], selectedId: item.id }
}
/** Replaces the selected text's content/style; the caller passes the re-measured width/height. */
export function updateSelectedText(scene: Scene, change: Pick<TextItem, 'text' | 'fontSize' | 'style' | 'width' | 'height'>): Scene {
  const current = scene.texts.find(item => item.id === scene.selectedId)
  if (!current) return scene
  // Left/right-aligned text keeps that edge in place when its box grows or shrinks (center text grows both ways).
  const grow = (change.width - current.width) / 2, side = change.style.align === 'left' ? 1 : change.style.align === 'right' ? -1 : 0
  const angle = current.rotation * Math.PI / 180
  const next: TextItem = { ...current, text: change.text, fontSize: change.fontSize, style: { ...change.style }, width: change.width, height: change.height,
    x: current.x + side * grow * Math.cos(angle), y: current.y + side * grow * Math.sin(angle) }
  next.themed = keepThemed(current.themed, key => current.style[key] === change.style[key])
  if (!validTextItem(next)) throw new Error('잘못된 글자 설정입니다.')
  return { ...scene, texts: scene.texts.map(item => item.id === current.id ? next : item) }
}
function keepThemed<K extends string, S>(themed: Partial<Record<K, S>> | undefined, unchanged: (key: K) => boolean): Partial<Record<K, S>> | undefined {
  if (!themed) return undefined
  const kept = Object.fromEntries(Object.entries(themed).filter(([key]) => unchanged(key as K))) as Partial<Record<K, S>>
  return Object.keys(kept).length ? kept : undefined
}
export function addShape(scene: Scene, item: ShapeItem): Scene {
  if (scene.shapes.length >= MAX_SHAPES) throw new Error('도형은 최대 50개까지 넣을 수 있습니다.')
  if (!validShapeItem(item) || allItems(scene).some(old => old.id === item.id)) throw new Error('잘못된 도형입니다.')
  return { ...scene, shapes: [...scene.shapes, item], selectedId: item.id }
}
/** Changes the selected shape's look; a changed fill/stroke color stops following the color theme. */
export function updateSelectedShape(scene: Scene, style: ShapeStyle): Scene {
  const current = scene.shapes.find(item => item.id === scene.selectedId)
  if (!current) return scene
  const next: ShapeItem = { ...current, ...Object.fromEntries(SHAPE_STYLE_KEYS.map(key => [key, style[key]])) }
  next.themed = keepThemed(current.themed, key => current[key] === next[key])
  if (!validShapeItem(next)) throw new Error('잘못된 도형 설정입니다.')
  return { ...scene, shapes: scene.shapes.map(item => item.id === current.id ? next : item) }
}
export function setBackground(scene: Scene, background: ThumbBackground): Scene {
  if (!validBackground(background)) throw new Error('잘못된 배경 설정입니다.')
  const colorSlot = scene.background?.colorSlot && scene.background.color === background.color ? scene.background.colorSlot : undefined
  return { ...scene, background: { ...background, colorSlot } }
}
/** Replaces the template part of a thumbnail (background look, shapes, texts); stickers and the chosen photo stay. */
export function applyLayout(scene: Scene, layout: { background: ThumbBackground; shapes: ShapeItem[]; texts: TextItem[]; template?: string }): Scene {
  if (!validBackground(layout.background) || layout.shapes.length > MAX_SHAPES || layout.texts.length > MAX_TEXTS
    || !layout.shapes.every(validShapeItem) || !layout.texts.every(validTextItem)) throw new Error('템플릿을 적용할 수 없습니다.')
  const ids = [...scene.stickers, ...layout.shapes, ...layout.texts].map(item => item.id)
  if (new Set(ids).size !== ids.length) throw new Error('템플릿을 적용할 수 없습니다.')
  return { ...scene, background: { ...layout.background }, shapes: layout.shapes, texts: layout.texts, template: layout.template, selectedId: null }
}
/**
 * 누끼 자리 after a template switch (thumb-slots.ts `fitStickersToSlots`): slotted stickers move into the new template's
 * slot of the same index or lose `slot`; empty slots take loose cutouts in z order. Combine with `applyLayout` for one undo step.
 */
export function fitSceneToSlots(scene: Scene, before: readonly TemplateSlot[] | undefined, after: readonly TemplateSlot[] | undefined): Scene {
  if (!scene.stickers.some(item => item.slot !== undefined) && !after?.length) return scene
  const stickers = ordered(fitStickersToSlots(scene.stickers, before, after))
  checkEffectLooks(stickers)
  return { ...scene, stickers }
}
/** Slotted stickers stacked back to front by their slot's `z` (after new cutouts were added to slots). */
export function orderSceneSlots(scene: Scene, slots: readonly TemplateSlot[] | undefined): Scene {
  return slots?.length ? { ...scene, stickers: ordered(orderSlotted(scene.stickers, slots)) } : scene
}
/**
 * Changes the thumbnail canvas ratio as one scene change. Every item keeps its size and its position relative to the
 * canvas center (shifted by half the size difference), so nothing jumps; items may end up partly outside (clipped).
 */
export function setThumbRatio(scene: Scene, ratio: ThumbRatio): Scene {
  if (!validThumbRatio(ratio)) throw new Error('썸네일 비율을 확인하세요.')
  const from = thumbCanvasSize(scene.ratio), to = thumbCanvasSize(ratio)
  const dx = (to.width - from.width) / 2, dy = (to.height - from.height) / 2
  const next: Scene = { ...scene, ratio }
  if (ratio === '1:1') delete next.ratio
  if ((scene.ratio ?? '1:1') === ratio) return scene
  if (!dx && !dy) return next
  const move = <T extends Placement>(item: T): T => ({ ...item, x: item.x + dx, y: item.y + dy })
  next.stickers = scene.stickers.map(move); next.regions = scene.regions.map(move)
  next.shapes = scene.shapes.map(move); next.texts = scene.texts.map(move)
  if (scene.annotations) next.annotations = scene.annotations.map(item => moveAnnotation(item, dx, dy))
  return next
}
/** 내 템플릿: its saved ratio first (old entries without one are 1:1, stickers shift like a ratio change), then its layout and theme. */
export function applySavedLayout(scene: Scene, layout: Parameters<typeof applyLayout>[1], ratio: ThumbRatio | undefined, theme: string | undefined): Scene {
  return { ...applyLayout(setThumbRatio(scene, ratio ?? '1:1'), layout), theme }
}
/** Recolors every theme-linked color with the palette's colors. */
export function applyTheme(scene: Scene, theme: Palette): Scene {
  const pick = <K extends string>(item: Partial<Record<K, unknown>>, themed: Partial<Record<K, keyof Palette>> | undefined) =>
    themed ? Object.fromEntries(Object.entries(themed).map(([key, slot]) => [key, theme[slot as keyof Palette]])) as Partial<Record<K, string>> : {}
  const background = scene.background && (scene.background.colorSlot ? { ...scene.background, color: theme[scene.background.colorSlot] } : scene.background)
  return {
    ...scene, theme: theme.id, background,
    shapes: scene.shapes.map(item => ({ ...item, ...pick(item, item.themed) })),
    texts: scene.texts.map(item => ({ ...item, style: { ...item.style, ...pick(item.style, item.themed) } })),
    stickers: scene.stickers.map(item => item.effect?.outline?.themed ? { ...item, effect: { ...item.effect, outline: { ...item.effect.outline, color: theme.accent.toLowerCase() } } } : item)
  }
}
export function duplicateSelected(scene: Scene, id: string): Scene {
  const annotation = sceneAnnotations(scene).find(item => item.id === scene.selectedId)
  if (annotation) return addAnnotation(scene, offsetAnnotation(annotation, id))
  const shape = scene.shapes.find(item => item.id === scene.selectedId)
  if (shape) return addShape(scene, { ...shape, id, x: Math.min(65536, shape.x + 20), y: Math.min(65536, shape.y + 20) })
  const text = scene.texts.find(item => item.id === scene.selectedId)
  if (text) return addText(scene, { ...text, id, x: Math.min(65536, text.x + 20), y: Math.min(65536, text.y + 20) })
  const region = scene.regions.find(item => item.id === scene.selectedId)
  if (region) return addRegion(scene, { ...region, id, x: Math.min(65536, region.x + 20), y: Math.min(65536, region.y + 20) })
  const item = scene.stickers.find(item => item.id === scene.selectedId)
  if (!item) return scene
  // A copy is a free sticker: one 누끼 자리 holds one sticker.
  const copy: StickerInstance = { ...item, id, x: Math.min(65536, item.x + 20), y: Math.min(65536, item.y + 20) }
  delete copy.slot
  return addInstance(scene, copy)
}
export function removeSelected(scene: Scene): Scene {
  if (scene.texts.some(item => item.id === scene.selectedId)) {
    const texts = scene.texts.filter(item => item.id !== scene.selectedId)
    return { ...scene, texts, selectedId: texts.at(-1)?.id ?? null }
  }
  const annotations = sceneAnnotations(scene)
  if (annotations.some(item => item.id === scene.selectedId)) {
    const next = annotations.filter(item => item.id !== scene.selectedId)
    return { ...scene, annotations: next, selectedId: next.at(-1)?.id ?? null }
  }
  if (scene.shapes.some(item => item.id === scene.selectedId)) {
    const shapes = scene.shapes.filter(item => item.id !== scene.selectedId)
    return { ...scene, shapes, selectedId: shapes.at(-1)?.id ?? null }
  }
  if (scene.regions.some(item => item.id === scene.selectedId)) {
    const regions = scene.regions.filter(item => item.id !== scene.selectedId)
    // Stay on the same layer: the region tool and the sticker tool each select their own items.
    return { ...scene, regions, selectedId: regions.at(-1)?.id ?? null }
  }
  const stickers = ordered(scene.stickers.filter(item => item.id !== scene.selectedId))
  return { ...scene, stickers, selectedId: stickers.at(-1)?.id ?? null }
}
/** Removes every text of the photo as one undoable step. */
export function clearTexts(scene: Scene): Scene {
  return { ...scene, texts: [], selectedId: scene.texts.some(item => item.id === scene.selectedId) ? null : scene.selectedId }
}
/** Removes every blur/mosaic region of the photo as one undoable step. */
export function clearRegions(scene: Scene): Scene {
  return { ...scene, regions: [], selectedId: scene.regions.some(item => item.id === scene.selectedId) ? null : scene.selectedId }
}
/** Removes every shape of the thumbnail as one undoable step. */
export function clearShapes(scene: Scene): Scene {
  return { ...scene, shapes: [], selectedId: scene.shapes.some(item => item.id === scene.selectedId) ? null : scene.selectedId }
}
/** Removes every sticker and cutout of the scene as one undoable step. */
export function clearStickers(scene: Scene): Scene {
  return { ...scene, stickers: [], selectedId: scene.stickers.some(item => item.id === scene.selectedId) ? null : scene.selectedId }
}
export function reorderSelected(scene: Scene, direction: -1 | 1): Scene {
  const shapeIndex = scene.shapes.findIndex(item => item.id === scene.selectedId), shapeNext = shapeIndex + direction
  if (shapeIndex >= 0) {
    if (shapeNext < 0 || shapeNext >= scene.shapes.length) return scene
    const shapes = [...scene.shapes]; [shapes[shapeIndex], shapes[shapeNext]] = [shapes[shapeNext], shapes[shapeIndex]]
    return { ...scene, shapes }
  }
  const index = scene.stickers.findIndex(item => item.id === scene.selectedId), next = index + direction
  if (index < 0 || next < 0 || next >= scene.stickers.length) return scene
  const stickers = [...scene.stickers]; [stickers[index], stickers[next]] = [stickers[next], stickers[index]]
  return { ...scene, stickers: ordered(stickers) }
}
export function commitScene(history: SceneHistory, scene: Scene): SceneHistory {
  if (scene === history.present) return history
  return { present: scene, past: [...history.past, history.present].slice(-50), future: [] }
}
export function undoScene(history: SceneHistory): SceneHistory {
  const previous = history.past.at(-1)
  return previous ? { present: previous, past: history.past.slice(0, -1), future: [history.present, ...history.future] } : history
}
export function redoScene(history: SceneHistory): SceneHistory {
  const next = history.future[0]
  return next ? { present: next, past: [...history.past, history.present].slice(-50), future: history.future.slice(1) } : history
}
export function referencedAssets(history: SceneHistory): string[] {
  return [...new Set([...history.past, history.present, ...history.future].flatMap(scene => scene.stickers.map(item => item.assetId)))]
}
export function sceneAiLayerIds(scene: Scene): string[] {
  const ids: string[] = []
  if (scene.inpaintPatches) for (const patch of scene.inpaintPatches) ids.push(patch.layerId)
  if (scene.bgRemoval) ids.push(scene.bgRemoval.matteId)
  if (scene.demoire) ids.push(scene.demoire.layerId)
  return ids
}
export function referencedAiLayers(history: SceneHistory): string[] {
  return [...new Set([...history.past, history.present, ...history.future].flatMap(sceneAiLayerIds))]
}
