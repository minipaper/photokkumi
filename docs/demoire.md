# 로컬 AI 모아레 지우기 (ESDNet) 기록

모니터·키오스크 화면을 스마트폰으로 촬영할 때 생기는 모아레(물결 줄무늬·색 무지개 간섭)를 로컬 AI로 제거하기 위한 타당성 검증과 앱 통합 기록입니다.

## 1. 모델 · 라이선스

| 항목 | 내용 |
|---|---|
| 모델 ID | `esdnet` |
| 아키텍처 | ESDNet (ECCV 2022, `CVMI-Lab/UHDM`, `en_feature_num=48, en_inter_num=32, de_feature_num=64, de_inter_num=32, sam_number=1`) |
| 가중치 출처 | HF Space `ECCV2022/Screen_Image_Demoireing` (`mix.pth`, 혼합 데이터셋 학습 가중치) |
| 코드 라이선스 | Apache-2.0 (`CVMI-Lab/UHDM`) |
| 가중치·학습 데이터셋 이용조건 | **미확인** — `mix.pth` 학습에 쓰인 UHDM / FHDMi / TIP2018 / LCDMoire 데이터셋의 상업적 재배포·이용 조건은 별도 확인이 필요합니다. 호스팅 URL 결정 전 상수(`src/shared/ai-models.ts`)에 `TODO`로 남겨두었습니다. |
| 채택 ONNX 형식 | **FP32 (`esdnet_fp32.onnx`, opset 17, 동적 H/W)** |
| 크기 · SHA-256 | `23,885,009` B (`22.78 MB`) / `ef08a92a02bd081deddf8b065a8ebc02c1e177a5feeadbe7400c11284742e075` |
| 입력 → 출력 | `input [1, 3, H, W]` (`[0, 1]` float32 RGB, **H·W는 32의 배수**) → `output [1, 3, H, W]` (`[0, 1]` float32 RGB) |

## 2. ONNX 변환 방법

변환 스크립트는 [scripts/convert-esdnet.py](../scripts/convert-esdnet.py)에 있습니다(모델 바이너리는 저장소에 커밋하지 않음).

```bash
# 신뢰하지 않는 다운로드물(mix.pth)은 별도 빈 폴더에 두고 python -I + weights_only=True로 변환
python3 -I scripts/convert-esdnet.py /tmp/demoire-dl/mix.pth /tmp/demoire-work/models
```

- 학습용 멀티스케일 보조 출력(`out_2`, `out_3`)은 추론에 쓰이지 않으므로 export 래퍼에서 제외해 불필요한 연산을 줄였습니다.
- 입력 크기 제약: `pixel_unshuffle(2)` → 인코더 2회 2× 다운샘플 → 레벨 3 `SAM`의 `0.25×` 이중선형 보간 때문에 **H·W 모두 32의 배수**여야 합니다. 앱에서는 각 타일의 가장자리를 복제 패딩해 32의 배수로 맞춘 뒤 추론하고 원래 크기로 잘라냅니다.

## 3. 1단계 타당성 검증 결과 (macOS, `onnxruntime-web` 1.31.1 단일 스레드 WASM)

### FP32 vs FP16 비교 (단독 프로세스 측정)

| 모델 | 파일 크기 | PyTorch 대비 최대 오차 | `512×512` 시간 | `512×512` 피크 RSS | `768×768` 시간 | `768×768` 피크 RSS | `1024×1024` 시간 |
|---|---:|---:|---:|---:|---:|---:|---:|
| **FP32** (`esdnet_fp32.onnx`) | **22.78 MB** | `0.000003` | **4.02s** | **425.1 MB** | **8.97s** | **655.3 MB** | 16.51s (947 MB) |
| FP16 (`esdnet_fp16.onnx`) | 11.57 MB | `0.002800` | 4.16s | 738.1 MB | 9.10s | 963.3 MB | 16.87s |

- **FP32 채택 이유**: `onnxruntime-web` 단일 스레드 WASM에서는 FP16 모델의 `Cast(fp16↔fp32)` 임시 버퍼 때문에 오히려 피크 메모리가 ~310 MB 더 증가하고 속도 이점도 없었습니다. FP32도 22.8 MB로 기존 LaMa(198 MB)·ORMBG(84 MB)보다 훨씬 작아 다운로드 부담이 적고 32비트 WASM 힙 한계에서 안전합니다.

### 데모 이미지(`001~005.jpg`) 품질 · 타일링 검증

- `001~003.jpg`(`4032×3024`, 12.19 MP) 중앙 `1024×1024` 크롭에서 전체 추론 vs `512×512` 타일(64px 겹침 블렌딩) 비교 시 평균 픽셀 차이 `2.8~5.2 / 255`, 육안 이음새 없음.
- `002.jpg`(흰 문서 위 영문 세리프 글자 `"Figure 10: App..."`): 강한 무지개/격자 모아레가 배경에서 완전히 사라지면서 글자 획 선명도가 그대로 유지됨.
- `001.jpg` 전체 4K(`768×768`, 64px 선형 겹침) 실험에서 넓은 단색 하늘 영역에 미세한 타일 밝기 경계가 관찰됨(`CSAF`의 전역 평균 풀링 특성) → 앱 구현에서는 **코사인(Hann) 램프 64px 겹침 블렌딩**(`tileSize=512, overlap=64`)을 적용해 경계를 부드럽게 완화하고, 타일 1장씩 스트리밍 누적(`DemoireAccumulator`)해 메모리를 절약합니다.
- 사용자 실제 키오스크 사진(한글 UI)은 추후 경로 전달 시 추가 시각 검증 예정.

## 4. 앱 통합 요약

- **모델 관리(`src/shared/ai-models.ts`, `src/main/ai-models.ts`)**: 기존 `lama`/`ormbg`와 동일한 온디맨드 경로(`esdnet.onnx`, SHA-256·정확한 바이트·허용 호스트·원자적 교체·취소·삭제·유휴 90초 세션 해제). URL은 호스팅 확정 전 `TODO`로 빈 문자열 유지.
- **비파괴 편집·합성 순서(`src/shared/scene.ts`, `src/renderer/ai-compose.ts`, `src/renderer/export.ts`)**:
  `원본(회전·수평) → AI 모아레 지우기 → AI 지우개 패치 → 보정 → AI 배경 제거 → 블러/모자이크/테이프 → 스티커 → 주석 → 글자 → 워터마크 → 프레임`.
  - 원본 해상도 기준 타일 추론(화면 프리뷰 캡처 금지), 원본 파일 불변, `MAX_AI_LAYER_PIXELS(48,000,000)` 한도 준수, 한 번의 undo(`Ctrl+Z`)와 90° 회전(`turnScene`) 지원.
- **UI(`src/renderer/AiPanel.tsx`)**: 기존 AI 패널 서브탭에 `모아레` 추가(3분할 세그먼트). 타일 진행률(`done/total`) 표시.

## 5. 검증 기록

- 단위 테스트: `tests/ai-models.test.ts` (`esdnet` ID·진행률 검증), `tests/ai-edit.test.ts` (`planDemoireTiles`, 32px 패딩·크롭 왕복, `blendDemoireTiles` 코사인 겹침 블렌딩, `Scene.demoire` undo/redo·90° 회전·`sessionAiLayers`).
- 오프라인 Electron E2E: `tests/e2e/ai-tools.spec.ts` (동적 H/W 합성 ONNX로 다운로드 → `모아레 지우기` → PNG 저장 픽셀 검증 → `Ctrl+Z` 되돌리기 → 원본 SHA-256 불변).
- 레이아웃 회귀: `tests/e2e/frame.spec.ts` (`760×580` 최소 창에서 AI 패널 포함 탭 오버플로 없음 확인).
- Windows 실제 설치본 수동 검증은 대기 상태입니다.
