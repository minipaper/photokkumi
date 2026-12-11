export const ILLUST_STYLES = [
  {
    id: 'travel_poster',
    label: '여행 포스터',
    direction:
      'Single continuous borderless hand-drawn travel poster illustration with crisp ink outlines and warm ' +
      'cel-shaded watercolor tones, in the spirit of vintage Korean travel posters.',
  },
  {
    id: 'watercolor',
    label: '수채화',
    direction:
      'Single continuous borderless soft watercolor illustration with gentle pigment blooms, light pencil ' +
      'linework and a warm, airy palette.',
  },
  {
    id: 'flat_illustration',
    label: '플랫 일러스트',
    direction:
      'Single continuous borderless flat vector-style illustration with clean shapes, minimal shading and a ' +
      'harmonious limited palette.',
  },
  {
    id: 'anime_cel',
    label: '애니메이션 셀',
    direction:
      'Single continuous borderless hand-painted Japanese animation illustration with luminous sunlit skies, ' +
      'soft cel shading, rich painterly backgrounds and nostalgic warmth.',
  },
  {
    id: 'colored_pencil',
    label: '색연필',
    direction:
      'Single continuous borderless hand-drawn colored pencil illustration on textured paper with soft layered ' +
      'strokes, gentle hatching and cozy handmade charm.',
  },
  {
    id: 'storybook_gouache',
    label: '동화 가슈아',
    direction:
      'Single continuous borderless whimsical gouache storybook illustration with soft matte brushwork, ' +
      'cozy golden lighting and charming hand-crafted details.',
  },
  {
    id: 'oil_painting',
    label: '유화',
    direction:
      'Single continuous borderless expressive impressionist oil painting with visible painterly brushstrokes, ' +
      'luminous sunlight and rich harmonious colors.',
  },
  {
    id: 'urban_sketch',
    label: '어반 스케치',
    direction:
      'Single continuous borderless expressive fountain-pen urban sketch with crisp architectural ink linework ' +
      'and light translucent watercolor washes.',
  },
  {
    id: 'ink_wash',
    label: '수묵화',
    direction:
      'Single continuous borderless delicate East Asian ink-and-wash painting with flowing brush lines, ' +
      'airy negative space and subtle mineral-pigment color washes.',
  },
  {
    id: 'retro_risograph',
    label: '레트로 리소',
    direction:
      'Single continuous borderless vintage risograph print illustration with subtle halftone grain, ' +
      'warm layered soy-ink overprints and charming editorial colors.',
  },
] as const

export type IllustStyleId = (typeof ILLUST_STYLES)[number]['id']

export interface IllustPromptRequest {
  styleId: IllustStyleId
  additional: string
}

export const ILLUST_ADDITIONAL_LIMIT = 600

const BORDERLESS_RULES =
  'No comic panels, no rectangular frames, no black box borders, no grid lines, no text or letters.'

const BACKDROP_DIRECTION = 'soft open sky, gentle clouds and natural scenery'

export function buildIllustPrompt(request: IllustPromptRequest): string {
  const style = ILLUST_STYLES.find(preset => preset.id === request.styleId)
  if (style === undefined) {
    throw new Error(`Unknown illust style: ${request.styleId}`)
  }
  const parts = [
    style.direction,
    BORDERLESS_RULES,
    'Preserve every person\'s face, clothing and pose and every landmark in their exact positions, ' +
      `while dissolving all photo edges seamlessly into one continuous landscape of ${BACKDROP_DIRECTION}.`,
  ]
  const additional = request.additional.trim().replace(/\s+/g, ' ')
  if (additional !== '') {
    parts.push(`Additional direction: ${additional}`)
  }
  return parts.join(' ')
}

export function validIllustPromptRequest(value: unknown): value is IllustPromptRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== 2 || !keys.includes('styleId') || !keys.includes('additional')) {
    return false
  }
  const styleId = record.styleId
  const additional = record.additional
  if (typeof additional !== 'string' || additional.length > ILLUST_ADDITIONAL_LIMIT) {
    return false
  }
  return ILLUST_STYLES.some(preset => preset.id === styleId)
}
