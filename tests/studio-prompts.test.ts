import { describe, expect, it } from 'vitest'
import { STUDIO_COLORS, STUDIO_SCENE_IDS, STUDIO_STYLE_IDS, type StudioJob } from '../src/shared/ai-studio'
import { STUDIO_COLOR_OPTIONS, STUDIO_SCENES, STUDIO_STYLES, buildStudioPrompt } from '../src/shared/studio-prompts'

const style = (kind: 'photo' | 'collage', styleId: (typeof STUDIO_STYLE_IDS)[number], additional = '') => buildStudioPrompt({ kind, styleId, additional })
const all: StudioJob[] = [
  ...STUDIO_STYLE_IDS.flatMap(styleId => (['photo', 'collage'] as const).map(kind => ({ kind, styleId, additional: '' }))),
  ...STUDIO_SCENE_IDS.flatMap(sceneId => (['object', 'flat'] as const).map(subject => ({ kind: 'product' as const, subject, sceneId, color: 'coral' as const })))
]

describe('AI 변환 프롬프트', () => {
  it('has Korean labels for every style, scene and colour', () => {
    expect(STUDIO_STYLES.map(item => item.id)).toEqual([...STUDIO_STYLE_IDS])
    expect(STUDIO_SCENES.map(item => item.id)).toEqual([...STUDIO_SCENE_IDS])
    expect(STUDIO_COLOR_OPTIONS.map(item => item.id)).toEqual([...STUDIO_COLORS])
    for (const { label } of [...STUDIO_STYLES, ...STUDIO_SCENES, ...STUDIO_COLOR_OPTIONS]) expect(label).toMatch(/^[가-힣 ]+$/)
  })
  it('gives every job its own plain one-line prompt', () => {
    const prompts = all.map(buildStudioPrompt)
    expect(new Set(prompts).size).toBe(all.length)
    for (const prompt of prompts) { expect(prompt).toMatch(/^[A-Za-z0-9 .,:;'-]+$/); expect(prompt).not.toMatch(/ {2}|undefined|Additional direction/) }
  })
  it('keeps the whole photo, and the collage rules, apart', () => {
    for (const id of STUDIO_STYLE_IDS) {
      expect(style('photo', id)).toContain('Redraw this entire photo in this style.')
      expect(style('collage', id)).toContain('dissolve all photo edges seamlessly')
      expect(style('collage', id)).not.toContain('Redraw this entire photo')
    }
    for (const id of ['travel_poster', 'retro_risograph'] as const) expect(style('photo', id)).toMatch(/continues past all four edges(?!.*(poster|paper margin))/)
    expect(style('photo', 'urban_sketch')).toContain('Do not add buildings or objects that are not in the photo.')
    expect(style('collage', 'urban_sketch')).not.toContain('Do not add buildings')
    expect(style('photo', 'anime_cel')).toContain('Keep the real background of the photo')
  })
  it('words the scene for the subject and colour', () => {
    const scene = (subject: 'object' | 'flat', sceneId: (typeof STUDIO_SCENE_IDS)[number], color: (typeof STUDIO_COLORS)[number] = 'coral') => buildStudioPrompt({ kind: 'product', subject, sceneId, color })
    expect(scene('object', 'solid_color', 'sage')).toContain('sage green')
    expect(scene('object', 'stone_podium')).toContain('Keep every product exactly unchanged and exactly where it is')
    expect(scene('flat', 'oak_podium')).toMatch(/book or box cover.*same cover artwork/)
    expect(scene('flat', 'oak_podium')).toContain('Straight-on front view')
    expect(scene('flat', 'linen_flatlay')).not.toMatch(/Straight-on front view|stands upright/)
  })
  it('asks for one change and keeps the rest', () => {
    const edit = buildStudioPrompt({ kind: 'edit', additional: '컵을\n"파란색"으로' }), object = buildStudioPrompt({ kind: 'retouch', subject: 'object', additional: '커피잔을 빼줘' })
    expect(edit).toContain('컵을 파란색으로. Change only what is asked. Keep everything else exactly the same')
    expect(object).toContain('커피잔을 빼줘.')
    expect(object).toContain('Keep every product exactly unchanged and exactly where it is')
    expect(buildStudioPrompt({ kind: 'retouch', subject: 'flat', additional: '커피잔을 빼줘' })).toContain('Keep the book or box cover exactly unchanged')
  })
  it('reduces the user’s words to one safe line', () => {
    expect(style('photo', 'webtoon', '  가을 "골목"\n\t따뜻한\u0000 색감\u200b <lora:x:1> ')).toMatch(/ Additional direction: 가을 골목 따뜻한 색감 lora:x:1$/)
    expect(style('photo', 'webtoon', ' \n ')).not.toContain('Additional')
  })
})
