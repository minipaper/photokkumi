import type { StudioColor, StudioSceneId, StudioStyleId } from './ai-studio'

export const STUDIO_STYLE_LABELS: Record<StudioStyleId, string> = {
  travel_poster: '여행 포스터', watercolor: '수채화', flat_illustration: '플랫 일러스트', anime_cel: '애니메이션 셀', colored_pencil: '색연필',
  storybook_gouache: '동화 가슈아', oil_painting: '유화', urban_sketch: '어반 스케치', ink_wash: '수묵화', retro_risograph: '레트로 리소',
  webtoon: '웹툰', papercut: '종이 공예', pixel_art: '픽셀아트', line_drawing: '라인 드로잉', pop_art: '팝아트'
}
export const STUDIO_SCENE_LABELS: Record<StudioSceneId, string> = {
  stone_podium: '돌 받침대', oak_podium: '나무 받침대', white_studio: '흰 스튜디오', dark_gloss: '검은 유광', solid_color: '단색 배경', water: '물결', linen_flatlay: '린넨 플랫레이'
}
export const STUDIO_COLOR_LABELS: Record<StudioColor, { label: string; swatch: string }> = {
  coral: { label: '코랄', swatch: '#f0796a' }, sky: { label: '하늘', swatch: '#9fcdea' }, yellow: { label: '노랑', swatch: '#f5cf54' }, sage: { label: '세이지', swatch: '#a9bd9d' }
}
