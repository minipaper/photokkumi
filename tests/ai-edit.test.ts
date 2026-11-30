import { describe, expect, it } from 'vitest'
import {
  buildFeatheredInpaintRgba,
  featherMaskAlpha,
  planInpaintPatch,
  validBgRemoval,
  validInpaintPatch
} from '../src/shared/ai-edit'
import { addInpaintPatch, clearInpaintPatches, commitScene, emptyHistory, redoScene, setBgRemoval, undoScene } from '../src/shared/scene'
import { createPhotoSession, editPhotoSession, savePhotoSession, sessionAiLayers } from '../src/shared/photo-session'
import { turnScene } from '../src/shared/turn'

describe('ai-edit patch planning and feathering', () => {
  it('plans a context-padded patch clamped to image bounds', () => {
    const patch = planInpaintPatch(
      [{ points: [{ x: 1000, y: 800 }, { x: 1060, y: 840 }], radius: 24 }],
      { width: 2000, height: 1500 }
    )
    expect(patch).not.toBeNull()
    expect(patch!.width).toBeGreaterThanOrEqual(512)
    expect(patch!.height).toBeGreaterThanOrEqual(512)
    expect(patch!.x).toBeGreaterThanOrEqual(0)
    expect(patch!.y).toBeGreaterThanOrEqual(0)
    expect(patch!.x + patch!.width).toBeLessThanOrEqual(2000)
    expect(patch!.y + patch!.height).toBeLessThanOrEqual(1500)
    // Stroke center must lie well inside the patch
    expect(1000).toBeGreaterThan(patch!.x + 40)
    expect(1060).toBeLessThan(patch!.x + patch!.width - 40)
  })

  it('clamps patch cleanly when strokes touch the corner of a small photo', () => {
    const patch = planInpaintPatch(
      [{ points: [{ x: 10, y: 12 }], radius: 20 }],
      { width: 400, height: 300 }
    )
    expect(patch).toEqual({ x: 0, y: 0, width: 400, height: 300 })
  })

  it('returns null when no valid strokes exist', () => {
    expect(planInpaintPatch([], { width: 800, height: 600 })).toBeNull()
    expect(planInpaintPatch([{ points: [], radius: 20 }], { width: 800, height: 600 })).toBeNull()
  })

  it('feathers mask border smoothly while keeping core opaque and far exterior transparent', () => {
    const w = 64, h = 64
    const mask = new Uint8ClampedArray(w * h)
    for (let y = 20; y < 44; y++) {
      for (let x = 20; x < 44; x++) mask[y * w + x] = 255
    }
    const feathered = featherMaskAlpha(mask, w, h, 4)
    expect(feathered[0]).toBe(0)
    expect(feathered[32 * w + 32]).toBe(255)
    // Border pixel just outside the painted square gets partial feather alpha
    expect(feathered[18 * w + 32]).toBeGreaterThan(0)
    expect(feathered[18 * w + 32]).toBeLessThan(255)

    const inpaint = new Uint8ClampedArray(w * h * 4)
    for (let i = 0; i < w * h; i++) {
      inpaint[i * 4] = 10
      inpaint[i * 4 + 1] = 200
      inpaint[i * 4 + 2] = 30
      inpaint[i * 4 + 3] = 255
    }
    const rgba = buildFeatheredInpaintRgba(inpaint, mask, w, h, 4)
    expect(rgba[(32 * w + 32) * 4 + 3]).toBe(255)
    expect(rgba[(32 * w + 32) * 4 + 1]).toBe(200)
    expect(rgba[0 * 4 + 3]).toBe(0)
    expect(rgba[(18 * w + 32) * 4 + 3]).toBeGreaterThan(0)
    expect(rgba[(18 * w + 32) * 4 + 3]).toBeLessThan(255)
  })

  it('validates InpaintPatch and BgRemoval payloads', () => {
    expect(validInpaintPatch({ id: 'p1', layerId: 'l1', x: 100, y: 100, width: 200, height: 200, rotation: 0 })).toBe(true)
    expect(validInpaintPatch({ id: '', layerId: 'l1', x: 100, y: 100, width: 200, height: 200, rotation: 0 })).toBe(false)
    expect(validBgRemoval({ matteId: 'm1', mode: 'blur', blur: 18, color: '#ffffff', rotation: 0 })).toBe(true)
    expect(validBgRemoval({ matteId: 'm1', mode: 'blur', blur: 999, color: '#ffffff', rotation: 0 })).toBe(false)
    expect(validBgRemoval({ matteId: 'm1', mode: 'solid', blur: 18, color: 'red', rotation: 0 })).toBe(false)
  })
})

describe('Scene AI edits, undo/redo, rotation, and layer reference tracking', () => {
  it('supports undo/redo, clear, 90° rotation, and layer ref tracking', () => {
    let history = emptyHistory()
    const patch = { id: 'p1', layerId: 'layer-1', x: 120, y: 80, width: 200, height: 100, rotation: 0 }
    history = commitScene(history, addInpaintPatch(history.present, patch))
    expect(history.present.inpaintPatches).toHaveLength(1)

    history = commitScene(history, setBgRemoval(history.present, { matteId: 'matte-1', mode: 'solid', blur: 18, color: '#F8F5F0', rotation: 0 }))
    expect(history.present.bgRemoval).toEqual({ matteId: 'matte-1', mode: 'solid', blur: 18, color: '#f8f5f0', rotation: 0 })

    // 90° clockwise turn rotates both the patch coordinates and matte rotation
    const turned = turnScene(history.present, { width: 400, height: 300 }, true)
    expect(turned.inpaintPatches?.[0]).toMatchObject({ x: 220, y: 120, rotation: 90 })
    expect(turned.bgRemoval?.rotation).toBe(90)

    // Undo / redo restores cleanly
    const undone = undoScene(history)
    expect(undone.present.bgRemoval).toBeUndefined()
    expect(undone.present.inpaintPatches).toHaveLength(1)
    const redone = redoScene(undone)
    expect(redone.present.bgRemoval?.matteId).toBe('matte-1')

    // Clear patches & bgRemoval
    const cleared = setBgRemoval(clearInpaintPatches(redone.present), undefined)
    expect(cleared.inpaintPatches).toBeUndefined()
    expect(cleared.bgRemoval).toBeUndefined()

    // Session tracks all layer IDs referenced in past/present/future/checkpoint
    let session = createPhotoSession()
    session = editPhotoSession(session, redone)
    session = savePhotoSession(session)
    expect(sessionAiLayers(session).sort()).toEqual(['layer-1', 'matte-1'])
  })
})
