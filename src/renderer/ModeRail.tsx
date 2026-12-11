import { Fragment, useRef, type KeyboardEvent } from 'react'

export type Mode = 'photo' | 'collage' | 'gif' | 'thumb' | 'maker' | 'emoticon' | 'card' | 'illust'

export interface ModeItem {
  id: Mode
  label: string
  name: string
  group: 'photo' | 'blog'
  icon: string
}

export const MODES: readonly ModeItem[] = [
  { id: 'photo', label: '편집', name: '사진 편집', group: 'photo', icon: 'M5.5 4.5h13a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2z M7.2 9.5a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0z M4.5 17l4.3-4.3 3 2.8 2.8-2.8 4.9 4.3' },
  { id: 'collage', label: '합치기', name: '사진 합치기', group: 'photo', icon: 'M5.5 4.5h13a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2z M11.5 4.5v15 M11.5 12h9' },
  { id: 'gif', label: '동영상', name: '동영상', group: 'photo', icon: 'M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 17V7A1.5 1.5 0 0 1 5 5.5z M10 9v6l5-3z' },
  { id: 'thumb', label: '썸네일', name: '썸네일 만들기', group: 'blog', icon: 'M5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13A1.5 1.5 0 0 1 5.5 4z M4 13.5h16 M7.5 8.5h5 M7.5 16.8h9' },
  { id: 'maker', label: '스티커', name: '스티커 만들기', group: 'blog', icon: 'M6 4h12a2 2 0 0 1 2 2v8l-6 6H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M14 20v-4.5a1.5 1.5 0 0 1 1.5-1.5H20' },
  { id: 'emoticon', label: '이모티콘', name: '이모티콘 만들기', group: 'blog', icon: 'M3.5 12a8.5 8.5 0 1 0 17 0a8.5 8.5 0 1 0-17 0z M8.5 14a4 4 0 0 0 7 0 M9 9.8h.01 M15 9.8h.01' },
  { id: 'card', label: '카드', name: '요약 카드 만들기', group: 'blog', icon: 'M4.5 5.5h15a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17V7a1.5 1.5 0 0 1 1.5-1.5z M7 9.5h10 M7 13h6 M7 16h8' },
  { id: 'illust', label: '일러스트', name: '일러스트 만들기', group: 'blog', icon: 'M5 4.5h14v15H5z M7.5 16l3-4 2 2 3-3.5 2 5.5 M9 8.5h1 M15.5 6.5v3 M14 8h3' }
]

interface Props {
  mode: Mode
  isDisabled(id: Mode): boolean
  onSelect(id: Mode): void
}

export function ModeRail({ mode, isDisabled, onSelect }: Props) {
  const railRefs = useRef<Partial<Record<Mode, HTMLButtonElement | null>>>({})
  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    const jump = event.key === 'Home' ? 0 : event.key === 'End' ? MODES.length - 1 : -1
    if (!step && jump < 0) return
    event.preventDefault()
    event.stopPropagation()
    if (jump >= 0) {
      for (let i = 0; i < MODES.length; i++) {
        const next = MODES[jump === 0 ? i : MODES.length - 1 - i]
        if (!isDisabled(next.id)) { onSelect(next.id); railRefs.current[next.id]?.focus(); return }
      }
      return
    }
    const active = MODES.findIndex(item => item.id === mode)
    for (let i = 1; i <= MODES.length; i++) {
      const next = MODES[(active + step * i + MODES.length) % MODES.length]
      if (!isDisabled(next.id)) { onSelect(next.id); railRefs.current[next.id]?.focus(); return }
    }
  }

  return (
    <nav className="mode-rail" role="tablist" aria-orientation="vertical" aria-label="작업 모드" onKeyDown={handleKeyDown}>
      {MODES.map((item, index) => <Fragment key={item.id}>
        {index > 0 && item.group !== MODES[index - 1].group && <div className="rail-sep" role="separator" aria-hidden="true" />}
        <button ref={node => { railRefs.current[item.id] = node }} role="tab" aria-label={item.name} title={item.name}
          aria-selected={mode === item.id} tabIndex={mode === item.id ? 0 : -1} disabled={isDisabled(item.id)}
          onClick={() => onSelect(item.id)}>
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={item.icon} /></svg>
          <span>{item.label}</span>
        </button>
      </Fragment>)}
    </nav>
  )
}
