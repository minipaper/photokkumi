import { BUNDLED_FONTS, bundledFont } from './fonts'
import { validAssetId } from './library'
import {
  BUBBLE_STYLES, CAPTION_CANVASES, CAPTION_LIMITS, DEFAULT_CAPTION, captionLines, validCaptionText,
  type BubbleStyle, type CaptionSpec
} from './maker-extra'
import { MAX_MAKER_ITEMS, MAX_MAKER_PNG_BYTES, type MakerItem } from './sticker-maker'

/**
 * Emoticon maker ("이모티콘 만들기"):
 * - Bundled presets (read-only): author's family-character emoticons in `src/renderer/public/emoticons/`.
 * - User emoticons ("내 캐릭터"): separate userData store (`emoticons/<id>.png` + `emoticons.json`),
 *   completely isolated from the photo sticker library (`stickers/` + `library.json`).
 */
export const EMOTICON_CHARACTERS = [
  { id: 'cat', name: '엄마 고양이' },
  { id: 'lamb', name: '아들 양' },
  { id: 'raccoon', name: '아빠 너구리' },
  { id: 'cat-lamb', name: '엄마+아들' },
  { id: 'cat-raccoon', name: '엄마+아빠' },
  { id: 'family', name: '세 식구 합동' }
] as const
export type EmoticonCharacter = typeof EMOTICON_CHARACTERS[number]['id']

export const USER_EMOTICON_CHARACTERS = [
  ...EMOTICON_CHARACTERS,
  { id: 'other', name: '기타' }
] as const
export type UserEmoticonCharacter = typeof USER_EMOTICON_CHARACTERS[number]['id']
export const DEFAULT_USER_CHARACTER: UserEmoticonCharacter = 'other'

export const EMOTICON_THEMES = ['범용', '먹방', '음식요리', '리뷰', '공부', '육아', '일상'] as const
export const EMOTICON_THEME_ORDER = EMOTICON_THEMES
export type EmoticonTheme = typeof EMOTICON_THEMES[number]
export const DEFAULT_USER_THEME: EmoticonTheme = '범용'

export interface EmoticonPreset {
  id: string
  character: EmoticonCharacter
  theme: EmoticonTheme
  name: string
  file: string
  sourceFile: string
  defaultCaption?: string
  suggestedCaptions?: string[]
}

export interface EmoticonManifest {
  schemaVersion: 1
  items: EmoticonPreset[]
}

export const MAX_BUNDLED_EMOTICONS = 500
const PRESET_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const PRESET_FILE = /^[a-z0-9][a-z0-9-]{0,63}\.(png|webp)$/
// eslint-disable-next-line no-control-regex
const SAFE_SOURCE_FILE = /^[^\\/:*?"<>|\u0000-\u001f\u007f]{1,120}$/
const SHA256 = /^[0-9a-f]{64}$/
const COLOR = /^#[0-9a-f]{6}$/i
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/
const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max && !CONTROL.test(value)
export const isEmoticonCharacter = (value: unknown): value is EmoticonCharacter =>
  EMOTICON_CHARACTERS.some(item => item.id === value)
export const isUserEmoticonCharacter = (value: unknown): value is UserEmoticonCharacter =>
  USER_EMOTICON_CHARACTERS.some(item => item.id === value)
export const isEmoticonTheme = (value: unknown): value is EmoticonTheme =>
  EMOTICON_THEMES.some(theme => theme === value)
export const emoticonCharacterName = (id: UserEmoticonCharacter) =>
  USER_EMOTICON_CHARACTERS.find(item => item.id === id)?.name ?? '기타'

export function parseEmoticonManifest(value: unknown): EmoticonManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('이모티콘 프리셋 목록이 손상되었습니다.')
  const raw = value as Record<string, unknown>
  if (raw.schemaVersion !== 1 || !Array.isArray(raw.items) || raw.items.length > MAX_BUNDLED_EMOTICONS) {
    throw new Error('이모티콘 프리셋 형식이 올바르지 않습니다.')
  }
  const ids = new Set<string>()
  const files = new Set<string>()
  const items: EmoticonPreset[] = raw.items.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('이모티콘 프리셋 항목이 손상되었습니다.')
    const item = entry as Record<string, unknown>
    if (typeof item.id !== 'string' || !PRESET_ID.test(item.id) || ids.has(item.id)) throw new Error('이모티콘 프리셋 ID가 잘못되었습니다.')
    if (!isEmoticonCharacter(item.character)) throw new Error('이모티콘 캐릭터 분류가 잘못되었습니다.')
    if (!isEmoticonTheme(item.theme)) throw new Error('이모티콘 테마가 잘못되었습니다.')
    if (!isText(item.name, 40)) throw new Error('이모티콘 이름이 잘못되었습니다.')
    if (typeof item.file !== 'string' || !PRESET_FILE.test(item.file) || files.has(item.file)) throw new Error('이모티콘 파일명이 잘못되었습니다.')
    if (typeof item.sourceFile !== 'string' || !SAFE_SOURCE_FILE.test(item.sourceFile) || item.sourceFile === '.' || item.sourceFile === '..') {
      throw new Error('이모티콘 원본 파일명이 잘못되었습니다.')
    }
    let defaultCaption: string | undefined
    if (item.defaultCaption !== undefined) {
      if (!validCaptionText(item.defaultCaption)) throw new Error('이모티콘 기본 문구가 잘못되었습니다.')
      defaultCaption = item.defaultCaption
    }
    let suggestedCaptions: string[] | undefined
    if (item.suggestedCaptions !== undefined) {
      if (!Array.isArray(item.suggestedCaptions) || item.suggestedCaptions.length > 8 || !item.suggestedCaptions.every(validCaptionText)) {
        throw new Error('이모티콘 추천 문구가 잘못되었습니다.')
      }
      suggestedCaptions = [...item.suggestedCaptions]
    }
    ids.add(item.id)
    files.add(item.file)
    return {
      id: item.id,
      character: item.character,
      theme: item.theme,
      name: item.name.trim(),
      file: item.file,
      sourceFile: item.sourceFile,
      ...(defaultCaption !== undefined ? { defaultCaption } : {}),
      ...(suggestedCaptions !== undefined ? { suggestedCaptions } : {})
    }
  })
  return { schemaVersion: 1, items }
}

// ---------- User emoticon pool (내 캐릭터) ----------
export interface UserEmoticon {
  id: string
  name: string
  hash: string
  width: number
  height: number
  character: UserEmoticonCharacter
  theme: EmoticonTheme
}

export interface UserEmoticonManifest {
  schemaVersion: 2
  emoticons: UserEmoticon[]
}

export interface UserEmoticonMetadata {
  name: string
  character: UserEmoticonCharacter
  theme: EmoticonTheme
}

export interface UserEmoticonAddRequest {
  items: MakerItem[]
  character?: UserEmoticonCharacter
  theme?: EmoticonTheme
}

export interface UserEmoticonAddResult {
  emoticons: UserEmoticon[]
  importedIds: string[]
}

export const MAX_USER_EMOTICONS = 100
export const MAX_USER_EMOTICON_BYTES = 256 * 1024 * 1024
export const MAX_USER_EMOTICON_MANIFEST_BYTES = 1024 * 1024

export function parseUserEmoticonManifest(value: unknown): UserEmoticonManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('내 캐릭터 목록이 손상되었습니다.')
  const raw = value as Record<string, unknown>
  const version = raw.schemaVersion
  if ((version !== 1 && version !== 2) || !Array.isArray(raw.emoticons) || raw.emoticons.length > MAX_USER_EMOTICONS) {
    throw new Error('내 캐릭터 형식이 올바르지 않습니다.')
  }
  const expectedKeys = version === 1 ? 'hash,height,id,name,width' : 'character,hash,height,id,name,theme,width'
  const ids = new Set<string>()
  const hashes = new Set<string>()
  const emoticons: UserEmoticon[] = raw.emoticons.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('내 캐릭터 항목이 손상되었습니다.')
    const item = entry as Record<string, unknown>
    if (Object.keys(item).sort().join(',') !== expectedKeys) throw new Error('내 캐릭터 항목 구조가 잘못되었습니다.')
    if (!validAssetId(item.id) || ids.has(item.id)) throw new Error('내 캐릭터 ID가 잘못되었습니다.')
    if (!isText(item.name, 80)) throw new Error('내 캐릭터 이름이 잘못되었습니다.')
    if (typeof item.hash !== 'string' || !SHA256.test(item.hash) || hashes.has(item.hash)) throw new Error('내 캐릭터 해시가 잘못되었습니다.')
    if (!Number.isInteger(item.width) || !Number.isInteger(item.height) || (item.width as number) < 1 || (item.height as number) < 1
      || (item.width as number) > 8192 || (item.height as number) > 8192 || (item.width as number) * (item.height as number) > 4_000_000) {
      throw new Error('내 캐릭터 크기가 잘못되었습니다.')
    }
    const character = version === 1 ? DEFAULT_USER_CHARACTER : item.character
    const theme = version === 1 ? DEFAULT_USER_THEME : item.theme
    if (!isUserEmoticonCharacter(character)) throw new Error('내 캐릭터 분류가 잘못되었습니다.')
    if (!isEmoticonTheme(theme)) throw new Error('내 캐릭터 주제가 잘못되었습니다.')
    ids.add(item.id)
    hashes.add(item.hash)
    return {
      id: item.id,
      name: item.name.trim(),
      hash: item.hash,
      width: item.width as number,
      height: item.height as number,
      character,
      theme
    }
  })
  return { schemaVersion: 2, emoticons }
}

const ALLOWED_ADD_KEYS = new Set(['items', 'character', 'theme'])
export function validUserEmoticonAddRequest(value: unknown): value is UserEmoticonAddRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  const keys = Object.keys(v)
  if (!keys.includes('items') || !keys.every(key => ALLOWED_ADD_KEYS.has(key))) return false
  if (v.character !== undefined && !isUserEmoticonCharacter(v.character)) return false
  if (v.theme !== undefined && !isEmoticonTheme(v.theme)) return false
  if (!Array.isArray(v.items) || v.items.length < 1 || v.items.length > MAX_MAKER_ITEMS) return false
  return v.items.every(item => !!item && typeof item === 'object' && !Array.isArray(item)
    && Object.keys(item).sort().join(',') === 'name,png'
    && isText((item as Record<string, unknown>).name, 60)
    && (item as Record<string, unknown>).png instanceof Uint8Array
    && ((item as Record<string, unknown>).png as Uint8Array).byteLength > 0
    && ((item as Record<string, unknown>).png as Uint8Array).byteLength <= MAX_MAKER_PNG_BYTES)
}

export function validUserEmoticonMetadata(value: unknown): value is UserEmoticonMetadata {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  return Object.keys(v).sort().join(',') === 'character,name,theme'
    && isText(v.name, 80)
    && isUserEmoticonCharacter(v.character)
    && isEmoticonTheme(v.theme)
}

// ---------- Emoticon editor spec & state migration ----------
export type EmoticonSpec = CaptionSpec

export const PRESET_PREFIX = 'preset:'
export const USER_PREFIX = 'user:'

export const presetAsset = (id: string) => `${PRESET_PREFIX}${id}`
export const userAsset = (id: string) => `${USER_PREFIX}${id}`

export function parseEmoticonAsset(asset: string): { kind: 'preset'; id: string } | { kind: 'user'; id: string } | null {
  if (asset.startsWith(PRESET_PREFIX)) {
    const id = asset.slice(PRESET_PREFIX.length)
    return PRESET_ID.test(id) ? { kind: 'preset', id } : null
  }
  if (asset.startsWith(USER_PREFIX)) {
    const id = asset.slice(USER_PREFIX.length)
    return validAssetId(id) ? { kind: 'user', id } : null
  }
  return null
}

export function validEmoticonAsset(value: unknown): value is string {
  return value === '' || (typeof value === 'string' && parseEmoticonAsset(value) !== null)
}

const isColor = (value: unknown): value is string => typeof value === 'string' && COLOR.test(value)
const inRange = (value: unknown, min: number, max: number, integer = true): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value))
const isBundledFont = (value: unknown): value is string => typeof value === 'string' && !!bundledFont(value)

export const DEFAULT_EMOTICON: EmoticonSpec = { ...DEFAULT_CAPTION, asset: '' }

const EMOTICON_CHECKS: { [K in keyof EmoticonSpec]: (value: unknown) => boolean } = {
  asset: validEmoticonAsset,
  canvas: value => CAPTION_CANVASES.some(size => size === value),
  scale: value => inRange(value, ...CAPTION_LIMITS.scale, false),
  offsetX: value => inRange(value, ...CAPTION_LIMITS.offset, false),
  offsetY: value => inRange(value, ...CAPTION_LIMITS.offset, false),
  border: value => inRange(value, ...CAPTION_LIMITS.border),
  text: validCaptionText,
  font: isBundledFont,
  textSize: value => inRange(value, ...CAPTION_LIMITS.textSize),
  textColor: isColor,
  outline: value => typeof value === 'boolean',
  outlineWidth: value => inRange(value, ...CAPTION_LIMITS.outlineWidth),
  rotation: value => inRange(value, ...CAPTION_LIMITS.rotation),
  x: value => inRange(value, 0, 1, false),
  y: value => inRange(value, 0, 1, false),
  bubble: value => BUBBLE_STYLES.some(style => style.id === value as BubbleStyle),
  bubbleColor: isColor
}

export function validEmoticonSpec(value: unknown): value is EmoticonSpec {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  return Object.keys(v).sort().join(',') === Object.keys(EMOTICON_CHECKS).sort().join(',')
    && Object.entries(EMOTICON_CHECKS).every(([key, check]) => check(v[key]))
}

/** Migrates saved or legacy caption state into a valid EmoticonSpec (unknown photo-library UUIDs reset to ''). */
export function migrateEmoticonSpec(value: unknown): EmoticonSpec {
  const result = { ...DEFAULT_EMOTICON }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result
  const v = value as Record<string, unknown>
  for (const key of Object.keys(EMOTICON_CHECKS) as (keyof EmoticonSpec)[]) {
    if (EMOTICON_CHECKS[key](v[key as string])) {
      ;(result as Record<string, unknown>)[key] = v[key as string]
    }
  }
  return result
}

/** Extracts legacy `pk.makerExtra.caption` settings when moving 캐릭터 문구 to the new mode. */
export function migrateLegacyMakerCaption(makerExtra: unknown): EmoticonSpec | null {
  if (!makerExtra || typeof makerExtra !== 'object' || Array.isArray(makerExtra)) return null
  const caption = (makerExtra as Record<string, unknown>).caption
  if (!caption || typeof caption !== 'object' || Array.isArray(caption)) return null
  return migrateEmoticonSpec(caption)
}

export interface MyEmoticon {
  id: string
  spec: EmoticonSpec
}

export const MAX_MY_EMOTICONS = 30

export function validMyEmoticon(value: unknown): value is MyEmoticon {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  return Object.keys(v).sort().join(',') === 'id,spec'
    && typeof v.id === 'string' && v.id.length >= 1 && v.id.length <= 64
    && validEmoticonSpec(v.spec)
}

export function parseMyEmoticons(value: unknown): MyEmoticon[] {
  if (!Array.isArray(value)) return []
  return value.filter(validMyEmoticon).slice(0, MAX_MY_EMOTICONS)
}

export function emoticonName(spec: EmoticonSpec, assetName = '') {
  const text = captionLines(spec.text).filter(Boolean).join(' ').replace(/\s+/g, ' ')
  return (text || assetName.trim() || '이모티콘').slice(0, 40)
}

export const emoticonFonts = () => BUNDLED_FONTS

// ---------- Emoticon output size & premultiplied-alpha resampling ----------
export const EMOTICON_OUTPUT_PRESETS = [100, 120, 160, 240, 400, 600] as const
export const EMOTICON_OUTPUT_MIN = 40
export const EMOTICON_OUTPUT_MAX = 800
export const DEFAULT_EMOTICON_OUTPUT_SIZE = 120

export function validEmoticonOutputSize(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isFinite(value)
    && Number.isInteger(value)
    && value >= EMOTICON_OUTPUT_MIN
    && value <= EMOTICON_OUTPUT_MAX
}

export function clampEmoticonOutputSize(value: number, fallback = DEFAULT_EMOTICON_OUTPUT_SIZE): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(EMOTICON_OUTPUT_MAX, Math.max(EMOTICON_OUTPUT_MIN, Math.round(value)))
}

export interface EmoticonRgba {
  data: Uint8ClampedArray
  width: number
  height: number
}

/**
 * Resamples an RGBA buffer in premultiplied-alpha space using exact area averaging when downscaling
 * (and bilinear interpolation when upscaling). Premultiplying prevents dark fringes around transparent
 * edges and keeps transparent corners at alpha 0.
 */
export function resampleRgbaPremul(source: EmoticonRgba, targetWidth: number, targetHeight: number): EmoticonRgba {
  const srcW = source.width
  const srcH = source.height
  const dstW = Math.max(1, Math.round(targetWidth))
  const dstH = Math.max(1, Math.round(targetHeight))
  if (srcW === dstW && srcH === dstH) {
    return { data: new Uint8ClampedArray(source.data), width: dstW, height: dstH }
  }

  const horiz = new Float32Array(dstW * srcH * 4)
  const src = source.data
  if (dstW < srcW) {
    const scale = srcW / dstW
    for (let x = 0; x < dstW; x++) {
      const x0 = x * scale
      const x1 = (x + 1) * scale
      const sStart = Math.floor(x0)
      const sEnd = Math.min(srcW - 1, Math.ceil(x1) - 1)
      const invW = 1 / (x1 - x0)
      for (let y = 0; y < srcH; y++) {
        let r = 0, g = 0, b = 0, a = 0
        const rowOffset = y * srcW * 4
        for (let sx = sStart; sx <= sEnd; sx++) {
          const w = (Math.min(x1, sx + 1) - Math.max(x0, sx)) * invW
          const p = rowOffset + sx * 4
          const wa = w * (src[p + 3] / 255)
          r += src[p] * wa
          g += src[p + 1] * wa
          b += src[p + 2] * wa
          a += wa
        }
        const out = (y * dstW + x) * 4
        horiz[out] = r
        horiz[out + 1] = g
        horiz[out + 2] = b
        horiz[out + 3] = a
      }
    }
  } else {
    for (let x = 0; x < dstW; x++) {
      const pos = dstW === srcW ? x : ((x + 0.5) * srcW) / dstW - 0.5
      const s0 = Math.max(0, Math.min(srcW - 1, Math.floor(pos)))
      const s1 = Math.max(0, Math.min(srcW - 1, s0 + 1))
      const t = Math.max(0, Math.min(1, pos - s0))
      const w0 = 1 - t
      const w1 = t
      for (let y = 0; y < srcH; y++) {
        const p0 = (y * srcW + s0) * 4
        const p1 = (y * srcW + s1) * 4
        const a0 = (src[p0 + 3] / 255) * w0
        const a1 = (src[p1 + 3] / 255) * w1
        const out = (y * dstW + x) * 4
        horiz[out] = src[p0] * a0 + src[p1] * a1
        horiz[out + 1] = src[p0 + 1] * a0 + src[p1 + 1] * a1
        horiz[out + 2] = src[p0 + 2] * a0 + src[p1 + 2] * a1
        horiz[out + 3] = a0 + a1
      }
    }
  }

  const out = new Uint8ClampedArray(dstW * dstH * 4)
  if (dstH < srcH) {
    const scale = srcH / dstH
    for (let y = 0; y < dstH; y++) {
      const y0 = y * scale
      const y1 = (y + 1) * scale
      const sStart = Math.floor(y0)
      const sEnd = Math.min(srcH - 1, Math.ceil(y1) - 1)
      const invH = 1 / (y1 - y0)
      for (let x = 0; x < dstW; x++) {
        let r = 0, g = 0, b = 0, a = 0
        for (let sy = sStart; sy <= sEnd; sy++) {
          const w = (Math.min(y1, sy + 1) - Math.max(y0, sy)) * invH
          const p = (sy * dstW + x) * 4
          r += horiz[p] * w
          g += horiz[p + 1] * w
          b += horiz[p + 2] * w
          a += horiz[p + 3] * w
        }
        const dp = (y * dstW + x) * 4
        const alpha = Math.round(a * 255)
        if (alpha <= 0 || a <= 0) {
          out[dp] = 0; out[dp + 1] = 0; out[dp + 2] = 0; out[dp + 3] = 0
        } else {
          out[dp] = Math.round(r / a)
          out[dp + 1] = Math.round(g / a)
          out[dp + 2] = Math.round(b / a)
          out[dp + 3] = alpha
        }
      }
    }
  } else {
    for (let y = 0; y < dstH; y++) {
      const pos = dstH === srcH ? y : ((y + 0.5) * srcH) / dstH - 0.5
      const s0 = Math.max(0, Math.min(srcH - 1, Math.floor(pos)))
      const s1 = Math.max(0, Math.min(srcH - 1, s0 + 1))
      const t = Math.max(0, Math.min(1, pos - s0))
      const w0 = 1 - t
      const w1 = t
      for (let x = 0; x < dstW; x++) {
        const p0 = (s0 * dstW + x) * 4
        const p1 = (s1 * dstW + x) * 4
        const r = horiz[p0] * w0 + horiz[p1] * w1
        const g = horiz[p0 + 1] * w0 + horiz[p1 + 1] * w1
        const b = horiz[p0 + 2] * w0 + horiz[p1 + 2] * w1
        const a = horiz[p0 + 3] * w0 + horiz[p1 + 3] * w1
        const dp = (y * dstW + x) * 4
        const alpha = Math.round(a * 255)
        if (alpha <= 0 || a <= 0) {
          out[dp] = 0; out[dp + 1] = 0; out[dp + 2] = 0; out[dp + 3] = 0
        } else {
          out[dp] = Math.round(r / a)
          out[dp + 1] = Math.round(g / a)
          out[dp + 2] = Math.round(b / a)
          out[dp + 3] = alpha
        }
      }
    }
  }

  return { data: out, width: dstW, height: dstH }
}
