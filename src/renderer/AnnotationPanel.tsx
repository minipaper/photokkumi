import {
  ANNOTATION_COLORS,
  MAX_ANNOTATIONS,
  MAX_BADGE_NUMBER,
  MAX_LOUPE_ZOOM,
  MAX_STROKE_WIDTH,
  MIN_BADGE_NUMBER,
  MIN_LOUPE_ZOOM,
  MIN_STROKE_WIDTH,
  nextBadgeNumber,
  type AnnotationDefaults,
  type AnnotationItem,
  type AnnotationKind,
  type CalloutShape
} from '../shared/annotations'
import { ColorField } from './TextPanel'

interface Props {
  photoOpen: boolean
  busy: boolean
  annotations: AnnotationItem[]
  selected: AnnotationItem | null
  defaults: AnnotationDefaults
  shortEdge: number
  onSelectTool(tool: AnnotationKind): void
  onChangeDefaults(patch: Partial<AnnotationDefaults>): void
  onUpdateSelected(next: AnnotationItem, live?: boolean): void
  onCommit(): void
  onSelect(id: string): void
  onDelete(id: string): void
  onClear(): void
}

const TOOLS: readonly { kind: AnnotationKind; icon: string; label: string }[] = [
  { kind: 'arrow', icon: '↗', label: '화살표' },
  { kind: 'callout', icon: '▭', label: '강조' },
  { kind: 'badge', icon: '①', label: '번호' },
  { kind: 'loupe', icon: '🔍', label: '돋보기' }
]

const TOOL_HINTS: Record<AnnotationKind, string> = {
  arrow: '사진 위를 드래그해 화살표를 그립니다. 선택 후 양 끝점을 끌어 방향을 바꿉니다.',
  callout: '사진 위를 드래그해 강조 테두리를 그립니다. Shift로 정사각형·정원, 모서리로 크기·회전.',
  badge: '사진을 클릭할 때마다 번호가 1씩 자동 증가합니다. 클릭한 배지를 끌어 이동하세요.',
  loupe: '확대할 곳을 클릭하거나 드래그해 돋보기를 놓습니다. 원본 원·확대 원을 각각 끌어 옮깁니다.'
}

function itemLabel(item: AnnotationItem, index: number): string {
  switch (item.kind) {
    case 'arrow': return `↗ 화살표 ${index + 1}`
    case 'callout': return `${item.shape === 'ellipse' ? '◯' : '▭'} 강조 ${index + 1}`
    case 'badge': return `① 번호 ${item.number}`
    case 'loupe': return `🔍 돋보기 ${item.zoom.toFixed(1)}×`
  }
}

export function AnnotationPanel({
  photoOpen,
  busy,
  annotations,
  selected,
  defaults,
  shortEdge,
  onSelectTool,
  onChangeDefaults,
  onUpdateSelected,
  onCommit,
  onSelect,
  onDelete,
  onClear
}: Props) {
  const off = busy || !photoOpen
  const activeKind: AnnotationKind = selected?.kind ?? defaults.tool
  const activeColor = (selected?.color ?? defaults.color).toLowerCase()
  const activeStrokeWidth = selected && selected.kind !== 'badge' ? selected.strokeWidth : defaults.strokeWidth
  const activeCalloutShape: CalloutShape = selected?.kind === 'callout' ? selected.shape : defaults.calloutShape
  const activeBadgeRadius = selected?.kind === 'badge' ? selected.radius : defaults.badgeRadius
  const activeLoupeZoom = selected?.kind === 'loupe' ? selected.zoom : defaults.loupeZoom
  const activeLoupeRadius = selected?.kind === 'loupe' ? selected.radius : defaults.loupeRadius

  const maxBadgeRadius = Math.max(80, Math.min(400, Math.round(shortEdge * 0.14)))
  const maxLoupeRadius = Math.max(120, Math.min(600, Math.round(shortEdge * 0.35)))
  const nextNumber = nextBadgeNumber(annotations)

  function setColor(color: string, live = false) {
    const lower = color.toLowerCase()
    onChangeDefaults({ color: lower })
    if (selected) onUpdateSelected({ ...selected, color: lower }, live)
  }

  function setStrokeWidth(value: number, live = false) {
    if (!Number.isFinite(value)) return
    const clamped = Math.max(MIN_STROKE_WIDTH, Math.min(MAX_STROKE_WIDTH, Math.round(value)))
    onChangeDefaults({ strokeWidth: clamped })
    if (selected && selected.kind !== 'badge') onUpdateSelected({ ...selected, strokeWidth: clamped }, live)
  }

  function setCalloutShape(shape: CalloutShape) {
    onChangeDefaults({ calloutShape: shape })
    if (selected?.kind === 'callout') onUpdateSelected({ ...selected, shape })
  }

  function setBadgeRadius(value: number, live = false) {
    if (!Number.isFinite(value)) return
    const clamped = Math.max(10, Math.min(maxBadgeRadius, Math.round(value)))
    onChangeDefaults({ badgeRadius: clamped })
    if (selected?.kind === 'badge') onUpdateSelected({ ...selected, radius: clamped }, live)
  }

  function setBadgeNumber(value: number) {
    if (!Number.isFinite(value) || selected?.kind !== 'badge') return
    const clamped = Math.max(MIN_BADGE_NUMBER, Math.min(MAX_BADGE_NUMBER, Math.round(value)))
    onUpdateSelected({ ...selected, number: clamped })
  }

  function setLoupeZoom(value: number, live = false) {
    if (!Number.isFinite(value)) return
    const clamped = Math.round(Math.max(MIN_LOUPE_ZOOM, Math.min(MAX_LOUPE_ZOOM, value)) * 10) / 10
    onChangeDefaults({ loupeZoom: clamped })
    if (selected?.kind === 'loupe') {
      const sourceRadius = Math.max(8, Math.round(selected.radius / clamped))
      onUpdateSelected({ ...selected, zoom: clamped, sourceRadius }, live)
    }
  }

  function setLoupeRadius(value: number, live = false) {
    if (!Number.isFinite(value)) return
    const clamped = Math.max(16, Math.min(maxLoupeRadius, Math.round(value)))
    onChangeDefaults({ loupeRadius: clamped })
    if (selected?.kind === 'loupe') {
      const sourceRadius = Math.max(8, Math.round(clamped / selected.zoom))
      onUpdateSelected({ ...selected, radius: clamped, sourceRadius }, live)
    }
  }

  return (
    <section className="annotation-panel" aria-label="주석">
      <div className="annotation-tools" role="radiogroup" aria-label="주석 도구">
        {TOOLS.map(tool => (
          <button
            key={tool.kind}
            type="button"
            role="radio"
            aria-checked={defaults.tool === tool.kind}
            disabled={off}
            onClick={() => onSelectTool(tool.kind)}
          >
            <span aria-hidden="true">{tool.icon}</span> {tool.label}
          </button>
        ))}
      </div>

      <div className="region-fields annotation-fields" role="group" aria-label="주석 설정">
        {activeKind === 'callout' && (
          <div className="field-row">
            <span>모양</span>
            <div className="segmented" role="radiogroup" aria-label="강조 모양">
              <button type="button" role="radio" aria-checked={activeCalloutShape === 'rect'} disabled={off} onClick={() => setCalloutShape('rect')}>▭ 사각</button>
              <button type="button" role="radio" aria-checked={activeCalloutShape === 'ellipse'} disabled={off} onClick={() => setCalloutShape('ellipse')}>◯ 타원</button>
            </div>
          </div>
        )}

        <div className="field-row">
          <span>색상</span>
          <div className="region-colors annotation-colors">
            <div className="region-swatches" role="radiogroup" aria-label="주석 색상">
              {ANNOTATION_COLORS.map(preset => (
                <button
                  key={preset.color}
                  type="button"
                  className="swatch"
                  role="radio"
                  aria-label={preset.name}
                  title={preset.name}
                  aria-checked={activeColor === preset.color}
                  disabled={off}
                  style={{ background: preset.color }}
                  onClick={() => setColor(preset.color)}
                />
              ))}
            </div>
            <ColorField label="주석 색 직접 고르기" value={activeColor} disabled={off} onLive={color => setColor(color, true)} onCommit={onCommit} />
          </div>
        </div>

        {activeKind !== 'badge' && (
          <label>
            선 두께
            <input
              type="range"
              aria-label="선 두께 슬라이더"
              min={MIN_STROKE_WIDTH}
              max={MAX_STROKE_WIDTH}
              step="1"
              disabled={off}
              value={activeStrokeWidth}
              onChange={e => setStrokeWidth(e.target.valueAsNumber, true)}
              onPointerUp={onCommit}
              onKeyUp={onCommit}
              onBlur={onCommit}
            />
            <input
              type="number"
              aria-label="선 두께"
              min={MIN_STROKE_WIDTH}
              max={MAX_STROKE_WIDTH}
              step="1"
              disabled={off}
              value={activeStrokeWidth}
              onChange={e => setStrokeWidth(e.target.valueAsNumber)}
            />
          </label>
        )}

        {activeKind === 'badge' && (
          <>
            <label>
              크기
              <input
                type="range"
                aria-label="배지 크기 슬라이더"
                min="12"
                max={maxBadgeRadius}
                step="1"
                disabled={off}
                value={Math.min(maxBadgeRadius, Math.round(activeBadgeRadius))}
                onChange={e => setBadgeRadius(e.target.valueAsNumber, true)}
                onPointerUp={onCommit}
                onKeyUp={onCommit}
                onBlur={onCommit}
              />
              <input
                type="number"
                aria-label="배지 크기"
                min="10"
                max={maxBadgeRadius}
                step="1"
                disabled={off}
                value={Math.round(activeBadgeRadius)}
                onChange={e => setBadgeRadius(e.target.valueAsNumber)}
              />
            </label>
            {selected?.kind === 'badge' ? (
              <label>
                번호
                <input
                  type="number"
                  aria-label="배지 번호"
                  min={MIN_BADGE_NUMBER}
                  max={MAX_BADGE_NUMBER}
                  step="1"
                  disabled={off}
                  value={selected.number}
                  onChange={e => setBadgeNumber(e.target.valueAsNumber)}
                />
              </label>
            ) : (
              <p className="hint" data-testid="next-badge-number">다음 클릭 번호: <b>{nextNumber}</b></p>
            )}
          </>
        )}

        {activeKind === 'loupe' && (
          <>
            <label>
              배율
              <input
                type="range"
                aria-label="돋보기 배율 슬라이더"
                min={MIN_LOUPE_ZOOM}
                max={MAX_LOUPE_ZOOM}
                step="0.1"
                disabled={off}
                value={activeLoupeZoom}
                onChange={e => setLoupeZoom(e.target.valueAsNumber, true)}
                onPointerUp={onCommit}
                onKeyUp={onCommit}
                onBlur={onCommit}
              />
              <span className="slider-value" data-testid="loupe-zoom-value">{activeLoupeZoom.toFixed(1)}×</span>
            </label>
            <label>
              크기
              <input
                type="range"
                aria-label="돋보기 크기 슬라이더"
                min="24"
                max={maxLoupeRadius}
                step="2"
                disabled={off}
                value={Math.min(maxLoupeRadius, Math.round(activeLoupeRadius))}
                onChange={e => setLoupeRadius(e.target.valueAsNumber, true)}
                onPointerUp={onCommit}
                onKeyUp={onCommit}
                onBlur={onCommit}
              />
              <input
                type="number"
                aria-label="돋보기 크기"
                min="16"
                max={maxLoupeRadius}
                step="2"
                disabled={off}
                value={Math.round(activeLoupeRadius)}
                onChange={e => setLoupeRadius(e.target.valueAsNumber)}
              />
            </label>
          </>
        )}

        <p className="hint" data-testid="annotation-target">
          {selected ? '선택한 주석에 적용됩니다.' : '다음에 만들 주석에 적용됩니다.'}
        </p>
      </div>

      <div className="pane-heading">
        <h2>올린 주석 <small><span data-testid="annotation-count">{annotations.length}</span>/{MAX_ANNOTATIONS}</small></h2>
        <button type="button" className="link" disabled={busy || !annotations.length} onClick={onClear}>모두 지우기</button>
      </div>

      {!!annotations.length && (
        <div className="instance-list annotation-list" aria-label="주석 목록">
          {annotations.map((item, index) => (
            <div key={item.id} className="annotation-chip">
              <button
                type="button"
                className="annotation-chip-select"
                disabled={busy}
                aria-pressed={selected?.id === item.id}
                aria-label={`주석 ${index + 1}: ${itemLabel(item, index)}`}
                onClick={() => onSelect(item.id)}
              >
                <span className="region-chip-dot" style={{ background: item.color }} aria-hidden="true" />
                {itemLabel(item, index)}
              </button>
              <button
                type="button"
                className="annotation-chip-remove"
                disabled={busy}
                aria-label={`주석 ${index + 1} 삭제`}
                title="삭제"
                onClick={() => onDelete(item.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <p className="hint annotation-hint">
        {photoOpen ? TOOL_HINTS[defaults.tool] : '사진을 열면 화살표·강조·번호·돋보기 주석을 넣을 수 있습니다.'}
      </p>
    </section>
  )
}
