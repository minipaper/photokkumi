import { useState } from 'react'
import { DEFAULT_DROP, DEFAULT_OUTLINE, EFFECT_PRESETS, OUTLINE_SIZE, SHADOW_DISTANCE, effectPreset, presetEffect, type EffectPreset, type OutlineEffect, type StickerEffect } from '../shared/sticker-effects'
import { ColorField } from './TextPanel'

interface Props {
  effect: StickerEffect | undefined
  /** Color theme accent (썸네일 only): offers a "테마색" outline that follows theme changes. */
  accent?: string
  busy: boolean
  /** `live` while a slider or color picker moves (one undo step when it ends with onCommit). */
  onChange(effect: StickerEffect | undefined, live?: boolean): void
  onCommit(): void
  /** One row with a preset menu (photo editor, where the side panel has little room); no detail rows. */
  compact?: boolean
}
/** 스티커 효과: preset buttons, and folded detail for outline thickness/color and shadow strength/distance. */
export function StickerEffectPanel({ effect, accent, busy, onChange, onCommit, compact = false }: Props) {
  const [open, setOpen] = useState(false)
  const preset = effectPreset(effect)
  const outline = effect?.outline, shadow = effect?.shadow
  const choose = (value: EffectPreset) => {
    if (value === 'none') { onChange(undefined); return }
    const next = presetEffect(value)!
    // Keep the outline color/thickness already chosen when switching between outline presets.
    if (next.outline && outline) next.outline = { ...outline }
    onChange(next)
  }
  if (compact) return <label className="field-row sticker-effect-row" title="스티커 테두리·그림자 (썸네일 만들기에서는 두께·색도 조절)">효과
    <select aria-label="스티커 효과" disabled={busy} value={preset} onChange={e => choose(e.target.value as EffectPreset)}>
      {EFFECT_PRESETS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
  </label>
  const withOutline = (patch: Partial<OutlineEffect>, live = false) => onChange({ ...effect, outline: { ...DEFAULT_OUTLINE, ...outline, ...patch } }, live)
  const slider = { onPointerUp: onCommit, onKeyUp: onCommit, onBlur: onCommit }
  return <div className="sticker-effect" role="group" aria-label="스티커 효과">
    <div className="effect-head"><span>효과</span>
      <button className="disclosure" aria-expanded={open} onClick={() => setOpen(!open)}><span className="chevron" aria-hidden="true">▸</span>세부 조정</button>
    </div>
    <div className="effect-presets" role="radiogroup" aria-label="스티커 효과 고르기">
      {EFFECT_PRESETS.map(([value, label]) => <button key={value} role="radio" aria-checked={preset === value} disabled={busy}
        onClick={() => choose(value)}>{label}</button>)}
    </div>
    {open && <div className="region-fields effect-fields">
      <div className="field-row" title="테두리 두께: 스티커 긴 변의 %, 0이면 테두리 없음"><span>테두리</span>
        <span className="effect-colors" role="radiogroup" aria-label="테두리 색">
          <button className="swatch" role="radio" aria-checked={!!outline && !outline.themed && outline.color === '#ffffff'} aria-label="테두리 흰색" title="흰색" disabled={busy}
            style={{ background: '#ffffff' }} onClick={() => withOutline({ color: '#ffffff', themed: false })} />
          {accent && <button className="swatch" role="radio" aria-checked={!!outline?.themed} aria-label="테두리 테마색" title="테마색 (색 테마를 바꾸면 따라 바뀜)" disabled={busy}
            style={{ background: accent }} onClick={() => withOutline({ color: accent, themed: true })} />}
          <ColorField label="테두리 색" value={outline?.color ?? '#ffffff'} disabled={busy} onLive={color => withOutline({ color, themed: false }, true)} onCommit={onCommit} />
        </span>
        <input type="range" aria-label="테두리 두께" min="0" max={OUTLINE_SIZE.max} step="1" disabled={busy} value={outline?.size ?? 0}
          onChange={e => {
            const size = e.target.valueAsNumber
            if (size < OUTLINE_SIZE.min) { const next = { ...effect }; delete next.outline; onChange(next.shadow ? next : undefined, true) } else withOutline({ size }, true)
          }} {...slider} />
        <span className="slider-value" aria-hidden="true">{outline?.size ?? 0}</span>
      </div>
      <label className="field-row" title="그림자 진하기, 0이면 그림자 없음">그림자
        <input type="range" aria-label="그림자 진하기" min="0" max="100" step="1" disabled={busy} value={shadow?.opacity ?? 0}
          onChange={e => {
            const opacity = e.target.valueAsNumber
            if (opacity < 1) { const next = { ...effect }; delete next.shadow; onChange(next.outline ? next : undefined, true) } else onChange({ ...effect, shadow: { ...DEFAULT_DROP, ...shadow, opacity } }, true)
          }} {...slider} />
        <span className="slider-value" aria-hidden="true">{shadow?.opacity ?? 0}</span>
      </label>
      <label className="field-row" title="그림자 거리: 스티커 긴 변의 %">거리
        <input type="range" aria-label="그림자 거리" min={SHADOW_DISTANCE.min} max={SHADOW_DISTANCE.max} step="1" disabled={busy || !shadow} value={shadow?.distance ?? 0}
          onChange={e => shadow && onChange({ ...effect, shadow: { ...shadow, distance: e.target.valueAsNumber } }, true)} {...slider} />
        <span className="slider-value" aria-hidden="true">{shadow?.distance ?? 0}</span>
      </label>
    </div>}
  </div>
}
