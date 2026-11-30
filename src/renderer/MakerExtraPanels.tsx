import { useEffect, useRef, type ReactNode } from 'react'
import { CATEGORY_LABELS, type FontCategory } from '../shared/fonts'
import {
  DIVIDER_ICONS, DIVIDER_LIMITS, DIVIDER_PRESETS, DIVIDER_TEXTS, MAX_DIVIDER_TEXT, extraFonts,
  type DividerIcon, type DividerSpec
} from '../shared/maker-extra'
import { drawDividerIcon } from './maker-extra-draw'
import { previewFamily } from './text'
import { ColorField } from './TextPanel'

/** Controls for 구분선 and shared range/font inputs reused by 이모티콘 만들기. */
export function Range({ label, value, min, max, step = 1, unit = '', disabled, format, onChange }: {
  label: string; value: number; min: number; max: number; step?: number; unit?: string; disabled: boolean; format?(value: number): string; onChange(value: number): void
}) {
  return <label className="maker-range"><span>{label}</span>
    <input type="range" aria-label={label} min={min} max={max} step={step} value={value} disabled={disabled}
      onChange={e => { if (Number.isFinite(e.target.valueAsNumber)) onChange(e.target.valueAsNumber) }} />
    <span className="slider-value" aria-hidden="true">{format ? format(value) : value}{unit}</span>
  </label>
}
/** App-bundled fonts only, read from the list (fonts added to the app show up here by themselves). */
export function FontSelect({ label, value, disabled, onChange }: { label: string; value: string; disabled: boolean; onChange(value: string): void }) {
  const fonts = extraFonts()
  return <label>글꼴<select aria-label={label} disabled={disabled} value={value} style={{ fontFamily: previewFamily(value) }} onChange={e => onChange(e.target.value)}>
    {(Object.keys(CATEGORY_LABELS) as FontCategory[]).filter(category => fonts.some(font => font.category === category)).map(category =>
      <optgroup key={category} label={CATEGORY_LABELS[category]}>
        {fonts.filter(font => font.category === category).map(font => <option key={font.id} value={font.id}>{font.name}</option>)}
      </optgroup>)}
  </select></label>
}
function IconSwatch({ icon, color, point, outline }: { icon: DividerIcon; color: string; point: string; outline: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const node = canvas.current, context = node?.getContext('2d')
    if (!node || !context) return
    const ratio = window.devicePixelRatio || 1
    node.width = node.height = Math.round(28 * ratio)
    context.clearRect(0, 0, node.width, node.height)
    drawDividerIcon(context, icon, node.width / 2, node.height / 2, node.width * 0.4, color, point, outline)
  }, [icon, color, point, outline])
  return <canvas ref={canvas} width={28} height={28} aria-hidden="true" />
}

export type DividerTab = 'shape' | 'text'
export function DividerPanel({ tab, spec, busy, onChange, presetCard }: {
  tab: DividerTab; spec: DividerSpec; busy: boolean; onChange(patch: Partial<DividerSpec>): void
  /** Draws a preset as a card (the same rendering as the preview). */
  presetCard(patch: Partial<DividerSpec>, label: string, onClick: () => void): ReactNode
}) {
  if (tab === 'shape') return <section className="maker-panel maker-fields" aria-label="구분선 모양">
    <div className="maker-grid one" aria-label="구분선 빠른 선택">
      {DIVIDER_PRESETS.map(item => <div key={item.id}>{presetCard(item.patch, `구분선 프리셋: ${item.name}`, () => onChange(item.patch))}</div>)}
    </div>
    <div className="divider-icons" role="radiogroup" aria-label="구분선 아이콘">
      {DIVIDER_ICONS.map(icon => <button key={icon.id} role="radio" aria-checked={spec.icon === icon.id} aria-label={`구분선 아이콘: ${icon.name}`} title={`${icon.name} (기본 색으로)`} disabled={busy}
        onClick={() => onChange({ icon: icon.id, color: icon.color, point: icon.point })}><IconSwatch icon={icon.id} color={icon.color} point={icon.point} outline={spec.outline} /></button>)}
    </div>
    <Range label="아이콘 개수" value={spec.count} min={DIVIDER_LIMITS.count[0]} max={DIVIDER_LIMITS.count[1]} disabled={busy} unit="개" onChange={count => onChange({ count })} />
    <Range label="아이콘 크기" value={spec.size} min={DIVIDER_LIMITS.size[0]} max={DIVIDER_LIMITS.size[1]} disabled={busy} unit="px" onChange={size => onChange({ size })} />
    <Range label="간격" value={spec.gap} min={DIVIDER_LIMITS.gap[0]} max={DIVIDER_LIMITS.gap[1]} disabled={busy} unit="px" onChange={gap => onChange({ gap })} />
    <Range label="전체 너비" value={spec.width} min={DIVIDER_LIMITS.width[0]} max={DIVIDER_LIMITS.width[1]} step={10} disabled={busy} unit="px" onChange={width => onChange({ width })} />
    {/* Each label stays with its swatch when the row wraps (wider Windows fonts, narrow window). */}
    <div className="field-row"><span className="color-pair"><span>주 색</span><ColorField label="구분선 주 색" value={spec.color} disabled={busy} onLive={color => onChange({ color })} onCommit={() => undefined} /></span>
      <span className="color-pair"><span>포인트</span><ColorField label="구분선 포인트 색" value={spec.point} disabled={busy} onLive={point => onChange({ point })} onCommit={() => undefined} /></span>
      <span className="color-pair"><span>테두리</span><ColorField label="구분선 테두리 색" value={spec.outline} disabled={busy} onLive={outline => onChange({ outline })} onCommit={() => undefined} /></span></div>
    <p className="hint">아이콘을 고르면 어울리는 기본 색이 들어갑니다. 줄이 너비보다 길면 전체를 조금 줄여 맞춥니다.</p>
  </section>
  return <section className="maker-panel maker-fields" aria-label="구분선 글자">
    <label><span className="field-head">가운데 글자 <small>비우면 아이콘만</small></span>
      <input aria-label="구분선 가운데 글자" maxLength={MAX_DIVIDER_TEXT} value={spec.text} disabled={busy} placeholder="예: 오늘의 레시피" onChange={e => onChange({ text: e.target.value })} /></label>
    <div className="maker-chips" aria-label="자주 쓰는 글자">
      {DIVIDER_TEXTS.map(text => <button key={text} disabled={busy} aria-pressed={spec.text === text} onClick={() => onChange({ text })}>{text}</button>)}
      <button disabled={busy || !spec.text} onClick={() => onChange({ text: '' })}>글자 없음</button>
    </div>
    <FontSelect label="구분선 글꼴" value={spec.font} disabled={busy} onChange={font => onChange({ font })} />
    <Range label="글자 크기" value={spec.textSize} min={DIVIDER_LIMITS.textSize[0]} max={DIVIDER_LIMITS.textSize[1]} disabled={busy} unit="px" onChange={textSize => onChange({ textSize })} />
    <div className="field-row"><span>글자색</span><ColorField label="구분선 글자색" value={spec.textColor} disabled={busy} onLive={textColor => onChange({ textColor })} onCommit={() => undefined} /></div>
    <p className="hint">글자가 있으면 아이콘이 양쪽에 같은 수로 놓입니다(개수의 절반씩, 예: ♥♥ 오늘의 레시피 ♥♥).</p>
  </section>
}
