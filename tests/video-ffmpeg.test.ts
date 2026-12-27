import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chain, gifArgs, parseProbe } from '../src/shared/gif'
import { encodeGifWithCap, extractVideoFrameBytes } from '../src/main/ffmpeg'
import { parseColor, toneMapFilter, type VideoColor } from '../src/shared/hdr'
import { mp4Args, pickH264Encoder } from '../src/shared/video'
import { graphFromFile, maskBounds, maskSize, type VideoRegion } from '../src/shared/video-overlay'
import type { Motion } from '../src/shared/motion'
import { PNG } from 'pngjs'
import { writeFile } from 'node:fs/promises'
import hlgAppleFixture from './fixtures/hlg-apple-samples.json'

/** Runs against the developer's own ffmpeg; skipped where none is installed (the Windows CI runner). */
function findFfmpeg() {
  for (const candidate of [process.env.FFMPEG_PATH, 'ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].filter(Boolean) as string[]) {
    const result = spawnSync(candidate, ['-hide_banner', '-version'], { encoding: 'utf8' })
    if (result.status === 0 && result.stdout.startsWith('ffmpeg version')) return candidate
  }
  return null
}
const ffmpeg = findFfmpeg()
/** Our own argument arrays already carry -hide_banner/-loglevel; `run` adds them for the test's helper commands. */
const exec = (args: string[], input?: Buffer) => {
  const result = spawnSync(ffmpeg!, args, { input, maxBuffer: 64 << 20 })
  if (result.status !== 0) throw new Error(result.stderr.toString())
  return result.stdout
}
const run = (args: string[], input?: Buffer) => exec(['-hide_banner', '-loglevel', 'error', ...args], input)
const probe = (path: string) => spawnSync(ffmpeg!, ['-hide_banner', '-i', path], { encoding: 'utf8' }).stderr

// SDR colours (meat red, skin, leaf, grey, shadow, brown, blue, orange) as a phone would record them in HDR.
const COLOURS = [[0xb4, 0x28, 0x2d], [0xd9, 0xa0, 0x7a], [0x2e, 0x8b, 0x57], [0xc8, 0xc8, 0xc8], [0x40, 0x40, 0x40], [0x8a, 0x3a, 0x2a], [0x30, 0x50, 0xa0], [0xe0, 0x70, 0x3a]]
const TO_2020 = [[0.6274, 0.3293, 0.0433], [0.0691, 0.9195, 0.0114], [0.0164, 0.088, 0.8956]]
/** sRGB code → linear BT.2020 light (0…1). */
function light(rgb: number[]) {
  const linear = rgb.map(value => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
  return TO_2020.map(row => row.reduce((sum, weight, i) => sum + weight * linear[i], 0))
}
function hlgSignal(rgb: number[], exposure = 1) {
  // Inverse of BT.2100 HLG SDR-display OOTF (γ = 0.85) + HLG OETF.
  const display = light(rgb)
  const y = Math.max(0.2627 * display[0] + 0.678 * display[1] + 0.0593 * display[2], 1e-9)
  const scene = display.map(value => Math.min(1, value * (y ** (1 / 0.85 - 1)) * exposure))
  const [a, b, c] = [0.17883277, 0.28466892, 0.55991073]
  return scene.map(e => Math.min(1, e <= 1 / 12 ? Math.sqrt(3 * e) : a * Math.log(12 * e - b) + c))
}
function pqSignal(rgb: number[]) {
  const [m1, m2, c1, c2, c3] = [0.1593017578125, 78.84375, 0.8359375, 18.8515625, 18.6875]
  return light(rgb).map(value => { const l = (value * 203 / 10000) ** m1; return ((c1 + c2 * l) / (1 + c3 * l)) ** m2 })
}
function srgbToLab(r8: number, g8: number, b8: number): [number, number, number] {
  const lin = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
  const r = lin(r8), g = lin(g8), b = lin(b8)
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
  const y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b
  const z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883
  const f = (t: number) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116
  const fx = f(x), fy = f(y), fz = f(z)
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]
}
function ciede2000(lab1: [number, number, number], lab2: [number, number, number]) {
  const [L1, a1, b1] = lab1, [L2, a2, b2] = lab2
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cbar = (C1 + C2) / 2
  const G = 0.5 * (1 - Math.sqrt((Cbar ** 7) / (Cbar ** 7 + 25 ** 7)))
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2, C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2)
  const hp = (b: number, ap: number) => b === 0 && ap === 0 ? 0 : ((Math.atan2(b, ap) * 180 / Math.PI) + 360) % 360
  const h1p = hp(b1, a1p), h2p = hp(b2, a2p), dLp = L2 - L1, dCp = C2p - C1p
  let dhp = 0
  if (C1p * C2p !== 0) { const d = h2p - h1p; dhp = Math.abs(d) <= 180 ? d : d > 180 ? d - 360 : d + 360 }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * Math.PI / 180)
  const Lbarp = (L1 + L2) / 2, Cbarp = (C1p + C2p) / 2
  let Hbarp = h1p + h2p
  if (C1p * C2p !== 0) Hbarp = Math.abs(h1p - h2p) <= 180 ? (h1p + h2p) / 2 : (h1p + h2p + (h1p + h2p < 360 ? 360 : -360)) / 2
  const rad = (d: number) => d * Math.PI / 180
  const T = 1 - 0.17 * Math.cos(rad(Hbarp - 30)) + 0.24 * Math.cos(rad(2 * Hbarp)) + 0.32 * Math.cos(rad(3 * Hbarp + 6)) - 0.20 * Math.cos(rad(4 * Hbarp - 63))
  const dTheta = 30 * Math.exp(-(((Hbarp - 275) / 25) ** 2))
  const RC = 2 * Math.sqrt((Cbarp ** 7) / (Cbarp ** 7 + 25 ** 7))
  const SL = 1 + (0.015 * ((Lbarp - 50) ** 2)) / Math.sqrt(20 + (Lbarp - 50) ** 2)
  const SC = 1 + 0.045 * Cbarp, SH = 1 + 0.015 * Cbarp * T, RT = -Math.sin(rad(2 * dTheta)) * RC
  return Math.sqrt((dLp / SL) ** 2 + (dCp / SC) ** 2 + (dHp / SH) ** 2 + RT * (dCp / SC) * (dHp / SH))
}
const labHue = (lab: [number, number, number]) => ((Math.atan2(lab[2], lab[1]) * 180 / Math.PI) + 360) % 360
const hueDiff = (h1: number, h2: number) => { const d = Math.abs(h1 - h2) % 360; return d > 180 ? 360 - d : d }
const WIDTH = 320, HEIGHT = 64
/** Eight 40px colour bars, 10-bit BT.2020 tagged with the HDR curve, in a lossless FFV1 file every ffmpeg can write. */
function hdrClip(path: string, color: Exclude<VideoColor, 'sdr'>) {
  const row = Buffer.alloc(WIDTH * 6)
  for (let x = 0; x < WIDTH; x++) (color === 'hlg' ? hlgSignal : pqSignal)(COLOURS[Math.floor(x / 40)]).forEach((value, i) => row.writeUInt16LE(Math.round(value * 65535), x * 6 + i * 2))
  const frames = Buffer.concat(Array.from({ length: HEIGHT * 5 }, () => row))
  run(['-f', 'rawvideo', '-pix_fmt', 'rgb48le', '-s', `${WIDTH}x${HEIGHT}`, '-r', '5', '-i', 'pipe:0', '-vf',
    `scale=out_color_matrix=bt2020:out_range=tv,format=yuv420p10le,setparams=colorspace=bt2020nc:color_primaries=bt2020:color_trc=${color === 'hlg' ? 'arib-std-b67' : 'smpte2084'}:range=tv`,
    '-c:v', 'ffv1', '-y', path], frames)
}
/** Centre pixel of each bar after decoding through `filter`. */
function bars(path: string, filter: string) {
  const rgb = run(['-i', path, '-frames:v', '1', '-vf', chain(filter, 'format=rgb24'), '-f', 'rawvideo', 'pipe:1'])
  const width = rgb.length / 3 / HEIGHT
  return COLOURS.map((_, i) => { const at = ((HEIGHT / 2) * width + Math.floor((i + 0.5) * width / 8)) * 3; return [rgb[at], rgb[at + 1], rgb[at + 2]] })
}
const distance = (a: number[], b: number[]) => Math.max(...a.map((value, i) => Math.abs(value - b[i])))

describe.skipIf(!ffmpeg)('실제 ffmpeg로 동영상 색·자르기·소리 확인', () => {
  for (const color of ['hlg', 'pq'] as const) it(`${color.toUpperCase()} HDR 영상의 색을 SDR로 바르게 바꾼다 (빨강이 갈색으로 바래지 않음)`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pk-hdr-'))
    try {
      const clip = join(dir, 'clip.mkv')
      hdrClip(clip, color)
      expect(parseColor(probe(clip))).toBe(color)
      const fixed = bars(clip, toneMapFilter(color))
      fixed.forEach((rgb, i) => expect(distance(rgb, COLOURS[i]), `bar ${i}: ${rgb} vs ${COLOURS[i]}`).toBeLessThanOrEqual(6))
      // Without the conversion the meat red is visibly duller (the reported problem).
      expect(distance(bars(clip, '')[0], COLOURS[0])).toBeGreaterThan(20)
      // The whole GIF graph parses and keeps the colour.
      const gif = join(dir, 'o.gif')
      exec(gifArgs(clip, gif, { start: 0, end: 1, width: 320, fps: 5 }, { width: WIDTH, height: HEIGHT, color }))
      expect(distance(bars(gif, '')[0], COLOURS[0])).toBeLessThanOrEqual(10)
    } finally { await rm(dir, { recursive: true, force: true }) }
  }, 30_000)

  it('실제 아이폰 HLG 색 표본 29종이 Apple SDR 기준과 가깝고, 주황색(#E0703A)이 노랑으로 틀어지지 않는다', () => {
    const { samples } = hlgAppleFixture
    const pw = samples.length * 4, ph = 4
    const yPlane = Buffer.alloc(pw * ph * 2), uPlane = Buffer.alloc((pw / 2) * (ph / 2) * 2), vPlane = Buffer.alloc((pw / 2) * (ph / 2) * 2)
    samples.forEach((sample, i) => {
      const [Y, U, V] = sample.yuv10
      for (let py = 0; py < ph; py++) for (let px = 0; px < 4; px++) yPlane.writeUInt16LE(Y, (py * pw + i * 4 + px) * 2)
      for (let py = 0; py < ph / 2; py++) for (let px = 0; px < 2; px++) {
        uPlane.writeUInt16LE(U, (py * (pw / 2) + i * 2 + px) * 2)
        vPlane.writeUInt16LE(V, (py * (pw / 2) + i * 2 + px) * 2)
      }
    })
    const out = run(['-f', 'rawvideo', '-pix_fmt', 'yuv420p10le', '-s', `${pw}x${ph}`, '-color_range', 'tv', '-colorspace', 'bt2020nc', '-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67',
      '-i', 'pipe:0', '-frames:v', '1', '-vf', `${toneMapFilter('hlg')},format=rgb24`, '-f', 'rawvideo', 'pipe:1'], Buffer.concat([yPlane, uPlane, vPlane]))
    const deltas = samples.map((sample, i) => {
      const at = (2 * pw + i * 4 + 2) * 3
      const got: [number, number, number] = [out[at], out[at + 1], out[at + 2]]
      const de = ciede2000(srgbToLab(sample.srgb[0], sample.srgb[1], sample.srgb[2]), srgbToLab(...got))
      expect(de, `${sample.category} #${i}: ref=${sample.srgb} got=${got}`).toBeLessThan(6)
      return de
    })
    expect(deltas.reduce((sum, value) => sum + value, 0) / deltas.length).toBeLessThan(3)

    // Synthetic orange (#E0703A) at normal and 1.3x bright exposure must stay orange (< 5° LCh hue shift).
    const orange: [number, number, number] = [0xe0, 0x70, 0x3a]
    const refHue = labHue(srgbToLab(...orange))
    for (const exposure of [1.0, 1.3]) {
      const sig = hlgSignal(orange, exposure)
      const frame = Buffer.alloc(16 * 16 * 6)
      for (let p = 0; p < 16 * 16; p++) sig.forEach((value, c) => frame.writeUInt16LE(Math.round(value * 65535), p * 6 + c * 2))
      const rendered = run(['-f', 'rawvideo', '-pix_fmt', 'rgb48le', '-s', '16x16', '-i', 'pipe:0', '-frames:v', '1', '-vf',
        `scale=out_color_matrix=bt2020:out_range=tv,format=yuv420p10le,setparams=colorspace=bt2020nc:color_primaries=bt2020:color_trc=arib-std-b67:range=tv,${toneMapFilter('hlg')},format=rgb24`,
        '-f', 'rawvideo', 'pipe:1'], frame)
      const at = (8 * 16 + 8) * 3
      const shift = hueDiff(refHue, labHue(srgbToLab(rendered[at], rendered[at + 1], rendered[at + 2])))
      expect(shift, `orange @ ${exposure}x: got [${rendered[at]},${rendered[at + 1]},${rendered[at + 2]}]`).toBeLessThan(5)
    }
  }, 30_000)

  it('MP4: 자른 영역·크기, 소리 유지/제거, BT.709 표기, 위치 메타데이터 제거', async () => {
    const encoder = pickH264Encoder(spawnSync(ffmpeg!, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout)
    if (!encoder) return
    const dir = await mkdtemp(join(tmpdir(), 'pk-mp4-'))
    try {
      // Left third red, the rest blue, with a tone and a GPS tag; we keep only the blue part.
      const clip = join(dir, 'clip.mov')
      run(['-f', 'lavfi', '-i', 'color=c=red:s=300x200:d=2,format=yuv420p[a];color=c=blue:s=600x200:d=2,format=yuv420p[b];[a][b]hstack', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
        '-c:v', 'libx264', '-c:a', 'aac', '-metadata', 'location=+37.5665+126.9780/', '-y', clip])
      expect(parseProbe(probe(clip))).toMatchObject({ width: 900, height: 200, hasAudio: true })
      const crop = { x: 300, y: 0, width: 600, height: 200 }
      for (const audio of [true, false]) {
        const out = join(dir, `${audio}.mp4`)
        exec(mp4Args(clip, out, { start: 0.5, end: 1.5, width: 0, audio, crop }, { width: 900, height: 200, color: 'sdr' }, encoder))
        const info = probe(out)
        expect(parseProbe(info)).toMatchObject({ width: 600, height: 200, hasAudio: audio })
        expect(info).toMatch(/bt709/); expect(info).not.toContain('location')
        expect(parseProbe(info).duration).toBeCloseTo(1, 0)
        expect((await readFile(out)).subarray(4, 8).toString('latin1')).toBe('ftyp')
        const [left] = bars(out, 'scale=320:64')
        expect(left[2]).toBeGreaterThan(200); expect(left[0]).toBeLessThan(40)
      }
    } finally { await rm(dir, { recursive: true, force: true }) }
  }, 60_000)

  it('가림·스티커: 2px 줄무늬 영상의 타원 안만 평평해지고, 스티커는 마지막 프레임까지 그대로', async () => {
    const encoder = pickH264Encoder(spawnSync(ffmpeg!, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout)
    if (!encoder) return
    const dir = await mkdtemp(join(tmpdir(), 'pk-ov-'))
    try {
      const clip = join(dir, 'clip.mp4'), video = { width: 320, height: 240 }
      // Black/white 2px vertical stripes for 2s: any blur turns them grey.
      run(['-f', 'lavfi', '-i', 'color=c=white:s=320x240:r=10:d=2,geq=lum=\'if(mod(floor(X/2),2),235,16)\':cb=128:cr=128', '-c:v', 'libx264', '-crf', '0', '-pix_fmt', 'yuv444p', '-y', clip])
      const region: VideoRegion = { x: 100, y: 120, width: 120, height: 80, rotation: 0, style: 'blur', strength: 30, shape: 'ellipse' }
      const bounds = maskBounds(region, video)
      const mask = new PNG({ width: bounds.width, height: bounds.height })
      for (let y = 0; y < bounds.height; y++) for (let x = 0; x < bounds.width; x++) {
        const inside = ((x + 0.5 + bounds.x - region.x) / 60) ** 2 + ((y + 0.5 + bounds.y - region.y) / 40) ** 2 <= 1
        mask.data.set(inside ? [255, 255, 255, 255] : [0, 0, 0, 255], (y * bounds.width + x) * 4)
      }
      const layer = new PNG({ width: 320, height: 240 })
      for (let y = 20; y < 60; y++) for (let x = 240; x < 300; x++) layer.data.set([220, 20, 40, 255], (y * 320 + x) * 4)
      const files = { regions: [region], layer: join(dir, 'layer 100%d.png'), masks: [join(dir, 'mask.png')] }
      await writeFile(files.layer, PNG.sync.write(layer)); await writeFile(files.masks[0], PNG.sync.write(mask))
      const out = join(dir, 'o.mp4')
      exec(mp4Args(clip, out, { start: 0, end: 2, width: 0, audio: false }, { ...video, color: 'sdr' }, encoder, files))
      const frame = (time: number) => run(['-ss', String(time), '-i', out, '-frames:v', '1', '-vf', 'format=gray', '-f', 'rawvideo', 'pipe:1'])
      for (const time of [0, 1.8]) {
        const gray = frame(time), at = (x: number, y: number) => gray[y * 320 + x]
        const inside = [96, 97, 98, 99, 100, 101].map(x => at(x, 120)), outside = [10, 11, 12, 13].map(x => at(x, 120))
        expect(Math.max(...inside) - Math.min(...inside), `${time}s inside ${inside}`).toBeLessThan(30)
        expect(Math.max(...outside) - Math.min(...outside), `${time}s outside ${outside}`).toBeGreaterThan(150)
        // Corner of the bounds outside the ellipse keeps the stripes.
        const corner = [0, 1, 2, 3].map(x => at(bounds.x + 1 + x, bounds.y + 1))
        expect(Math.max(...corner) - Math.min(...corner), `${time}s corner ${corner}`).toBeGreaterThan(150)
        const red = run(['-ss', String(time), '-i', out, '-frames:v', '1', '-vf', 'crop=2:2:270:40,scale=1:1,format=rgb24', '-f', 'rawvideo', 'pipe:1'])
        expect(red[0]).toBeGreaterThan(180); expect(red[1]).toBeLessThan(60)
      }
    } finally { await rm(dir, { recursive: true, force: true }) }
  }, 60_000)

  it('따라가기: 모자이크와 스티커가 키를 따라 움직이고 커지며, 보이는 구간 밖에서는 사라진다', async () => {
    const encoder = pickH264Encoder(spawnSync(ffmpeg!, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout)
    if (!encoder) return
    const dir = await mkdtemp(join(tmpdir(), 'pk-motion-'))
    try {
      const clip = join(dir, 'clip.mp4'), video = { width: 320, height: 240 }
      run(['-f', 'lavfi', '-i', 'color=c=white:s=320x240:r=10:d=3,geq=lum=\'if(mod(floor(X/2),2),235,16)\':cb=128:cr=128', '-c:v', 'libx264', '-crf', '0', '-pix_fmt', 'yuv444p', '-y', clip])
      // Source seconds: the area moves right from x 60 to 260 between 1 s and 2 s and is shown 0.8–2.3 s.
      const path: Motion = { keys: [{ t: 1, x: 60, y: 140, width: 40, height: 40, rotation: 0 }, { t: 2, x: 260, y: 140, width: 80, height: 60, rotation: 0 }], from: 0.8, to: 2.3 }
      const region: VideoRegion = { x: 0, y: 0, width: 40, height: 40, rotation: 0, style: 'mosaic', strength: 60, shape: 'rect', motion: path }
      const size = maskSize(region, video)
      const mask = new PNG({ width: size.width, height: size.height }); mask.data.fill(255)
      // A red square sticker riding above it, twice as big at the end.
      const ride: Motion = { ...path, keys: path.keys.map(key => ({ ...key, y: 50, width: key.width / 2, height: key.width / 2 })) }
      const red = new PNG({ width: 40, height: 40 })
      for (let i = 0; i < 1600; i++) red.data.set([220, 20, 40, 255], i * 4)
      const files = { regions: [region], layer: null, masks: [join(dir, 'mask 100%.png')], stickers: [{ path: join(dir, 's.png'), motion: ride }], start: 0.5 }
      await writeFile(files.masks[0], PNG.sync.write(mask)); await writeFile(files.stickers[0].path, PNG.sync.write(red))
      const out = join(dir, 'o.mp4'), version = spawnSync(ffmpeg!, ['-version'], { encoding: 'utf8' }).stdout.split('\n')[0]
      const moved = graphFromFile(mp4Args(clip, out, { start: 0.5, end: 2.5, width: 0, audio: false }, { ...video, color: 'sdr' }, encoder, files), join(dir, 'graph.txt'), version)
      await writeFile(join(dir, 'graph.txt'), moved.graph)
      exec(moved.args)
      expect(parseProbe(probe(out)).duration).toBeCloseTo(2, 0)
      // Output time = source time − 0.5.
      const frame = (source: number) => run(['-ss', String(source - 0.5), '-i', out, '-frames:v', '1', '-vf', 'format=rgb24', '-f', 'rawvideo', 'pipe:1'])
      const flat = (rgb: Buffer, x: number, y: number) => { const row = [0, 1, 2, 3].map(i => rgb[((y * 320) + x + i) * 3]); return Math.max(...row) - Math.min(...row) < 40 }
      const isRed = (rgb: Buffer, x: number, y: number) => rgb[(y * 320 + x) * 3] > 170 && rgb[(y * 320 + x) * 3 + 1] < 90
      // 1.5 s: halfway, the area is at x 160 (60 wide) and the sticker at x 160 (30 wide).
      let rgb = frame(1.5)
      expect(flat(rgb, 158, 140)).toBe(true); expect(flat(rgb, 60, 140)).toBe(false); expect(flat(rgb, 230, 140)).toBe(false)
      expect(isRed(rgb, 160, 50)).toBe(true); expect(isRed(rgb, 160 + 13, 50)).toBe(true); expect(isRed(rgb, 160 + 19, 50)).toBe(false); expect(isRed(rgb, 60, 50)).toBe(false)
      // 2.2 s: held at the last key (x 260), still shown.
      rgb = frame(2.2)
      expect(flat(rgb, 258, 140)).toBe(true); expect(flat(rgb, 160, 140)).toBe(false); expect(isRed(rgb, 260 + 18, 50)).toBe(true)
      // 2.45 s: after `to`, nothing is drawn.
      rgb = frame(2.45)
      expect(flat(rgb, 258, 140)).toBe(false); expect(isRed(rgb, 260, 50)).toBe(false)
      // 0.6 s: before `from`.
      rgb = frame(0.6)
      expect(flat(rgb, 58, 140)).toBe(false); expect(isRed(rgb, 60, 50)).toBe(false)
    } finally { await rm(dir, { recursive: true, force: true }) }
  }, 60_000)

  it('GIF: 잔디·벽이 화면 대부분이어도 작은 얼굴의 살색이 회색으로 죽지 않는다', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pk-gif-skin-'))
    try {
      // Grey wall over green grass with slowly moving shading and grain (hundreds of near-equal shades), and a small shaded face in the last fifth.
      const w = 240, h = 160, count = 20, face = { x: 100, y: 40, size: 14 }, clip = join(dir, 'clip.mkv'), gif = join(dir, 'o.gif')
      const raw = Buffer.alloc(w * h * 3 * count)
      let seed = 7
      for (let f = 0, at = 0; f < count; f++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++, at += 3) {
        seed = (seed * 1103515245 + 12345) % 2147483648
        const grain = (seed / 2147483648 - 0.5) * 14, shade = 1 + 0.35 * Math.sin((x + f * 5) / 45) * Math.cos(y / 30)
        const inFace = f >= 16 && x >= face.x && x < face.x + face.size && y >= face.y && y < face.y + face.size
        const base = inFace ? [168, 118, 92] : y < 100 ? [150, 149, 145] : [82, 104, 58]
        const k = inFace ? 0.75 + 0.5 * (x - face.x) / face.size : shade
        base.forEach((value, c) => { raw[at + c] = Math.max(0, Math.min(255, Math.round(value * k + (inFace ? 0 : grain)))) })
      }
      run(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-r', '10', '-i', 'pipe:0', '-pix_fmt', 'bgr0', '-c:v', 'ffv1', '-y', clip], raw)
      /** Mean colourfulness (Lab chroma) of the face in the last frame; dithering averages out. */
      const chroma = (path: string) => {
        const rgb = run(['-i', path, '-vf', `crop=${face.size}:${face.size}:${face.x}:${face.y},format=rgb24`, '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1'])
        const last = rgb.subarray(rgb.length - face.size ** 2 * 3), mean = [0, 0, 0]
        last.forEach((value, i) => { mean[i % 3] += value / face.size ** 2 })
        const lab = srgbToLab(...mean.map(Math.round) as [number, number, number])
        return Math.hypot(lab[1], lab[2])
      }
      const original = chroma(clip)
      exec(gifArgs(clip, gif, { start: 0, end: 2, width: 240, fps: 10 }, { width: w, height: h, color: 'sdr' }))
      expect(chroma(gif) / original).toBeGreaterThan(0.85)
      // The old single palette for the whole clip loses it (the reported problem).
      run(['-i', clip, '-filter_complex', 'split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle', '-y', gif])
      expect(chroma(gif) / original).toBeLessThan(0.7)
    } finally { await rm(dir, { recursive: true, force: true }) }
  }, 60_000)

  it('목표 용량 자동 맞춤 GIF: 한도 이내면 1차 유지, 초과 시 단계 축소해 한도 맞춤·초과 시 최소 결과 반환', async () => {
    const encoder = pickH264Encoder(spawnSync(ffmpeg!, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout)
    if (!encoder) return
    const dir = await mkdtemp(join(tmpdir(), 'pk-gif-cap-'))
    try {
      const clip = join(dir, 'busy.mp4')
      // High-motion colourful pattern so a 2s 480x360 GIF has meaningful size (~150-400 KB) and shrinks across steps.
      run(['-f', 'lavfi', '-i', 'testsrc2=size=480x360:rate=24:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-y', clip])
      const source = { width: 480, height: 360, color: 'sdr' as const }
      const options = { start: 0, end: 2, width: 480, fps: 15, maxSizeMB: 5 }

      // 1) Generous limit: first attempt fits directly, no adjustment metadata.
      const full = await encodeGifWithCap(ffmpeg!, clip, options, source, { tempDir: dir })
      expect(full.bytes.subarray(0, 6).toString('latin1')).toBe('GIF89a')
      expect(full.bytes.readUInt16LE(6)).toBe(480)
      expect(full.adjusted).toBeUndefined()

      // 2) Tight limit (half the first attempt): progressively reduces colors/fps/width to fit within limit.
      const tightLimit = Math.floor(full.bytes.length * 0.55)
      const capped = await encodeGifWithCap(ffmpeg!, clip, options, source, { tempDir: dir, limitBytes: tightLimit })
      expect(capped.bytes.subarray(0, 6).toString('latin1')).toBe('GIF89a')
      expect(capped.bytes.length).toBeLessThanOrEqual(tightLimit)
      expect(capped.adjusted).toBeDefined()
      expect(capped.adjusted!.withinLimit).toBe(true)
      expect(capped.adjusted!.bytes).toBe(capped.bytes.length)
      expect(capped.bytes.readUInt16LE(6)).toBe(capped.adjusted!.width)

      // 3) Impossible limit: returns smallest valid GIF with withinLimit: false.
      const tiny = await encodeGifWithCap(ffmpeg!, clip, options, source, { tempDir: dir, limitBytes: 128 })
      expect(tiny.bytes.subarray(0, 6).toString('latin1')).toBe('GIF89a')
      expect(tiny.bytes.length).toBeLessThan(full.bytes.length)
      expect(tiny.adjusted).toBeDefined()
      expect(tiny.adjusted!.withinLimit).toBe(false)
    } finally { await rm(dir, { recursive: true, force: true }) }
  }, 60_000)

  it('현재 프레임 PNG 추출: 시점 정확도, 자르기, HDR→SDR 변환, 끝 시점 보정', async () => {
    const encoder = pickH264Encoder(spawnSync(ffmpeg!, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout)
    if (!encoder) return
    const dir = await mkdtemp(join(tmpdir(), 'pk-frame-'))
    try {
      // First 1s red, next 1s blue (320x240) with GPS metadata to verify stripping.
      const clip = join(dir, 'twocolor.mp4')
      run(['-f', 'lavfi', '-i', 'color=c=red:s=320x240:r=10:d=1[a];color=c=blue:s=320x240:r=10:d=1[b];[a][b]concat=n=2:v=1:a=0',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-metadata', 'location=+37.5665+126.9780/', '-y', clip])
      const sdr = { width: 320, height: 240, color: 'sdr' as const }

      const earlyPng = await extractVideoFrameBytes(ffmpeg!, clip, 0.3, sdr)
      const early = PNG.sync.read(earlyPng)
      expect([early.width, early.height]).toEqual([320, 240])
      expect(early.data[0]).toBeGreaterThan(200); expect(early.data[2]).toBeLessThan(40)
      expect(earlyPng.toString('latin1')).not.toContain('37.5665')

      // Cropped frame at 1.5s (blue)
      const crop = { x: 40, y: 20, width: 200, height: 160 }
      const latePng = await extractVideoFrameBytes(ffmpeg!, clip, 1.5, sdr, crop)
      const late = PNG.sync.read(latePng)
      expect([late.width, late.height]).toEqual([200, 160])
      expect(late.data[2]).toBeGreaterThan(200); expect(late.data[0]).toBeLessThan(40)

      // Exact end timestamp (2.0s) still extracts the last frame cleanly.
      const endPng = await extractVideoFrameBytes(ffmpeg!, clip, 2.0, sdr)
      const endImg = PNG.sync.read(endPng)
      expect([endImg.width, endImg.height]).toEqual([320, 240])
      expect(endImg.data[2]).toBeGreaterThan(200)

      // HDR HLG clip: extracted PNG has tone-mapped meat red (bar 0).
      const hdr = join(dir, 'hlg.mkv')
      hdrClip(hdr, 'hlg')
      const hdrPng = await extractVideoFrameBytes(ffmpeg!, hdr, 0.2, { width: WIDTH, height: HEIGHT, color: 'hlg' })
      const decodedHdr = PNG.sync.read(hdrPng)
      expect([decodedHdr.width, decodedHdr.height]).toEqual([WIDTH, HEIGHT])
      const at = ((HEIGHT / 2) * WIDTH + 20) * 4
      expect(distance([decodedHdr.data[at], decodedHdr.data[at + 1], decodedHdr.data[at + 2]], COLOURS[0])).toBeLessThanOrEqual(6)
    } finally { await rm(dir, { recursive: true, force: true }) }
  }, 60_000)

  it('동영상 배속(전체 배속·부분 배속)은 MP4(자동 무음)와 GIF의 출력 길이를 정확히 맞춘다', async () => {
    const encoder = pickH264Encoder(spawnSync(ffmpeg!, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout)
    if (!encoder) return
    const dir = await mkdtemp(join(tmpdir(), 'pk-speed-'))
    try {
      const clip = join(dir, 'src.mp4')
      // 4s video with audio track so we can verify audio is stripped when speed changes.
      run(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=20:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y', clip])
      const source = { width: 320, height: 240, color: 'sdr' as const }

      // 1) Whole-clip 2x MP4: 4s -> ~2s, muted despite audio: true.
      const fastMp4 = join(dir, 'fast2x.mp4')
      exec(mp4Args(clip, fastMp4, { start: 0, end: 4, width: 0, audio: true, speed: 2 }, source, encoder))
      const fastInfo = parseProbe(probe(fastMp4))
      expect(fastInfo.duration).toBeGreaterThan(1.7)
      expect(fastInfo.duration).toBeLessThan(2.3)
      expect(fastInfo.hasAudio).toBe(false)

      // 2) Partial speed ramp MP4: 0..1s (1x=1s) + 1..3s (4x=0.5s) + 3..4s (1x=1s) -> ~2.5s, muted.
      const rampMp4 = join(dir, 'ramp.mp4')
      exec(mp4Args(clip, rampMp4, { start: 0, end: 4, width: 0, audio: true, speed: 1, speedSegments: [{ start: 1, end: 3, speed: 4 }] }, source, encoder))
      const rampInfo = parseProbe(probe(rampMp4))
      expect(rampInfo.duration).toBeGreaterThan(2.2)
      expect(rampInfo.duration).toBeLessThan(2.8)
      expect(rampInfo.hasAudio).toBe(false)

      // 3) Partial speed ramp GIF: valid GIF89a with ~2.5s output duration.
      const rampGif = await encodeGifWithCap(
        ffmpeg!,
        clip,
        { start: 0, end: 4, width: 320, fps: 10, speed: 1, speedSegments: [{ start: 1, end: 3, speed: 4 }] },
        source,
        { tempDir: dir }
      )
      expect(rampGif.bytes.subarray(0, 6).toString('latin1')).toBe('GIF89a')
      const gifPath = join(dir, 'ramp.gif')
      await writeFile(gifPath, rampGif.bytes)
      const gifInfo = parseProbe(probe(gifPath))
      expect(gifInfo.duration).toBeGreaterThan(2.1)
      expect(gifInfo.duration).toBeLessThan(2.9)
    } finally { await rm(dir, { recursive: true, force: true }) }
  }, 60_000)
})
