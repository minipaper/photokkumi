import type { Page } from '@playwright/test'

/**
 * Shared layout lint for side panels, popovers and dialogs (see docs/ui-layout.md, 7차 정리).
 * Returns human-readable problems for everything visible under `root`:
 * - radio groups / `.segmented`: items do not touch (gap > 0), keep at least 2px beside their text (not cramped), text is
 *   not clipped, items stay inside the group, the group stays inside its panel, and a `.segmented` fills whole rows;
 * - label rows (`.field-row` and the `*-range` slider rows): a text label sits on one line and its vertical center is
 *   within 2px of the control that follows it.
 */
export async function layoutProblems(page: Page, root = 'body'): Promise<string[]> {
  return page.evaluate((rootSelector) => {
    const problems: string[] = []
    const scope = document.querySelector(rootSelector)
    if (!scope) return [`${rootSelector}: not found`]
    const shown = (node: Element) => {
      const rect = node.getBoundingClientRect(), style = getComputedStyle(node)
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
    }
    const describe = (node: Element) => {
      const label = node.getAttribute('aria-label') ?? (node.textContent ?? '').trim().slice(0, 24)
      return `${node.tagName.toLowerCase()}${node.classList.length ? '.' + [...node.classList].join('.') : ''}${label ? ` "${label}"` : ''}`
    }
    const textRect = (node: Element) => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect() }
    const panelOf = (node: Element) => node.closest('aside, dialog, .settings-popover, [role=dialog]')
    const near = (value: number) => Math.round(value * 10) / 10

    for (const group of scope.querySelectorAll('[role=radiogroup], .segmented')) {
      if (!shown(group)) continue
      const box = group.getBoundingClientRect(), panel = panelOf(group)
      if (panel) {
        const area = panel.getBoundingClientRect()
        if (box.left < area.left - 0.5 || box.right > area.right + 0.5) problems.push(`${describe(group)}: overflows its panel (${near(box.left)}..${near(box.right)} vs ${near(area.left)}..${near(area.right)})`)
      }
      const radios = [...group.querySelectorAll('[role=radio]')]
      if (group.matches('.segmented')) {
        // A segmented control is one row or full-width rows; an empty cell after the last item means the column count is wrong.
        const kids = [...group.children].filter(shown).map(item => item.getBoundingClientRect())
        const right = Math.max(...kids.map(rect => rect.right)), lastTop = Math.max(...kids.map(rect => rect.top))
        const lastRow = kids.filter(rect => Math.abs(rect.top - lastTop) < 1)
        if (lastRow.length < kids.length && Math.max(...lastRow.map(rect => rect.right)) < right - 1) problems.push(`${describe(group)}: leaves an empty cell on its last row`)
      }
      const items = (radios.length ? radios : [...group.children]).filter(shown)
      const scrolls = /auto|scroll/.test(getComputedStyle(group).overflowY)
      items.forEach((item, index) => {
        const rect = item.getBoundingClientRect()
        if (rect.left < box.left - 0.5 || rect.right > box.right + 0.5 || (!scrolls && (rect.top < box.top - 0.5 || rect.bottom > box.bottom + 0.5))) problems.push(`${describe(group)}: ${describe(item)} sticks out of the group`)
        const next = items[index + 1]
        if (next) {
          const other = next.getBoundingClientRect()
          const sameLine = Math.min(rect.bottom, other.bottom) - Math.max(rect.top, other.top) > rect.height / 2
          if (sameLine && other.left - rect.right < 0.5) problems.push(`${describe(group)}: ${describe(item)} touches the next item (gap ${near(other.left - rect.right)}px)`)
        }
        // Picture tiles (characters, icons, templates) may shorten their caption on purpose; only text segments are measured.
        if ((item.textContent ?? '').trim() && !item.querySelector('img, canvas')) {
          const text = textRect(item), style = getComputedStyle(item)
          const left = text.left - rect.left - parseFloat(style.borderLeftWidth), right = rect.right - parseFloat(style.borderRightWidth) - text.right
          if (item.scrollWidth > item.clientWidth + 1 || left < -0.5 || right < -0.5) problems.push(`${describe(group)}: ${describe(item)} text is clipped`)
          else if (Math.min(left, right) < 2) problems.push(`${describe(group)}: ${describe(item)} is cramped (${near(Math.min(left, right))}px beside the text)`)
        }
      })
    }

    const controlSelector = 'input, select, textarea, button, [role=radiogroup], [role=group], .segmented'
    for (const row of scope.querySelectorAll('.field-row, .color-pair, .maker-range, .ai-range, .frame-range, .collage-range, .gif-range')) {
      if (!shown(row)) continue
      const kids = [...row.children].filter(shown)
      kids.forEach((kid, index) => {
        if (kid.matches(controlSelector) || kid.querySelector(controlSelector) || kid.matches('.slider-value') || !(kid.textContent ?? '').trim()) return
        const control = kids.slice(index + 1).find(next => next.matches(controlSelector) || next.querySelector(controlSelector))
        if (!control) return
        const label = textRect(kid), target = control.getBoundingClientRect()
        const line = parseFloat(getComputedStyle(kid).lineHeight) || parseFloat(getComputedStyle(kid).fontSize) * 1.3
        if (label.height > line * 1.5) problems.push(`${describe(row)}: label ${describe(kid)} wraps onto ${Math.round(label.height / line)} lines`)
        else if (getComputedStyle(row).display === 'grid') {
          // A label in a fixed grid column that only just fits wraps with slightly wider fonts or DPI rounding; keep 2px to spare.
          const element = kid as HTMLElement, wrap = element.style.whiteSpace
          element.style.whiteSpace = 'nowrap'
          const natural = textRect(kid).width
          element.style.whiteSpace = wrap
          const room = element.clientWidth || kid.getBoundingClientRect().width
          if (natural > room - 2) problems.push(`${describe(row)}: label ${describe(kid)} has no room (${near(natural)}px text in ${near(room)}px)`)
        }
        const diff = Math.abs((label.top + label.bottom) / 2 - (target.top + target.bottom) / 2)
        if (diff > 2) problems.push(`${describe(row)}: label ${describe(kid)} is ${near(diff)}px off the center of ${describe(control)}`)
      })
      const panel = panelOf(row)
      if (panel) {
        const area = panel.getBoundingClientRect(), box = row.getBoundingClientRect()
        if (box.left < area.left - 0.5 || box.right > area.right + 0.5) problems.push(`${describe(row)}: overflows its panel`)
      }
    }
    for (const panel of scope.querySelectorAll('aside, dialog[open], .settings-popover')) {
      if (!shown(panel) || panel.scrollWidth <= panel.clientWidth + 1) continue
      const edge = panel.getBoundingClientRect().left + panel.clientWidth
      const culprit = [...panel.querySelectorAll('*')].filter(node => shown(node) && node.getBoundingClientRect().right > edge + 1)
        .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right).pop()
      problems.push(`${describe(panel)}: scrolls sideways (${panel.scrollWidth} > ${panel.clientWidth})${culprit ? ` because of ${describe(culprit)}` : ''}`)
    }
    return problems
  }, root)
}
