import type { PhotoExif } from '../shared/model'
import {
  DEFAULT_FRAME,
  FRAME_COLORS,
  FRAME_MAX_CAPTION,
  FRAME_MAX_RADIUS,
  FRAME_MAX_THICKNESS,
  FRAME_MIN_RADIUS,
  FRAME_MIN_THICKNESS,
  FRAME_STYLES,
  FRAME_STYLE_LABELS,
  defaultRadiusForStyle,
  formatExifLines,
  isNoFrame,
  type FrameStyle,
  type PhotoFrame
} from '../shared/frame'
import { ColorField } from './TextPanel'

interface Props {
  frame: PhotoFrame
  exif?: PhotoExif
  photoOpen: boolean
  photoCount: number
  busy: boolean
  onChange(frame: PhotoFrame, live?: boolean): void
  onCommit(): void
  onReset(): void
  onApplyAll(): void
}

export function FramePanel({ frame, exif, photoOpen, photoCount, busy, onChange, onCommit, onReset, onApplyAll }: Props) {
  const off = busy || !photoOpen
  const activeColor = frame.color.toLowerCase()
  const detected = formatExifLines(exif, DEFAULT_FRAME)
  const hasExif = Boolean(detected.primary || detected.secondary)

  function chooseStyle(nextStyle: FrameStyle) {
    if (nextStyle === frame.style) return
    const nextRadius = nextStyle === 'none'
      ? 0
      : frame.style === 'none'
        ? defaultRadiusForStyle(nextStyle)
        : frame.radius === defaultRadiusForStyle(frame.style)
          ? defaultRadiusForStyle(nextStyle)
          : frame.radius
    onChange({ ...frame, style: nextStyle, radius: nextRadius })
  }

  return <section className="frame-panel" aria-label="사진 프레임">
    <div className="frame-styles" role="radiogroup" aria-label="프레임 스타일">
      {FRAME_STYLES.map(style => (
        <button key={style} type="button" role="radio" aria-checked={frame.style === style} disabled={off}
          onClick={() => chooseStyle(style)}>
          {FRAME_STYLE_LABELS[style]}
        </button>
      ))}
    </div>

    {frame.style !== 'none' && <div className="frame-fields">
      <div className="field-row">
        <span>배경색</span>
        <div className="frame-colors">
          <div className="frame-swatches" role="radiogroup" aria-label="프레임 색상">
            {FRAME_COLORS.map(preset => (
              <button key={preset.color} type="button" className="swatch" role="radio"
                aria-label={preset.name} title={preset.name} aria-checked={activeColor === preset.color} disabled={off}
                style={{ background: preset.color }}
                onClick={() => onChange({ ...frame, color: preset.color })} />
            ))}
          </div>
          <ColorField label="직접 색 고르기" value={activeColor} disabled={off}
            onLive={color => onChange({ ...frame, color }, true)} onCommit={onCommit} />
        </div>
      </div>

      <label className="frame-range">
        <span>여백</span>
        <input type="range" aria-label="여백 두께" min={FRAME_MIN_THICKNESS} max={FRAME_MAX_THICKNESS} step={1}
          disabled={off} value={frame.thickness} title="두 번 클릭하면 기본값(6%)"
          onDoubleClick={() => onChange({ ...frame, thickness: DEFAULT_FRAME.thickness })}
          onChange={e => onChange({ ...frame, thickness: e.target.valueAsNumber }, true)}
          onPointerUp={onCommit} onKeyUp={onCommit} onBlur={onCommit} />
        <span className="slider-value">{frame.thickness}%</span>
      </label>

      <label className="frame-range">
        <span>둥글기</span>
        <input type="range" aria-label="모서리 둥글기" min={FRAME_MIN_RADIUS} max={FRAME_MAX_RADIUS} step={1}
          disabled={off} value={frame.radius} title="두 번 클릭하면 기본값"
          onDoubleClick={() => onChange({ ...frame, radius: defaultRadiusForStyle(frame.style) })}
          onChange={e => onChange({ ...frame, radius: e.target.valueAsNumber }, true)}
          onPointerUp={onCommit} onKeyUp={onCommit} onBlur={onCommit} />
        <span className="slider-value">{frame.radius}px</span>
      </label>

      {(frame.style === 'polaroid' || frame.style === 'exif') && (
        <label className="frame-caption">
          <span>한 줄 메모</span>
          <input type="text" aria-label="한 줄 메모" maxLength={FRAME_MAX_CAPTION} disabled={off}
            placeholder="사진 아래에 넣을 메모 (선택)"
            value={frame.caption}
            onChange={e => onChange({ ...frame, caption: e.target.value.slice(0, FRAME_MAX_CAPTION) }, true)}
            onBlur={onCommit} />
        </label>
      )}

      {frame.style === 'exif' && <>
        <div className="frame-checks" role="group" aria-label="EXIF 표시 항목">
          <label><input type="checkbox" disabled={off} checked={frame.showDate}
            onChange={e => onChange({ ...frame, showDate: e.target.checked })} />날짜</label>
          <label><input type="checkbox" disabled={off} checked={frame.showCamera}
            onChange={e => onChange({ ...frame, showCamera: e.target.checked })} />카메라</label>
          <label><input type="checkbox" disabled={off} checked={frame.showExposure}
            onChange={e => onChange({ ...frame, showExposure: e.target.checked })} />노출 정보</label>
        </div>
        <div className="frame-exif-preview" data-testid="frame-exif-summary">
          {hasExif ? <>
            {detected.primary && <strong>{detected.primary}</strong>}
            {detected.secondary && <span>{detected.secondary}</span>}
          </> : <span className="empty-exif">이 사진에는 EXIF 촬영 정보가 없습니다</span>}
        </div>
      </>}
    </div>}

    <div className="adjust-actions">
      <button type="button" disabled={off || isNoFrame(frame)} onClick={onReset}>초기화</button>
      <button type="button" disabled={off || photoCount < 2} onClick={onApplyAll}>모든 사진에 적용</button>
    </div>

    <p className="hint">
      {photoOpen
        ? '프레임은 저장할 때 여백을 더해 합성합니다. 저장 파일에는 원본 EXIF/GPS 메타데이터가 남지 않습니다.'
        : '사진을 열면 테두리·폴라로이드·EXIF 프레임을 적용할 수 있습니다.'}
    </p>
  </section>
}
