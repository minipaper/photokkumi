import { useState } from 'react'
import { formatModelBytes } from '../shared/ai-models'
import type { IllustCutout } from './IllustCanvas'
import type { StudioEngine } from './studio-engine'

/** Two-column picture tiles; a tile whose picture is missing shows its name as a plain text tile. */
export function TileGrid<Id extends string>({ label, kind, items, value, onChange }: { label: string; kind: 'style' | 'scene'; items: readonly { id: Id; label: string }[]; value: Id; onChange(id: Id): void }) {
  const [missing, setMissing] = useState<readonly Id[]>([])
  return <div className="studio-tiles" role="group" aria-label={label}>
    {items.map(item => {
      const text = missing.includes(item.id)
      return <button key={item.id} className={`studio-tile${text ? ' text' : ''}`} aria-pressed={value === item.id} onClick={() => onChange(item.id)}>
        {!text && <img src={`studio/${kind}-${item.id}.webp`} alt="" draggable={false} onError={() => setMissing(current => current.includes(item.id) ? current : [...current, item.id])} />}
        <span>{item.label}</span>
      </button>
    })}
  </div>
}

export function Segmented<Id extends string>({ label, items, value, disabled, onChange }: { label: string; items: readonly { id: Id; label: string }[]; value: Id; disabled?: boolean; onChange(id: Id): void }) {
  return <div className={`segmented${items.length === 3 ? ' three' : ''}`} role="radiogroup" aria-label={label}>
    {items.map(item => <button key={item.id} role="radio" aria-checked={value === item.id} disabled={disabled} onClick={() => onChange(item.id)}>{item.label}</button>)}
  </div>
}

/** Shown instead of the make button until the engine files are on this PC. */
export function InstallCard({ engine }: { engine: StudioEngine }) {
  const { status, download } = engine
  if (!status) return null
  if (!status.supported) return <p className="studio-note">AI 변환은 Windows용 앱에서 쓸 수 있습니다.</p>
  if (download) {
    const percent = Math.floor(download.received / download.total * 100)
    return <div className="ai-progress-box">
      <progress aria-label="AI 파일 내려받기 진행률" max={download.total} value={download.received} />
      <div className="ai-progress-row"><span>{download.phase === 'verifying' ? '파일을 확인하는 중…' : download.phase === 'unpacking' ? '압축을 푸는 중…' : `${formatModelBytes(download.received)} / ${formatModelBytes(download.total)} · ${percent}%`}</span>
        <button onClick={() => void engine.cancelInstall()}>취소</button></div>
    </div>
  }
  return <>
    <p className="studio-note">처음 한 번 AI 파일 {formatModelBytes(status.totalBytes)}를 내려받습니다. 사진은 이 PC 밖으로 나가지 않습니다. 받은 뒤에는 인터넷 없이 씁니다.</p>
    {status.hardware === 'slow' && <p className="studio-note">그래픽카드가 없거나 메모리가 적은 PC에서는 한 장에 여러 분 걸릴 수 있습니다.</p>}
    <button className="primary" onClick={() => void engine.install()}>{status.receivedBytes > 0 ? '이어받기' : '내려받기'}</button>
  </>
}

export function LayerTools({ layers, selected, onSelect, onOrder, onFlip, onFeather, onRemove }: {
  layers: readonly IllustCutout[]; selected: IllustCutout
  onSelect(id: string): void; onOrder(direction: -1 | 1): void; onFlip(): void; onFeather(value: number): void; onRemove(): void
}) {
  return <>
    <label className="field-row"><span>누끼</span><select aria-label="누끼 레이어" value={selected.id} onChange={event => onSelect(event.target.value)}>
      {layers.map(({ id, sourceName }, index) => <option key={id} value={id}>{index + 1}. {sourceName}</option>)}
    </select></label>
    <label className="field-row"><span>테두리</span><select aria-label="가장자리 페더링" value={selected.feather} onChange={event => onFeather(Number(event.target.value))}>
      <option value={0}>또렷하게</option><option value={2}>약하게 흐림</option><option value={4}>중간 흐림</option><option value={8}>강하게 흐림</option>
    </select></label>
    <div className="studio-layer-actions">
      <button disabled={selected.id === layers.at(-1)?.id} onClick={() => onOrder(1)}>앞으로</button>
      <button disabled={selected.id === layers[0]?.id} onClick={() => onOrder(-1)}>뒤로</button>
      <button aria-label="좌우 반전" aria-pressed={selected.flipped} onClick={onFlip}>반전</button>
      <button aria-label="선택 누끼 삭제" onClick={onRemove}>삭제</button>
    </div>
  </>
}
