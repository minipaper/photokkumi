import { useEffect, useRef, type ReactNode } from 'react'
import { CATEGORY_LABELS, type FontCategory } from '../shared/fonts'
import type { LibrarySticker } from '../shared/library'
import {
  BUBBLE_STYLES, CAPTION_CANVASES, CAPTION_LIMITS, CAPTION_SPOTS, CAPTION_TEXTS, DIVIDER_ICONS, DIVIDER_LIMITS, DIVIDER_PRESETS, DIVIDER_TEXTS,
  MAX_CAPTION_LINE, MAX_CAPTION_LINES, MAX_DIVIDER_TEXT, extraFonts, validCaptionText,
  type CaptionSpec, type DividerIcon, type DividerSpec
} from '../shared/maker-extra'
import { drawDividerIcon } from './maker-extra-draw'
import { previewFamily } from './text'
import { ColorField } from './TextPanel'

/** Controls for the 구분선 and 캐릭터 문구 kinds of 스티커 만들기 (state lives in StickerMaker). */
function Range({ label, value, min, max, step = 1, unit = '', disabled, format, onChange }: {
  label: string; value: number; min: number; max: number; step?: number; unit?: string; disabled: boolean; format?(value: number): string; onChange(value: number): void
}) {
  return <label className="maker-range"><span>{label}</span>
    <input type="range" aria-label={label} min={min} max={max} step={step} value={value} disabled={disabled}
      onChange={e => { if (Number.isFinite(e.target.valueAsNumber)) onChange(e.target.valueAsNumber) }} />
    <span className="slider-value" aria-hidden="true">{format ? format(value) : value}{unit}</span>
  </label>
}
/** App-bundled fonts only, read from the list (fonts added to the app show up here by themselves). */
function FontSelect({ label, value, disabled, onChange }: { label: string; value: string; disabled: boolean; onChange(value: string): void }) {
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
    <div className="field-row"><span>주 색</span><ColorField label="구분선 주 색" value={spec.color} disabled={busy} onLive={color => onChange({ color })} onCommit={() => undefined} />
      <span>포인트</span><ColorField label="구분선 포인트 색" value={spec.point} disabled={busy} onLive={point => onChange({ point })} onCommit={() => undefined} />
      <span>테두리</span><ColorField label="구분선 테두리 색" value={spec.outline} disabled={busy} onLive={outline => onChange({ outline })} onCommit={() => undefined} /></div>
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

export type CaptionTab = 'character' | 'text'
export function CaptionPanel({ tab, spec, busy, library, missing, onChange }: {
  tab: CaptionTab; spec: CaptionSpec; busy: boolean; library: readonly LibrarySticker[]
  /** The picked sticker is no longer in the library. */
  missing: boolean
  onChange(patch: Partial<CaptionSpec>): void
}) {
  if (tab === 'character') return <section className="maker-panel maker-fields" aria-label="캐릭터">
    {library.length ? <div className="caption-library" role="radiogroup" aria-label="캐릭터 고르기">
      {library.map(item => <button key={item.id} role="radio" aria-checked={spec.asset === item.id} aria-label={`캐릭터: ${item.name}`} title={item.name} disabled={busy}
        onClick={() => onChange({ asset: item.id })}><img loading="lazy" src={`app://bundle/stickers/${item.id}.png`} alt="" width="48" height="48" /></button>)}
    </div> : <p className="hint maker-empty">스티커 라이브러리가 비어 있어요. 사진 편집의 스티커 목록에서 캐릭터 PNG를 등록하면 여기에서 고를 수 있어요.</p>}
    {missing && <p className="hint">고른 캐릭터가 라이브러리에 없습니다. 다른 캐릭터를 골라 주세요.</p>}
    <div className="field-row"><span>캔버스</span><div className="segmented three" role="radiogroup" aria-label="캔버스 크기">
      {CAPTION_CANVASES.map(size => <button key={size} role="radio" aria-checked={spec.canvas === size} disabled={busy} onClick={() => onChange({ canvas: size })}>{size}</button>)}
    </div></div>
    <Range label="캐릭터 크기" value={Math.round(spec.scale * 100)} min={CAPTION_LIMITS.scale[0] * 100} max={CAPTION_LIMITS.scale[1] * 100} disabled={busy} unit="%" onChange={value => onChange({ scale: value / 100 })} />
    <Range label="가로 위치" value={Math.round(spec.offsetX * 100)} min={CAPTION_LIMITS.offset[0] * 100} max={CAPTION_LIMITS.offset[1] * 100} disabled={busy} onChange={value => onChange({ offsetX: value / 100 })} />
    <Range label="세로 위치" value={Math.round(spec.offsetY * 100)} min={CAPTION_LIMITS.offset[0] * 100} max={CAPTION_LIMITS.offset[1] * 100} disabled={busy} onChange={value => onChange({ offsetY: value / 100 })} />
    <label className="check"><input type="checkbox" checked={spec.border > 0} disabled={busy} onChange={e => onChange({ border: e.target.checked ? 12 : 0 })} />흰 테두리(칼선)</label>
    {spec.border > 0 && <Range label="테두리 두께" value={spec.border} min={1} max={CAPTION_LIMITS.border[1]} disabled={busy} unit="px" onChange={border => onChange({ border })} />}
    <p className="hint">투명 배경 PNG 캐릭터가 잘 어울립니다. 정사각형 투명 PNG로 저장돼요.</p>
  </section>
  return <section className="maker-panel maker-fields" aria-label="캐릭터 글자">
    <label><span className="field-head">문구 <small>{MAX_CAPTION_LINES}줄 · 한 줄 {MAX_CAPTION_LINE}자까지</small></span>
      <textarea aria-label="캐릭터 문구" rows={2} spellCheck={false} value={spec.text} disabled={busy}
        onChange={e => { if (validCaptionText(e.target.value)) onChange({ text: e.target.value }) }} /></label>
    <div className="maker-chips" aria-label="자주 쓰는 문구">
      {CAPTION_TEXTS.map(text => <button key={text} disabled={busy} aria-pressed={spec.text === text} onClick={() => onChange({ text })}>{text}</button>)}
    </div>
    <FontSelect label="캐릭터 문구 글꼴" value={spec.font} disabled={busy} onChange={font => onChange({ font })} />
    <Range label="글자 크기" value={spec.textSize} min={CAPTION_LIMITS.textSize[0]} max={CAPTION_LIMITS.textSize[1]} disabled={busy} unit="px" onChange={textSize => onChange({ textSize })} />
    <div className="field-row"><span>글자색</span><ColorField label="캐릭터 문구 글자색" value={spec.textColor} disabled={busy} onLive={textColor => onChange({ textColor })} onCommit={() => undefined} />
      <label className="check"><input type="checkbox" checked={spec.outline} disabled={busy} onChange={e => onChange({ outline: e.target.checked })} />흰 외곽선</label></div>
    {spec.outline && <Range label="외곽선 두께" value={spec.outlineWidth} min={CAPTION_LIMITS.outlineWidth[0]} max={CAPTION_LIMITS.outlineWidth[1]} disabled={busy} unit="px" onChange={outlineWidth => onChange({ outlineWidth })} />}
    <Range label="기울기" value={spec.rotation} min={CAPTION_LIMITS.rotation[0]} max={CAPTION_LIMITS.rotation[1]} disabled={busy} unit="°" onChange={rotation => onChange({ rotation })} />
    <div className="segmented four" role="group" aria-label="문구 위치">
      {CAPTION_SPOTS.map(spot => <button key={spot.id} disabled={busy} aria-pressed={Math.abs(spec.x - spot.x) < 0.005 && Math.abs(spec.y - spot.y) < 0.005}
        onClick={() => onChange({ x: spot.x, y: spot.y })}>{spot.name}</button>)}
    </div>
    <div className="segmented caption-bubbles" role="radiogroup" aria-label="말풍선">
      {BUBBLE_STYLES.map(style => <button key={style.id} role="radio" aria-checked={spec.bubble === style.id} disabled={busy} onClick={() => onChange({ bubble: style.id })}>{style.name}</button>)}
    </div>
    {spec.bubble !== 'none' && <div className="field-row"><span>말풍선 색</span><ColorField label="말풍선 색" value={spec.bubbleColor} disabled={busy} onLive={bubbleColor => onChange({ bubbleColor })} onCommit={() => undefined} /></div>}
    <p className="hint">미리보기에서 글자를 끌어 옮길 수 있어요(미리보기를 누른 뒤 화살표 키로도 이동).</p>
  </section>
}
