# 일러스트 콜라주(모아담 통합) 구현 계획서

`~/Project/moadam`(모아담: 사진 누끼 콜라주 → AI 일러스트 변환 → 타이틀 배지)의 기능을 **포토꾸미(PhotoKkumi)** 의 새 작업 모드로 통합하기 위한 계획서입니다.

> Phase 1-A부터 1-D까지 구현했습니다. **Phase 1**에서 누끼·합성·수동 변환 연동·타이틀을 완성합니다. Windows 실기 접근이 가능하면 **Phase 0**에서 생성 엔진을 실측합니다. **Phase 2**의 엔진 다운로드·실행·배포는 실측 통과와 사용자 승인 후 착수합니다.

---

## 1. 제품 범위와 엔진 후보

1. **앱에서 사진을 외부 서버로 전송하지 않음**
   - **`[로컬 FLUX.2 Klein 4B + 수동 브릿지]`** 로 구성한다.
   - `moadam`의 클라우드 API(Gemini BYOK)는 1차 범위에서 제외한다. 포토꾸미의 핵심 신뢰("완전 무료 · 로그인 없음 · 내 PC 안에서만 처리")를 유지하고, 비개발자 사용자의 API 결제·키 관리 장벽을 없앤다. (추후 실제 요청이 쌓이면 `고급(선택)` 옵션으로 재검토)
   - 수동 변환은 앱이 이미지와 프롬프트를 복사하거나 저장하는 데서 끝난다. 사용자가 이미지를 직접 변환해 가져올 수 있으며, 가져오기 없이 누끼 콜라주에 타이틀을 넣어 저장할 수도 있다.
2. **Phase 2 후보 — 설치 파일 기본 번들 제외 · 온디맨드 SHA-256 다운로드**
   - Windows 로컬 추론 후보인 **`stable-diffusion.cpp` (`sd-cli.exe` Vulkan 빌드)** 와 **`FLUX.2 Klein 4B` GGUF** 조합을 Phase 0에서 실측한다.
   - 설치 파일(`.exe`) 용량을 키우지 않기 위해 엔진·모델은 번들하지 않고, 사용자가 기능을 켤 때만 **1클릭 온디맨드 다운로드 + 바이트 수·SHA-256 검증**으로 `<userData>/models/`(또는 `<userData>/engines/`)에 설치한다.
   - `sd-cli.exe`는 검증된 특정 버전을 `minipaper/photokkumi` GitHub Release에 고정 미러링(`docs/ai-tools.md`의 `esdnet.onnx`와 동일 패턴)하고, Windows Defender 차단 등 예외 상황을 대비해 **직접 경로 지정** 폴백을 보조 제공한다.
3. **Phase 2 라이선스 확인 대상**
   - `FLUX.2-klein-4B` (Black Forest Labs): **Apache-2.0** (상업적·오픈소스 배포 가능)
   - `Qwen3-4B` (텍스트 인코더): **Apache-2.0**
   - `stable-diffusion.cpp`: **MIT**
   - `ORMBG` (자동 누끼): **Apache-2.0** (이미 포토꾸미에 탑재)
   - Phase 2 반영 시 `docs/notices.md`에 고지 추가.

---

## 2. 모아담 → 포토꾸미 자산·기능 매핑

Python 백엔드(FastAPI, SQLite, 인증/초대, Pillow)는 모두 제거하고, 포토꾸미의 Electron 구조(`main` + `renderer` + `shared`)로 흡수한다.

| 기능 | 모아담 원본 (참고 경로) | 포토꾸미 통합 방식 |
|---|---|---|
| 사진 불러오기 · HEIC · EXIF 제거 | `backend/app/services/photos.py` | 포토꾸미 기존 `choosePhotos` / `readPhoto` / `libheif-js` 그대로 재사용 |
| 자동 누끼 (피사체 분리) | `backend/app/services/subject_mask.swift` (macOS 전용) | 포토꾸미 기존 **ORMBG ONNX (84MB)** (`src/renderer/cutout.ts`, `ai-worker.ts`) 재사용 — Windows/macOS 공통 |
| 브러시 보정 · 테두리 안쪽 자동 채우기 | `~/Project/moadam/frontend/src/core/maskFill.ts`<br>`maskGeometry.ts`, `maskOverlay.ts`<br>`store/maskHistory.ts` | 순수 TS 로직을 `src/shared/`로 포팅 (추가/지우기 브러시, 닫힌 고리 자동 채우기, 5색 오버레이, undo/redo) |
| 콜라주 배치 · 페더링 · 배경 그라데이션 | `~/Project/moadam/backend/app/services/compositor.py`<br>`frontend/src/core/layerTransform.ts` | `CANVAS_SIZES`(`3:4` 1200×1600, `1:1` 1600×1600, `4:3` 1600×1200), `THEMES`(수평선 없는 그라데이션), `feathered_alpha`를 Konva 미리보기 + OffscreenCanvas 최종 합성으로 이식 |
| 10종 스타일 프롬프트 · 썸네일 | `~/Project/moadam/backend/app/providers/prompt.py`<br>`frontend/public/style-samples/*.webp` | `src/shared/illust-prompts.ts`로 포팅 (`BORDERLESS_RULES` 포함), 256×256 WebP 샘플 10장 번들(총 용량 확인 후 포함) |
| AI 일러스트 변환 | `backend/app/providers/mflux.py`, `mflux_worker.py` | **Phase 1**: 수동 브릿지 (합성본·프롬프트 복사 → 외부 결과 붙여넣기/불러오기)<br>**Phase 2**: `sd-cli.exe` Vulkan + `FLUX.2 Klein 4B` GGUF (`-r composite.png --cfg-scale 1.0`) |
| 타이틀(도장/방패/리본/미니멀) · 저장 | `~/Project/moadam/frontend/src/core/badge.ts`<br>`frontend/src/components/badge/drawBadge.ts` | `src/shared/illust-badge.ts` + Canvas2D 렌더링 이식, 포토꾸미 내장 한글 글꼴·저장·`Ctrl+Shift+C` 연동 |

---

## 3. UI 구조 및 포토꾸미 규칙 정합성

- **진입점**: `src/renderer/ModeRail.tsx`의 `blog` 그룹에 새 모드 추가 (`id: 'illust'`, 라벨 `'일러스트'`, 이름 `'일러스트 만들기'`).
- **내부 4단계 흐름** (상단 스텝 바, 미저장 확인 포함):
  1. **누끼 · 보정**: 열린 사진(또는 새로 추가)에서 ORMBG 자동 누끼 실행 → 대상 영역 상자(선택) → 브러시 추가/지우기 + 테두리 안쪽 자동 채우기(기본 켜짐)로 접시·소품 등 누락 영역 보정 → 컷아웃 목록에 등록.
  2. **배치 · 합성**: 캔버스 비율(`3:4` · `1:1` · `4:3`) 선택, Konva 캔버스에서 컷아웃 이동·크기·회전·좌우 반전·레이어 순서·가장자리 페더링 조절, 하단 타이틀 안전 영역 가이드 표시.
  3. **일러스트 변환**: 10종 스타일(2열 썸네일) + 추가 요청 문구 입력.
     - **수동 브릿지 (항상 사용 가능)**: `합성 이미지 복사` / `합성 이미지 PNG 저장` + `프롬프트 복사` → 외부 AI(ChatGPT/Gemini 등)에서 생성한 결과를 `Ctrl+V` 붙여넣기 또는 파일 불러오기 → Before/After 드래그 비교 및 버전 목록 관리.
     - **로컬 AI 변환 (Phase 2)**: PC 사양 진단 후 `sd-cli + FLUX.2 Klein 4B` 설치 및 오프라인 실행(해상도 프리셋 + 2/4스텝 선택 + 진행률 오버레이 + 취소).
  4. **타이틀 · 저장**: 도장/방패/리본/미니멀 4종 템플릿, 제목/부제/날짜, 6색 팔레트, 드래그·크기 조절, `클립보드 복사(Ctrl+Shift+C)` 및 `PNG/JPG 저장` (원본 불변, EXIF/GPS 제거).
- **포토꾸미 공통 제약 준수**:
  - `760×580` 최소 창 크기에서 오버플로·잘림 없음 (`tests/e2e/frame.spec.ts` 패턴으로 검증).
  - 세션 전용 메모리 예산 관리 (컷아웃·결과 비트맵 화소 한도 설정 및 미참조 `ImageBitmap.close()`).
  - renderer의 파일 읽기·저장·이미지 복사는 목적별 preload API를 통해 main에 요청한다.

---

## 4. 단계별 실행 로드맵

### Phase 1 — 편집부터 저장까지 한 경로씩 완성

| 순서 | 구현 | 통과 기준 |
|---|---|---|
| **1-A. 누끼 → 배치 → PNG** | `일러스트` 모드에 사진 한 장을 열고, 기존 ORMBG와 대상 상자로 만든 누끼를 `3:4` 캔버스에 배치한다. Konva 미리보기와 출력 합성은 같은 위치·크기·회전 값을 사용한다. | 합성 ORMBG로 사진을 열어 누끼를 옮긴 뒤 `1200×1600` PNG를 저장한다. 결과 픽셀, 원본 SHA-256, 저장 취소·실패 시 작업 유지 여부를 확인한다. |
| **1-B. 마스크 보정과 다중 배치** | 브러시 추가·지우기, 닫힌 고리 자동 채우기, 오버레이 5색과 실행 취소·다시 실행을 붙인다. 컷아웃 여러 장, 좌우 반전, 겹침 순서, 페더링·그라데이션, `1:1`/`4:3`과 타이틀 안전 영역을 지원한다. | 닫힌 고리와 열린 획의 픽셀 결과, 스트로크 단위 undo, 회전·뒤집기·클리핑의 미리보기/출력 일치, 취소 후 늦은 결과 폐기와 비트맵 해제를 확인한다. |
| **1-C. 수동 변환 왕복** | 스타일 10종과 프롬프트 복사, 합성 PNG 복사·저장, 생성 결과 파일 열기 및 `Ctrl/Cmd+V`, 전후 비교, 세션 내 버전 선택·삭제를 붙인다. | 생성 서비스 연결 없이 테스트 PNG로 왕복한다. 비율이 다른 결과의 표시·출력, 입력 필드의 텍스트 붙여넣기, 잘못된 이미지·크기 초과 거부, 원본 합성을 수정했을 때 이전 버전 비교 기준을 확인한다. |
| **1-D. 타이틀과 최종 저장** | 도장·방패·리본·미니멀, 제목·부제·날짜, 팔레트 6색, 배치·크기 조절과 최종 PNG/JPG 저장·`Ctrl/Cmd+Shift+C`를 붙인다. | 직접 만든 콜라주와 가져온 결과 양쪽에 타이틀을 넣어 저장한다. 클리핑, 한글 표시, 메타데이터 제거, 충돌 없는 이름, 미저장 상태에서 모드 이동·종료 취소를 확인한다. |

착수 시 다음 계약부터 테스트로 고정한다.

- `src/renderer/cutout.ts`의 `runCutoutMatte`와 `finishCutout`, `src/shared/cutout.ts`의 `RequestGate`와 기존 누끼 한도를 출발점으로 삼는다. 브러시 좌표는 마스크 작업 해상도 기준으로 변환한다. 합성 레이어 좌표는 출력 캔버스 기준으로 저장한다.
- `choosePhotos`/`readPhoto`와 `copyImage`를 재사용한다. `src/main/output-save.ts`의 `saveCollageOutput`을 참고해 모드 전용 크기와 파일명 검증을 연결한다. 붙여넣기는 기존 `pastePhoto` 호출과 전체 사진 목록 갱신을 분리할 수 있는지 먼저 확인한다. 일러스트 모드의 결과 이미지 붙여넣기와 일반 사진 붙여넣기를 입력 위치로 구분한다.
- 합성본과 변환 결과를 연결해 비교 기준을 고정한다. 컷아웃·결과·undo 버퍼를 포함한 세션 메모리 한도와 해제 시점을 정하고, 저장 성공·실패·취소가 미저장 상태에 미치는 영향을 테스트한다.
- 모아담 스타일 샘플 10장은 로컬에서 확인했다. 공개 저장소와 설치본에 포함하기 전에 이미지 출처와 사용 권한을 확인한다. 확인 전에도 스타일 이름과 프롬프트로 변환 왕복을 검증할 수 있다.

### Phase 1-A 구현 기록

- 새 일러스트 모드에서 기존 누끼 대화상자로 사진 한 장을 선택하고, ORMBG 결과를 Konva 캔버스에 배치합니다. 좌표와 크기는 출력 픽셀, 회전은 중심 기준 도 단위입니다. 출력은 이 값을 사용해 1200×1600 캔버스에 다시 그립니다.
- 한 장당 기존 누끼의 화소 한도를 적용합니다. 작업은 세션에 유지되고, 교체되거나 앱이 닫힐 때 이전 비트맵을 해제합니다. 모드를 바꿔도 작업을 유지하며, 미저장 상태에서 앱을 닫으면 기존 저장·버리기·취소 대화상자를 표시합니다.
- `illust:save`는 main에서 PNG 형식·실제 크기·디코드를 확인하고 다시 인코딩합니다. 출력 이름은 `<원본stem>_illust.png`이며 기존 파일이 있으면 번호를 붙입니다.
- macOS Electron E2E에서 합성 ORMBG로 대상 상자·누끼 배치·모드 전환·종료 취소·저장 취소와 실패 후 재시도·결과 픽셀·원본 SHA-256을 확인했습니다. `npm run build && npm run shots -- --illust`로 760×580 화면을 캡처했습니다. 타입 검사·린트·단위 테스트 395개가 통과했습니다. 전체 E2E 1차에서 69개가 통과했고, IPC 허용 목록과 모드 레일 검증을 갱신한 뒤 기존 실패 3개와 일러스트 저장을 다시 실행해 4개 모두 통과했습니다. 기존 비활성 썸네일 템플릿 E2E 1개는 건너뛰었습니다. Windows 설치본과 실사 ORMBG는 실기 검증 대기입니다.

### Phase 1-B 구현 기록

- ORMBG 결과를 사진별로 보정합니다. 추가·지우기 브러시, 닫힌 영역 채우기, 오버레이 5색을 제공하며 보정 화면을 연 동안 스트로크 단위로 최대 6회 실행을 취소할 수 있습니다. 마스크를 적용하면 같은 누끼 대화상자에서 결과를 확인할 수 있습니다.
- 레이어는 최대 8개이며, 원본 비트맵과 페더링 복사본을 합쳐 2,400만 화소 이내로 제한합니다. 이동·크기·회전·반전·레이어 순서는 미리보기와 출력에 같은 배치 값을 사용합니다. 그라데이션은 두 렌더러에서 같은 색상 정지를 사용하고, 타이틀 안전 영역은 미리보기에 표시합니다.
- 기존 3:4에 1:1·4:3을 추가했습니다. 전환할 때 레이어의 상대 중심 위치와 크기 비율을 유지합니다. 세 캔버스 크기 모두 main에서 형식·크기·디코드를 검사합니다.
- Basalt `qwen4-heretic-ko`가 읽기 전용 OMP 작업에서 마스크 계산을 작성했습니다. Codex가 코드를 검토하고 브러시의 행 단위 쓰기를 다듬은 뒤 테스트를 실행했으며, 화면·레이어·저장 통합을 맡았습니다.
- macOS에서 타입 검사·린트·단위 테스트 398개·관련 Electron E2E 8개가 통과했습니다. 브러시 보정과 실행 취소·다시 실행, 세 비율의 PNG 크기, 회전·반전·경계 잘림, 반투명 픽셀의 화면/저장 일치, 원본 SHA-256을 확인했습니다. README 화면을 `npm run shots -- --illust`로 갱신했습니다. Windows 설치본과 실사 ORMBG는 실기 검증 대기입니다.

### Phase 1-C 구현 기록

- 변환 화면에서 10종 스타일과 추가 요청을 골라 프롬프트를 복사합니다. 합성 이미지 복사·PNG 저장과 결과 파일 열기·클립보드 붙여넣기를 제공합니다. 파일·클립보드 작업은 로컬에서 처리합니다. 스타일은 이름으로 선택하며 모아담 샘플 이미지는 사용 권한 확인 대기입니다.
- 결과를 가져올 때 마지막으로 복사하거나 저장한 합성본을 비교 기준으로 연결합니다. 해당 합성본이 없으면 가져오기 시점의 캔버스를 사용합니다. 이후 배치 수정과 새 내보내기는 기존 비교 버전의 픽셀과 크기에 영향을 주지 않습니다.
- 결과는 비율을 유지해 비교 기준의 캔버스 안에 맞추고 여백을 같은 그라데이션으로 채웁니다. 비교선을 드래그하거나 키보드로 조절할 수 있습니다. 선택한 결과는 `<원본stem>_illust_result.png`로 저장하며 충돌 시 번호를 붙입니다.
- 비교 버전은 세션에서 최대 4개입니다. 파일은 기존 JPG·PNG 검증을, 클립보드는 PNG·JPEG·BMP 헤더와 실제 디코드 검증을 거칩니다. 긴 변 8,192px 또는 1,600만 화소를 초과하는 이미지는 거부합니다. 입력 비트맵은 캔버스에 맞춘 뒤 해제하고, 비교 비트맵은 어느 버전에서도 참조하지 않을 때 해제합니다.
- 로컬 OMP가 스타일 프롬프트 모듈 초안을 작성했고, Codex가 프롬프트 계약을 테스트한 뒤 IPC·클립보드·버전 관리·비교 화면을 통합했습니다.
- macOS에서 타입 검사·린트·단위 테스트 401개·관련 Electron E2E 9개를 확인했습니다. 텍스트 붙여넣기, 파일 크기 거부, 서로 다른 기준 합성본을 가진 버전 선택, PNG 결과 픽셀·원본 불변·미저장 종료 취소를 검증했습니다. README 화면은 합성 테스트 이미지로 갱신했습니다. Windows 설치본 검증은 대기 중입니다.

### Phase 1-D 구현 기록

- 타이틀 화면에서 현재 합성본이나 변환 버전을 골라 도장·방패·리본·미니멀을 적용합니다. 제목·부제·날짜, 팔레트 6색, 크기 조절을 지원합니다. 배지는 드래그 또는 미리보기 포커스에서 방향키로 움직이며 전체가 캔버스 안에 머뭅니다.
- 타이틀 위치는 출력 크기에 대한 비율로 저장합니다. 미리보기와 저장은 같은 Canvas 2D 배지 렌더러와 포토꾸미의 내장 글꼴 로더를 사용합니다. 각 변환 버전의 타이틀은 독립적이며, 원본 합성과 비교 기준은 그대로 유지됩니다.
- 최종 이미지는 PNG/JPG로 저장하고, 클립보드에는 PNG를 복사합니다. main은 캔버스 크기와 PNG 입력을 확인한 뒤 결과를 다시 인코딩합니다. JPG 품질은 100이고, 출력 이름은 합성본 `<원본stem>_illust_title` 또는 변환 결과 `<원본stem>_illust_result_title`에 확장자와 충돌 번호를 붙입니다.
- 미저장 타이틀은 작업 단계를 바꿔도 유지됩니다. 종료 시 기존 저장·버리기·취소를 사용하며, 저장을 선택하면 수정된 타이틀을 포함한 결과를 저장합니다.
- Basalt OMP가 배지 크기·위치·텍스트 계산의 초안을 작성했고, Codex가 날짜 유효성 및 날짜 단독 표시를 보완하고 UI·출력을 연결했습니다.
- macOS 26.3 arm64에서 `npm run typecheck`, `npm run lint`, `npm test`(404개), `npm run build`, `npm run shots -- --illust`, `npx --no-install playwright test`(72개 통과, 기존 비활성 썸네일 템플릿 1개 건너뜀) 및 `git diff --check`를 완료했습니다. 760×580·1024×768·1280×800 타이틀 화면, 한글과 날짜, 미리보기·클립보드·PNG 픽셀 일치, JPG 크기·EXIF 제거·파일명 충돌을 확인했습니다. 종료 대화상자에서 저장 후 닫기까지 일러스트 E2E를 추가 재실행해 통과했습니다. Windows 설치본과 실제 ORMBG 모델은 실기 확인 대기입니다.

### 타이틀 내장 글꼴 선택

- 고딕, 명조, 제목·강조, 손글씨로 구분된 기존 내장 글꼴 19종을 선택할 수 있습니다. 기본은 고운바탕이며, 현재 합성본과 각 변환 버전은 글꼴 선택을 각각 유지합니다. 선택한 글꼴이 준비된 뒤 미리보기와 출력에서 같은 방식으로 글자 폭을 계산해 그립니다.
- 타이틀 배경은 크기에 맞춘 Canvas 2D 경로로 그립니다. 리본은 양 끝을 V자로 접은 다각형과 점선, 방패는 직선과 2차 베지어 곡선으로 외곽을 구성합니다. 도장과 미니멀에는 각각 원과 둥근 사각형을 그립니다.
- macOS에서 타입 검사·린트·단위 404개·관련 Electron E2E 2개를 통과했습니다. 고운바탕에서 개구로 바꾸면 미리보기 글자가 달라지고, 합성본과 변환 버전의 선택이 분리되며, PNG 파일과 클립보드의 픽셀이 일치하는 것을 확인했습니다. README 화면을 갱신했습니다.

### OMP 작업 범위

- Codex가 먼저 1-A를 구현하면서 좌표·저장·취소 계약과 회귀 테스트를 고정한다. 화면 전환, 클립보드, 저장, 메모리 정리는 Codex가 연결한다.
- Basalt의 `qwen4-heretic-ko`가 준비되면 OMP에 두 묶음을 순서대로 맡긴다. 첫 묶음은 1-B의 순수 마스크/레이어 계산(`illust-mask.ts`, `illust-compose.ts`)이고, 두 번째는 1-C/1-D의 스타일 프롬프트와 타이틀 계산(`illust-prompts.ts`, `illust-badge.ts`)이다. 작업마다 읽을 모아담 파일, 수정 대상, 실패하는 Vitest 명령을 지정한다. 테스트와 앱 진입점은 Codex가 관리한다.
- 각 묶음은 Codex가 대상 밖 변경 여부를 확인하고 관련 Vitest, 전체 `npm test`, `npm run typecheck`를 재실행한 뒤 통합한다.

### Phase 1 완료 기준

- `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:e2e`, `git diff --check`를 실행한다. `tests/e2e/cutout.spec.ts`의 합성 모델과 로컬 픽스처 패턴을 재사용한다. 실제 생성 서비스 연결 없이 누끼부터 최종 저장까지 검증한다.
- `760×580`, `1024×768`, `1280×800`에서 레이아웃과 포커스를 확인하고, 사용 흐름을 `docs/development.md`와 `README.md`에 반영한 뒤 `npm run shots`로 스크린샷을 갱신한다.
- macOS 자동 검증 결과를 기록한다. Windows 설치본에서 한글·공백 경로, DPI, 클립보드, 실제 ORMBG 품질과 연속 작업 메모리를 확인한 결과는 따로 기록한다.

---

### Phase 0 — Windows 실기 PoC 벤치마크 (Windows PC 접근 가능 시 수행)

Phase 2 착수 전에 **반드시** 실제 Windows PC에서 `stable-diffusion.cpp` + `FLUX.2 Klein 4B`의 실용성을 검증한다.

#### 테스트 구성
- **엔진**: `leejet/stable-diffusion.cpp` 최신 Windows **Vulkan x64** 릴리스 (`sd-cli.exe`)
- **모델 3파일** (GGUF):
  1. Diffusion: `flux-2-klein-4b` (`Q4_K_M` ~2.5~3.0 GB, `Q8_0` ~4.3 GB 비교)
  2. Text Encoder: `Qwen3-4B` (`Q4_K_M` ~2.5 GB, `Q8_0` ~4.3 GB 비교)
  3. VAE: `flux2_ae.safetensors` (~0.32 GB)
- **기준 명령 예시 (PowerShell)**:
  ```powershell
  .\sd-cli.exe `
    --diffusion-model ".\models\flux-2-klein-4b-Q4_K_M.gguf" `
    --llm ".\models\Qwen3-4B-Q4_K_M.gguf" `
    --vae ".\models\flux2_ae.safetensors" `
    -r ".\sample-composite.png" `
    -p "<moadam borderless prompt>" `
    -W 768 -H 1024 `
    --steps 2 --cfg-scale 1.0 --seed 42 `
    --offload-to-cpu `
    -o ".\out-q4-2step.png"
  ```

#### 실측 체크리스트
- [ ] **화질·구도 비교**: Mac `mflux q8` 결과 대비 `Q4_K_M` vs `Q8_0`, `2스텝` vs `4스텝`에서 얼굴·피사체 위치 유지, 테두리 없음(borderless) 규칙 준수 여부.
- [ ] **속도·메모리 측정**: `576×768` / `768×1024` / `1200×1600`별 생성 시간, Peak VRAM, Peak System RAM (`--offload-to-cpu` 켜짐/꺼짐 비교).
- [ ] **저사양 한계 확인**: VRAM 제한(6GB/8GB) 및 가능하면 내장그래픽/CPU 폴백 시 소요 시간과 안정성 확인 → 앱 내 "권장 사양 / 경고 / 미달" 임계값 확정.
- [ ] **실행 안전성**: Windows Defender / SmartScreen 오탐 여부, 한글 경로(공백 포함 사용자 폴더)에서 `-r`/`-o`/모델 경로 인자 처리 확인.
- [ ] **프로토콜 확인**: `sd-cli.exe`의 stdout/stderr 진행률 출력 포맷 확인(스텝 진행률 파싱용) 및 강제 종료(`kill`) 시 VRAM 정상 해제 여부.
- [ ] **Go/No-Go 산출물**: 최종 채택할 양자화(예: Q4 기본 + 선택 Q8), 고정 `sd-cli` 버전, 다운로드 URL·정확한 바이트 수·SHA-256 해시 기록.

---

### Phase 2 — Windows 로컬 `FLUX.2 Klein 4B` 엔진 통합 후보

Phase 0 결과를 바탕으로 실행 파일 자동 다운로드·실행 허용, 배포 대상의 라이선스·출처, Release 미러링 여부를 확정한 뒤 착수한다. 아래 항목은 해당 승인에 필요한 설계 초안이다.

- **2-A. 멀티 파일 번들 다운로더 (`src/main/ai-bundles.ts` 또는 `ai-models.ts` 확장)**
  - 기존 단일 파일 `AiModelStore`의 보안 원칙(허용 호스트·리다이렉트 검사, `0600` 임시 파일, 정확한 바이트 수 제한, 스트리밍 SHA-256, 원자적 `rename`)을 유지하면서 아래 추가:
    - **번들(다중 파일) 단위 상태·진행률·삭제** (엔진 + Diffusion + LLM + VAE).
    - **HTTP `Range` 이어받기** (5~6GB 다운로드 중 네트워크 끊김 복구).
    - **디스크 여유 공간 사전 검사** (최소 필요 용량 × 1.3 여유 확인).
- **2-B. 하드웨어 사전 진단 (`src/main/hardware.ts`)**
  - main 프로세스에서 GPU 어댑터·VRAM·시스템 RAM 조회(외부 텔레메트리 없음, 로컬 표시 전용).
  - 다운로드 전 3단계 안내: `원활(외장 GPU 8GB+)` / `느릴 수 있음(4~6GB VRAM 또는 16GB RAM)` / `권장 사양 미달(RAM 8GB 이하 — 수동 브릿지 권장)`.
- **2-C. `sd-cli.exe` 실행기 (`src/main/illust-engine.ts`)**
  - `src/main/ffmpeg.ts` 패턴 재사용: `shell: false`, 고정 인자 배열, 임시 작업 디렉터리(`<userData>/tmp/illust-<uuid>`)에 합성본만 기록 후 완료/실패/취소 시 즉시 정리.
  - `stdout`/`stderr` 스텝 진행률 → IPC 이벤트로 UI 오버레이 전달, 취소 시 프로세스 즉시 종료.
  - Windows Defender 차단 시 원인을 안내한다. `직접 경로 지정`을 제공할 경우 승인된 파일 해시와 일치하는 바이너리만 실행 대상으로 인정한다.
  - Preload에 최소 typed API만 노출 (`illustHardwareInfo`, `illustBundleStatus`, `downloadIllustBundle`, `cancelIllustBundle`, `deleteIllustBundle`, `runIllustLocal`, `cancelIllustLocal`, `onIllustProgress`).
- **2-D. 문서·보안·검증**
  - `AGENTS.md` 3절에 승인된 예외 추가 (사용자 클릭 시 고정 SHA-256 `sd-cli` 다운로드 + `shell: false` 고정 인자 실행).
  - `docs/notices.md`에 `FLUX.2-klein-4B`, `Qwen3-4B`, `stable-diffusion.cpp` 라이선스 고지 추가.
  - 단위 테스트 + Mock 실행 파일 기반 Electron E2E (`tests/e2e/illust-local.spec.ts`) + **실제 Windows 설치본 수동 검증**(다운로드, 이어받기, 생성, 취소, 삭제, Defender 동작).

---

## 5. 다음 세션 인계

1. `AGENTS.md`, `docs/development.md`와 이 문서의 Phase 1 구현·검증 기록을 읽는다. 일러스트 모드의 누끼, 배치, 수동 변환, 타이틀, 내장 글꼴, PNG/JPG 저장까지 구현했다.
2. 현재 변환 화면에서 사용자가 합성 이미지와 프롬프트를 외부 도구에 직접 붙여넣고 결과를 가져온다. 포토꾸미 안에서 실행하는 모델은 누끼용 ORMBG다.
3. Windows 설치본에서 한글 경로, DPI, 클립보드, 실제 ORMBG를 확인한다. 로컬 변환을 이어갈 경우 Phase 0에서 FLUX.2 Klein 4B GGUF와 `sd-cli` Vulkan 조합을 실측해 수치를 기록한다. Phase 2 통합은 실측과 실행·배포 승인 이후에 착수한다. 모아담 스타일 이미지의 번들은 사용 권한 확인 대기다.
