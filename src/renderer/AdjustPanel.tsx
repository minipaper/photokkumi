import { useState } from 'react'
import {
  ADJUSTMENT_KEYS,
  ADJUST_PRESETS,
  MAX_ADJUST_PRESET_NAME,
  MAX_USER_ADJUST_PRESETS,
  isNeutral,
  normalizeAdjustPresetName,
  sameAdjustments,
  type AdjustPreset,
  type Adjustments
} from '../shared/filters'

interface Props {
  adjust: Adjustments
  photoOpen: boolean
  photoCount: number
  busy: boolean
  userPresets: readonly AdjustPreset[]
  onChange(key: keyof Adjustments, value: number, live?: boolean): void
  onApplyPreset(values: Adjustments, label: string): void
  onSaveUserPreset(name: string, values: Adjustments): void
  onDeleteUserPreset(id: string): void
  onCommit(): void
  onReset(): void
  onApplyAll(): void
}

const LABELS: Record<keyof Adjustments, string> = {
  exposure: '노출',
  contrast: '대비',
  saturation: '채도',
  temperature: '색온도'
}

export function AdjustPanel({
  adjust,
  photoOpen,
  photoCount,
  busy,
  userPresets,
  onChange,
  onApplyPreset,
  onSaveUserPreset,
  onDeleteUserPreset,
  onCommit,
  onReset,
  onApplyAll
}: Props) {
  const [savingPreset, setSavingPreset] = useState(false)
  const [presetName, setPresetName] = useState('')
  const canSavePreset = photoOpen && !busy && !isNeutral(adjust) && userPresets.length < MAX_USER_ADJUST_PRESETS

  function submitPreset() {
    const clean = normalizeAdjustPresetName(presetName)
    if (!clean || !canSavePreset) return
    onSaveUserPreset(clean, { ...adjust })
    setPresetName('')
    setSavingPreset(false)
  }

  return (
    <section className="adjust-panel" aria-label="사진 보정">
      <div className="adjust-preset-section">
        <div className="pane-heading">
          <h2>빠른 보정</h2>
          <button
            type="button"
            className="link"
            disabled={!canSavePreset}
            title={userPresets.length >= MAX_USER_ADJUST_PRESETS
              ? `내 프리셋은 최대 ${MAX_USER_ADJUST_PRESETS}개까지 저장할 수 있습니다`
              : '현재 보정값을 내 프리셋으로 저장'}
            onClick={() => { setPresetName(''); setSavingPreset(open => !open) }}>
            + 내 프리셋
          </button>
        </div>
        <div className="adjust-presets" role="group" aria-label="보정 프리셋">
          {ADJUST_PRESETS.map(preset => (
            <button
              key={preset.id}
              type="button"
              disabled={busy || !photoOpen}
              aria-pressed={sameAdjustments(adjust, preset.values)}
              title={`노출 ${preset.values.exposure} · 대비 ${preset.values.contrast} · 채도 ${preset.values.saturation} · 색온도 ${preset.values.temperature}`}
              onClick={() => onApplyPreset(preset.values, preset.name)}>
              {preset.name}
            </button>
          ))}
        </div>
        {savingPreset && (
          <form className="adjust-preset-form" onSubmit={event => { event.preventDefault(); submitPreset() }}>
            <input
              type="text"
              aria-label="내 프리셋 이름"
              placeholder="예: 카페 자연광"
              maxLength={MAX_ADJUST_PRESET_NAME}
              value={presetName}
              autoFocus
              onChange={e => setPresetName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setSavingPreset(false) } }}
            />
            <button type="submit" className="primary small" disabled={!normalizeAdjustPresetName(presetName) || !canSavePreset}>저장</button>
            <button type="button" className="small" onClick={() => setSavingPreset(false)}>취소</button>
          </form>
        )}
        {userPresets.length > 0 && (
          <div className="adjust-user-presets" role="group" aria-label="내 보정 프리셋">
            {userPresets.map(preset => (
              <span key={preset.id} className="adjust-user-chip">
                <button
                  type="button"
                  className="adjust-user-apply"
                  disabled={busy || !photoOpen}
                  aria-pressed={sameAdjustments(adjust, preset.values)}
                  title={`${preset.name} (노출 ${preset.values.exposure} · 대비 ${preset.values.contrast} · 채도 ${preset.values.saturation} · 색온도 ${preset.values.temperature})`}
                  onClick={() => onApplyPreset(preset.values, preset.name)}>
                  {preset.name}
                </button>
                <button
                  type="button"
                  className="adjust-user-del"
                  disabled={busy}
                  aria-label={`${preset.name} 프리셋 삭제`}
                  title="삭제"
                  onClick={() => onDeleteUserPreset(preset.id)}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
      {ADJUSTMENT_KEYS.map(key => {
        const label = LABELS[key]
        return <div key={key} className={`adjust-row ${key}`}>
          <div className="adjust-head">
            <span>{label}</span>
            <input type="number" aria-label={label} min="-100" max="100" step="1" disabled={busy || !photoOpen} value={adjust[key]}
              onChange={e => onChange(key, e.target.valueAsNumber)} />
          </div>
          <input type="range" aria-label={`${label} 슬라이더`} min="-100" max="100" step="1" disabled={busy || !photoOpen} value={adjust[key]}
            title="두 번 클릭하면 0으로" onDoubleClick={() => onChange(key, 0)}
            onChange={e => onChange(key, e.target.valueAsNumber, true)} onPointerUp={onCommit} onKeyUp={onCommit} onBlur={onCommit} />
        </div>
      })}
      <div className="adjust-actions">
        <button disabled={busy || !photoOpen || isNeutral(adjust)} onClick={onReset}>초기화</button>
        <button disabled={busy || !photoOpen || photoCount < 2} onClick={onApplyAll}>모든 사진에 적용</button>
      </div>
      <p className="hint">{photoOpen ? '보정은 사진에만 적용되고 스티커에는 적용되지 않습니다. 슬라이더를 두 번 클릭하면 0으로 돌아갑니다.' : '사진을 열면 노출·대비·채도·색온도를 조절할 수 있습니다.'}</p>
    </section>
  )
}
