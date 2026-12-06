export interface SnapRect {
  x: number
  y: number
  width: number
  height: number
}

export interface SnapItem {
  id: string
  x: number
  y: number
  width: number
  height: number
  rotation?: number
}

export interface SnapGuide {
  orientation: 'vertical' | 'horizontal'
  /** Coordinate in logical photo pixels along the perpendicular axis. */
  position: number
  /** Start and end coordinates along the guide's own axis. */
  start: number
  end: number
  /** True when snapped to the canvas/frame center axis. */
  center: boolean
}

export interface SnapResult {
  x: number
  y: number
  guides: SnapGuide[]
}

/** Axis-aligned half-extents of a center-anchored rotated box. */
export function rotatedHalfExtents(width: number, height: number, rotation = 0): { halfW: number; halfH: number } {
  const norm = ((rotation % 360) + 360) % 360
  if (norm === 0 || norm === 180) return { halfW: width / 2, halfH: height / 2 }
  if (norm === 90 || norm === 270) return { halfW: height / 2, halfH: width / 2 }
  const rad = (norm * Math.PI) / 180
  const cos = Math.abs(Math.cos(rad))
  const sin = Math.abs(Math.sin(rad))
  return {
    halfW: (width * cos + height * sin) / 2,
    halfH: (width * sin + height * cos) / 2
  }
}

interface TargetLine {
  pos: number
  spanStart: number
  spanEnd: number
  priority: number
  center: boolean
  /** Allowed anchor indices on the moving box: 0 = min edge, 1 = center, 2 = max edge. */
  anchors: readonly number[]
}

interface AxisBest {
  delta: number
  abs: number
  priority: number
  pos: number
  spanStart: number
  spanEnd: number
  center: boolean
}

function findBestAxisSnap(
  movingValues: readonly [number, number, number],
  movingOtherMin: number,
  movingOtherMax: number,
  targets: readonly TargetLine[],
  threshold: number
): AxisBest | null {
  let best: AxisBest | null = null
  for (const target of targets) {
    for (const anchor of target.anchors) {
      const delta = target.pos - movingValues[anchor]
      const abs = Math.abs(delta)
      if (abs > threshold) continue
      const better = !best
        || abs < best.abs - 0.01
        || (Math.abs(abs - best.abs) <= 0.01 && target.priority > best.priority)
      if (better) {
        best = {
          delta,
          abs,
          priority: target.priority,
          pos: target.pos,
          spanStart: Math.min(target.spanStart, movingOtherMin),
          spanEnd: Math.max(target.spanEnd, movingOtherMax),
          center: target.center
        }
      }
    }
  }
  return best
}

/**
 * Computes magnetic snap position and alignment guides for a dragged item against:
 * 1) visible frame center (highest priority),
 * 2) visible frame edges,
 * 3) other items' centers and bounding edges.
 */
export function computeSnap(
  moving: SnapItem,
  others: readonly SnapItem[],
  frame: SnapRect,
  threshold: number
): SnapResult {
  if (!Number.isFinite(threshold) || threshold <= 0) {
    return { x: moving.x, y: moving.y, guides: [] }
  }
  const { halfW, halfH } = rotatedHalfExtents(moving.width, moving.height, moving.rotation)
  const frameLeft = frame.x
  const frameRight = frame.x + frame.width
  const frameTop = frame.y
  const frameBottom = frame.y + frame.height
  const frameCenterX = frame.x + frame.width / 2
  const frameCenterY = frame.y + frame.height / 2

  const xTargets: TargetLine[] = [
    { pos: frameCenterX, spanStart: frameTop, spanEnd: frameBottom, priority: 3, center: true, anchors: [1] },
    { pos: frameLeft, spanStart: frameTop, spanEnd: frameBottom, priority: 2, center: false, anchors: [0] },
    { pos: frameRight, spanStart: frameTop, spanEnd: frameBottom, priority: 2, center: false, anchors: [2] }
  ]
  const yTargets: TargetLine[] = [
    { pos: frameCenterY, spanStart: frameLeft, spanEnd: frameRight, priority: 3, center: true, anchors: [1] },
    { pos: frameTop, spanStart: frameLeft, spanEnd: frameRight, priority: 2, center: false, anchors: [0] },
    { pos: frameBottom, spanStart: frameLeft, spanEnd: frameRight, priority: 2, center: false, anchors: [2] }
  ]

  for (const peer of others) {
    if (peer.id === moving.id) continue
    const ext = rotatedHalfExtents(peer.width, peer.height, peer.rotation)
    const pLeft = peer.x - ext.halfW
    const pRight = peer.x + ext.halfW
    const pTop = peer.y - ext.halfH
    const pBottom = peer.y + ext.halfH

    xTargets.push(
      { pos: peer.x, spanStart: pTop, spanEnd: pBottom, priority: 1, center: false, anchors: [1] },
      { pos: pLeft, spanStart: pTop, spanEnd: pBottom, priority: 1, center: false, anchors: [0, 2] },
      { pos: pRight, spanStart: pTop, spanEnd: pBottom, priority: 1, center: false, anchors: [0, 2] }
    )
    yTargets.push(
      { pos: peer.y, spanStart: pLeft, spanEnd: pRight, priority: 1, center: false, anchors: [1] },
      { pos: pTop, spanStart: pLeft, spanEnd: pRight, priority: 1, center: false, anchors: [0, 2] },
      { pos: pBottom, spanStart: pLeft, spanEnd: pRight, priority: 1, center: false, anchors: [0, 2] }
    )
  }

  const bestX = findBestAxisSnap([moving.x - halfW, moving.x, moving.x + halfW], moving.y - halfH, moving.y + halfH, xTargets, threshold)
  const snappedX = bestX ? moving.x + bestX.delta : moving.x

  const bestY = findBestAxisSnap([moving.y - halfH, moving.y, moving.y + halfH], snappedX - halfW, snappedX + halfW, yTargets, threshold)
  const snappedY = bestY ? moving.y + bestY.delta : moving.y

  const guides: SnapGuide[] = []
  if (bestX) {
    const start = bestX.center || bestX.priority === 2 ? frameTop : Math.min(bestX.spanStart, snappedY - halfH)
    const end = bestX.center || bestX.priority === 2 ? frameBottom : Math.max(bestX.spanEnd, snappedY + halfH)
    guides.push({ orientation: 'vertical', position: bestX.pos, start, end, center: bestX.center })
  }
  if (bestY) {
    const start = bestY.center || bestY.priority === 2 ? frameLeft : Math.min(bestY.spanStart, snappedX - halfW)
    const end = bestY.center || bestY.priority === 2 ? frameRight : Math.max(bestY.spanEnd, snappedX + halfW)
    guides.push({ orientation: 'horizontal', position: bestY.pos, start, end, center: bestY.center })
  }
  return { x: snappedX, y: snappedY, guides }
}
