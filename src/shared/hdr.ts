/**
 * HDR phone videos (iPhone HLG / Dolby Vision 8.4, Galaxy HDR10+ PQ) store BT.2020 colours with an HDR curve.
 * GIF, JPEG previews and our H.264 output are SDR BT.709, so ffmpeg must convert, or reds turn brown and
 * everything looks washed out. Uses only filters in every ffmpeg build (lutrgb, colorchannelmixer, blend);
 * zscale/tonemap need libzimg, which many builds lack. See docs/video.md.
 */
export type VideoColor = 'sdr' | 'hlg' | 'pq'
/** Reads the transfer curve from the video stream line of `ffmpeg -i`, e.g. `yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67)`. */
export function parseColor(stderr: string): VideoColor {
  const video = /Stream #[^\n]*Video:[^\n]*/.exec(stderr)?.[0] ?? ''
  return /arib-std-b67/.test(video) ? 'hlg' : /smpte2084/.test(video) ? 'pq' : 'sdr'
}
const v = 'val/maxval'
const y = `max(${v},1e-6)`
/** HLG inverse OETF (BT.2100): signal → scene light 0…1. */
const HLG = `clip(if(lte(${v},0.5),pow(${v},2)/3,(exp((${v}-0.55991073)/0.17883277)+0.28466892)/12),0,1)*maxval`
/** BT.2020 luminance weights; used to compute a single scalar gain per pixel so hue is preserved. */
const LUMA = ['r', 'g', 'b'].map(c => `${c}r=0.2627:${c}g=0.678:${c}b=0.0593`).join(':')
/**
 * HLG SDR-display OOTF (BT.2100, γ = 0.85 ≈ 150-nit reference): display = scene × Y^-0.15.
 * Scaled by 1/4 before the gamut matrix so linear BT.2020→709 never clips highlights, then restored before sRGB encode.
 */
const HLG_OOTF = `clip(pow(${y},-0.15)/4,0,1)*maxval`
/** PQ inverse EOTF (SMPTE ST 2084): signal → nits / 10000, kept as nits / 1000 (brighter is clipped before tone mapping). */
const PQ_N = `pow(${v},1/78.84375)`
const PQ = `clip(pow(max(${PQ_N}-0.8359375,0)/(18.8515625-18.6875*${PQ_N}),1/0.1593017578125)*10,0,1)*maxval`
/**
 * PQ luminance tone map (203-nit diffuse white, BT.2408): linear up to 75% of SDR white, smooth roll-off above.
 * Applied as a scalar Yt/Y ratio (÷5 for blend headroom) so highlights do not shift orange toward yellow.
 */
const pqYd = `(${y}*4.926)`
const pqYt = `if(lte(${pqYd},0.75),${pqYd},0.75+0.25*(1-exp(-(${pqYd}-0.75)/0.25)))`
const PQ_TONE = `clip((${pqYt})/${y}/5,0,1)*maxval`
/** Linear BT.2020 → BT.709 primaries. */
const GAMUT = 'colorchannelmixer=rr=1.6605:rg=-0.5876:rb=-0.0728:gr=-0.1246:gg=1.1329:gb=-0.0083:br=-0.0182:bg=-0.1006:bb=1.1187'
/** Restores the blend headroom scale and encodes linear BT.709 into sRGB. */
const srgb = (gain: number) => {
  const x = `clip(${v}*${gain},0,1)`
  return `if(lte(${x},0.0031308),12.92*${x},1.055*pow(${x},1/2.4)-0.055)*maxval`
}
const lut = (expr: string) => `lutrgb=r='${expr}':g='${expr}':b='${expr}'`
const lumaScale = (factor: string) => `split[hdr_c][hdr_l];[hdr_l]colorchannelmixer=${LUMA},${lut(factor)}[hdr_f];[hdr_c][hdr_f]blend=all_mode=multiply`
/**
 * Filter-graph text that turns HDR frames into SDR BT.709 RGB (16-bit), or '' for SDR. It uses the labels
 * hdr_c/hdr_l/hdr_f, so put it once per graph, in a linear chain (… ,${toneMap},…).
 */
export function toneMapFilter(color: VideoColor): string {
  if (color === 'sdr') return ''
  const rgb = 'scale=in_color_matrix=bt2020,format=gbrp16le'
  if (color === 'pq') return `${rgb},${lut(PQ)},${lumaScale(PQ_TONE)},${GAMUT},${lut(srgb(5))}`
  return `${rgb},${lut(HLG)},${lumaScale(HLG_OOTF)},${GAMUT},${lut(srgb(4))}`
}
