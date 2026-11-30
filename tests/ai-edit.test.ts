import { describe, expect, it } from 'vitest'
import {
  applyDemoireColorFix,
  applyDemoireResidual,
  blendDemoireTiles,
  buildFeatheredInpaintRgba,
  cropPaddedDemoireRgba,
  featherMaskAlpha,
  padRgbaForDemoire,
  planDemoireTiles,
  planDemoireWorkSize,
  planInpaintPatch,
  validBgRemoval,
  validDemoireEdit,
  validInpaintPatch
} from '../src/shared/ai-edit'
import { addInpaintPatch, clearInpaintPatches, commitScene, emptyHistory, redoScene, setBgRemoval, setDemoire, undoScene } from '../src/shared/scene'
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

  it('plans demoire tiles with 32px multiple padding and blends overlapping tiles smoothly', () => {
    // Small photo fits in 1 tile, padded up to multiple of 32
    const single = planDemoireTiles(300, 200, 512, 64, 32)
    expect(single).toHaveLength(1)
    expect(single[0]).toMatchObject({
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      paddedWidth: 320,
      paddedHeight: 224,
      padLeft: 10,
      padTop: 12,
      hasTop: false,
      hasBottom: false,
      hasLeft: false,
      hasRight: false
    })

    // Large photo splits into overlapping tiles covering every pixel with no gaps
    const tiles = planDemoireTiles(1000, 600, 512, 64, 32)
    expect(tiles.length).toBe(6) // 3 cols x 2 rows
    for (const t of tiles) {
      expect(t.paddedWidth % 32).toBe(0)
      expect(t.paddedHeight % 32).toBe(0)
      expect(t.x + t.width).toBeLessThanOrEqual(1000)
      expect(t.y + t.height).toBeLessThanOrEqual(600)
    }

    // Pad + crop round-trip preserves exact interior pixels and replicates edges
    const w = 10, h = 8
    const src = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        src[i] = x * 20
        src[i + 1] = y * 30
        src[i + 2] = 128
        src[i + 3] = 255
      }
    }
    const [smallTile] = planDemoireTiles(w, h, 512, 64, 32)
    const padded = padRgbaForDemoire(src, w, h, smallTile)
    expect(padded.length).toBe(32 * 32 * 4)
    // Top-left padded corner replicates (0, 0)
    expect([padded[0], padded[1], padded[2], padded[3]]).toEqual([0, 0, 128, 255])
    const cropped = cropPaddedDemoireRgba(padded, smallTile)
    expect(Array.from(cropped)).toEqual(Array.from(src))

    // Cosine overlap blending smoothly transitions between two overlapping tiles without seam jumps
    const bw = 160, bh = 64
    const twoTiles = planDemoireTiles(bw, bh, 96, 32, 32)
    expect(twoTiles).toHaveLength(2)
    const makeSolid = (tileW: number, tileH: number, val: number) => {
      const buf = new Uint8ClampedArray(tileW * tileH * 4)
      for (let i = 0; i < tileW * tileH; i++) {
        buf[i * 4] = val
        buf[i * 4 + 1] = val
        buf[i * 4 + 2] = val
        buf[i * 4 + 3] = 255
      }
      return buf
    }
    const blended = blendDemoireTiles(
      bw,
      bh,
      [
        { tile: twoTiles[0], rgba: makeSolid(twoTiles[0].width, twoTiles[0].height, 100) },
        { tile: twoTiles[1], rgba: makeSolid(twoTiles[1].width, twoTiles[1].height, 200) }
      ],
      32
    )
    const row = 32 * bw
    // Left exclusive region stays 100, right exclusive region stays 200
    expect(blended[(row + 10) * 4]).toBe(100)
    expect(blended[(row + 150) * 4]).toBe(200)
    // Overlap midpoint (~x=80) blends smoothly near 150
    const mid = blended[(row + 80) * 4]
    expect(mid).toBeGreaterThan(135)
    expect(mid).toBeLessThan(165)
    // Monotonically non-decreasing across the overlap zone [64..95]
    for (let x = 64; x < 95; x++) {
      expect(blended[(row + x + 1) * 4]).toBeGreaterThanOrEqual(blended[(row + x) * 4])
    }
  })

  it('tracks demoire edit in Scene undo/redo, 90° turn, and sessionAiLayers', () => {
    expect(validDemoireEdit({ layerId: 'dm-1', rotation: 0 })).toBe(true)
    expect(validDemoireEdit({ layerId: '', rotation: 0 })).toBe(false)
    expect(validDemoireEdit({ layerId: 'dm-1', rotation: 45 })).toBe(false)

    let history = emptyHistory()
    history = commitScene(history, setDemoire(history.present, { layerId: 'dm-1', rotation: 0 }))
    expect(history.present.demoire).toEqual({ layerId: 'dm-1', rotation: 0 })

    const turned = turnScene(history.present, { width: 400, height: 300 }, true)
    expect(turned.demoire?.rotation).toBe(90)

    const undone = undoScene(history)
    expect(undone.present.demoire).toBeUndefined()
    const redone = redoScene(undone)
    expect(redone.present.demoire?.layerId).toBe('dm-1')

    let session = createPhotoSession()
    session = editPhotoSession(session, redone)
    expect(sessionAiLayers(session)).toEqual(['dm-1'])
  })

  it('plans working resolution capped to long side and rounded to 32px multiples', () => {
    expect(planDemoireWorkSize(800, 600, 1024)).toEqual({ width: 800, height: 600, scaled: false })
    const kiosk = planDemoireWorkSize(4010, 5346, 1024)
    expect(kiosk).toEqual({ width: 768, height: 1024, scaled: true })
    expect(kiosk.width % 32).toBe(0)
    expect(kiosk.height % 32).toBe(0)
    const fine = planDemoireWorkSize(4032, 3024, 1536)
    expect(fine).toEqual({ width: 1536, height: 1152, scaled: true })
  })

  it('corrects low-frequency color drift while keeping moire stripes removed', () => {
    const w = 64, h = 64
    const input = new Uint8ClampedArray(w * h * 4)
    const output = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) {
      const wave = (y % 4 < 2) ? 20 : -20
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        // Input: light blue [150, 180, 230] with +/-20 stripe wave
        input[i] = 150 + wave
        input[i + 1] = 180 + wave
        input[i + 2] = 230 + wave
        input[i + 3] = 255
        // Output: stripes removed (smooth), but shifted purple [185, 160, 220]
        output[i] = 185
        output[i + 1] = 160
        output[i + 2] = 220
        output[i + 3] = 255
      }
    }
    const fixed = applyDemoireColorFix(input, output, w, h, 8)
    // Center pixel should match input's mean light blue [150, 180, 230] without bringing back stripes
    const c1 = (32 * w + 32) * 4
    const c2 = (34 * w + 32) * 4
    expect(Math.abs(fixed[c1] - 150)).toBeLessThanOrEqual(4)
    expect(Math.abs(fixed[c1 + 1] - 180)).toBeLessThanOrEqual(4)
    expect(Math.abs(fixed[c1 + 2] - 230)).toBeLessThanOrEqual(4)
    // Stripe amplitude remains near zero (<= 3 instead of original 40)
    expect(Math.abs(fixed[c1] - fixed[c2])).toBeLessThanOrEqual(3)
  })

  it('applies residual upsampling that subtracts low-res moire while preserving sharp high-res edges', () => {
    const origW = 64, origH = 64
    const lowW = 32, lowH = 32
    const orig = new Uint8ClampedArray(origW * origH * 4)
    for (let y = 0; y < origH; y++) {
      for (let x = 0; x < origW; x++) {
        const i = (y * origW + x) * 4
        // Bright 200 background with a sharp 1px-wide dark text stroke at x=32 (val=20)
        const v = x === 32 ? 20 : 200
        orig[i] = v
        orig[i + 1] = v
        orig[i + 2] = v
        orig[i + 3] = 255
      }
    }
    // Low-res input has +30 brightness bias on left half; fix removes that bias (residual = -30 on left, 0 on right)
    const inLow = new Uint8ClampedArray(lowW * lowH * 4)
    const fixLow = new Uint8ClampedArray(lowW * lowH * 4)
    for (let y = 0; y < lowH; y++) {
      for (let x = 0; x < lowW; x++) {
        const i = (y * lowW + x) * 4
        const bias = x < lowW / 2 ? 30 : 0
        inLow[i] = inLow[i + 1] = inLow[i + 2] = 200
        fixLow[i] = fixLow[i + 1] = fixLow[i + 2] = 200 - bias
        inLow[i + 3] = fixLow[i + 3] = 255
      }
    }
    const full = applyDemoireResidual(orig, origW, origH, inLow, fixLow, lowW, lowH)
    // Left background is adjusted by -30 -> 170
    expect(full[(32 * origW + 8) * 4]).toBe(170)
    // Right background is untouched -> 200
    expect(full[(32 * origW + 56) * 4]).toBe(200)
    // Sharp 1px stroke at x=32 remains dark (~5..20), NOT blurred away!
    expect(full[(32 * origW + 32) * 4]).toBeLessThan(25)
    expect(full[(32 * origW + 33) * 4]).toBeGreaterThan(180)
  })
})
