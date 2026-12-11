import { describe, expect, it } from 'vitest'
import {
  BADGE_COLORS, BADGE_TEMPLATES, badgeBox, badgeText, clampBadge, defaultBadge, formatBadgeDate, hasBadgeText, moveBadge
} from '../src/shared/illust-badge'

describe('일러스트 타이틀 배지', () => {
  const portrait = { width: 1200, height: 1600 }

  it('provides the four templates and six ink colors and starts with an empty title', () => {
    expect(BADGE_TEMPLATES.map(template => template.id)).toEqual(['stamp', 'shield', 'ribbon', 'minimal'])
    expect(BADGE_COLORS).toHaveLength(6)
    expect(hasBadgeText(defaultBadge())).toBe(false)
    expect(hasBadgeText({ ...defaultBadge(), subtitle: ' 포토꾸미 ' })).toBe(true)
    expect(hasBadgeText({ ...defaultBadge(), date: '2024-02-29' })).toBe(true)
    expect(hasBadgeText({ ...defaultBadge(), date: '1900-02-29' })).toBe(false)
  })

  it('uses the short side as the size reference and clamps a dragged badge entirely inside the image', () => {
    expect(badgeBox(defaultBadge(), portrait)).toEqual({ cx: 600, cy: 1360, width: 360, height: 360 })
    for (const { id: template } of BADGE_TEMPLATES) {
      const config = clampBadge({ ...defaultBadge(), template, scale: 100 }, portrait)
      const moved = moveBadge(config, portrait, 4000, -4000)
      const box = badgeBox(moved, portrait)
      expect(box.cx + box.width / 2).toBeCloseTo(1200)
      expect(box.cy - box.height / 2).toBeCloseTo(0)
      expect(box.cx - box.width / 2).toBeGreaterThanOrEqual(-0.001)
    }
  })

  it('fits long Korean titles and displays a date without changing the input date value', () => {
    const config = { ...defaultBadge(), template: 'ribbon' as const, title: '일러스트 콜라주 한글 제목이 길어질 때',
      subtitle: '포토꾸미', date: '2026-12-12' }
    const box = badgeBox(config, portrait)
    const measure = (text: string, size: number) => text.length * size
    const lines = badgeText(config, box, measure)
    expect(lines.map(line => line.text)).toEqual([config.title, '포토꾸미 · 2026.12.12'])
    expect(lines[0].size).toBeLessThan(box.height * 0.28)
    expect(measure(lines[0].text, lines[0].size)).toBeLessThanOrEqual(box.width * 0.72)
    expect(lines[0].y).toBeLessThan(lines[1].y)
    expect(formatBadgeDate('2026-02-30')).toBe('')
  })
})
