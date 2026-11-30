# 네이버 블로그 특화 기능 확장 (2026-11-30)

네이버 블로그(스마트에디터 ONE) 글쓰기 직전의 사진·움짤·요약 카드 준비 흐름을 빠르게 만들기 위해 4개 웨이브로 10개 기능을 구현하고 `main`에 통합했습니다. 모든 기능은 로컬·오프라인·원본 불변·EXIF/GPS 미복사 원칙을 유지합니다.

## 구현 요약

### Wave 1 — UI 통일 · 가림 확장 · 정렬 및 일괄 저장
1. **상단 툴바 출력 버튼 통일 & 사진·합치기 `클립보드 복사`** (`src/renderer/src.tsx`, `CollageMaker.tsx`, `StickerMaker.tsx`, `EmoticonMaker.tsx`, `style.css`)
   - 모든 이미지 출력 모드(`사진 편집`·`사진 합치기`·`썸네일`·`스티커`·`이모티콘`·`요약 카드`)의 핵심 출력 버튼을 상단 `.toolbar`(높이 48px) 오른쪽에 **`[클립보드 복사]` → `[... 저장]`(`primary`)** 순서로 통일하고 `Ctrl/Cmd+Shift+C` 단축키를 지원합니다.
   - `사진 편집`과 `사진 합치기`에도 기존 `copyImage` IPC를 연결해 클립보드 복사를 추가했습니다.
2. **영수증·송장용 단색 덮기 / 마스킹 테이프 가리기** (`src/shared/model.ts`, `src/shared/scene.ts`, `src/renderer/regions.ts`, `EditorCanvas.tsx`, `export.ts`)
   - 기존 블러·모자이크 외에 불투명 100% `단색` 덮기와 찢어진 가장자리 질감의 `테이프` 방식을 추가하고 7종 색상 프리셋+컬러 피커를 제공합니다(동영상 가림은 기존 블러·모자이크 유지).
3. **EXIF 촬영 정보 파싱 · 사진 순서 정렬 · 미저장 사진 `모두 저장`** (`src/main/exif.ts`, `src/main/photos.ts`, `src/shared/photo-session.ts`)
   - 외부 패키지 없이 JPEG APP1 및 HEIC ISOBMFF에서 촬영 시각(`DateTimeOriginal` 우선)·카메라·렌즈·노출·ISO를 안전하게 읽습니다(최종 저장 파일에는 EXIF/GPS 미복사 유지).
   - 하단 필름스트립에서 드래그 순서 변경, `이름순`/`촬영순` 정렬, 미저장·수정된 사진을 기존 `<원본stem>_kkumi` 규칙(연번 미적용)으로 한 번에 저장하는 `모두 저장`을 제공합니다.

### Wave 2 — 워터마크 · 설명용 주석 · 감성/EXIF 프레임
4. **내 블로그 워터마크(서명) 일괄 적용** (`src/shared/watermark.ts`, `src/shared/output.ts`, `src/renderer/watermark.ts`)
   - `저장 설정` 팝오버의 `워터마크` 탭에서 글자 또는 라이브러리 스티커, 9분할 위치, 크기·여백·투명도·그림자를 지정합니다. `저장하고 다음`·`Ctrl+S`·`모두 저장`·`클립보드 복사`에 자동 합성되며, 사용 중인 워터마크 스티커는 라이브러리 삭제에서 보호됩니다.
5. **설명용 주석 도구** (`src/shared/annotations.ts`, `src/renderer/annotations.ts`, `src/renderer/AnnotationPanel.tsx`)
   - `주석` 탭에서 벡터 화살표(양 끝 핸들), 사각/타원 강조 테두리, 클릭 시 자동 증가 번호 배지(`①②③`), 보정·가림 적용 원본 픽셀을 확대해 그리는 부분 확대 돋보기(루페)를 지원합니다. 90° 회전·복제·삭제·방향키 이동·undo/redo가 연동됩니다.
6. **감성 테두리 / 폴라로이드 / EXIF 촬영 정보 프레임** (`src/shared/frame.ts`, `src/renderer/frame-draw.ts`, `src/renderer/FramePanel.tsx`, `src/main/security.ts`, `src/main/index.ts`)
   - `프레임` 탭에서 `미니멀`·`폴라로이드`·`그림자`·`EXIF` 프레임과 `모든 사진에 적용`을 제공합니다. 출력 순서는 `사진(보정·가림·스티커·주석·글자) → 워터마크 → 바깥 프레임`이며, `main`의 `save()`가 `frameLayout` 기대 크기를 검증합니다(한 변 8,192px·1,600만 화소 한도 자동 축소).

### Wave 3 — GIF 용량 맞춤 · 동영상 프레임 추출 · 비포/애프터 · 스톱모션 GIF
7. **GIF 목표 용량 자동 맞춤 & 동영상 현재 프레임 사진 추출** (`src/shared/gif.ts`, `src/main/ffmpeg.ts`, `src/main/photos.ts`, `src/renderer/GifMaker.tsx`)
   - GIF 저장 시 목표 용량(`5MB / 10MB / 20MB 이하`)을 고르면 초과 시 색상·FPS·너비를 최대 4단계 자동 축소해 재인코딩합니다.
   - 동영상 모드 상단 툴바의 `현재 장면 사진으로` 버튼(`video:extract-frame` IPC)으로 HDR→SDR·자르기가 적용된 현재 프레임을 추출해 `PhotoStore.addGenerated`(0600 임시 파일, 종료 시 자동 정리)로 사진 편집 탭에 즉시 불러옵니다.
8. **비포/애프터 비교 카드·슬라이드 GIF & 연속 사진 스톱모션 GIF** (`src/shared/collage.ts`, `src/shared/photo-gif.ts`, `src/renderer/collage-draw.ts`, `src/renderer/CollageMaker.tsx`)
   - `사진 합치기`에 `비포/애프터` 레이아웃(구분선·중앙 화살표·`BEFORE/AFTER` 커스텀 라벨)과 `움짤 GIF` 탭(`collage:save-gif` IPC: 스톱모션 2~10장, 비포/애프터 24프레임 좌우 와이프 GIF)을 추가했습니다.

### Wave 4 — 정보 요약 카드 / 리뷰 총평표 만들기
9. **요약 카드 만들기** (`src/shared/info-card.ts`, `src/renderer/info-card-draw.ts`, `src/renderer/InfoCardMaker.tsx`)
   - 좌측 모드 레일 7번째 모드(`카드`)로 맛집·장소 정보, 제품 리뷰 총평·장단점, A vs B 비교표, 체크리스트 4종을 만들고 색 테마 8종·카드 스타일 3종·너비(`600/720/860/1080px`)·내 카드 저장을 지원합니다.
   - `card:save` IPC로 안전하게 PNG 저장하거나 상단 툴바 `클립보드 복사`로 바로 붙여넣습니다.

## 통합 검증 결과 (macOS 26.3 arm64)
- `npm run typecheck`: 통과
- `npm run lint`: 통과
- `npm test`: **41개 파일, 304개 단위/통합 테스트 전체 통과** (실제 ffmpeg HDR·목표 용량 GIF·프레임 추출 테스트 포함)
- `npm run build`: 통과
- `npm run test:e2e`: **Playwright Electron E2E 59개 전체 통과** (`760×580`·`1024×768`·`1180×820` 전 7개 모드 툴바 높이 48px·레이아웃 회귀, 보안 IPC 거부, 픽셀·메타데이터 제거·원본 SHA-256 불변 포함)
- `git diff --check`: 이상 없음
- **미검증 항목**: Windows 실기(맑은 고딕·DPI 배율별 렌더링, 클립보드 투명 PNG 네이버 블로그 붙여넣기, winget ffmpeg 탐지) 수동·자동 검증 대기.
