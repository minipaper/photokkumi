import { bundledFont, DEFAULT_FONT } from './fonts'

/**
 * 요약 카드 만들기: Naver blog info summary cards & review scorecards rendered to PNG.
 * Four structured card kinds share one theme/style/font/width configuration.
 */
export type InfoCardKind = 'place' | 'review' | 'compare' | 'checklist'
export const INFO_CARD_KINDS: readonly InfoCardKind[] = ['place', 'review', 'compare', 'checklist']
export const INFO_CARD_KIND_LABELS: Record<InfoCardKind, string> = {
  place: '맛집·장소',
  review: '리뷰 총평',
  compare: 'A vs B',
  checklist: '체크리스트'
}

export type InfoCardThemeId = 'peach' | 'rose' | 'matcha' | 'lavender' | 'mocha' | 'ocean' | 'mint' | 'mono'
export interface InfoCardTheme {
  id: InfoCardThemeId
  name: string
  /** Main card paper / background color */
  bg: string
  /** Soft secondary container / tint surface */
  surface: string
  /** Primary accent color (also stored in style.accent when the theme is selected) */
  color: string
  /** Harmonizing secondary accent (Color Hunt multi-tone pairing) */
  secondary: string
  /** Deep tinted ink for high-contrast readable typography (never harsh pure black) */
  ink: string
  /** Soft muted caption ink */
  muted: string
}
export const INFO_CARD_THEMES: readonly InfoCardTheme[] = [
  { id: 'peach', name: '버터 피치', bg: '#fffaf3', surface: '#ffead3', color: '#d46743', secondary: '#ebb06b', ink: '#3b2821', muted: '#85675a' },
  { id: 'rose', name: '로즈 밀크', bg: '#fff8f9', surface: '#f6e1dc', color: '#b45a78', secondary: '#e2a3a3', ink: '#3d222c', muted: '#866370' },
  { id: 'matcha', name: '크림 말차', bg: '#f8faf2', surface: '#e7efd9', color: '#4d7c54', secondary: '#e4ad52', ink: '#233225', muted: '#647666' },
  { id: 'lavender', name: '라벤더 크림', bg: '#faf8ff', surface: '#ece5ff', color: '#7561d6', secondary: '#ee9cb8', ink: '#2b2345', muted: '#6f658c' },
  { id: 'mocha', name: '모카 라떼', bg: '#fcf8f2', surface: '#f0e4d5', color: '#8d5b3e', secondary: '#cca072', ink: '#31231a', muted: '#7d6859' },
  { id: 'ocean', name: '오션 선셋', bg: '#f5fafd', surface: '#ddeff6', color: '#2f7da6', secondary: '#ee9d60', ink: '#1b3446', muted: '#5d788b' },
  { id: 'mint', name: '레몬 민트', bg: '#f6fcf9', surface: '#dff3ea', color: '#2b8b76', secondary: '#ebb84d', ink: '#1d352f', muted: '#5b7971' },
  { id: 'mono', name: '모노 잉크', bg: '#fcfcfa', surface: '#f0efe9', color: '#252528', secondary: '#d46743', ink: '#18181b', muted: '#696970' }
]
export const INFO_CARD_THEME_IDS: readonly InfoCardThemeId[] = INFO_CARD_THEMES.map(item => item.id)
export const infoCardThemeById = (id: InfoCardThemeId): InfoCardTheme =>
  INFO_CARD_THEMES.find(item => item.id === id) ?? INFO_CARD_THEMES[0]

export type InfoCardCardStyle = 'sticker' | 'receipt' | 'editorial' | 'soft'
export const INFO_CARD_STYLES: readonly InfoCardCardStyle[] = ['sticker', 'receipt', 'editorial', 'soft']
export const INFO_CARD_STYLE_LABELS: Record<InfoCardCardStyle, string> = {
  sticker: '다꾸 스티커',
  receipt: '영수증',
  editorial: '매거진',
  soft: '소프트'
}

export type InfoCardWidth = 600 | 720 | 860 | 1080
export const INFO_CARD_WIDTHS: readonly InfoCardWidth[] = [600, 720, 860, 1080]
export const DEFAULT_INFO_CARD_WIDTH: InfoCardWidth = 720

export const MAX_PLACE_ROWS = 10
export const MAX_REVIEW_METRICS = 5
export const MAX_REVIEW_PROS = 6
export const MAX_REVIEW_CONS = 6
export const MAX_COMPARE_ROWS = 8
export const MAX_CHECKLIST_ITEMS = 12
export const MAX_MY_INFO_CARDS = 30

export const MAX_TITLE_LEN = 50
export const MAX_BADGE_LEN = 36
export const MAX_LABEL_LEN = 24
export const MAX_VALUE_LEN = 120
export const MAX_BULLET_LEN = 100
export const MAX_SUMMARY_LEN = 200
export const MAX_FILE_NAME_LEN = 60

export const MAX_INFO_CARD_PNG_BYTES = 24 * 1024 * 1024
export const MAX_INFO_CARD_PIXELS = 16_000_000
export const MAX_INFO_CARD_HEIGHT = 8192

export interface PlaceRow { label: string; value: string }
export interface PlaceCardData {
  title: string
  badge: string
  rating: number
  showRating: boolean
  rows: PlaceRow[]
  comment: string
}

export interface ReviewMetric { label: string; score: number }
export interface ReviewCardData {
  title: string
  badge: string
  rating: number
  metrics: ReviewMetric[]
  pros: string[]
  cons: string[]
  summary: string
}

export type CompareWinner = 'none' | 'left' | 'right'
export interface CompareRow { feature: string; left: string; right: string; winner?: CompareWinner }
export interface CompareCardData {
  title: string
  leftName: string
  rightName: string
  rows: CompareRow[]
  conclusion: string
}

export interface ChecklistItem { text: string; checked: boolean; note?: string }
export interface ChecklistCardData {
  title: string
  subtitle: string
  items: ChecklistItem[]
}

export interface InfoCardStyle {
  theme: InfoCardThemeId
  accent: string
  cardStyle: InfoCardCardStyle
  fontId: string
  width: InfoCardWidth
}

export interface InfoCardDataMap {
  place: PlaceCardData
  review: ReviewCardData
  compare: CompareCardData
  checklist: ChecklistCardData
}

export interface InfoCardState {
  kind: InfoCardKind
  data: InfoCardDataMap
  style: InfoCardStyle
}

export type InfoCardSpec =
  | { kind: 'place'; data: PlaceCardData; style: InfoCardStyle }
  | { kind: 'review'; data: ReviewCardData; style: InfoCardStyle }
  | { kind: 'compare'; data: CompareCardData; style: InfoCardStyle }
  | { kind: 'checklist'; data: ChecklistCardData; style: InfoCardStyle }

export type MyInfoCard = InfoCardSpec & { id: string }

export interface InfoCardSaveRequest {
  name: string
  png: Uint8Array
}

export const DEFAULT_INFO_CARD_BY_KIND: InfoCardDataMap = {
  place: {
    title: '성수 로스터리 카페',
    badge: '카페 · 성수동',
    rating: 4.5,
    showRating: true,
    rows: [
      { label: '위치', value: '서울 성동구 연무장길 42, 1층 (성수역 3번 출구 도보 5분)' },
      { label: '영업시간', value: '매일 10:00 – 21:00 (라스트오더 20:30)' },
      { label: '휴무', value: '매주 월요일 정기 휴무' },
      { label: '주차', value: '매장 앞 2대 가능 · 인근 공영주차장 이용 권장' },
      { label: '대표메뉴', value: '시그니처 바닐라 라떼 6,000원 · 휘낭시에 3,800원' }
    ],
    comment: '채광이 좋고 좌석 간격이 넉넉해서 대화하기도, 작업하기도 편했어요.'
  },
  review: {
    title: '무선 노이즈캔슬링 헤드폰 2주 후기',
    badge: '내돈내산 리뷰',
    rating: 4.5,
    metrics: [
      { label: '음질·밸런스', score: 4.5 },
      { label: '노이즈캔슬링', score: 5 },
      { label: '착용감', score: 4 },
      { label: '배터리', score: 4.5 },
      { label: '가성비', score: 4 }
    ],
    pros: [
      '지하철·카페 소음을 확실히 잡아 주는 노이즈캔슬링',
      '한 번 충전으로 일주일 넘게 쓰는 넉넉한 배터리',
      '멀티포인트 연결 전환이 빠르고 끊김이 적음'
    ],
    cons: [
      '여름철 야외에서는 귀 주변이 다소 답답함',
      '전용 케이스 부피가 작은 가방에는 조금 큰 편'
    ],
    summary: '출퇴근길과 카페 작업이 많다면 만족도가 매우 높은 데일리 헤드폰입니다.'
  },
  compare: {
    title: '여행용 20인치 기내 캐리어 비교',
    leftName: '하드 폴리카보네이트',
    rightName: '알루미늄 프레임',
    rows: [
      { feature: '무게', left: '2.6kg (가벼움)', right: '4.1kg (묵직함)', winner: 'left' },
      { feature: '내구성', left: '탄성 있어 스크래치 무난', right: '충격 보호 매우 우수', winner: 'right' },
      { feature: '수납 확장', left: '지퍼 확장 가능 (+4cm)', right: '확장 불가', winner: 'left' },
      { feature: '가격대', left: '10만 원대 중반', right: '30만 원대 이상', winner: 'left' },
      { feature: '디자인', left: '색상 선택 폭 넓음', right: '고급스러운 메탈 질감', winner: 'right' }
    ],
    conclusion: '가볍고 실용적인 2~3박 여행엔 하드형, 장거리 출장·보호 중시라면 알루미늄을 추천해요.'
  },
  checklist: {
    title: '제주도 3박 4일 출발 전 체크리스트',
    subtitle: '방문 전 체크',
    items: [
      { text: '항공권 모바일 탑승권 · 신분증 챙기기', checked: true, note: '모바일 신분증도 가능' },
      { text: '렌터카 예약 확인 · 운전면허증 지참', checked: true, note: '셔틀 탑승 구역 미리 확인' },
      { text: '숙소 체크인 시간 및 주차 안내 확인', checked: true },
      { text: '인기 맛집·카페 캐치테이블 사전 예약', checked: false, note: '주말 웨이팅 주의' },
      { text: '보조배터리 · 멀티 충전 케이블', checked: false },
      { text: '바람막이 겉옷 · 접이식 우산', checked: false, note: '해안가 일교차 큼' }
    ]
  }
}

export const DEFAULT_INFO_CARD_STYLE: InfoCardStyle = {
  theme: 'peach',
  accent: '#d46743',
  cardStyle: 'sticker',
  fontId: DEFAULT_FONT,
  width: DEFAULT_INFO_CARD_WIDTH
}

const LEGACY_THEME_MAP: Readonly<Record<string, InfoCardThemeId>> = {
  naver: 'matcha',
  violet: 'lavender',
  warm: 'mocha',
  amber: 'peach',
  charcoal: 'mono'
}
const LEGACY_STYLE_MAP: Readonly<Record<string, InfoCardCardStyle>> = {
  clean: 'editorial',
  shadow: 'soft',
  note: 'sticker'
}

/** Upgrades legacy theme/cardStyle ids from earlier saved preferences without losing custom accents. */
export function migrateInfoCardStyle(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const v = raw as Record<string, unknown>
  const theme = typeof v.theme === 'string' && v.theme in LEGACY_THEME_MAP ? LEGACY_THEME_MAP[v.theme] : v.theme
  const cardStyle = typeof v.cardStyle === 'string' && v.cardStyle in LEGACY_STYLE_MAP ? LEGACY_STYLE_MAP[v.cardStyle] : v.cardStyle
  if (theme === v.theme && cardStyle === v.cardStyle) return raw
  return { ...v, theme, cardStyle }
}

export function cloneDefaultData<K extends InfoCardKind>(kind: K): InfoCardDataMap[K] {
  return structuredClone(DEFAULT_INFO_CARD_BY_KIND[kind])
}

export const DEFAULT_INFO_CARD_STATE: InfoCardState = {
  kind: 'place',
  data: structuredClone(DEFAULT_INFO_CARD_BY_KIND),
  style: { ...DEFAULT_INFO_CARD_STYLE }
}

export function activeCardSpec(state: InfoCardState): InfoCardSpec {
  switch (state.kind) {
    case 'place': return { kind: 'place', data: state.data.place, style: state.style }
    case 'review': return { kind: 'review', data: state.data.review, style: state.style }
    case 'compare': return { kind: 'compare', data: state.data.compare, style: state.style }
    case 'checklist': return { kind: 'checklist', data: state.data.checklist, style: state.style }
  }
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/
// eslint-disable-next-line no-control-regex
const FORBIDDEN_FILE_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]/
// eslint-disable-next-line no-control-regex
const FORBIDDEN_FILE_CHARS_ALL = /[<>:"/\\|?*\u0000-\u001f\u007f]/g

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const singleLine = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max && !value.includes('\n') && !value.includes('\r') && !CONTROL.test(value)

const multiLine = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max && !CONTROL.test(value) && value.split('\n').length <= 6

export function validHalfScore(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 5 && Math.round(value * 2) === value * 2
}

export function validInfoCardWidth(value: unknown): value is InfoCardWidth {
  return typeof value === 'number' && (INFO_CARD_WIDTHS as readonly number[]).includes(value)
}

export function validInfoCardStyle(value: unknown): value is InfoCardStyle {
  if (!isPlainObject(value)) return false
  if (Object.keys(value).sort().join(',') !== 'accent,cardStyle,fontId,theme,width') return false
  return typeof value.theme === 'string' && (INFO_CARD_THEME_IDS as readonly string[]).includes(value.theme)
    && typeof value.accent === 'string' && HEX_COLOR.test(value.accent)
    && typeof value.cardStyle === 'string' && (INFO_CARD_STYLES as readonly string[]).includes(value.cardStyle)
    && typeof value.fontId === 'string' && !!bundledFont(value.fontId)
    && validInfoCardWidth(value.width)
}

export function validPlaceCard(value: unknown): value is PlaceCardData {
  if (!isPlainObject(value)) return false
  if (Object.keys(value).sort().join(',') !== 'badge,comment,rating,rows,showRating,title') return false
  if (!singleLine(value.title, MAX_TITLE_LEN) || !singleLine(value.badge, MAX_BADGE_LEN)) return false
  if (!validHalfScore(value.rating) || typeof value.showRating !== 'boolean') return false
  if (!multiLine(value.comment, MAX_SUMMARY_LEN)) return false
  if (!Array.isArray(value.rows) || value.rows.length > MAX_PLACE_ROWS) return false
  return value.rows.every(row => isPlainObject(row) && Object.keys(row).sort().join(',') === 'label,value'
    && singleLine(row.label, MAX_LABEL_LEN) && singleLine(row.value, MAX_VALUE_LEN))
}

export function validReviewCard(value: unknown): value is ReviewCardData {
  if (!isPlainObject(value)) return false
  if (Object.keys(value).sort().join(',') !== 'badge,cons,metrics,pros,rating,summary,title') return false
  if (!singleLine(value.title, MAX_TITLE_LEN) || !singleLine(value.badge, MAX_BADGE_LEN)) return false
  if (!validHalfScore(value.rating) || !multiLine(value.summary, MAX_SUMMARY_LEN)) return false
  if (!Array.isArray(value.metrics) || value.metrics.length > MAX_REVIEW_METRICS) return false
  if (!value.metrics.every(item => isPlainObject(item) && Object.keys(item).sort().join(',') === 'label,score'
    && singleLine(item.label, MAX_LABEL_LEN) && validHalfScore(item.score))) return false
  if (!Array.isArray(value.pros) || value.pros.length > MAX_REVIEW_PROS || !value.pros.every(item => singleLine(item, MAX_BULLET_LEN))) return false
  if (!Array.isArray(value.cons) || value.cons.length > MAX_REVIEW_CONS || !value.cons.every(item => singleLine(item, MAX_BULLET_LEN))) return false
  return true
}

const COMPARE_WINNERS: readonly CompareWinner[] = ['none', 'left', 'right']

export function validCompareCard(value: unknown): value is CompareCardData {
  if (!isPlainObject(value)) return false
  if (Object.keys(value).sort().join(',') !== 'conclusion,leftName,rightName,rows,title') return false
  if (!singleLine(value.title, MAX_TITLE_LEN) || !singleLine(value.leftName, MAX_LABEL_LEN) || !singleLine(value.rightName, MAX_LABEL_LEN)) return false
  if (!multiLine(value.conclusion, MAX_SUMMARY_LEN)) return false
  if (!Array.isArray(value.rows) || value.rows.length > MAX_COMPARE_ROWS) return false
  return value.rows.every(row => {
    if (!isPlainObject(row)) return false
    const keys = Object.keys(row).sort().join(',')
    if (keys !== 'feature,left,right' && keys !== 'feature,left,right,winner') return false
    if (!singleLine(row.feature, MAX_LABEL_LEN) || !singleLine(row.left, MAX_BULLET_LEN) || !singleLine(row.right, MAX_BULLET_LEN)) return false
    return row.winner === undefined || (typeof row.winner === 'string' && (COMPARE_WINNERS as readonly string[]).includes(row.winner))
  })
}

export function validChecklistCard(value: unknown): value is ChecklistCardData {
  if (!isPlainObject(value)) return false
  if (Object.keys(value).sort().join(',') !== 'items,subtitle,title') return false
  if (!singleLine(value.title, MAX_TITLE_LEN) || !singleLine(value.subtitle, MAX_BADGE_LEN)) return false
  if (!Array.isArray(value.items) || value.items.length > MAX_CHECKLIST_ITEMS) return false
  return value.items.every(item => {
    if (!isPlainObject(item)) return false
    const keys = Object.keys(item).sort().join(',')
    if (keys !== 'checked,text' && keys !== 'checked,note,text') return false
    if (typeof item.checked !== 'boolean' || !singleLine(item.text, MAX_BULLET_LEN)) return false
    return item.note === undefined || singleLine(item.note, MAX_BULLET_LEN)
  })
}

export function validInfoCardSpec(value: unknown): value is InfoCardSpec {
  if (!isPlainObject(value)) return false
  if (Object.keys(value).sort().join(',') !== 'data,kind,style') return false
  if (!validInfoCardStyle(value.style)) return false
  switch (value.kind) {
    case 'place': return validPlaceCard(value.data)
    case 'review': return validReviewCard(value.data)
    case 'compare': return validCompareCard(value.data)
    case 'checklist': return validChecklistCard(value.data)
    default: return false
  }
}

export function validInfoCardState(value: unknown): value is InfoCardState {
  if (!isPlainObject(value)) return false
  if (Object.keys(value).sort().join(',') !== 'data,kind,style') return false
  if (typeof value.kind !== 'string' || !(INFO_CARD_KINDS as readonly string[]).includes(value.kind)) return false
  if (!validInfoCardStyle(value.style)) return false
  const data = value.data
  if (!isPlainObject(data)) return false
  if (Object.keys(data).sort().join(',') !== 'checklist,compare,place,review') return false
  return validPlaceCard(data.place)
    && validReviewCard(data.review)
    && validCompareCard(data.compare)
    && validChecklistCard(data.checklist)
}

function validMyInfoCard(value: unknown): value is MyInfoCard {
  if (!isPlainObject(value)) return false
  if (Object.keys(value).sort().join(',') !== 'data,id,kind,style') return false
  if (typeof value.id !== 'string' || value.id.length < 1 || value.id.length > 64 || CONTROL.test(value.id)) return false
  return validInfoCardSpec({ kind: value.kind, data: value.data, style: value.style })
}

/** Parses a persisted InfoCardState, migrating legacy theme/style ids safely. */
export function parseInfoCardState(value: unknown): InfoCardState {
  if (!isPlainObject(value)) return structuredClone(DEFAULT_INFO_CARD_STATE)
  const migrated = { ...value, style: migrateInfoCardStyle(value.style) }
  return validInfoCardState(migrated) ? migrated : structuredClone(DEFAULT_INFO_CARD_STATE)
}

/** Keeps every valid saved card entry; damaged or unsupported entries are dropped cleanly. */
export function parseMyInfoCards(value: unknown): MyInfoCard[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: MyInfoCard[] = []
  for (const item of value) {
    if (result.length >= MAX_MY_INFO_CARDS) break
    const candidate = isPlainObject(item) ? { ...item, style: migrateInfoCardStyle(item.style) } : item
    if (validMyInfoCard(candidate) && !seen.has(candidate.id)) {
      seen.add(candidate.id)
      result.push(candidate)
    }
  }
  return result
}

/** Sanitizes an arbitrary title into a safe filename stem (no path traversal or OS-forbidden chars). */
export function safeInfoCardName(raw: string): string {
  const cleaned = raw
    .replace(FORBIDDEN_FILE_CHARS_ALL, ' ')
    .replace(/\.{2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, MAX_FILE_NAME_LEN)
  return cleaned || '요약카드'
}

/** Validates the filename stem sent over IPC: rejects path traversal, separators, dots, and control chars. */
export function validInfoCardFileName(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (trimmed.length < 1 || trimmed.length > MAX_FILE_NAME_LEN) return false
  if (FORBIDDEN_FILE_CHARS.test(value)) return false
  if (trimmed.includes('..') || trimmed.startsWith('.') || trimmed.endsWith('.')) return false
  return true
}

export function validInfoCardSaveRequest(value: unknown): value is InfoCardSaveRequest {
  if (!isPlainObject(value)) return false
  if (Object.keys(value).sort().join(',') !== 'name,png') return false
  return validInfoCardFileName(value.name)
    && value.png instanceof Uint8Array
    && value.png.byteLength > 0
    && value.png.byteLength <= MAX_INFO_CARD_PNG_BYTES
}

export function infoCardFileName(spec: Pick<InfoCardSpec, 'kind' | 'data'>): string {
  const raw = spec.data.title.trim() || INFO_CARD_KIND_LABELS[spec.kind]
  return safeInfoCardName(raw)
}
