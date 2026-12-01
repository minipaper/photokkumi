import { useEffect, useRef, useState, type RefObject } from 'react'
import type Konva from 'konva'
import type { StickerInstance } from '../shared/model'
import { bakedStickerEffect, drawStickerEffect, effectKeyOf, requestStickerEffect, subscribeStickerEffects, type EffectEntry } from './sticker-effect-cache'

/**
 * Editor side of sticker effects: bakes missing looks shortly after the scene settles (slider drags do not bake every
 * step), keeps showing an item's previous look until the new one is ready, and returns the draw call for the item's
 * effect layer. The layer follows the sticker node live while it is dragged, resized or turned.
 */
export function useStickerEffects(stickers: readonly StickerInstance[], assets: ReadonlyMap<string, { bitmap: ImageBitmap }>, nodes: RefObject<Map<string, Konva.Node>>) {
  const [, setVersion] = useState(0)
  const shown = useRef(new Map<string, EffectEntry>())
  useEffect(() => subscribeStickerEffects(() => setVersion(value => value + 1)), [])
  const missing = stickers.filter(item => item.effect && !bakedStickerEffect(item))
  const missingKey = [...new Set(missing.map(effectKeyOf))].join('\n')
  const latest = useRef(missing)
  latest.current = missing
  useEffect(() => {
    if (!missingKey) return
    const timer = setTimeout(() => {
      for (const item of latest.current) {
        const bitmap = assets.get(item.assetId)?.bitmap
        if (bitmap) requestStickerEffect(item, bitmap).catch(() => undefined)
      }
    }, 150)
    return () => clearTimeout(timer)
  }, [missingKey, assets])
  useEffect(() => {
    const ids = new Set(stickers.map(item => item.id))
    for (const id of shown.current.keys()) if (!ids.has(id)) shown.current.delete(id)
  })
  return (context: CanvasRenderingContext2D, item: StickerInstance) => {
    if (!item.effect) return
    const entry = bakedStickerEffect(item) ?? shown.current.get(item.id)
    if (!entry || entry.closed) return
    shown.current.set(item.id, entry)
    const node = nodes.current?.get(item.id)
    const live = node ? { x: node.x(), y: node.y(), width: node.width() * node.scaleX(), height: node.height() * node.scaleY(), rotation: node.rotation() } : item
    drawStickerEffect(context, live, item.effect, entry)
  }
}
