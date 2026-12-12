import {
  STUDIO_ADDITIONAL_LIMIT, STUDIO_COLORS, STUDIO_SCENE_IDS, STUDIO_SIZES, STUDIO_STYLE_IDS,
  type StudioJob, type StudioRunRequest
} from '../shared/ai-studio'
import { pngSize } from '../shared/video-overlay'

export const MAX_STUDIO_INPUT_BYTES = 12 * 1024 * 1024
export const MAX_STUDIO_SEED = 2 ** 31 - 1

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}
const oneOf = (list: readonly string[], value: unknown) => typeof value === 'string' && list.includes(value)

export function validStudioJob(value: unknown): value is StudioJob {
  if (exact(value, ['kind', 'styleId', 'additional'])) {
    return (value.kind === 'photo' || value.kind === 'collage') && oneOf(STUDIO_STYLE_IDS, value.styleId)
      && typeof value.additional === 'string' && value.additional.length <= STUDIO_ADDITIONAL_LIMIT
  }
  return exact(value, ['kind', 'subject', 'sceneId', 'color']) && value.kind === 'product' && (value.subject === 'object' || value.subject === 'flat')
    && oneOf(STUDIO_SCENE_IDS, value.sceneId) && oneOf(STUDIO_COLORS, value.color)
}

export function validStudioRunRequest(value: unknown): value is StudioRunRequest {
  if (!exact(value, ['job', 'ratio', 'seed', 'png']) || !validStudioJob(value.job)) return false
  if (typeof value.ratio !== 'string' || !Object.hasOwn(STUDIO_SIZES, value.ratio)) return false
  if (!Number.isInteger(value.seed) || (value.seed as number) < 0 || (value.seed as number) > MAX_STUDIO_SEED) return false
  if (!(value.png instanceof ArrayBuffer) || value.png.byteLength > MAX_STUDIO_INPUT_BYTES) return false
  const size = pngSize(new Uint8Array(value.png)), expected = STUDIO_SIZES[value.ratio as StudioRunRequest['ratio']]
  return !!size && size.width === expected.width && size.height === expected.height
}
