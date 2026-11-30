import { describe, expect, it } from 'vitest'
import {
  activeCardSpec,
  DEFAULT_INFO_CARD_BY_KIND,
  DEFAULT_INFO_CARD_STATE,
  DEFAULT_INFO_CARD_STYLE,
  INFO_CARD_KINDS,
  INFO_CARD_THEMES,
  infoCardFileName,
  MAX_CHECKLIST_ITEMS,
  MAX_COMPARE_ROWS,
  MAX_INFO_CARD_PNG_BYTES,
  MAX_MY_INFO_CARDS,
  MAX_PLACE_ROWS,
  MAX_REVIEW_CONS,
  MAX_REVIEW_METRICS,
  MAX_REVIEW_PROS,
  parseInfoCardState,
  parseMyInfoCards,
  safeInfoCardName,
  validChecklistCard,
  validCompareCard,
  validHalfScore,
  validInfoCardFileName,
  validInfoCardSaveRequest,
  validInfoCardSpec,
  validInfoCardState,
  validInfoCardStyle,
  validPlaceCard,
  validReviewCard,
  type MyInfoCard
} from '../src/shared/info-card'

describe('요약 카드 데이터 모델 및 기본 샘플', () => {
  it('4종 기본 샘플과 기본 상태가 모두 유효하다', () => {
    expect(INFO_CARD_KINDS).toEqual(['place', 'review', 'compare', 'checklist'])
    expect(INFO_CARD_THEMES).toHaveLength(8)
    expect(validInfoCardStyle(DEFAULT_INFO_CARD_STYLE)).toBe(true)
    expect(validPlaceCard(DEFAULT_INFO_CARD_BY_KIND.place)).toBe(true)
    expect(validReviewCard(DEFAULT_INFO_CARD_BY_KIND.review)).toBe(true)
    expect(validCompareCard(DEFAULT_INFO_CARD_BY_KIND.compare)).toBe(true)
    expect(validChecklistCard(DEFAULT_INFO_CARD_BY_KIND.checklist)).toBe(true)
    expect(validInfoCardState(DEFAULT_INFO_CARD_STATE)).toBe(true)
    for (const kind of INFO_CARD_KINDS) {
      const state = { ...DEFAULT_INFO_CARD_STATE, kind }
      expect(validInfoCardState(state)).toBe(true)
      expect(validInfoCardSpec(activeCardSpec(state))).toBe(true)
      expect(validInfoCardFileName(infoCardFileName(activeCardSpec(state)))).toBe(true)
    }
  })

  it('0.5 단위 점수·별점만 허용한다', () => {
    for (const score of [0, 0.5, 1, 2.5, 4.5, 5]) expect(validHalfScore(score)).toBe(true)
    for (const bad of [-0.5, 0.25, 3.3, 5.5, NaN, Infinity, '4.5']) expect(validHalfScore(bad)).toBe(false)
  })

  it('잘못된 스타일·글꼴·너비·추가 키를 거부한다', () => {
    expect(validInfoCardStyle({ ...DEFAULT_INFO_CARD_STYLE, theme: 'unknown' })).toBe(false)
    expect(validInfoCardStyle({ ...DEFAULT_INFO_CARD_STYLE, accent: '#03c75' })).toBe(false)
    expect(validInfoCardStyle({ ...DEFAULT_INFO_CARD_STYLE, accent: 'red' })).toBe(false)
    expect(validInfoCardStyle({ ...DEFAULT_INFO_CARD_STYLE, cardStyle: 'neon' })).toBe(false)
    expect(validInfoCardStyle({ ...DEFAULT_INFO_CARD_STYLE, fontId: 'system:Arial' })).toBe(false)
    expect(validInfoCardStyle({ ...DEFAULT_INFO_CARD_STYLE, fontId: 'missing-font' })).toBe(false)
    expect(validInfoCardStyle({ ...DEFAULT_INFO_CARD_STYLE, width: 500 })).toBe(false)
    expect(validInfoCardStyle({ ...DEFAULT_INFO_CARD_STYLE, extra: true })).toBe(false)
    expect(validInfoCardState({ ...DEFAULT_INFO_CARD_STATE, kind: 'unknown' })).toBe(false)
    expect(validInfoCardState({ ...DEFAULT_INFO_CARD_STATE, extra: 1 })).toBe(false)
  })

  it('항목 수 초과 및 제어문자·줄바꿈 침입을 거부한다', () => {
    expect(validPlaceCard({
      ...DEFAULT_INFO_CARD_BY_KIND.place,
      rows: Array.from({ length: MAX_PLACE_ROWS + 1 }, (_, i) => ({ label: `항목${i}`, value: '값' }))
    })).toBe(false)
    expect(validPlaceCard({
      ...DEFAULT_INFO_CARD_BY_KIND.place,
      title: '줄바꿈\n불가'
    })).toBe(false)
    expect(validPlaceCard({
      ...DEFAULT_INFO_CARD_BY_KIND.place,
      comment: '제어문자\u0000포함'
    })).toBe(false)

    expect(validReviewCard({
      ...DEFAULT_INFO_CARD_BY_KIND.review,
      metrics: Array.from({ length: MAX_REVIEW_METRICS + 1 }, (_, i) => ({ label: `항목${i}`, score: 4 }))
    })).toBe(false)
    expect(validReviewCard({
      ...DEFAULT_INFO_CARD_BY_KIND.review,
      pros: Array.from({ length: MAX_REVIEW_PROS + 1 }, () => '장점')
    })).toBe(false)
    expect(validReviewCard({
      ...DEFAULT_INFO_CARD_BY_KIND.review,
      cons: Array.from({ length: MAX_REVIEW_CONS + 1 }, () => '단점')
    })).toBe(false)

    expect(validCompareCard({
      ...DEFAULT_INFO_CARD_BY_KIND.compare,
      rows: Array.from({ length: MAX_COMPARE_ROWS + 1 }, () => ({ feature: '항목', left: 'A', right: 'B', winner: 'none' }))
    })).toBe(false)
    expect(validCompareCard({
      ...DEFAULT_INFO_CARD_BY_KIND.compare,
      rows: [{ feature: '무게', left: 'A', right: 'B', winner: 'both' }]
    })).toBe(false)

    expect(validChecklistCard({
      ...DEFAULT_INFO_CARD_BY_KIND.checklist,
      items: Array.from({ length: MAX_CHECKLIST_ITEMS + 1 }, () => ({ text: '항목', checked: false }))
    })).toBe(false)
  })
})

describe('저장 요청 검증 및 파일명 안전화', () => {
  const samplePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

  it('정상 저장 요청을 허용하고 악성 파일명·경로 탐색·초과 크기를 거부한다', () => {
    expect(validInfoCardSaveRequest({ name: '성수 로스터리 카페', png: samplePng })).toBe(true)

    for (const badName of ['', '   ', '../evil', '..\\evil', 'a/b', 'a\\b', '.secret', 'trailing.', 'foo..bar', 'bad:name', 'bad*name', 'a\nb', 'a\u0000b', '가'.repeat(61)]) {
      expect(validInfoCardFileName(badName), `reject ${JSON.stringify(badName)}`).toBe(false)
      expect(validInfoCardSaveRequest({ name: badName, png: samplePng })).toBe(false)
    }

    expect(validInfoCardSaveRequest({ name: '정상', png: new Uint8Array() })).toBe(false)
    expect(validInfoCardSaveRequest({ name: '정상', png: [137, 80, 78, 71] })).toBe(false)
    expect(validInfoCardSaveRequest({ name: '정상', png: new Uint8Array(MAX_INFO_CARD_PNG_BYTES + 1) })).toBe(false)
    expect(validInfoCardSaveRequest({ name: '정상', png: samplePng, path: '/tmp/out.png' })).toBe(false)
  })

  it('safeInfoCardName은 위험 문자를 정리하고 빈 이름엔 기본값을 돌려준다', () => {
    expect(safeInfoCardName('../evil/path:test*?.png')).toBe('evil path test .png')
    expect(safeInfoCardName('...///...')).toBe('요약카드')
    expect(safeInfoCardName('   성수 카페   ')).toBe('성수 카페')
  })
})

describe('parseMyInfoCards 손상 데이터 복원', () => {
  it('손상된 항목·중복 ID·한도 초과분을 걸러 내고 유효한 항목만 보존한다', () => {
    const validPlace: MyInfoCard = {
      id: 'card-1',
      kind: 'place',
      data: structuredClone(DEFAULT_INFO_CARD_BY_KIND.place),
      style: { ...DEFAULT_INFO_CARD_STYLE }
    }
    const validCheck: MyInfoCard = {
      id: 'card-2',
      kind: 'checklist',
      data: structuredClone(DEFAULT_INFO_CARD_BY_KIND.checklist),
      style: { ...DEFAULT_INFO_CARD_STYLE, theme: 'rose', accent: '#db4b78' }
    }
    const duplicate: MyInfoCard = { ...validPlace }
    const mismatched = { id: 'bad-1', kind: 'review', data: DEFAULT_INFO_CARD_BY_KIND.place, style: DEFAULT_INFO_CARD_STYLE }
    const corrupted = { id: 'bad-2', kind: 'compare', data: null, style: { width: 999 } }

    const parsed = parseMyInfoCards([null, 'broken', validPlace, mismatched, duplicate, corrupted, validCheck])
    expect(parsed).toHaveLength(2)
    expect(parsed.map(item => item.id)).toEqual(['card-1', 'card-2'])

    const tooMany = Array.from({ length: MAX_MY_INFO_CARDS + 5 }, (_, i) => ({
      ...validPlace,
      id: `card-${i}`
    }))
    expect(parseMyInfoCards(tooMany)).toHaveLength(MAX_MY_INFO_CARDS)
    expect(parseMyInfoCards('not-an-array')).toEqual([])
    expect(parseMyInfoCards(null)).toEqual([])
  })

  it('구버전 테마(naver/clean/note 등)는 새 팔레트와 스타일로 안전하게 이관된다', () => {
    const legacyState = {
      ...DEFAULT_INFO_CARD_STATE,
      style: { ...DEFAULT_INFO_CARD_STYLE, theme: 'naver', cardStyle: 'clean' }
    }
    const migrated = parseInfoCardState(legacyState)
    expect(migrated.style.theme).toBe('matcha')
    expect(migrated.style.cardStyle).toBe('editorial')

    const legacyMine = parseMyInfoCards([{
      id: 'legacy-1',
      kind: 'review',
      data: structuredClone(DEFAULT_INFO_CARD_BY_KIND.review),
      style: { ...DEFAULT_INFO_CARD_STYLE, theme: 'violet', cardStyle: 'note' }
    }])
    expect(legacyMine).toHaveLength(1)
    expect(legacyMine[0].style.theme).toBe('lavender')
    expect(legacyMine[0].style.cardStyle).toBe('sticker')
  })
})
