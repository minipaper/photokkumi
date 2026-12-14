import { formatModelBytes, type AiModelId, type AiModelInfo, type AiModelProgress } from '../shared/ai-models'
import {
  BG_COLOR_PRESETS,
  BG_REMOVAL_MODES,
  BG_REMOVAL_MODE_LABELS,
  DEFAULT_BG_BLUR,
  DEFAULT_BG_COLOR,
  DEMOIRE_MODES,
  MAX_INPAINT_PATCHES,
  type BgRemoval,
  type BgRemovalMode,
  type DemoireMode,
  type PatchRect
} from '../shared/ai-edit'

export type AiSubTab = 'eraser' | 'bg' | 'demoire'

interface Props {
  subTab: AiSubTab
  onSubTabChange(tab: AiSubTab): void
  photoOpen: boolean
  busy: boolean
  aiWorking: boolean
  models: AiModelInfo[]
  progress: Partial<Record<AiModelId, AiModelProgress>>
  onDownloadModel(id: AiModelId): void
  onCancelDownload(id: AiModelId): void
  onDeleteModel(id: AiModelId): void
  // AI Eraser
  eraserRadius: number
  onEraserRadiusChange(radius: number): void
  strokeCount: number
  patchCount: number
  onRunEraser(): void
  onClearStrokes(): void
  onClearPatches(): void
  // Background Removal
  bgRemoval: BgRemoval | undefined
  bgMode: BgRemovalMode
  bgBlur: number
  bgColor: string
  outputFormat: 'jpg' | 'png'
  onRunBgRemoval(): void
  onUpdateBgRemoval(patch: Partial<Pick<BgRemoval, 'mode' | 'blur' | 'color'>>, live?: boolean): void
  onCommitBgRemoval(): void
  onClearBgRemoval(): void
  onSwitchOutputPng(): void
  // Moire Removal
  demoireApplied: boolean
  demoireMode: DemoireMode
  onDemoireModeChange(mode: DemoireMode): void
  demoireRegionMode: boolean
  onDemoireRegionModeChange(enabled: boolean): void
  demoireRegion: PatchRect | null
  onClearDemoireRegion(): void
  demoireProgress: { done: number; total: number } | null
  onRunDemoire(): void
  onCancelDemoire(): void
  onClearDemoire(): void
}

export function AiPanel({
  subTab,
  onSubTabChange,
  photoOpen,
  busy,
  aiWorking,
  models,
  progress,
  onDownloadModel,
  onCancelDownload,
  onDeleteModel,
  eraserRadius,
  onEraserRadiusChange,
  strokeCount,
  patchCount,
  onRunEraser,
  onClearStrokes,
  onClearPatches,
  bgRemoval,
  bgMode,
  bgBlur,
  bgColor,
  outputFormat,
  onRunBgRemoval,
  onUpdateBgRemoval,
  onCommitBgRemoval,
  onClearBgRemoval,
  onSwitchOutputPng,
  demoireApplied,
  demoireMode,
  onDemoireModeChange,
  demoireRegionMode,
  onDemoireRegionModeChange,
  demoireRegion,
  onClearDemoireRegion,
  demoireProgress,
  onRunDemoire,
  onCancelDemoire,
  onClearDemoire
}: Props) {
  const modelId: AiModelId = subTab === 'eraser' ? 'lama' : subTab === 'bg' ? 'ormbg' : 'esdnet'
  const model = models.find(item => item.id === modelId)
  const prog = progress[modelId]
  const downloading = !!model?.downloading || !!prog
  const installed = !!model?.installed
  const activeMode = bgRemoval?.mode ?? bgMode
  const activeBlur = bgRemoval?.blur ?? bgBlur
  const activeColor = bgRemoval?.color ?? bgColor

  const renderModelSetup = () => {
    if (!model) return <p className="hint">AI 모델 상태를 불러오는 중…</p>
    const pct = prog ? Math.round(prog.ratio * 100) : 0
    return (
      <div className="ai-model-card" data-testid={`ai-model-card-${model.id}`}>
        <div className="ai-model-head">
          <strong>{model.name}</strong>
          <span className="ai-model-badge">{formatModelBytes(model.bytes)}</span>
        </div>
        <p className="hint">
          최초 1회만 다운로드하며({model.license}), 설치 후에는 인터넷 없이 내 PC에서만 처리됩니다.
        </p>
        {downloading ? (
          <div className="ai-progress-box">
            <progress value={pct} max={100} aria-label={`${model.featureLabel} 모델 다운로드 진행률`} />
            <div className="ai-progress-row">
              <span>{prog?.phase === 'verifying' ? '무결성(SHA-256) 확인 중…' : `다운로드 중… ${pct}%`}</span>
              <button type="button" onClick={() => onCancelDownload(model.id)}>취소</button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="primary ai-action-btn"
            disabled={aiWorking}
            onClick={() => onDownloadModel(model.id)}
          >
            모델 다운로드 ({formatModelBytes(model.bytes)})
          </button>
        )}
      </div>
    )
  }

  return (
    <section className="ai-panel" aria-label="AI 도구">
      <div className="segmented three ai-subtabs" role="radiogroup" aria-label="AI 기능 선택">
        <button
          type="button"
          role="radio"
          aria-checked={subTab === 'eraser'}
          disabled={aiWorking}
          onClick={() => onSubTabChange('eraser')}
        >
          AI 지우개{patchCount > 0 && <span className="tab-count">{patchCount}</span>}
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={subTab === 'bg'}
          disabled={aiWorking}
          onClick={() => onSubTabChange('bg')}
        >
          배경 제거{!!bgRemoval && <span className="tab-dot" aria-label="(적용됨)" />}
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={subTab === 'demoire'}
          disabled={aiWorking}
          onClick={() => onSubTabChange('demoire')}
        >
          모아레{demoireApplied && <span className="tab-dot" aria-label="(적용됨)" />}
        </button>
      </div>

      {!installed ? renderModelSetup() : subTab === 'eraser' ? (
        <div className="ai-section" data-testid="ai-eraser-controls">
          <div className="ai-fields">
            <label className="ai-range">
              <span>브러시</span>
              <input
                type="range"
                aria-label="지우개 브러시 크기"
                min={8}
                max={120}
                step={2}
                disabled={busy || aiWorking || !photoOpen}
                value={eraserRadius}
                onChange={e => onEraserRadiusChange(e.target.valueAsNumber)}
              />
              <span className="slider-value">{eraserRadius}px</span>
            </label>
            <div className="ai-btn-row">
              <button
                type="button"
                className="primary ai-action-btn"
                disabled={busy || aiWorking || !photoOpen || strokeCount === 0 || patchCount >= MAX_INPAINT_PATCHES}
                onClick={onRunEraser}
              >
                {aiWorking ? '지우는 중…' : '지우기 실행'}
              </button>
              <button
                type="button"
                disabled={busy || aiWorking || strokeCount === 0}
                onClick={onClearStrokes}
              >
                칠한 선 지우기
              </button>
            </div>
          </div>
          {patchCount > 0 && (
            <div className="pane-heading">
              <h2>적용된 지우개 <small>{patchCount}/{MAX_INPAINT_PATCHES}</small></h2>
              <button type="button" className="link" disabled={busy || aiWorking} onClick={onClearPatches}>
                모두 복원
              </button>
            </div>
          )}
          <p className="hint">
            {photoOpen
              ? '사진에서 지울 물건·행인을 빨간 브러시로 넉넉히 칠한 뒤 [지우기 실행]을 누르세요. 원본은 유지되며 Ctrl+Z로 되돌릴 수 있습니다.'
              : '사진을 열면 AI 지우개를 사용할 수 있습니다.'}
          </p>
        </div>
      ) : subTab === 'bg' ? (
        <div className="ai-section" data-testid="ai-bg-controls">
          <div className="ai-btn-row">
            <button
              type="button"
              className="primary ai-action-btn"
              disabled={busy || aiWorking || !photoOpen}
              onClick={onRunBgRemoval}
            >
              {aiWorking ? '배경 분석 중…' : bgRemoval ? '배경 다시 분석' : '배경 제거 실행'}
            </button>
            {bgRemoval && (
              <button type="button" disabled={busy || aiWorking} onClick={onClearBgRemoval}>
                배경 복원
              </button>
            )}
          </div>
          <div className="ai-fields">
            <div className="field-row">
              <span>결과</span>
              <div className="segmented three ai-bg-modes" role="radiogroup" aria-label="배경 처리 방식">
                {BG_REMOVAL_MODES.map(mode => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={activeMode === mode}
                    disabled={busy || aiWorking}
                    onClick={() => onUpdateBgRemoval({ mode })}
                  >
                    {BG_REMOVAL_MODE_LABELS[mode]}
                  </button>
                ))}
              </div>
            </div>

            {activeMode === 'blur' && (
              <label className="ai-range">
                <span>흐림</span>
                <input
                  type="range"
                  aria-label="배경 흐림 강도"
                  min={4}
                  max={40}
                  step={1}
                  disabled={busy || aiWorking}
                  value={activeBlur || DEFAULT_BG_BLUR}
                  onChange={e => onUpdateBgRemoval({ blur: e.target.valueAsNumber }, true)}
                  onPointerUp={onCommitBgRemoval}
                  onKeyUp={onCommitBgRemoval}
                  onBlur={onCommitBgRemoval}
                />
                <span className="slider-value">{activeBlur}</span>
              </label>
            )}

            {activeMode === 'solid' && (
              <div className="field-row">
                <span>배경색</span>
                <div className="ai-colors">
                  <div className="ai-swatches" role="radiogroup" aria-label="단색 배경 색상">
                    {BG_COLOR_PRESETS.map(preset => (
                      <button
                        key={preset.color}
                        type="button"
                        className="swatch"
                        role="radio"
                        aria-label={preset.name}
                        title={preset.name}
                        aria-checked={activeColor.toLowerCase() === preset.color}
                        disabled={busy || aiWorking}
                        style={{ background: preset.color }}
                        onClick={() => onUpdateBgRemoval({ color: preset.color })}
                      />
                    ))}
                  </div>
                  <input
                    type="color"
                    className="color"
                    aria-label="배경색 직접 고르기"
                    disabled={busy || aiWorking}
                    value={activeColor || DEFAULT_BG_COLOR}
                    onChange={e => onUpdateBgRemoval({ color: e.target.value }, true)}
                    onBlur={onCommitBgRemoval}
                  />
                </div>
              </div>
            )}

            {activeMode === 'transparent' && bgRemoval && outputFormat === 'jpg' && (
              <div className="ai-tip-box">
                <span>현재 저장 형식이 JPG여서 투명 영역이 흰색으로 저장됩니다.</span>
                <button type="button" disabled={busy || aiWorking} onClick={onSwitchOutputPng}>
                  PNG로 바꾸기
                </button>
              </div>
            )}
          </div>
          <p className="hint">
            {photoOpen
              ? '한 번 분석하면 투명·배경 흐리게·단색 배경을 즉시 바꿀 수 있습니다. 사진은 PC 밖으로 나가지 않습니다.'
              : '사진을 열면 AI 배경 제거를 사용할 수 있습니다.'}
          </p>
        </div>
      ) : (
        <div className="ai-section" data-testid="ai-demoire-controls">
          <div className="ai-btn-row">
            <button
              type="button"
              className="primary ai-action-btn"
              disabled={busy || aiWorking || !photoOpen || (demoireRegionMode && !demoireRegion)}
              onClick={onRunDemoire}
            >
              {aiWorking
                ? demoireProgress && demoireProgress.total > 1
                  ? `모아레 지우는 중… (${demoireProgress.done}/${demoireProgress.total})`
                  : '모아레 지우는 중…'
                : demoireApplied ? '모아레 다시 지우기' : '모아레 지우기'}
            </button>
            {demoireApplied && (
              <button type="button" disabled={busy || aiWorking} onClick={onClearDemoire}>
                모아레 복원
              </button>
            )}
          </div>
          <div className="ai-fields">
            <div className="field-row">
              <span>처리 방식</span>
              <div className="segmented" role="radiogroup" aria-label="모아레 처리 방식">
                {DEMOIRE_MODES.map(mode => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={demoireRegionMode ? mode === 'detail' : demoireMode === mode}
                    disabled={busy || aiWorking || demoireRegionMode}
                    title={
                      mode === 'standard'
                        ? '긴 변 1024px로 빠르게 분석 — 굵은 물결 줄무늬에 적합'
                        : '원해상도(1:1) + 2단계 분석 — 키오스크·모니터 모기장 격자와 물결 줄무늬를 함께 제거'
                    }
                    onClick={() => onDemoireModeChange(mode)}
                  >
                    {mode === 'standard' ? '기본' : '정밀'}
                  </button>
                ))}
              </div>
            </div>
            <div className="field-row">
              <span>적용 범위</span>
              <div className="segmented" role="radiogroup" aria-label="모아레 적용 범위">
                <button
                  type="button"
                  role="radio"
                  aria-checked={!demoireRegionMode}
                  disabled={busy || aiWorking}
                  title="사진 전체에 모아레 지우기를 적용합니다"
                  onClick={() => onDemoireRegionModeChange(false)}
                >
                  전체
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={demoireRegionMode}
                  disabled={busy || aiWorking || !photoOpen}
                  title="키오스크·모니터 화면만 드래그해 원해상도(1:1)로 빠르게 지우고 바깥은 원본을 유지합니다"
                  onClick={() => onDemoireRegionModeChange(true)}
                >
                  영역 지정
                </button>
              </div>
            </div>
            {demoireRegionMode && (
              <div className="ai-region-row" data-testid="demoire-region-status">
                {demoireRegion ? (
                  <>
                    <span>선택 영역 <strong>{Math.round(demoireRegion.width)}×{Math.round(demoireRegion.height)}</strong></span>
                    <button
                      type="button"
                      className="link"
                      disabled={busy || aiWorking}
                      onClick={onClearDemoireRegion}
                    >
                      초기화
                    </button>
                  </>
                ) : (
                  <span>사진에서 화면 부분을 드래그해 지정하세요.</span>
                )}
              </div>
            )}
          </div>
          {aiWorking && demoireProgress && demoireProgress.total > 0 && (
            <div className="ai-progress-box">
              <progress
                value={demoireProgress.done}
                max={demoireProgress.total}
                aria-label="모아레 지우기 진행률"
              />
              <div className="ai-progress-row">
                <span>
                  {demoireProgress.total > 1
                    ? `타일 처리 중 (${demoireProgress.done}/${demoireProgress.total})`
                    : '모아레 분석 중…'}
                </span>
                <button type="button" onClick={onCancelDemoire}>취소</button>
              </div>
            </div>
          )}
          <p className="hint">
            {!photoOpen
              ? '사진을 열면 모아레 지우기를 사용할 수 있습니다.'
              : demoireRegionMode
                ? '키오스크·모니터 화면만 드래그하면 원해상도(1:1)로 빠르게 지우고 바깥은 원본 그대로 유지합니다. Esc로 취소, Ctrl+Z로 되돌리기.'
                : demoireMode === 'detail'
                  ? '원해상도(1:1) 2단계 분석으로 모기장 격자와 물결 줄무늬를 함께 지웁니다. 큰 사진은 [영역 지정]으로 화면만 고르면 훨씬 빠릅니다.'
                  : '모니터·키오스크 화면의 물결 줄무늬를 빠르게 지우며 색감과 글자 선명도를 유지합니다. 잔 격자가 남으면 [정밀] 또는 [영역 지정]을 사용하세요.'}
          </p>
        </div>
      )}

      {installed && model && (
        <div className="ai-model-footer">
          <span>오프라인 모델 준비됨 ({formatModelBytes(model.installedBytes)})</span>
          <button
            type="button"
            className="link"
            disabled={busy || aiWorking || downloading}
            onClick={() => onDeleteModel(model.id)}
          >
            모델 삭제
          </button>
        </div>
      )}
    </section>
  )
}
