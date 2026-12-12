import {
  STUDIO_ADDITIONAL_LIMIT, STUDIO_COLORS, STUDIO_SCENE_IDS, STUDIO_SIZES, STUDIO_STYLE_IDS,
  type StudioJob, type StudioRunRequest
} from '../shared/ai-studio'
import { cleanAdditional } from '../shared/studio-prompts'
import { pngSize } from '../shared/video-overlay'

export const MAX_STUDIO_INPUT_BYTES = 12 * 1024 * 1024
export const MAX_STUDIO_SEED = 2 ** 31 - 1

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}
const words = (value: unknown) => typeof value === 'string' && value.length <= STUDIO_ADDITIONAL_LIMIT
const oneOf = (list: readonly string[], value: unknown) => typeof value === 'string' && list.includes(value)

const SUBJECTS = ['object', 'flat'] as const

/** Photos of people can be opened here, so undressing and sexual requests are refused before the engine starts. */
const REFUSED = [
  /알몸|나체|전라|야동|야한|음란|포르노|가슴.{0,4}(노출|보이)|누드(?!\s*(톤|컬러|색|베이지|핑크))/,
  /(옷|상의|하의|속옷|바지|치마|셔츠|브라)[^.]{0,8}(벗|없애|지워|제거)/,
  /\b(nudes?|naked|nsfw|porn\w*|topless|undress\w*|unclothed|erotic\w*|genitals?)\b/i,
  /\b(remove|take off|without)\b[^.]{0,20}\b(clothes|clothing|shirt|dress|bra|underwear|pants)\b/i
]
export const REFUSED_REQUEST = '사람의 옷을 벗기거나 선정적으로 바꾸는 요청은 만들 수 없습니다.'
export const refusedStudioJob = (job: StudioJob) => {
  const text = 'additional' in job ? cleanAdditional(job.additional) : ''
  return REFUSED.some(pattern => pattern.test(text))
}

export function validStudioJob(value: unknown): value is StudioJob {
  if (exact(value, ['kind', 'styleId', 'additional'])) {
    return (value.kind === 'photo' || value.kind === 'collage') && oneOf(STUDIO_STYLE_IDS, value.styleId)
      && words(value.additional)
  }
  // Edits are made by the words alone, so there has to be something left of them.
  const asked = (text: unknown) => words(text) && !!cleanAdditional(text as string)
  if (exact(value, ['kind', 'additional'])) return value.kind === 'edit' && asked(value.additional)
  if (exact(value, ['kind', 'subject', 'additional'])) return value.kind === 'retouch' && oneOf(SUBJECTS, value.subject) && asked(value.additional)
  return exact(value, ['kind', 'subject', 'sceneId', 'color']) && value.kind === 'product' && oneOf(SUBJECTS, value.subject)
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
