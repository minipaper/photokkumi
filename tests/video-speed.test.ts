import { describe, expect, it } from 'vitest'
import {
  MAX_SPEED_SEGMENTS,
  buildSpeedPieces,
  hasSpeedChange,
  normalizeSpeedSegments,
  speedAtTime,
  speedFilterGraph,
  speedOutputDuration,
  validSpeedSegments,
  validVideoSpeed
} from '../src/shared/video-speed'
import { gifArgs, gifFrameCount, validGifOptions } from '../src/shared/gif'
import { mp4Args, validMp4Options } from '../src/shared/video'

describe('video-speed', () => {
  it('허용 배속(1, 1.5, 2, 3, 4)과 부분 배속 구간(겹침·범위·최소 길이·개수)을 검증한다', () => {
    for (const s of [1, 1.5, 2, 3, 4]) expect(validVideoSpeed(s)).toBe(true)
    for (const bad of [0, 0.5, 2.5, 5, -2, Number.NaN, '2', null]) expect(validVideoSpeed(bad)).toBe(false)

    expect(validSpeedSegments([], 0, 10)).toBe(true)
    expect(validSpeedSegments([{ start: 2, end: 5, speed: 3 }], 0, 10)).toBe(true)
    expect(validSpeedSegments([{ start: 1, end: 3, speed: 2 }, { start: 3, end: 6, speed: 4 }], 0, 10)).toBe(true)
    // Out of range, overlap, too short, speed=1, extra key, too many
    expect(validSpeedSegments([{ start: -0.5, end: 2, speed: 2 }], 0, 10)).toBe(false)
    expect(validSpeedSegments([{ start: 2, end: 11, speed: 2 }], 0, 10)).toBe(false)
    expect(validSpeedSegments([{ start: 2, end: 5, speed: 2 }, { start: 4.5, end: 7, speed: 3 }], 0, 10)).toBe(false)
    expect(validSpeedSegments([{ start: 2, end: 2.05, speed: 2 }], 0, 10)).toBe(false)
    expect(validSpeedSegments([{ start: 2, end: 5, speed: 1 }], 0, 10)).toBe(false)
    expect(validSpeedSegments([{ start: 2, end: 5, speed: 2, extra: 1 }], 0, 10)).toBe(false)
    const tooMany = Array.from({ length: MAX_SPEED_SEGMENTS + 1 }, (_, i) => ({ start: i, end: i + 0.5, speed: 2 }))
    expect(validSpeedSegments(tooMany, 0, 20)).toBe(false)
  })

  it('부분 배속 구간 정규화·분할·출력 길이·시점별 배속을 계산한다', () => {
    const normalized = normalizeSpeedSegments([
      { start: 6, end: 12, speed: 3 },
      { start: 1, end: 4, speed: 2 },
      { start: 3, end: 5, speed: 4 }
    ], 2, 10)
    expect(normalized).toEqual([
      { start: 2, end: 4, speed: 2 },
      { start: 4, end: 5, speed: 4 },
      { start: 6, end: 10, speed: 3 }
    ])

    const pieces = buildSpeedPieces(2, 12, 1, [{ start: 5, end: 9, speed: 4 }])
    expect(pieces).toEqual([
      { from: 0, to: 3, speed: 1 },
      { from: 3, to: 7, speed: 4 },
      { from: 7, to: 10, speed: 1 }
    ])
    // 3s/1 + 4s/4 + 3s/1 = 7s
    expect(speedOutputDuration(2, 12, 1, [{ start: 5, end: 9, speed: 4 }])).toBeCloseTo(7, 5)
    expect(speedAtTime(3, 1, [{ start: 5, end: 9, speed: 4 }])).toBe(1)
    expect(speedAtTime(6, 1, [{ start: 5, end: 9, speed: 4 }])).toBe(4)
    expect(speedAtTime(9, 1, [{ start: 5, end: 9, speed: 4 }])).toBe(1)
    expect(hasSpeedChange(1, [])).toBe(false)
    expect(hasSpeedChange(2, [])).toBe(true)
    expect(hasSpeedChange(1, [{ start: 2, end: 4, speed: 2 }])).toBe(true)
  })

  it('인접한 같은 배속 조각을 합치고 단일 1x면 null을 돌려준다', () => {
    expect(speedFilterGraph('in', 'out', buildSpeedPieces(0, 5, 1))).toBeNull()
    expect(speedFilterGraph('in', 'out', buildSpeedPieces(0, 5, 2))).toBe('[in]setpts=(PTS-STARTPTS)/2[out]')
    const merged = buildSpeedPieces(0, 6, 2, [{ start: 2, end: 4, speed: 2 }])
    expect(merged).toEqual([{ from: 0, to: 6, speed: 2 }])
    const multi = speedFilterGraph('sp_in', 'sp_out', buildSpeedPieces(0, 6, 1, [{ start: 2, end: 4, speed: 3 }]))
    expect(multi).toContain('[sp_in]split=3[sp_0][sp_1][sp_2]')
    expect(multi).toContain('[sp_1]trim=start=2.000:end=4.000,setpts=(PTS-STARTPTS)/3[sp_o1]')
    expect(multi).toContain('[sp_o0][sp_o1][sp_o2]concat=n=3:v=1:a=0[sp_out]')
  })

  it('GIF·MP4 옵션 검증과 ffmpeg 인자가 배속 및 MP4 자동 무음을 반영한다', () => {
    // 40초 영상을 2배속 → 출력 20초, 10fps → 200프레임 (유효)
    const gifOpt = { start: 0, end: 40, width: 480, fps: 10, speed: 2 as const }
    expect(validGifOptions(gifOpt, 60)).toBe(true)
    expect(gifFrameCount(gifOpt)).toBe(200)
    const gArgs = gifArgs('in.mp4', 'out.gif', gifOpt, { width: 640, height: 480, color: 'sdr' })
    const gGraph = gArgs[gArgs.indexOf('-filter_complex') + 1]
    expect(gGraph).toContain('[sp_in]setpts=(PTS-STARTPTS)/2[sp_out];[sp_out]fps=10,format=rgb24,split[a][b]')
    expect(gArgs[gArgs.indexOf('-frames:v') + 1]).toBe('200')

    // MP4 배속 적용 시 audio: true여도 강제 무음(-an)
    const mp4Opt = { start: 0, end: 10, width: 720, audio: true, speed: 1 as const, speedSegments: [{ start: 2, end: 6, speed: 4 as const }] }
    expect(validMp4Options(mp4Opt, 20)).toBe(true)
    const mArgs = mp4Args('in.mp4', 'out.mp4', mp4Opt, { width: 1280, height: 720, color: 'sdr' }, 'libx264')
    expect(mArgs).toContain('-an')
    expect(mArgs.join(' ')).not.toContain('0:a:0?')
    const mGraph = mArgs[mArgs.indexOf('-filter_complex') + 1]
    expect(mGraph).toContain('split=3[sp_0][sp_1][sp_2]')
    expect(mGraph).toContain('concat=n=3:v=1:a=0[sp_out];[sp_out]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[vout]')
  })
})
