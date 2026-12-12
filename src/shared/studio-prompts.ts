import { STUDIO_COLORS, STUDIO_SCENE_IDS, STUDIO_STYLE_IDS, type StudioColor, type StudioJob, type StudioSceneId, type StudioStyleId } from './ai-studio'

/** Korean labels for the renderer and the English prompts only main builds. The wording was tested on FLUX.2 Klein 4B; see docs/illust-collage-plan.md. */
const STYLE_PRESETS: Record<StudioStyleId, { label: string; direction: string; photo?: string }> = {
  travel_poster: {
    label: '여행 포스터',
    direction: 'Hand-drawn travel illustration with crisp ink outlines and warm cel-shaded watercolor tones in a nostalgic retro palette. The painted scene continues past all four edges of the image.'
  },
  watercolor: {
    label: '수채화',
    direction: 'Hand-painted watercolor illustration with clear medium-strength colors, soft transparent washes, gentle pigment blooms, loose simplified shapes, light pencil outlines and natural skin tones on white paper.'
  },
  flat_illustration: {
    label: '플랫 일러스트',
    direction: 'Single continuous borderless flat vector-style illustration with clean shapes, minimal shading and a harmonious limited palette.'
  },
  anime_cel: {
    label: '애니메이션 셀',
    direction: 'Single continuous borderless hand-painted Japanese animation illustration with luminous sunlit skies, soft cel shading, rich painterly backgrounds and nostalgic warmth.',
    photo: 'Keep the real background of the photo: the same place, walls, plants and light, and do not replace it with sky or other scenery.'
  },
  colored_pencil: {
    label: '색연필',
    direction: 'Hand-drawn colored pencil illustration with medium-strength warm colors, soft layered strokes, simplified shapes, clean pencil outlines and natural smooth skin tones on cream paper.'
  },
  storybook_gouache: {
    label: '동화 가슈아',
    direction: 'Single continuous borderless whimsical gouache storybook illustration with soft matte brushwork, cozy golden lighting and charming hand-crafted details.'
  },
  oil_painting: {
    label: '유화',
    direction: 'Single continuous borderless expressive impressionist oil painting with visible painterly brushstrokes, luminous sunlight and rich harmonious colors.'
  },
  urban_sketch: {
    label: '어반 스케치',
    direction: 'Single continuous borderless expressive fountain-pen urban sketch with crisp architectural ink linework and light translucent watercolor washes.',
    photo: 'Do not add buildings or objects that are not in the photo.'
  },
  ink_wash: {
    label: '수묵화',
    direction: 'Single continuous borderless delicate East Asian ink-and-wash painting with flowing brush lines, airy negative space and subtle mineral-pigment color washes.'
  },
  retro_risograph: {
    label: '레트로 리소',
    direction: 'Retro risograph-style illustration with subtle halftone grain, warm layered soy-ink overprints and charming editorial colors. The printed scene continues past all four edges of the image.'
  },
  webtoon: {
    label: '웹툰',
    direction: 'Modern Korean webtoon illustration with clean thin line art, smooth gradient cel shading, bright fresh colors and glossy highlights.'
  },
  papercut: {
    label: '종이 공예',
    direction: 'Layered paper cut-out art made of colored paper sheets with crisp cut edges, visible paper texture and soft drop shadows between layers.'
  },
  pixel_art: {
    label: '픽셀아트',
    direction: 'Detailed 16-bit pixel art with clean visible square pixels, limited vibrant palette and crisp dithering shading.'
  },
  line_drawing: {
    label: '라인 드로잉',
    direction: 'Minimal single-weight black ink line drawing on clean white paper with one soft accent color, elegant simple contours and no shading.'
  },
  pop_art: {
    label: '팝아트',
    direction: 'Bold retro pop art print with thick black outlines, flat bright primary colors and halftone dot shading.'
  }
}

const PHOTO_RULES = 'Redraw this entire photo in this style. Keep the exact same composition, framing, people, faces, expressions, clothing and objects in their original positions and natural colors. '
  + 'The artwork fills the whole canvas edge to edge. No frames, no borders, no added text or letters.'
const COLLAGE_RULES = 'The painting covers the whole canvas to all four edges. No comic panels, no rectangular frames, no black box borders, no grid lines, no text or letters. '
  + 'Keep every single element of the input, each person, dish, cup, object and landmark, complete, at the same size and in its exact position, with the same face, clothing and pose. Remove nothing. '
  + 'Only the empty background changes: dissolve all photo edges seamlessly into one continuous landscape of soft open sky, gentle clouds and natural scenery.'

const COLOR_PRESETS: Record<StudioColor, { label: string; name: string }> = {
  coral: { label: '코랄', name: 'coral pink' },
  sky: { label: '하늘', name: 'sky blue' },
  yellow: { label: '노랑', name: 'sunny yellow' },
  sage: { label: '세이지', name: 'sage green' }
}
const SKETCH = 'Turn the rough background sketch into'
/** For scenes whose sketch is only a plain gray backdrop. */
const PLAIN = 'Replace the plain gray background with'
const PODIUM_LIGHT = 'the wall becomes a warm beige seamless backdrop with soft window light and gentle leaf shadows.'
/** `subject` is how the prompt names what stands in the scene. */
const SCENE_PRESETS: Record<StudioSceneId, { label: string; topDown?: boolean; text(subject: string, color: string): string }> = {
  stone_podium: {
    label: '돌 받침대',
    text: subject => `${SKETCH} a photorealistic professional advertising set: the flat disc under the ${subject} becomes a round beige travertine stone podium in the same place, ${PODIUM_LIGHT}`
  },
  oak_podium: {
    label: '나무 받침대',
    text: subject => `${SKETCH} a photorealistic minimal set: the flat disc under the ${subject} becomes a round light oak wood podium in the same place, ${PODIUM_LIGHT}`
  },
  white_studio: { label: '흰 스튜디오', text: subject => `${PLAIN} an empty seamless white studio sweep: only the ${subject} in soft diffused softbox light with a soft natural shadow, nothing else beside it.` },
  dark_gloss: {
    label: '검은 유광',
    text: subject => `${PLAIN} an empty luxury dark charcoal studio: only the ${subject} on a glossy black surface with its soft reflection straight below it, warm golden rim light and a soft glow behind, nothing else beside it.`
  },
  solid_color: { label: '단색 배경', text: (_subject, color) => `${PLAIN} a bold ${color} seamless studio backdrop and surface, crisp hard sunlight and a long graphic shadow.` },
  water: {
    label: '물결',
    text: () => `${PLAIN} a fresh advertising set: shallow clear rippling water around the base, pale blue seamless backdrop, water droplets and bright sunlight caustics.`
  },
  linen_flatlay: {
    label: '린넨 플랫레이', topDown: true,
    text: subject => `Straight top-down flat lay photo: the ${subject} lies flat on softly wrinkled natural linen fabric. Around the edges of the frame place a cup of coffee, reading glasses and small dried flowers, not touching the ${subject}. Soft daylight and a realistic soft shadow around the ${subject}.`
  }
}
const OBJECT_RULES = 'Keep every product exactly unchanged and exactly where it is: same number of products, same shape, color, label, size, position and angle. Realistic contact shadow. '
  + 'Photorealistic high-end commercial advertising photography, sharp focus. No added text, no people, no extra products.'
const FLAT_UPRIGHT = 'The book or box stands upright with a realistic contact shadow. Straight-on front view at eye level, the front cover is parallel to the camera and not rotated. '
const FLAT_RULES = 'Keep the book or box cover exactly unchanged and exactly where it is: same cover artwork, same text, same size, position and angle. '
  + 'Photorealistic high-end editorial product photography, sharp focus on the cover. No people, no added text, no other covers with readable text.'

export const STUDIO_STYLES: readonly { id: StudioStyleId; label: string }[] = STUDIO_STYLE_IDS.map(id => ({ id, label: STYLE_PRESETS[id].label }))
export const STUDIO_SCENES: readonly { id: StudioSceneId; label: string }[] = STUDIO_SCENE_IDS.map(id => ({ id, label: SCENE_PRESETS[id].label }))
export const STUDIO_COLOR_OPTIONS: readonly { id: StudioColor; label: string }[] = STUDIO_COLORS.map(id => ({ id, label: COLOR_PRESETS[id].label }))

/** The user's own words, reduced to one plain line. Quotes and the engine's `<lora:…>` syntax are dropped too. */
export function cleanAdditional(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}"<>]/gu, '').replace(/ +/g, ' ').trim()
}

export function buildStudioPrompt(job: StudioJob): string {
  if (job.kind === 'product') {
    const scene = SCENE_PRESETS[job.sceneId], flat = job.subject === 'flat'
    const text = scene.text(flat ? 'book or box' : 'product', COLOR_PRESETS[job.color].name)
    return `${text} ${flat ? (scene.topDown ? '' : FLAT_UPRIGHT) + FLAT_RULES : OBJECT_RULES}`
  }
  const style = STYLE_PRESETS[job.styleId], additional = cleanAdditional(job.additional)
  return [
    style.direction,
    ...(job.kind === 'photo' ? [PHOTO_RULES, ...(style.photo ? [style.photo] : [])] : [COLLAGE_RULES]),
    ...(additional ? [`Additional direction: ${additional}`] : [])
  ].join(' ')
}
