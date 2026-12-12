import type { UpdateState } from '../shared/update'
import type { Mode } from './ModeRail'

interface Props {
  mode: Mode
  hasPhoto: boolean
  status: string
  error: string
  suppressError: boolean
  update: UpdateState | null
  dismissedUpdate: string | null
  onDismissUpdate(version: string | null): void
  onUpdateAction(action: 'check' | 'download' | 'install'): void
  onOpenShortcuts?(): void
}

export function StatusBar({
  mode,
  hasPhoto,
  status,
  error,
  suppressError,
  update,
  dismissedUpdate,
  onDismissUpdate,
  onUpdateAction,
  onOpenShortcuts
}: Props) {
  const hint = mode === 'photo' && hasPhoto
    ? 'Ctrl+S 저장 · Ctrl+Shift+C 복사 · Ctrl+V 붙여넣기 · Ctrl+Z 실행 취소 · \\ 원본 비교 · B 가림 · T 글자 · C 자르기 · ? 단축키'
    : mode === 'thumb'
      ? 'Ctrl+S 썸네일 저장 · Ctrl+Shift+C 복사 · Ctrl+Z 실행 취소 · Ctrl+D 복제 · Delete 삭제 · T 글자 · ? 단축키'
      : mode === 'maker'
        ? 'Ctrl+S PNG로 저장 · Ctrl+Shift+C 복사 · 문장에서 [ ]로 감싼 글자는 강조됩니다 · ? 단축키'
        : mode === 'emoticon'
          ? 'Ctrl+S PNG로 저장 · Ctrl+Shift+C 복사 · 미리보기에서 글자를 끌거나 방향키로 옮길 수 있어요 · ? 단축키'
          : mode === 'card'
            ? 'Ctrl+S PNG로 저장 · Ctrl+Shift+C 복사 · 내용 길이에 맞춰 카드 높이가 자동으로 늘어납니다 · ? 단축키'
            : mode === 'collage'
              ? 'Ctrl+S 합친 사진 저장 · Ctrl+Shift+C 복사 · 칸 끌기 위치 · 휠 확대 · 방향키 이동 · +/− 확대 · ? 단축키'
              : mode === 'illust'
                ? 'Ctrl+S 결과 저장 · Ctrl+Shift+C 복사 · 사진은 이 PC 밖으로 나가지 않습니다 · ? 단축키'
                : ''

  return (
    <footer className="statusbar">
      <p role="status" aria-live="polite">{status || (hint ? <span className="shortcuts">{hint}</span> : '')}</p>
      {error && !suppressError && <p role="alert">{error}</p>}
      <div className="update-area" role="group" aria-label="업데이트">
        {update?.status === 'available' && dismissedUpdate !== update.version && <>
          <span className="update-note">새 버전 {update.version}</span>
          <button className="primary small" onClick={() => onUpdateAction('download')}>업데이트</button>
          <button className="link" onClick={() => onDismissUpdate(update.version ?? null)}>나중에</button>
        </>}
        {update?.status === 'downloading' && <span className="update-note">새 버전 {update.version} 내려받는 중 <progress max={100} value={update.percent ?? 0} aria-label="업데이트 내려받는 중" /> {update.percent ?? 0}%</span>}
        {update?.status === 'ready' && <>
          <span className="update-note">새 버전 {update.version} 준비됨</span>
          <button className="primary small" title="저장하지 않은 편집이 있으면 먼저 저장 여부를 묻습니다" onClick={() => onUpdateAction('install')}>다시 시작해서 설치</button>
        </>}
        {update?.status === 'error' && <>
          <span className="update-note error">{update.message}</span>
          <button className="small" onClick={() => onUpdateAction('download')}>다시 시도</button>
        </>}
        {onOpenShortcuts && (
          <button type="button" className="link shortcuts-trigger" aria-label="단축키 안내" title="단축키 안내 (? 또는 F1)" onClick={onOpenShortcuts}>?</button>
        )}
        {update && <button className="link version" disabled={update.status === 'unsupported' || update.status === 'downloading'}
          title={update.status === 'unsupported' ? '설치한 Windows 앱에서만 업데이트를 확인합니다' : '업데이트 확인'} onClick={() => onUpdateAction('check')}>v{update.current}</button>}
      </div>
    </footer>
  )
}
