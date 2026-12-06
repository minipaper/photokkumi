import {
  MAX_SPEED_SEGMENTS,
  MIN_SPEED_SEGMENT_SECONDS,
  SEGMENT_SPEEDS,
  VIDEO_SPEEDS,
  hasSpeedChange,
  type SegmentSpeed,
  type SpeedSegment,
  type VideoSpeed
} from '../shared/video-speed'

interface Props {
  baseSpeed: VideoSpeed
  segments: readonly SpeedSegment[]
  rangeStart: number
  rangeEnd: number
  playhead: number
  rawSpan: number
  outputSpan: number
  busy: boolean
  onChangeBaseSpeed(speed: VideoSpeed): void
  onAddSegment(): void
  onUpdateSegment(index: number, next: SpeedSegment): void
  onRemoveSegment(index: number): void
  onClearSegments(): void
  onJumpTo(time: number): void
}

const round1 = (v: number) => Math.round(v * 10) / 10

export function VideoSpeedPanel({
  baseSpeed,
  segments,
  rangeStart,
  rangeEnd,
  playhead,
  rawSpan,
  outputSpan,
  busy,
  onChangeBaseSpeed,
  onAddSegment,
  onUpdateSegment,
  onRemoveSegment,
  onClearSegments,
  onJumpTo
}: Props) {
  const speedActive = hasSpeedChange(baseSpeed, segments)
  const canAdd = !busy && segments.length < MAX_SPEED_SEGMENTS && rawSpan >= MIN_SPEED_SEGMENT_SECONDS

  return (
    <section className="video-speed-panel" aria-label="동영상 배속">
      <div className="speed-base-block">
        <div className="pane-heading">
          <h2>전체 배속</h2>
          {speedActive && (
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() => { onChangeBaseSpeed(1); onClearSegments() }}>
              1× 초기화
            </button>
          )}
        </div>
        <div className="segmented five" role="radiogroup" aria-label="기본 배속">
          {VIDEO_SPEEDS.map(speed => (
            <button
              key={speed}
              type="button"
              role="radio"
              aria-checked={baseSpeed === speed}
              disabled={busy}
              onClick={() => onChangeBaseSpeed(speed)}>
              {speed}×
            </button>
          ))}
        </div>
      </div>

      <div className="speed-segments-head">
        <div className="pane-heading">
          <h2>부분 배속 <small><span data-testid="speed-segment-count">{segments.length}</span>/{MAX_SPEED_SEGMENTS}</small></h2>
          <button
            type="button"
            className="small"
            disabled={!canAdd}
            title="현재 재생 위치에 부분 배속 구간을 추가합니다"
            onClick={onAddSegment}>
            + 구간 추가
          </button>
        </div>
      </div>

      {segments.length > 0 ? (
        <div className="speed-segment-list" aria-label="부분 배속 구간 목록">
          {segments.map((seg, index) => (
            <div key={`${seg.start}-${seg.end}-${index}`} className="speed-segment-card" data-testid={`speed-segment-${index}`}>
              <div className="speed-segment-top">
                <button
                  type="button"
                  className="link speed-segment-jump"
                  disabled={busy}
                  title="이 구간 시작으로 이동"
                  onClick={() => onJumpTo(seg.start)}>
                  구간 {index + 1}
                </button>
                <div className="speed-segment-rates" role="radiogroup" aria-label={`구간 ${index + 1} 배속`}>
                  {SEGMENT_SPEEDS.map(rate => (
                    <button
                      key={rate}
                      type="button"
                      role="radio"
                      aria-checked={seg.speed === rate}
                      disabled={busy}
                      onClick={() => onUpdateSegment(index, { ...seg, speed: rate as SegmentSpeed })}>
                      {rate}×
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="icon speed-segment-del"
                  disabled={busy}
                  aria-label={`구간 ${index + 1} 삭제`}
                  title="구간 삭제"
                  onClick={() => onRemoveSegment(index)}>
                  ×
                </button>
              </div>
              <div className="speed-segment-times">
                <label>
                  <span>시작</span>
                  <input
                    type="number"
                    aria-label={`구간 ${index + 1} 시작`}
                    min={rangeStart}
                    max={Math.max(rangeStart, round1(seg.end - MIN_SPEED_SEGMENT_SECONDS))}
                    step="0.1"
                    disabled={busy}
                    value={seg.start}
                    onChange={e => Number.isFinite(e.target.valueAsNumber) && onUpdateSegment(index, { ...seg, start: e.target.valueAsNumber })}
                  />
                  <button
                    type="button"
                    className="speed-mark-btn"
                    disabled={busy || playhead >= seg.end - MIN_SPEED_SEGMENT_SECONDS}
                    title={`현재 재생 위치(${playhead.toFixed(1)}초)를 시작으로 지정`}
                    onClick={() => onUpdateSegment(index, { ...seg, start: round1(playhead) })}>
                    지금
                  </button>
                </label>
                <label>
                  <span>끝</span>
                  <input
                    type="number"
                    aria-label={`구간 ${index + 1} 끝`}
                    min={Math.min(rangeEnd, round1(seg.start + MIN_SPEED_SEGMENT_SECONDS))}
                    max={rangeEnd}
                    step="0.1"
                    disabled={busy}
                    value={seg.end}
                    onChange={e => Number.isFinite(e.target.valueAsNumber) && onUpdateSegment(index, { ...seg, end: e.target.valueAsNumber })}
                  />
                  <button
                    type="button"
                    className="speed-mark-btn"
                    disabled={busy || playhead <= seg.start + MIN_SPEED_SEGMENT_SECONDS}
                    title={`현재 재생 위치(${playhead.toFixed(1)}초)를 끝으로 지정`}
                    onClick={() => onUpdateSegment(index, { ...seg, end: round1(playhead) })}>
                    지금
                  </button>
                </label>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="hint">특정 구간만 빠르게 감고 싶다면 <b>+ 구간 추가</b>를 누르세요. 재생 시 해당 구간에서 자동으로 빨라집니다.</p>
      )}

      <div className="speed-summary-note">
        <span>예상 길이 <strong data-testid="speed-output-span">{speedActive ? `${rawSpan.toFixed(1)}초 → ${outputSpan.toFixed(1)}초` : `${rawSpan.toFixed(1)}초`}</strong></span>
        {speedActive && <p className="hint">배속 적용 시 MP4 소리는 자동으로 제거(무음)됩니다.</p>}
      </div>
    </section>
  )
}
