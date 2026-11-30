import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent } from 'react'
import {
  DEFAULT_EMOTICON, DEFAULT_USER_CHARACTER, EMOTICON_CHARACTERS, EMOTICON_THEMES, MAX_MY_EMOTICONS,
  USER_EMOTICON_CHARACTERS, emoticonCharacterName, emoticonName, migrateEmoticonSpec, migrateLegacyMakerCaption,
  parseEmoticonAsset, parseEmoticonManifest, parseMyEmoticons, presetAsset, userAsset,
  type EmoticonCharacter, type EmoticonPreset, type EmoticonSpec, type EmoticonTheme, type MyEmoticon,
  type UserEmoticon, type UserEmoticonCharacter
} from '../shared/emoticon'
import {
  BUBBLE_STYLES, CAPTION_CANVASES, CAPTION_LIMITS, CAPTION_SPOTS, CAPTION_TEXTS, MAX_CAPTION_LINE, MAX_CAPTION_LINES, validCaptionText
} from '../shared/maker-extra'
import { FontSelect, Range } from './MakerExtraPanels'
import { PictureImport, openPicture, type OpenedPicture } from './PictureImport'
import { fontBold, renderCaption, resizeEmoticonCanvas, type CaptionImage } from './maker-extra-draw'
import { loadPref, savePref } from './remember'
import { stickerPng } from './sticker-draw'
import { ensureFont } from './text'
import { ColorField } from './TextPanel'

interface EmoticonOutputState { canSave: boolean; canCopy: boolean; saving: boolean; copying: boolean }
interface Props {
  active: boolean
  outputFolder: string | null
  outputSize: number
  actionsRef?: MutableRefObject<{ save(): void; copy(): void }>
  onOutputChange?(state: EmoticonOutputState): void
  onSaved(folderLabel: string): void
  onStatus(text: string): void
  onError(text: string): void
  onBusyChange(busy: boolean): void
}

type EmoticonTab = 'character' | 'text' | 'layout' | 'mine'
type CharFilter = 'all' | EmoticonCharacter | 'mine'

const STATE_KEY = 'pk.emoticon'
const MINE_KEY = 'pk.emoticonMine'
const LEGACY_EXTRA_KEY = 'pk.makerExtra'
const anyValue = (value: unknown): value is unknown => value !== undefined

let myIds = 0
const newId = () => `${Date.now().toString(36)}-${++myIds}`

const captionFonts = (spec: EmoticonSpec) => ensureFont(spec.font, fontBold(spec.font))

function loadInitialSpec(): EmoticonSpec {
  const saved = loadPref(STATE_KEY, undefined as unknown, anyValue)
  if (saved !== undefined) return migrateEmoticonSpec(saved)
  const legacy = loadPref(LEGACY_EXTRA_KEY, undefined as unknown, anyValue)
  return migrateLegacyMakerCaption(legacy) ?? DEFAULT_EMOTICON
}

function loadCardImage(spec: EmoticonSpec, presets: readonly EmoticonPreset[]): Promise<CaptionImage | null> {
  const parsed = parseEmoticonAsset(spec.asset)
  if (!parsed) return Promise.resolve(null)
  const src = parsed.kind === 'preset'
    ? (() => { const found = presets.find(item => item.id === parsed.id); return found ? `emoticons/${found.file}` : '' })()
    : `app://bundle/emoticons-user/${parsed.id}.png`
  if (!src) return Promise.resolve(null)
  return new Promise(resolve => {
    const image = new Image()
    image.onload = () => resolve({ source: image, width: image.naturalWidth, height: image.naturalHeight })
    image.onerror = () => resolve(null)
    image.src = src
  })
}

function EmoticonMineCard({ spec, presets, label, disabled, onClick }: {
  spec: EmoticonSpec; presets: readonly EmoticonPreset[]; label: string; disabled: boolean; onClick(): void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const key = JSON.stringify(spec)
  useEffect(() => {
    let alive = true
    const timer = setTimeout(() => {
      void (async () => {
        await captionFonts(spec)
        const image = await loadCardImage(spec, presets)
        const rendered = renderCaption(spec, image)
        const node = canvas.current, context = node?.getContext('2d')
        if (!alive || !node || !context) return
        const ratio = window.devicePixelRatio || 1
        node.width = Math.round(124 * ratio); node.height = Math.round(76 * ratio)
        context.clearRect(0, 0, node.width, node.height)
        const scale = Math.min(node.width * 0.9 / rendered.width, node.height * 0.86 / rendered.height, ratio * 1.2)
        const w = rendered.width * scale, h = rendered.height * scale
        context.drawImage(rendered, (node.width - w) / 2, (node.height - h) / 2, w, h)
      })().catch(() => undefined)
    }, 120)
    return () => { alive = false; clearTimeout(timer) }
  }, [key, presets, spec])
  return <button className="maker-card" disabled={disabled} aria-label={label} title={label} onClick={onClick}>
    <canvas ref={canvas} width={124} height={76} aria-hidden="true" />
  </button>
}

export function EmoticonMaker({ active, outputFolder, outputSize, actionsRef, onOutputChange, onSaved, onStatus, onError, onBusyChange }: Props) {
  const api = window.photokkumi
  const [presets, setPresets] = useState<EmoticonPreset[]>([])
  const [presetsError, setPresetsError] = useState('')
  const [userItems, setUserItems] = useState<UserEmoticon[]>([])
  const [spec, setSpecState] = useState<EmoticonSpec>(loadInitialSpec)
  const [mine, setMine] = useState<MyEmoticon[]>(() => parseMyEmoticons(loadPref(MINE_KEY, [] as unknown, anyValue)))
  const [tab, setTab] = useState<EmoticonTab>('character')
  const [charFilter, setCharFilter] = useState<CharFilter>('all')
  const [themeFilter, setThemeFilter] = useState<'all' | EmoticonTheme>('all')
  const [backdrop, setBackdrop] = useState<'white' | 'checker' | 'dark'>('white')
  const [work, setWork] = useState<'save' | 'copy' | 'import' | 'edit' | 'delete' | null>(null)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [character, setCharacter] = useState<{ asset: string; image: CaptionImage & { source: ImageBitmap } } | null>(null)
  const [characterError, setCharacterError] = useState('')
  const [renderError, setRenderError] = useState('')
  const [picture, setPicture] = useState<OpenedPicture | null>(null)
  const [editingUser, setEditingUser] = useState<{ id: string; name: string; character: UserEmoticonCharacter; theme: EmoticonTheme } | null>(null)
  const importDialog = useRef<HTMLDialogElement>(null)
  const editDialog = useRef<HTMLDialogElement>(null)
  const preview = useRef<HTMLCanvasElement>(null)
  const busy = work !== null

  useEffect(() => { onBusyChange(busy) }, [busy, onBusyChange])
  useEffect(() => { savePref(STATE_KEY, spec) }, [spec])
  useEffect(() => () => picture?.bitmap.close(), [picture])
  useEffect(() => {
    const dialog = importDialog.current
    if (!dialog) return
    if (picture && !dialog.open) dialog.showModal()
    else if (!picture && dialog.open) dialog.close()
  }, [picture])
  useEffect(() => {
    const dialog = editDialog.current
    if (!dialog) return
    if (editingUser && !dialog.open) dialog.showModal()
    else if (!editingUser && dialog.open) dialog.close()
  }, [editingUser])

  // Load bundled preset manifest once.
  useEffect(() => {
    let alive = true
    void fetch('emoticons/manifest.json')
      .then(response => { if (!response.ok) throw new Error('기본 이모티콘 목록을 읽지 못했습니다.'); return response.json() })
      .then(json => {
        if (!alive) return
        const manifest = parseEmoticonManifest(json)
        setPresets(manifest.items)
        setPresetsError('')
        setSpecState(current => current.asset || !manifest.items.length ? current : { ...current, asset: presetAsset(manifest.items[0].id) })
      })
      .catch((error: unknown) => { if (alive) setPresetsError(error instanceof Error ? error.message : '기본 이모티콘을 불러오지 못했습니다.') })
    return () => { alive = false }
  }, [])

  // Load user's own emoticon characters ("내 캐릭터") from the separate userData store.
  useEffect(() => {
    let alive = true
    void api.listEmoticons().then(result => {
      if (!alive) return
      if (result.ok) setUserItems(result.value)
      else onError(result.error)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [api, onError])

  const setSpec = (patch: Partial<EmoticonSpec>) => setSpecState(current => ({ ...current, ...patch }))
  const parsedAsset = useMemo(() => parseEmoticonAsset(spec.asset), [spec.asset])
  const activePreset = useMemo(() => parsedAsset?.kind === 'preset' ? presets.find(item => item.id === parsedAsset.id) ?? null : null, [parsedAsset, presets])
  const activeUser = useMemo(() => parsedAsset?.kind === 'user' ? userItems.find(item => item.id === parsedAsset.id) ?? null : null, [parsedAsset, userItems])
  const assetMissing = !!parsedAsset && (parsedAsset.kind === 'preset' ? presets.length > 0 && !activePreset : !activeUser)

  // Decode the selected character (bundled preset or user emoticon) at full size only while this mode is active.
  useEffect(() => {
    if (!active || !parsedAsset) { setCharacter(null); setCharacterError(''); return }
    let alive = true
    const load = async () => {
      let blob: Blob
      if (parsedAsset.kind === 'preset') {
        const found = presets.find(item => item.id === parsedAsset.id)
        if (!found) { setCharacter(null); return }
        const response = await fetch(`emoticons/${found.file}`)
        if (!response.ok) throw new Error('프리셋 이미지를 읽지 못했습니다.')
        blob = await response.blob()
      } else {
        if (!userItems.some(item => item.id === parsedAsset.id)) { setCharacter(null); return }
        const result = await api.readEmoticon(parsedAsset.id)
        if (!result.ok) throw new Error(result.error)
        blob = new Blob([new Uint8Array(result.value.bytes)], { type: 'image/png' })
      }
      const bitmap = await createImageBitmap(blob)
      if (!alive) { bitmap.close(); return }
      setCharacter({ asset: spec.asset, image: { source: bitmap, width: bitmap.width, height: bitmap.height } })
      setCharacterError('')
    }
    void load().catch((error: unknown) => {
      if (alive) { setCharacter(null); setCharacterError(error instanceof Error ? error.message : '캐릭터를 읽지 못했습니다.') }
    })
    return () => { alive = false }
  }, [active, api, parsedAsset, presets, userItems, spec.asset])

  useEffect(() => () => character?.image.source.close(), [character])
  const characterImage = character && character.asset === spec.asset ? character.image : null

  const renderCurrent = useCallback(async (): Promise<HTMLCanvasElement | null> => {
    await captionFonts(spec)
    if (!characterImage && !spec.text.trim()) return null
    return renderCaption(spec, characterImage)
  }, [spec, characterImage])

  const renderExport = useCallback(async (): Promise<HTMLCanvasElement | null> => {
    await captionFonts(spec)
    if (!characterImage && !spec.text.trim()) return null
    const renderCanvasSize = CAPTION_CANVASES.find(c => c >= Math.max(spec.canvas, outputSize)) ?? 800
    const rendered = renderCaption({ ...spec, canvas: renderCanvasSize }, characterImage)
    return resizeEmoticonCanvas(rendered, outputSize)
  }, [spec, characterImage, outputSize])

  useEffect(() => {
    let alive = true
    void renderCurrent().then(canvas => {
      if (!alive) return
      const node = preview.current, context = node?.getContext('2d')
      if (!node || !context) return
      try {
        setRenderError('')
        if (!canvas) { node.width = node.height = 1; context.clearRect(0, 0, 1, 1); setSize(null); return }
        node.width = canvas.width; node.height = canvas.height
        context.clearRect(0, 0, node.width, node.height)
        context.drawImage(canvas, 0, 0)
        setSize({ width: canvas.width, height: canvas.height })
      } catch (error) { setRenderError(error instanceof Error ? error.message : '이모티콘을 그리지 못했습니다.'); setSize(null) }
    }).catch((error: unknown) => { if (alive) { setRenderError(error instanceof Error ? error.message : '이모티콘을 그리지 못했습니다.'); setSize(null) } })
    return () => { alive = false }
  }, [renderCurrent])

  const act = useCallback(async (kindOfWork: 'save' | 'copy' | 'import' | 'edit' | 'delete', action: () => Promise<void>) => {
    setWork(kindOfWork); onError('')
    try { await action() }
    catch (error) { onError(error instanceof Error ? error.message : kindOfWork === 'copy' ? '클립보드에 복사하지 못했습니다.' : '이모티콘 작업에 실패했습니다.') }
    finally { setWork(null) }
  }, [onError])

  const currentAssetName = activePreset?.name ?? activeUser?.name ?? ''
  const currentName = emoticonName(spec, currentAssetName)

  const saveCurrent = () => {
    if (busy || !size) return
    void act('save', async () => {
      const canvas = await renderExport()
      if (!canvas) throw new Error('그릴 내용이 없습니다. 캐릭터를 고르거나 글자를 입력해 주세요.')
      const png = await stickerPng(canvas)
      const result = await api.saveMakerStickers({ items: [{ name: currentName, png }], category: '이모티콘' })
      if (!result.ok) throw new Error(result.error)
      if (!result.value) { onStatus('저장이 취소되었습니다.'); return }
      onSaved(result.value.folderLabel)
      onStatus(`이모티콘 저장 완료 · ${result.value.names[0]}`)
    })
  }

  const copyCurrent = () => {
    if (busy || !size) return
    void act('copy', async () => {
      const canvas = await renderExport()
      if (!canvas) throw new Error('그릴 내용이 없습니다. 캐릭터를 고르거나 글자를 입력해 주세요.')
      const png = await stickerPng(canvas)
      const result = await api.copyImage(png)
      if (!result.ok) throw new Error(result.error)
      onStatus('클립보드에 복사했습니다 · 블로그 에디터에서 Ctrl+V로 붙여넣으세요.')
    })
  }
  const canOutput = !busy && !!size
  const saving = work === 'save'
  const copying = work === 'copy'
  if (actionsRef) actionsRef.current = { save: saveCurrent, copy: copyCurrent }
  useEffect(() => {
    onOutputChange?.({ canSave: canOutput, canCopy: canOutput, saving, copying })
  }, [canOutput, saving, copying, onOutputChange])

  const saveShortcut = useRef(saveCurrent)
  saveShortcut.current = saveCurrent
  useEffect(() => {
    if (!active) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's' || event.repeat) return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault(); saveShortcut.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])

  const openImport = () => {
    if (busy) return
    void act('import', async () => {
      const opened = await openPicture()
      if (opened) setPicture(opened)
    })
  }

  const removeUserEmoticon = (id: string) => {
    if (busy) return
    void act('delete', async () => {
      const result = await api.deleteEmoticon(id)
      if (!result.ok) throw new Error(result.error)
      setUserItems(result.value)
      if (spec.asset === userAsset(id)) setSpec({ asset: presets[0] ? presetAsset(presets[0].id) : '' })
      onStatus('내 캐릭터에서 삭제했습니다.')
    })
  }

  const startEditUser = (item: UserEmoticon) => {
    if (busy) return
    setEditingUser({ id: item.id, name: item.name, character: item.character, theme: item.theme })
  }

  const saveEditUser = () => {
    if (busy || !editingUser) return
    const trimmed = editingUser.name.trim()
    if (!trimmed) return
    const target = editingUser
    void act('edit', async () => {
      const result = await api.updateEmoticon(target.id, { name: trimmed, character: target.character, theme: target.theme })
      if (!result.ok) throw new Error(result.error)
      setUserItems(result.value)
      setEditingUser(null)
      onStatus('내 캐릭터 정보를 저장했습니다.')
    })
  }

  const selectPreset = (item: EmoticonPreset) => {
    setSpecState(current => {
      const currentTrimmed = current.text.trim()
      const prevDefault = activePreset?.defaultCaption ?? ''
      const unchanged = !currentTrimmed || current.text === DEFAULT_EMOTICON.text || (!!prevDefault && current.text === prevDefault)
      const nextText = unchanged && item.defaultCaption && validCaptionText(item.defaultCaption)
        ? item.defaultCaption
        : current.text
      return { ...current, asset: presetAsset(item.id), text: nextText }
    })
  }

  const storeMine = (next: MyEmoticon[]) => { setMine(next); savePref(MINE_KEY, next) }
  const saveMine = () => {
    if (mine.length >= MAX_MY_EMOTICONS) return
    storeMine([{ id: newId(), spec: structuredClone(spec) }, ...mine])
    onStatus('내 이모티콘에 저장했습니다.')
  }

  // Drag text on the preview (or nudge with arrow keys when focused).
  const drag = useRef<{ x: number; y: number; startX: number; startY: number; width: number; height: number } | null>(null)
  const clampUnit = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000
  const startDrag = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (busy) return
    const rect = event.currentTarget.getBoundingClientRect()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: spec.x, y: spec.y, startX: event.clientX, startY: event.clientY, width: rect.width, height: rect.height }
  }
  const moveDrag = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const start = drag.current
    if (!start) return
    setSpec({ x: clampUnit(start.x + (event.clientX - start.startX) / start.width), y: clampUnit(start.y + (event.clientY - start.startY) / start.height) })
  }
  const endDrag = () => { drag.current = null }
  const nudge = (event: ReactKeyboardEvent<HTMLCanvasElement>) => {
    if (busy) return
    const step = event.shiftKey ? 0.05 : 0.01
    const delta = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, number[]>)[event.key]
    if (!delta) return
    event.preventDefault()
    setSpec({ x: clampUnit(spec.x + delta[0]), y: clampUnit(spec.y + delta[1]) })
  }

  const poolPresets = useMemo(
    () => charFilter === 'mine' ? [] : charFilter === 'all' ? presets : presets.filter(item => item.character === charFilter),
    [presets, charFilter]
  )
  const poolUser = useMemo(
    () => charFilter === 'mine' || charFilter === 'all' ? userItems : userItems.filter(item => item.character === charFilter),
    [userItems, charFilter]
  )
  const themeCounts = useMemo(() => {
    const counts = new Map<EmoticonTheme, number>()
    for (const item of poolPresets) counts.set(item.theme, (counts.get(item.theme) ?? 0) + 1)
    for (const item of poolUser) counts.set(item.theme, (counts.get(item.theme) ?? 0) + 1)
    return counts
  }, [poolPresets, poolUser])
  const totalInChar = poolPresets.length + poolUser.length
  const activeThemes = useMemo(() => EMOTICON_THEMES.filter(theme => (themeCounts.get(theme) ?? 0) > 0), [themeCounts])
  const effectiveTheme: 'all' | EmoticonTheme = themeFilter === 'all' || (themeCounts.get(themeFilter) ?? 0) > 0 ? themeFilter : 'all'
  const filteredPresets = useMemo(
    () => effectiveTheme === 'all' ? poolPresets : poolPresets.filter(item => item.theme === effectiveTheme),
    [poolPresets, effectiveTheme]
  )
  const filteredUser = useMemo(
    () => effectiveTheme === 'all' ? poolUser : poolUser.filter(item => item.theme === effectiveTheme),
    [poolUser, effectiveTheme]
  )

  const quickCaptions = useMemo(() => {
    const suggested = activePreset?.suggestedCaptions ?? []
    const combined = [...suggested]
    for (const text of CAPTION_TEXTS) if (!combined.includes(text)) combined.push(text)
    return combined.slice(0, 10)
  }, [activePreset])

  const mineLabel = (item: MyEmoticon) => {
    const parsed = parseEmoticonAsset(item.spec.asset)
    const name = parsed?.kind === 'preset' ? presets.find(entry => entry.id === parsed.id)?.name
      : parsed?.kind === 'user' ? userItems.find(entry => entry.id === parsed.id)?.name : ''
    return emoticonName(item.spec, name)
  }

  return <div className="maker-workspace" aria-label="이모티콘 만들기">
    <div className="maker-main">
      <div className={`maker-preview ${backdrop}`} data-testid="emoticon-preview">
        <canvas ref={preview} width={1} height={1} aria-label="이모티콘 미리보기 (글자를 끌어 옮기기)" hidden={!size}
          className="draggable" tabIndex={0}
          onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} onKeyDown={nudge} />
        {!size && <p className="hint">{renderError || characterError || presetsError || '캐릭터를 고르거나 문구를 입력하면 여기에 보입니다.'}</p>}
      </div>
      <div className="view-tools">
        <span className="hint">미리보기 바탕</span>
        {([['white', '흰색'], ['checker', '투명'], ['dark', '어두운 색']] as const).map(([value, label]) =>
          <button key={value} aria-pressed={backdrop === value} onClick={() => setBackdrop(value)}>{label}</button>)}
        <span className="maker-size" data-testid="emoticon-size">{size ? `${outputSize} × ${outputSize} px · 투명 PNG` : ''}</span>
      </div>
    </div>
    <aside className="maker-side">
      <div className="side-tabs" role="tablist" aria-label="이모티콘 만들기 패널">
        <button role="tab" aria-selected={tab === 'character'} onClick={() => setTab('character')}>캐릭터</button>
        <button role="tab" aria-selected={tab === 'text'} onClick={() => setTab('text')}>글자</button>
        <button role="tab" aria-selected={tab === 'layout'} onClick={() => setTab('layout')}>배치</button>
        <button role="tab" aria-selected={tab === 'mine'} onClick={() => setTab('mine')}>내 이모티콘</button>
      </div>
      {tab === 'character' ? <section className="maker-panel emoticon-browser" aria-label="캐릭터 고르기">
        <div className="emoticon-filters" role="radiogroup" aria-label="캐릭터 분류">
          <button role="radio" aria-checked={charFilter === 'all'} disabled={busy} onClick={() => setCharFilter('all')}>전체</button>
          {EMOTICON_CHARACTERS.map(item => <button key={item.id} role="radio" aria-checked={charFilter === item.id} disabled={busy}
            onClick={() => setCharFilter(item.id)}>{item.name}</button>)}
          <button role="radio" aria-checked={charFilter === 'mine'} disabled={busy} onClick={() => setCharFilter('mine')}>내 캐릭터{userItems.length ? ` (${userItems.length})` : ''}</button>
        </div>
        {totalInChar > 0 && <div className="maker-chips emoticon-themes" role="radiogroup" aria-label="주제 분류">
          <button role="radio" aria-checked={effectiveTheme === 'all'} disabled={busy} onClick={() => setThemeFilter('all')}>전체 주제 <small>{totalInChar}</small></button>
          {activeThemes.map(theme => <button key={theme} role="radio" aria-checked={effectiveTheme === theme} disabled={busy}
            onClick={() => setThemeFilter(theme)}>{theme} <small>{themeCounts.get(theme)}</small></button>)}
        </div>}
        {charFilter === 'mine' ? <>
          <div className="emoticon-mine-head">
            <span className="hint">사진 스티커 라이브러리와 따로 보관됩니다.</span>
            <button disabled={busy} onClick={openImport}>+ 그림 가져오기</button>
          </div>
          {filteredUser.length ? <div className="emoticon-grid" role="radiogroup" aria-label="내 캐릭터 목록">
            {filteredUser.map(item => <div key={item.id} className="emoticon-tile">
              <button role="radio" aria-checked={spec.asset === userAsset(item.id)} aria-label={`내 캐릭터: ${item.name}`}
                title={`${item.name} (${emoticonCharacterName(item.character)} · ${item.theme})`} disabled={busy}
                onClick={() => setSpec({ asset: userAsset(item.id) })}>
                <img loading="lazy" src={`app://bundle/emoticons-user/${item.id}.png`} alt="" width="56" height="56" />
                <span className="emoticon-name">{item.name}</span>
                <small className="emoticon-tag">{item.theme}</small>
              </button>
              <button className="edit" disabled={busy} aria-label={`내 캐릭터 ${item.name} 편집`} title="이름·캐릭터·주제 편집" onClick={() => startEditUser(item)}>✎</button>
              <button className="remove" disabled={busy} aria-label={`내 캐릭터 ${item.name} 삭제`} title="내 캐릭터 삭제" onClick={() => removeUserEmoticon(item.id)}>×</button>
            </div>)}
          </div> : <p className="hint maker-empty">아직 추가한 내 캐릭터가 없어요. 위의 <b>+ 그림 가져오기</b>로 흰 배경 그림이나 시트를 잘라 넣으세요.</p>}
        </> : <>
          {presetsError && <p className="hint" role="alert">{presetsError}</p>}
          {assetMissing && <p className="hint">고른 캐릭터를 찾지 못했습니다. 다른 캐릭터를 골라 주세요.</p>}
          <div className="emoticon-grid" role="radiogroup" aria-label="기본 캐릭터 프리셋">
            {filteredUser.map(item => <div key={`u-${item.id}`} className="emoticon-tile">
              <button role="radio" aria-checked={spec.asset === userAsset(item.id)} aria-label={`내 캐릭터: ${item.name}`}
                title={`${item.name} (${emoticonCharacterName(item.character)} · ${item.theme})`} disabled={busy}
                onClick={() => setSpec({ asset: userAsset(item.id) })}>
                <img loading="lazy" src={`app://bundle/emoticons-user/${item.id}.png`} alt="" width="56" height="56" />
                <span className="emoticon-name">{item.name}</span>
                <small className="emoticon-tag">{item.theme}</small>
              </button>
              <button className="edit" disabled={busy} aria-label={`내 캐릭터 ${item.name} 편집`} title="이름·캐릭터·주제 편집" onClick={() => startEditUser(item)}>✎</button>
              <button className="remove" disabled={busy} aria-label={`내 캐릭터 ${item.name} 삭제`} title="내 캐릭터 삭제" onClick={() => removeUserEmoticon(item.id)}>×</button>
            </div>)}
            {filteredPresets.map(item => <div key={item.id} className="emoticon-tile">
              <button role="radio" aria-checked={spec.asset === presetAsset(item.id)} aria-label={`프리셋: ${item.name}`}
                title={`${item.name} (${emoticonCharacterName(item.character)} · ${item.theme})`} disabled={busy}
                onClick={() => selectPreset(item)}>
                <img loading="lazy" src={`emoticons/${item.file}`} alt="" width="56" height="56" />
                <span className="emoticon-name">{item.name}</span>
                <small className="emoticon-tag">{item.theme}</small>
              </button>
            </div>)}
          </div>
          <p className="hint emoticon-license">기본 캐릭터: AI 도구로 제작 · 블로그·SNS 게시용으로 자유롭게 사용 · 그림 파일 재배포·판매 금지</p>
        </>}
      </section> : tab === 'text' ? <section className="maker-panel maker-fields" aria-label="이모티콘 글자">
        <label><span className="field-head">문구 <small>{MAX_CAPTION_LINES}줄 · 한 줄 {MAX_CAPTION_LINE}자까지</small></span>
          <textarea aria-label="이모티콘 문구" rows={2} spellCheck={false} value={spec.text} disabled={busy}
            onChange={e => { if (validCaptionText(e.target.value)) setSpec({ text: e.target.value }) }} /></label>
        <div className="maker-chips" aria-label="추천 문구">
          {quickCaptions.map(text => <button key={text} disabled={busy} aria-pressed={spec.text === text} onClick={() => setSpec({ text })}>{text.replace(/\n/g, ' ')}</button>)}
        </div>
        <FontSelect label="이모티콘 글꼴" value={spec.font} disabled={busy} onChange={font => setSpec({ font })} />
        <Range label="글자 크기" value={spec.textSize} min={CAPTION_LIMITS.textSize[0]} max={CAPTION_LIMITS.textSize[1]} disabled={busy} unit="px" onChange={textSize => setSpec({ textSize })} />
        <div className="field-row"><span>글자색</span><ColorField label="이모티콘 글자색" value={spec.textColor} disabled={busy} onLive={textColor => setSpec({ textColor })} onCommit={() => undefined} />
          <label className="check"><input type="checkbox" checked={spec.outline} disabled={busy} onChange={e => setSpec({ outline: e.target.checked })} />흰 외곽선</label></div>
        {spec.outline && <Range label="외곽선 두께" value={spec.outlineWidth} min={CAPTION_LIMITS.outlineWidth[0]} max={CAPTION_LIMITS.outlineWidth[1]} disabled={busy} unit="px" onChange={outlineWidth => setSpec({ outlineWidth })} />}
        <Range label="기울기" value={spec.rotation} min={CAPTION_LIMITS.rotation[0]} max={CAPTION_LIMITS.rotation[1]} disabled={busy} unit="°" onChange={rotation => setSpec({ rotation })} />
        <div className="segmented four" role="group" aria-label="문구 위치">
          {CAPTION_SPOTS.map(spot => <button key={spot.id} disabled={busy} aria-pressed={Math.abs(spec.x - spot.x) < 0.005 && Math.abs(spec.y - spot.y) < 0.005}
            onClick={() => setSpec({ x: spot.x, y: spot.y })}>{spot.name}</button>)}
        </div>
        <div className="segmented caption-bubbles" role="radiogroup" aria-label="말풍선">
          {BUBBLE_STYLES.map(style => <button key={style.id} role="radio" aria-checked={spec.bubble === style.id} disabled={busy} onClick={() => setSpec({ bubble: style.id })}>{style.name}</button>)}
        </div>
        {spec.bubble !== 'none' && <div className="field-row"><span>말풍선 색</span><ColorField label="말풍선 색" value={spec.bubbleColor} disabled={busy} onLive={bubbleColor => setSpec({ bubbleColor })} onCommit={() => undefined} /></div>}
        <p className="hint">미리보기에서 글자를 끌어 옮길 수 있어요(미리보기를 누른 뒤 화살표 키로도 이동).</p>
      </section> : tab === 'layout' ? <section className="maker-panel maker-fields" aria-label="캐릭터 배치">
        <div className="field-row"><span>캔버스</span><div className="segmented three" role="radiogroup" aria-label="캔버스 크기">
          {CAPTION_CANVASES.map(canvas => <button key={canvas} role="radio" aria-checked={spec.canvas === canvas} disabled={busy} onClick={() => setSpec({ canvas })}>{canvas}</button>)}
        </div></div>
        <Range label="캐릭터 크기" value={Math.round(spec.scale * 100)} min={CAPTION_LIMITS.scale[0] * 100} max={CAPTION_LIMITS.scale[1] * 100} disabled={busy} unit="%" onChange={value => setSpec({ scale: value / 100 })} />
        <Range label="가로 위치" value={Math.round(spec.offsetX * 100)} min={CAPTION_LIMITS.offset[0] * 100} max={CAPTION_LIMITS.offset[1] * 100} disabled={busy} onChange={value => setSpec({ offsetX: value / 100 })} />
        <Range label="세로 위치" value={Math.round(spec.offsetY * 100)} min={CAPTION_LIMITS.offset[0] * 100} max={CAPTION_LIMITS.offset[1] * 100} disabled={busy} onChange={value => setSpec({ offsetY: value / 100 })} />
        <label className="check"><input type="checkbox" checked={spec.border > 0} disabled={busy} onChange={e => setSpec({ border: e.target.checked ? 12 : 0 })} />흰 테두리(칼선)</label>
        {spec.border > 0 && <Range label="테두리 두께" value={spec.border} min={1} max={CAPTION_LIMITS.border[1]} disabled={busy} unit="px" onChange={border => setSpec({ border })} />}
        <p className="hint">정사각형 투명 PNG(상단 출력 크기 · 40~800px)로 저장하거나 클립보드에 복사해 블로그에 바로 붙여넣을 수 있어요.</p>
      </section> : <section className="maker-panel" aria-label="내 이모티콘 목록">
        <div className="maker-grid" aria-label="내 이모티콘">
          <button className="maker-card save" disabled={busy || !size || mine.length >= MAX_MY_EMOTICONS} onClick={saveMine}
            title={mine.length >= MAX_MY_EMOTICONS ? `내 이모티콘은 ${MAX_MY_EMOTICONS}개까지 저장됩니다` : '지금 이모티콘(캐릭터·문구·스타일)을 저장'}>＋<span>지금 이모티콘 저장</span></button>
          {mine.map((item, index) => <div key={item.id} className="my-template">
            <EmoticonMineCard spec={item.spec} presets={presets} label={`내 이모티콘 ${index + 1}: ${mineLabel(item)}`} disabled={busy}
              onClick={() => setSpecState(item.spec)} />
            <button className="remove" disabled={busy} aria-label={`내 이모티콘 ${index + 1} 삭제`} title="내 이모티콘 삭제"
              onClick={() => storeMine(mine.filter(entry => entry.id !== item.id))}>×</button>
          </div>)}
        </div>
        <p className="hint">자주 쓰는 캐릭터와 문구 조합을 저장해 두고 다시 쓰세요.</p>
      </section>}
      <div className="maker-footer">
        {outputSize < 160 && <p className="hint emoticon-small-hint">작은 크기({outputSize}px)에서는 짧은 문구가 더 잘 읽혀요.</p>}
        <div className="gif-output"><span>출력 폴더</span><span className="folder-name" title={outputFolder ?? undefined}>{outputFolder ?? '미지정 · 저장 시 선택'}</span></div>
      </div>
    </aside>
    <dialog ref={importDialog} className="library-dialog" aria-label="내 캐릭터 그림 가져오기" onCancel={event => { event.preventDefault(); if (!busy) setPicture(null) }}>
      {picture && <PictureImport target="emoticons" picture={picture} emoticonCount={userItems.length} busy={busy}
        run={action => act('import', action)} onOpenAnother={openImport} onClose={() => setPicture(null)}
        onAddedEmoticons={(emoticons, text, firstId) => {
          setUserItems(emoticons)
          if (firstId) setSpec({ asset: userAsset(firstId) })
          setCharFilter('mine')
          setStatusSafe(onStatus, text)
          setPicture(null)
        }} />}
    </dialog>
    <dialog ref={editDialog} className="emoticon-edit-dialog" aria-label="내 캐릭터 편집" onCancel={event => { event.preventDefault(); if (!busy) setEditingUser(null) }}>
      {editingUser && <form className="emoticon-edit-form" onSubmit={event => { event.preventDefault(); saveEditUser() }}>
        <h3>내 캐릭터 편집</h3>
        <label>이름
          <input aria-label="내 캐릭터 이름" maxLength={80} value={editingUser.name} disabled={busy}
            onChange={event => setEditingUser(current => current ? { ...current, name: event.target.value } : null)} />
        </label>
        <label>캐릭터
          <select aria-label="내 캐릭터 분류" value={editingUser.character} disabled={busy}
            onChange={event => setEditingUser(current => current ? { ...current, character: event.target.value as UserEmoticonCharacter } : null)}>
            <option value={DEFAULT_USER_CHARACTER}>기타</option>
            {USER_EMOTICON_CHARACTERS.filter(item => item.id !== DEFAULT_USER_CHARACTER).map(item =>
              <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label>주제
          <select aria-label="내 캐릭터 주제" value={editingUser.theme} disabled={busy}
            onChange={event => setEditingUser(current => current ? { ...current, theme: event.target.value as EmoticonTheme } : null)}>
            {EMOTICON_THEMES.map(item => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <div className="emoticon-edit-actions">
          <button type="button" disabled={busy} onClick={() => setEditingUser(null)}>취소</button>
          <button type="submit" className="primary" disabled={busy || !editingUser.name.trim()}>저장</button>
        </div>
      </form>}
    </dialog>
  </div>
}

function setStatusSafe(onStatus: (text: string) => void, text: string) {
  onStatus(text)
}
