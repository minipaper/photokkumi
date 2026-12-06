import { useEffect, useRef } from 'react'

interface ShortcutEntry {
  keys: string
  desc: string
}

interface ShortcutGroup {
  title: string
  items: readonly ShortcutEntry[]
}

const GROUPS: readonly ShortcutGroup[] = [
  {
    title: '파일 · 저장 · 클립보드',
    items: [
      { keys: 'Ctrl + S', desc: '현재 작업 저장 (이동 없음)' },
      { keys: 'Ctrl + Shift + C', desc: '현재 이미지 클립보드 복사' },
      { keys: 'Ctrl + V', desc: '클립보드 이미지 바로 불러오기 (사진 편집)' },
      { keys: 'Ctrl + Z', desc: '실행 취소' },
      { keys: 'Ctrl + Shift + Z / Ctrl + Y', desc: '다시 실행' },
      { keys: '? 또는 F1', desc: '단축키 안내 열기 / 닫기' }
    ]
  },
  {
    title: '사진 편집 · 배치',
    items: [
      { keys: 'B', desc: '블러·모자이크 가림 도구 켜기/끄기' },
      { keys: 'T', desc: '글자 넣기' },
      { keys: 'C', desc: '자르기·회전 탭 열기' },
      { keys: '\\ (누르고 있기)', desc: '원본 사진과 비교' },
      { keys: 'Ctrl + D', desc: '선택한 스티커·항목 복제' },
      { keys: 'Delete / Backspace', desc: '선택한 항목 삭제' },
      { keys: '방향키 / Shift + 방향키', desc: '선택 항목 1px / 10px 이동' },
      { keys: 'Alt + 드래그', desc: '중앙·정렬 자석 스냅 임시 해제' }
    ]
  },
  {
    title: '보기 · 기타 모드',
    items: [
      { keys: 'Ctrl + 휠', desc: '캔버스 확대 / 축소' },
      { keys: 'Enter / Esc', desc: '자르기 완료 / 도구·선택 해제' },
      { keys: '[ / ]', desc: '동영상 시작·끝 구간 지정' },
      { keys: '+ / −', desc: '사진 합치기 칸 확대·축소' }
    ]
  }
]

interface Props {
  open: boolean
  onClose(): void
}

export function ShortcutsModal({ open, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) { if (!dialog.open) dialog.showModal() }
    else if (dialog.open) dialog.close()
  }, [open])

  return (
    <dialog
      ref={dialogRef}
      className="shortcuts-dialog"
      aria-labelledby="shortcuts-title"
      onCancel={event => { event.preventDefault(); onClose() }}
      onClick={event => { if (event.target === dialogRef.current) onClose() }}
    >
      <div className="shortcuts-head">
        <h2 id="shortcuts-title">키보드 단축키</h2>
        <button type="button" className="icon" aria-label="닫기" onClick={onClose}>×</button>
      </div>
      <div className="shortcuts-body">
        {GROUPS.map(group => (
          <section key={group.title} className="shortcuts-group">
            <h3>{group.title}</h3>
            <dl>
              {group.items.map(item => (
                <div key={item.keys} className="shortcut-row">
                  <dt><kbd>{item.keys}</kbd></dt>
                  <dd>{item.desc}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="shortcuts-note">macOS에서는 Ctrl 대신 Cmd 키를 사용할 수 있습니다.</p>
    </dialog>
  )
}
