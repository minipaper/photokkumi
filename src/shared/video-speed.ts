/**
 * Video playback speed options (whole-clip speed + per-segment speed ramps) shared by GIF/MP4 export and preview.
 * All times are seconds in the source video. Speed > 1 or any speed segment forces muted MP4 output.
 */
export const VIDEO_SPEEDS = [1, 1.5, 2, 3, 4] as const
export type VideoSpeed = typeof VIDEO_SPEEDS[number]
export const SEGMENT_SPEEDS = [1.5, 2, 3, 4] as const
export type SegmentSpeed = typeof SEGMENT_SPEEDS[number]
export const MAX_SPEED_SEGMENTS = 5
export const MIN_SPEED_SEGMENT_SECONDS = 0.1

/** A sub-range in source video seconds that plays faster than the base speed. */
export interface SpeedSegment {
  start: number
  end: number
  speed: SegmentSpeed
}

/** Normalized contiguous slice in clip-relative seconds (`0` = range start). */
export interface SpeedPiece {
  from: number
  to: number
  speed: VideoSpeed
}

export function validVideoSpeed(value: unknown): value is VideoSpeed {
  return typeof value === 'number' && (VIDEO_SPEEDS as readonly number[]).includes(value)
}

export function validSegmentSpeed(value: unknown): value is SegmentSpeed {
  return typeof value === 'number' && (SEGMENT_SPEEDS as readonly number[]).includes(value)
}

export function validSpeedSegments(value: unknown, rangeStart: number, rangeEnd: number): value is SpeedSegment[] {
  if (!Array.isArray(value) || value.length > MAX_SPEED_SEGMENTS) return false
  let prevEnd = rangeStart - 1e-6
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
    const item = entry as Record<string, unknown>
    if (Object.keys(item).length !== 3) return false
    if (typeof item.start !== 'number' || typeof item.end !== 'number'
      || !Number.isFinite(item.start) || !Number.isFinite(item.end)
      || !validSegmentSpeed(item.speed)) return false
    if (item.start < rangeStart - 1e-3 || item.end > rangeEnd + 1e-3) return false
    if (item.end - item.start < MIN_SPEED_SEGMENT_SECONDS - 1e-6) return false
    if (item.start < prevEnd - 1e-3) return false
    prevEnd = item.end
  }
  return true
}

export function hasSpeedChange(speed?: VideoSpeed, segments?: readonly SpeedSegment[]): boolean {
  return (speed !== undefined && speed !== 1) || (!!segments && segments.length > 0)
}

/** Clamps, drops too-short entries, sorts, and resolves overlaps so segments stay valid inside `[rangeStart, rangeEnd]`. */
export function normalizeSpeedSegments(
  segments: readonly SpeedSegment[],
  rangeStart: number,
  rangeEnd: number
): SpeedSegment[] {
  const round = (v: number) => Math.round(v * 1000) / 1000
  const sorted = [...segments]
    .map(seg => ({
      start: round(Math.max(rangeStart, Math.min(rangeEnd, seg.start))),
      end: round(Math.max(rangeStart, Math.min(rangeEnd, seg.end))),
      speed: seg.speed
    }))
    .filter(seg => seg.end - seg.start >= MIN_SPEED_SEGMENT_SECONDS - 1e-6)
    .sort((a, b) => a.start - b.start || a.end - b.end)

  const out: SpeedSegment[] = []
  for (const seg of sorted) {
    if (out.length >= MAX_SPEED_SEGMENTS) break
    const prev = out.at(-1)
    const start = prev ? Math.max(seg.start, prev.end) : seg.start
    if (seg.end - start < MIN_SPEED_SEGMENT_SECONDS - 1e-6) continue
    out.push({ start: round(start), end: seg.end, speed: seg.speed })
  }
  return out
}

/** Breaks `[rangeStart, rangeEnd]` into contiguous clip-relative pieces and merges adjacent same-speed pieces. */
export function buildSpeedPieces(
  rangeStart: number,
  rangeEnd: number,
  baseSpeed: VideoSpeed = 1,
  segments?: readonly SpeedSegment[]
): SpeedPiece[] {
  const total = Math.max(0, rangeEnd - rangeStart)
  if (total <= 0) return []
  const cleaned = segments?.length ? normalizeSpeedSegments(segments, rangeStart, rangeEnd) : []
  const raw: SpeedPiece[] = []
  let cursor = rangeStart
  for (const seg of cleaned) {
    if (seg.start > cursor + 1e-4) {
      raw.push({ from: cursor - rangeStart, to: seg.start - rangeStart, speed: baseSpeed })
    }
    raw.push({ from: seg.start - rangeStart, to: seg.end - rangeStart, speed: seg.speed })
    cursor = seg.end
  }
  if (rangeEnd > cursor + 1e-4) {
    raw.push({ from: cursor - rangeStart, to: total, speed: baseSpeed })
  }
  if (!raw.length) raw.push({ from: 0, to: total, speed: baseSpeed })

  const merged: SpeedPiece[] = []
  for (const piece of raw) {
    const prev = merged.at(-1)
    if (prev && prev.speed === piece.speed) prev.to = piece.to
    else merged.push({ ...piece })
  }
  return merged
}

/** Expected output duration in seconds after applying base speed and per-segment speed ramps. */
export function speedOutputDuration(
  rangeStart: number,
  rangeEnd: number,
  baseSpeed: VideoSpeed = 1,
  segments?: readonly SpeedSegment[]
): number {
  const pieces = buildSpeedPieces(rangeStart, rangeEnd, baseSpeed, segments)
  if (!pieces.length) return Math.max(0, rangeEnd - rangeStart)
  return pieces.reduce((sum, piece) => sum + (piece.to - piece.from) / piece.speed, 0)
}

/** Playback speed multiplier at source timestamp `timeSec` (used for live timeline preview). */
export function speedAtTime(
  timeSec: number,
  baseSpeed: VideoSpeed = 1,
  segments?: readonly SpeedSegment[]
): VideoSpeed {
  if (segments?.length) {
    for (const seg of segments) {
      if (timeSec >= seg.start && timeSec < seg.end) return seg.speed
    }
  }
  return baseSpeed
}

const sec = (value: number) => Math.max(0, value).toFixed(3)

/**
 * Builds the ffmpeg filter_complex snippet transforming `[inLabel]` into `[outLabel]` according to `pieces`.
 * Returns null when the clip is unchanged (single 1x piece).
 */
export function speedFilterGraph(inLabel: string, outLabel: string, pieces: readonly SpeedPiece[]): string | null {
  if (!pieces.length || (pieces.length === 1 && pieces[0].speed === 1)) return null
  if (pieces.length === 1) {
    return `[${inLabel}]setpts=(PTS-STARTPTS)/${pieces[0].speed}[${outLabel}]`
  }
  const splitLabels = pieces.map((_, i) => `[sp_${i}]`).join('')
  const parts = pieces.map((piece, i) => {
    const pts = piece.speed === 1 ? 'setpts=PTS-STARTPTS' : `setpts=(PTS-STARTPTS)/${piece.speed}`
    return `[sp_${i}]trim=start=${sec(piece.from)}:end=${sec(piece.to)},${pts}[sp_o${i}]`
  })
  const concatIn = pieces.map((_, i) => `[sp_o${i}]`).join('')
  return `[${inLabel}]split=${pieces.length}${splitLabels};${parts.join(';')};${concatIn}concat=n=${pieces.length}:v=1:a=0[${outLabel}]`
}
