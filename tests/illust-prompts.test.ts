import { describe, expect, it } from 'vitest'
import { buildIllustPrompt, ILLUST_STYLES, validIllustPromptRequest } from '../src/shared/illust-prompts'

describe('일러스트 스타일 프롬프트', () => {
  it('gives every preset a distinct direction and keeps the collage constraints', () => {
    expect(ILLUST_STYLES.map(style => style.id)).toEqual([
      'travel_poster', 'watercolor', 'flat_illustration', 'anime_cel', 'colored_pencil',
      'storybook_gouache', 'oil_painting', 'urban_sketch', 'ink_wash', 'retro_risograph'
    ])
    const prompts = ILLUST_STYLES.map(({ id }) => buildIllustPrompt({ styleId: id, additional: '' }))
    expect(new Set(prompts).size).toBe(10)
    expect(prompts[1]).toMatch(/soft watercolor/i)
    for (const prompt of prompts) {
      expect(prompt).toContain('No comic panels, no rectangular frames, no black box borders, no grid lines, no text or letters.')
      expect(prompt).toContain('their exact positions')
      expect(prompt).not.toContain('Additional direction:')
    }
  })

  it('normalizes whitespace without changing the user’s Korean wording', () => {
    const prompt = buildIllustPrompt({ styleId: 'ink_wash', additional: '  가을 골목\n  따뜻한 색감\t  ' })
    expect(prompt).toMatch(/Additional direction: 가을 골목 따뜻한 색감$/)
  })

  it('only accepts known presets, bounded text and the documented request fields', () => {
    expect(validIllustPromptRequest({ styleId: 'ink_wash', additional: '가'.repeat(600) })).toBe(true)
    expect(validIllustPromptRequest({ styleId: 'unknown', additional: '' })).toBe(false)
    expect(validIllustPromptRequest({ styleId: 'ink_wash', additional: 'x'.repeat(601) })).toBe(false)
    expect(validIllustPromptRequest({ styleId: 'ink_wash', additional: '', path: 'unused' })).toBe(false)
    expect(validIllustPromptRequest({ styleId: 'ink_wash', additional: [] })).toBe(false)
  })
})
