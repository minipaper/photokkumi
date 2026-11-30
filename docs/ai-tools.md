# 로컬 AI 지우개 · AI 배경 제거 기록

포토꾸미의 **AI 지우개**와 **AI 배경 제거**는 설치 파일 용량을 키우지 않고, 사용자가 처음 기능을 열 때만 오픈소스 ONNX 모델을 1회 내려받아 **이후 완전 오프라인으로 내 PC 안에서만 실행**합니다.

## 1. 모델 선정과 호환성 검증

| 기능 | 모델 ID | 출처 · 파일 | 라이선스 | 용량 | 입력 → 출력 |
|---|---|---|---|---|---|
| AI 지우개 (물체 제거) | `lama` | `Carve/LaMa-ONNX` (`lama_fp32.onnx`) | Apache-2.0 | 198 MB (`208,044,816` B) | `image [1,3,512,512]` + `mask [1,1,512,512]` → `output [1,3,512,512]` |
| AI 배경 제거 (누끼·배경 흐림·단색) | `ormbg` | `onnx-community/ormbg-ONNX` (`onnx/model_fp16.onnx`) | Apache-2.0 | 84 MB (`88,117,930` B) | `pixel_values [1,3,1024,1024]` → `alphas [1,1,1024,1024]` |

- 초기 후보였던 `BiRefNet_lite` ONNX(`1024×1024`)는 `onnxruntime-web` 단일 스레드 WASM 환경에서 32비트 힙 한계로 `std::bad_alloc`가 발생해 제외했습니다.
- `ORMBG`(`schirrmacher/ormbg`, IS-Net 기반 Apache-2.0)는 단일 스레드 WASM에서도 `1024×1024` 해상도를 메모리 오류 없이 안정적으로 추론(macOS 첫 로드 포함 약 8.9초)하며 머리카락·안경·소품 경계 품질이 뛰어납니다.
- `LaMa`(`advimman/lama` 기반 Apache-2.0)는 브러시로 칠한 영역 주변만 문맥 패딩을 포함한 `512×512` 패치로 추론(macOS 첫 로드 포함 약 21.0초)한 뒤 가장자리를 페더링 합성해, 칠하지 않은 영역의 원본 해상도를 100% 그대로 유지합니다.

## 2. 온디맨드 다운로드와 Electron 보안 경계

- 모델 파일은 `<userData>/models/lama.onnx`, `<userData>/models/ormbg.onnx`에 저장합니다(설치 파일 번들 제외, 기존 `ort-wasm-simd-threaded.wasm` 공유로 설치 파일 증가 없음).
- 다운로드는 **main 프로세스(`src/main/ai-models.ts`)에서만** 수행합니다.
  - HTTPS 및 허용 호스트(`huggingface.co`, `*.huggingface.co`, `hf.co`, `*.hf.co`)를 최초 요청과 모든 리다이렉트(최대 5회)에서 검증합니다.
  - `0600` 임시 파일로 스트리밍 수신하면서 정확한 바이트 수 초과 시 즉시 중단하고, 스트리밍 **SHA-256 무결성 검증**을 통과한 뒤에만 최종 경로로 원자적 교체(`rename`)합니다. 실패·취소 시 임시 파일을 정리하고 기존 모델을 보존합니다.
- renderer의 CSP(`connect-src 'self'`)는 완화하지 않습니다. Web Worker(`src/renderer/ai-worker.ts`)는 앱 전용 로컬 프로토콜 `app://bundle/ai-models/<id>.onnx`만 호출하며, main은 `'lama' | 'ormbg'`만 허용하고 경로 탐색을 거부합니다.
- preload는 `aiModelStatus`, `downloadAiModel`, `cancelAiModelDownload`, `deleteAiModel`, `onAiModelProgress` 5개의 좁은 typed API만 노출합니다.
- 유휴 상태가 90초 지속되거나 모델을 삭제하면 Web Worker 세션과 메모리를 자동 해제합니다.

## 3. 비파괴 편집과 합성 순서

- 원본 사진 파일은 변경하지 않습니다.
- `Scene.inpaintPatches`(최대 30개)와 `Scene.bgRemoval`(`transparent` / `blur` / `solid`)은 모두 사진별 undo/redo 이력과 90° 회전(`turnScene`)에 포함되며, 세션에서 더 이상 참조되지 않는 `ImageBitmap`은 자동 해제합니다(세션 AI 레이어 메모리 한도 `48,000,000` 픽셀).
- 합성 순서(`src/renderer/ai-compose.ts`, `src/renderer/export.ts`):
  `원본(회전·수평) → AI 지우개 패치 → 보정 → AI 배경 제거(투명·흐리게·단색) → 블러/모자이크/테이프 → 스티커 → 주석 → 글자 → 워터마크 → 프레임`.
- 저장·복사(`writeCurrent`, `copyPhotoCurrent`, `saveAllUnsaved`)와 사진 합치기(`renderEditedPhoto`) 모두 동일한 합성 경로를 사용합니다.
- `그림 가져오기`(`src/renderer/PictureImport.tsx`)에서도 동일한 `ormbg` 모델을 공유해 실사 사진의 피사체를 투명 스티커 또는 `내 캐릭터`로 바로 등록할 수 있습니다.

## 4. 검증 요약

- 단위/통합 테스트: `tests/ai-models.test.ts` (6건: 호스트·리다이렉트 차단, 진행률·SHA-256 검증·오프라인 유지·삭제, 해시 불일치 거부·임시 파일 정리, 취소 정리), `tests/ai-edit.test.ts` (6건: 패치 계획·클램핑, 페더링 알파, Scene undo/redo·90° 회전·레이어 참조 추적).
- 오프라인 Electron E2E: `tests/e2e/ai-tools.spec.ts` (로컬 테스트 서버 + 최소 합성 ONNX protobuf 모델로 SHA-256 변조 거부 → 정상 다운로드 → Web Worker 추론 → 캔버스 브러시·저장 픽셀·Ctrl+Z → 투명/단색 배경 저장 픽셀 → `그림 가져오기` 실사 스티커 등록 → 모델 삭제 → 잘못된 IPC ID 거부 검증) + `tests/e2e/frame.spec.ts` (8개 탭 `760×580` 최소 창 오버플로/잘림 없음 검증).
- macOS 실제 모델 스모크 테스트: 실제 `lama_fp32.onnx`·`ormbg_fp16.onnx`를 실사 샘플에 실행해 결과 이미지 시각 검증 완료.
- Windows 실제 설치본 수동 검증(모델 다운로드·추론 속도·메모리·DPI·저장)은 대기 상태입니다.
