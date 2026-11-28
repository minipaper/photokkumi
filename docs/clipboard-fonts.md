# 내장 손글씨 글꼴 4종 추가 & 클립보드 복사 (2026-11-29)

## 결정

### 1. 내장 손글씨 글꼴 4종 (SIL OFL 1.1)
- 추가 글꼴(`category: 'hand'`, `src/shared/fonts.ts`, `scripts/prepare-fonts.py`):
  - `himelody` (하이멜로디) — `google/fonts` `ofl/himelody/HiMelody-Regular.ttf` → `HiMelody-Regular.woff2` (804.5 KiB)
  - `gamjaflower` (감자꽃) — `google/fonts` `ofl/gamjaflower/GamjaFlower-Regular.ttf` → `GamjaFlower-Regular.woff2` (848.3 KiB)
  - `poorstory` (푸어스토리) — `google/fonts` `ofl/poorstory/PoorStory-Regular.ttf` → `PoorStory-Regular.woff2` (404.4 KiB)
  - `singleday` (싱글데이) — `google/fonts` `ofl/singleday/SingleDay-Regular.ttf` → `SingleDay-Regular.woff2` (89.4 KiB)
- 4종 모두 `OFL.txt`에 Reserved Font Name이 없어 기존 비-RFN 글꼴과 동일하게 한글·라틴·기호 부분 글꼴화 후 WOFF2로 변환하고 각 폴더에 `OFL.txt`를 동봉했다. 런타임 네트워크/CDN 요청은 없다.
- 크기 증가: 원본 합계 2,215,550 B (2.11 MiB), LZMA 압축 추정 **2,197,820 B (약 2.10 MiB)** 증가(WOFF2가 이미 Brotli 압축되어 있어 설치 파일 증가량도 비슷함).

### 2. 클립보드 복사 (`스티커 만들기` · `썸네일 만들기`)
- 좁은 preload API `copyImage(png: Uint8Array)` → main IPC `clipboard:copy-image`만 추가했다(raw `clipboard`/`ipcRenderer` 비노출).
- main 검증: `trustedSender` 확인, 작업 잠금(`busy`), `validCopyImageRequest`(비어 있지 않은 `Uint8Array`, `MAX_OUTPUT_BYTES` 80 MiB 이하), `inspectImage(png, 'photo', true)`(PNG 시그니처, 1,600만 화소·한 변 8,192px 이하), `nativeImage.createFromBuffer` 디코드 및 크기 일치 확인 후 `decoded.toPNG()`로 재인코딩해 입력 메타데이터/청크를 제거한다.
- 투명도 처리: Electron 45는 기존 `writeImage`/`writeBuffer` 대신 W3C 호환 `clipboard.write([new ClipboardItem(...)])`를 제공하며, 한 번의 `write()` 호출로 여러 형식을 원자적으로 기록한다. 기본 `'image/png'` `Blob`과 함께 `win32`에서는 `'electron application/osclipboard;format="PNG"'`도 같은 `ClipboardItem`에 담아 기록해, Chromium 기반 붙여넣기 대상(네이버 블로그 에디터 등)이 투명 PNG 바이트를 받을 수 있도록 했다.
- UI: `스티커 만들기`의 `PNG로 저장` 옆, `썸네일 만들기`의 `썸네일 저장` 옆에 `클립보드 복사` 버튼을 추가하고 기존 상태/오류 표시로 안내한다.

## 검증 (macOS arm64)
- `npm run typecheck` — 통과
- `npm run lint` — 통과
- `npm test` — 32개 파일, 214개 통과 (4종 손글씨 글꼴·OFL 동봉 확인, `validCopyImageRequest` 및 비-PNG/손상 바이트 거부 단위 테스트 포함)
- `npm run build` — 통과
- `npx playwright test tests/e2e/editor.spec.ts -g "안전한 창 설정|스티커 만들기|썸네일: 템플릿"` — 3개 통과
  - IPC 보안: `window.photokkumi` 키 목록, 빈 배열·문자열·SVG·JPEG·손상 PNG에 대한 `copyImage` 거부
  - `스티커 만들기`: `클립보드 복사` 클릭 → 상태 안내 확인 → main `clipboard.read()`의 `image/png` 크기 일치 및 모서리 투명도(`alpha === 0`) 확인
  - `썸네일 만들기`: `클립보드 복사` 클릭 → main `clipboard.read()`의 `image/png` 1080×1080 확인

## Windows 미검증 항목 (대기)
- 실제 Windows 환경에서 `클립보드 복사` 후 네이버 블로그 에디터(Chrome/Edge)에 `Ctrl+V`로 붙여넣었을 때 투명 배경이 유지되는지 및 `electron application/osclipboard;format="PNG"` 형식이 일반 비트맵 붙여넣기와 충돌하지 않는지 확인 필요.
- `npm run package:win` 실행 후 실제 NSIS 설치 파일 크기 증가 확인.
