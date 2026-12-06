# 편집 UX 개선 · 구조 분리 기록 (2026-12-06)

블로그 사진 반복 편집의 속도와 코드베이스 유지보수성을 높이기 위해 7개 항목을 구현·검증했습니다. 모든 기능은 로컬·오프라인·원본 불변·Electron 보안 경계 원칙을 유지합니다.

## 1. 구현 요약

1. **캔버스 스마트 가이드 & 중앙 스냅** (`src/shared/snap.ts`, `src/renderer/EditorCanvas.tsx`)
   - 스티커·글자·도형·강조 주석을 드래그할 때 보이는 프레임의 가로·세로 중앙선(최우선), 가장자리, 다른 요소의 중심·경계에 화면 기준 `6px` 허용 오차로 자석 스냅되고 가이드라인을 표시합니다.
   - 회전된 요소는 외접 경계를 기준으로 계산하며, **`Alt + 드래그`**로 스냅을 임시 해제할 수 있습니다.
2. **원본 비교 토글 (길게 누르기)** (`src/renderer/EditorCanvas.tsx`, `src/renderer/styles/editor.css`)
   - 보정·AI·가림·스티커·주석·글자·워터마크·프레임 등 편집이 적용된 상태에서 하단 보기 바의 **`원본 비교`** 버튼을 누르고 있거나 **`\` (백슬래시)** 키를 누르고 있는 동안 순수 원본 사진과 즉시 비교합니다(좌상단 `원본` 배지 표시).
3. **보정 원클릭 프리셋 & 내 프리셋** (`src/shared/filters.ts`, `src/renderer/AdjustPanel.tsx`)
   - 내장 프리셋 6종(`음식·카페`·`실내 밝게`·`선명하게`·`화사하게`·`필름 감성`·`흑백`)을 한 번의 undo 단계로 적용합니다.
   - 현재 보정값을 이름 붙여 최대 8개까지 `localStorage`(`pk.adjustPresets`)에 저장·재적용·삭제할 수 있습니다.
4. **보정(필터) 원본 해상도 계산 Web Worker 분리** (`src/renderer/filter-worker.ts`, `src/renderer/filters.ts`, `src/renderer/ai-compose.ts`, `src/renderer/EditorCanvas.tsx`)
   - 220ms 디바운스 후 실행되는 원본 해상도(최대 16MP) 픽셀 보정 루프를 전용 Web Worker(`filter-worker.ts`)로 Transferable 버퍼와 함께 오프로딩해 UI 끊김을 줄입니다.
   - 비동기 취소 플래그로 이전 요청이 최신 상태를 덮지 않도록 막고, 유휴 60초 후 워커를 자동 종료하며, Worker 불가 환경에서는 동기 경로로 안전하게 폴백합니다.
5. **클립보드 이미지 바로 불러오기 (`Ctrl/Cmd+V`)** (`src/main/image-pipeline.ts`, `src/main/index.ts`, `src/preload/index.ts`, `src/shared/model.ts`, `src/renderer/src.tsx`)
   - main 프로세스의 `photo:paste` IPC(인자 0개, `trustedSender` + `busy` 락)가 OS 클립보드 이미지를 직접 읽어 크기·해상도 검증 및 16MP 초과 축소·PNG 재인코딩 후 `PhotoStore.addGenerated`(0600 임시 파일, 종료 시 자동 정리)로 등록합니다.
   - 현재 사진에 미저장 편집이 없으면 즉시 열고, 미저장 편집이 있으면 현재 편집을 보호한 채 목록에 추가합니다.
6. **단축키 안내 모달 (`?` / `F1`)** (`src/renderer/ShortcutsModal.tsx`, `src/renderer/StatusBar.tsx`)
   - `?` 또는 `F1` 키, 하단 상태바 오른쪽 `?` 버튼으로 모드별 주요 단축키를 한눈에 확인합니다. 입력칸이나 다른 모달이 열려 있을 때는 가로채지 않습니다.
7. **대형 파일 점진 분리**
   - `src/renderer/info-card-draw.ts` (1,656줄 → 983줄): 공통 프리미티브를 `src/renderer/info-card-primitives.ts`로 분리.
   - `src/main/index.ts` (1,107줄 → 848줄): 이미지·클립보드 파이프라인(`src/main/image-pipeline.ts`)과 출력 저장(`src/main/output-save.ts`)으로 분리.
   - `src/renderer/src.tsx` (2,584줄 → 2,520줄, 신규 기능 포함): `ModeRail.tsx`, `PhotoFilmstrip.tsx`, `AdjustPanel.tsx`, `StatusBar.tsx`, `ShortcutsModal.tsx`로 분리.
   - `src/renderer/style.css` (1,073줄): 기존 cascade 순서를 유지하며 `src/renderer/styles/{base,editor,modes}.css`로 분리.

## 2. 검증 결과 (macOS arm64)

- 단위/통합 테스트: `tests/snap.test.ts`(5건), `tests/filters.test.ts`(프리셋·검증 2건 추가) 포함 전체 50개 파일 390개 통과.
- E2E 테스트: `tests/e2e/ux-improvements.spec.ts`(단축키 모달·클립보드 붙여넣기·원클릭/내 프리셋·Web Worker 원본 보정·원본 비교 버튼/`\`·중앙 스냅/`Alt` 해제), `tests/e2e/layout.spec.ts`(760×580·1024×768·1180×820 전 모드·탭 및 넓은 글꼴 정렬 검사) 포함 전체 E2E 회귀 검증.
- Windows 실기 검증(맑은 고딕·DPI 배율·`Win+Shift+S` 클립보드 붙여넣기·저사양 PC 워커 체감)은 대기 상태입니다.
