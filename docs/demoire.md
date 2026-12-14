# 로컬 AI 모아레 지우기 (ESDNet) 기록

모니터·키오스크 화면을 스마트폰으로 촬영할 때 생기는 모아레(물결 줄무늬·색 무지개 간섭)를 로컬 AI로 제거하기 위한 타당성 검증과 앱 통합·속도 최적화 기록입니다.

## 1. 모델 · 라이선스

| 항목 | 내용 |
|---|---|
| 모델 ID | `esdnet` |
| 아키텍처 | ESDNet (ECCV 2022, `CVMI-Lab/UHDM`, `en_feature_num=48, en_inter_num=32, de_feature_num=64, de_inter_num=32, sam_number=1`) |
| 가중치 출처 | HF Space `ECCV2022/Screen_Image_Demoireing` (`mix.pth`, 혼합 데이터셋 학습 가중치) |
| 코드 라이선스 | Apache-2.0 (`CVMI-Lab/UHDM`, Yu et al., ECCV 2022) |
| 가중치·학습 데이터셋 이용조건 | **미확인** — `mix.pth` 학습에 쓰인 UHDM / FHDMi / TIP2018 / LCDMoire 데이터셋의 상업적 재배포·이용 조건은 미확인 상태입니다(앱 내 모델 안내·`docs/notices.md`에 출처와 함께 명시). |
| 다운로드 호스팅 | `https://github.com/minipaper/photokkumi/releases/download/models-esdnet-v1/esdnet-mix-fp32.onnx` (`isAllowedModelUrl`에서 `/minipaper/photokkumi/releases/download/` 경로와 GitHub 릴리스 자산 호스트 `release-assets.githubusercontent.com`, `objects.githubusercontent.com`만 좁게 허용) |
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
- 입력 크기 제약: `pixel_unshuffle(2)` → 인코더 2회 2× 다운샘플 → 레벨 3 `SAM`의 `0.25×` 이중선형 보간 때문에 **H·W 모두 32의 배수**여야 합니다.

## 3. 성능 · 품질 벤치마크 (macOS, Electron 45.2.1 + `onnxruntime-web` 1.31.1)

### 3-1. FP32 vs FP16 (단일 스레드 WASM 단독 프로세스)

| 모델 | 파일 크기 | PyTorch 대비 최대 오차 | `512×512` 시간 | `512×512` 피크 RSS | `768×768` 시간 | `768×768` 피크 RSS |
|---|---:|---:|---:|---:|---:|---:|
| **FP32** (`esdnet_fp32.onnx`) | **22.78 MB** | `0.000003` | **4.02s** | **425.1 MB** | **8.97s** | **655.3 MB** |
| FP16 (`esdnet_fp16.onnx`) | 11.57 MB | `0.002800` | 4.16s | 738.1 MB | 9.10s | 963.3 MB |

- WASM 단일 스레드에서는 FP16의 `Cast(fp16↔fp32)` 임시 버퍼 때문에 오히려 피크 메모리가 ~310 MB 더 증가하므로 **FP32 (`22.78 MB`)**를 채택했습니다.

### 3-2. 4K 사진(`4032×3024` / `4010×5346`) 기준 방식별 총 소요 시간 및 품질 비교

| 방식 | 작업 해상도 | 타일 수 | 단일 스레드 WASM | Electron WebGPU EP | 품질 · 비고 |
|---|---|---:|---:|---:|---|
| 원본 전체 타일링 (`512`, 64px 겹침) | `4032×3024` | 63 | ~253s | ~21s (추정) | 굵은 주기 모아레(키오스크) 잘 안 지워짐 + 파랑→보라 색 틀어짐 |
| 원본 전체 타일링 (`1024`, 64px 겹침) | `4032×3024` | 20 | ~330s | ~13s (추정) | 동일하게 굵은 주기 모아레 잔존·색 틀어짐 |
| **작업 해상도 `1024px` + 색 보정 + 잔차 업샘플 (기본값)** | `1024×768` (`0.79 MP`) | **1** | **12.2s** | **0.49s** (첫 실행 0.73s) | **최고 품질**: 키오스크 굵은 물결·데모 무지개 모두 깔끔히 제거, 원본 4K 한글 글자 선명도 유지, 색 오차 `≤ 0.0024` |
| 작업 해상도 `1536px` + 색 보정 + 잔차 업샘플 (세밀 옵션) | `1536×1152` (`1.77 MP`) | 12 (`512` 타일) | ~48s | **1.07s** (1패스) | 미세 격자에 유리, 키오스크의 매우 굵은 물결은 `1024px`보다 아주 미세하게 잔존 |
| 작업 해상도 `2048px` + 색 보정 + 잔차 업샘플 | `2048×1536` (`3.15 MP`) | 20 (`512` 타일) | ~80s | ~2.5s (추정) | 키오스크 굵은 물결 잔존 증가, `1024px` 대비 실익 없음 |

### 3-3. 핵심 품질·속도 결정

1. **작업 해상도 기본값 `1024px` + 선택 옵션 `1536px`**:
   - 실제 키오스크 사진(`4010×5346`)에서 원본 해상도 타일링은 모아레 주기가 ESDNet 수용 영역보다 커서 줄무늬가 남고 색이 보라색으로 틀어졌습니다.
   - 긴 변 `1024px`로 축소해 1회 추론하면 굵은 대각 물결 줄무늬가 수용 영역 안에 들어와 깔끔히 사라지며, 데모 `002.jpg`의 미세 무지개도 동일하게 제거됩니다.
2. **저주파 색 보정 (`applyDemoireColorFix`)**:
   - `fix = out * (gauss(in, r) + eps) / (gauss(out, r) + eps)` (`r ≈ 작업 긴 변의 2.3%`, `1024px`에서 `24px`, 3패스 분리 박스 블러).
   - 평균 색 오차를 `[0.0020, 0.0024, 0.0016]` 이하로 억제해 파랑→보라 색 틀어짐을 없애면서 줄무늬 제거 효과는 그대로 유지합니다.
3. **원본 해상도 잔차 업샘플 (`applyDemoireResidual`)**:
   - `full = clamp(orig + bilinearUpsample(fix_low - in_low), 0, 255)`.
   - 저해상도에서 제거된 모아레 성분만 원본 해상도에 더하므로, **원본 4K의 한글·영문 글자 획 선명도가 손실 없이 유지**됩니다.
4. **WebGPU EP 대신 단일 스레드 WASM 유지 판단**:
   - Electron 45.2.1 Web Worker에서 `onnxruntime-web/webgpu`는 정상 동작하며 `768×1024` 0.49s로 매우 빠릅니다.
   - 그러나 `ort.webgpu.bundle.min.mjs`는 `ort-wasm-simd-threaded.asyncify.wasm`(27 MB)을 추가로 요구해 Windows 설치 파일이 **+13~27 MB 증가**하고 GPU 드라이버별 WebGPU 호환성 변수가 생깁니다.
   - 기본 `1024px` 1패스 + 잔차 업샘플 구조에서는 **기존 공유 WASM(`ort-wasm-simd-threaded.wasm`)만으로 4K 사진이 12.2초**에 끝나므로(기존 LaMa 21s·ORMBG 8.9s와 동급), 설치 파일 증가·보안 경계 변경 없이 **WASM 단독으로 충분**하다고 판단했습니다.
   - `1536px` 세밀 모드처럼 타일이 여러 장 필요한 경우를 대비해 진행률 표시와 **즉시 취소 버튼**(워커 중단 포함)을 제공합니다.

## 4. 아이폰 키오스크·모니터 근본 원인 수정 (2026-12-14)

실제 아이폰 키오스크·모니터 사진 3종(삼성 모니터 고밀도 모기장 격자, `ORDER HERE` 키오스크 화면, 카페 메뉴판 모기장 격자 + 회색 명도 물결)에서 기존 `1024px` 축소 + RGB 비율 색 보정 + 잔차 업샘플 경로의 효과가 거의 보이지 않는 두 가지 수학적 원인을 규명하고 수정했습니다.

1. **고주파 모기장 격자의 축소 소멸 → 잔차 복원 문제**:
   - 2~8px 주기의 잔 격자는 `1024px` 고품질 축소(`inLow`) 단계에서 사라져 ESDNet 잔차(`fixLow - inLow`)가 0에 수렴하고, `orig + 0`이 원본 격자를 그대로 복원했습니다.
   - **해결**: `정밀` 모드 및 `영역 지정` 모드에서 **원해상도(1:1) 직접 추론(`768px` 타일·`128px` 겹침 + 타일별 YCbCr 밝기·색감 정렬)**으로 잔 격자를 먼저 제거한 뒤, 긴 변 `> 384px`이면 1타일 저해상도(`planDemoireCoarseSize`, 0.5×·최대 `1024px`) 잔차 2단계를 추가로 적용해 **모기장 격자와 굵은 물결 줄무늬를 함께 제거**하면서 한글 글자 선명도를 유지합니다.
   - 아울러 단일 패스 타일 크기 계산 시 긴 변을 32의 배수로 올림(`Math.ceil`)해 `662×1132`처럼 32의 배수가 아닌 단일 패스 영역이 `overlap=0` 2타일로 쪼개지던 결함도 수정했습니다.
2. **RGB 비율 색 보정(`r=0.023`)의 회색 명도 물결 역복원 문제**:
   - 기존 RGB 채널별 곱셈 보정은 파랑→보라 색 틀어짐은 막았지만 중간 주기 회색 명도(Y) 물결까지 원본 쪽으로 ~50% 되돌렸습니다.
   - **해결**: `applyDemoireColorFix`를 **BT.601 YCbCr 분리 저주파 보정**으로 교체했습니다. `Cb/Cr`은 넓은 반경(`r = 긴 변 6%`)으로 파랑→보라 색 틀어짐을 억제하고, `Y`는 초저주파(`r = 긴 변 12%`)만 맞춰 전체 노출은 유지하면서 ESDNet이 제거한 회색 명도 물결을 되돌리지 않습니다(`r >= 48px`에서는 블록 평균 축소 블러 `blurLowFreqDelta`로 고해상도 속도와 메모리를 절약).
3. **키오스크 화면 `영역 지정` (3~5배 속도 향상 + 바깥 원본 100% 보존)**:
   - 키오스크 화면이 사진의 20~60%만 차지하는 경우가 많아 `AI > 모아레`에서 `적용 범위: 영역 지정`을 추가했습니다.
   - 사용자가 캔버스에서 화면 사각형을 드래그하면 `planDemoireRegion`이 주변 문맥 패딩(8~32px)만 원해상도 1:1 + 2단계로 처리하고, `blendDemoireRegion`이 안쪽 경계만 코사인 페더링해 원본에 합성합니다(선택 영역 바깥은 픽셀 100% 동일, `Esc`로 영역 취소).
4. **WASM 단일 스레드(`numThreads = 1`) 유지 근거**:
   - `onnxruntime-web` 다중 스레드 WASM은 `SharedArrayBuffer`를 위한 COOP/COEP 헤더와 Emscripten pthread용 `blob:` 하위 워커(`SCRIPT_CSP` 완화)를 요구합니다. Electron 보안 경계(`app://` 커스텀 프로토콜과 엄격한 `SCRIPT_CSP`)를 유지하기 위해 `numThreads = 1`을 유지하고, 대신 `영역 지정`으로 실사용 시간을 단축했습니다(실제 아이폰 `ORDER HERE` 키오스크 화면 14.1초).

## 5. 앱 통합 요약

- **모델 관리(`src/shared/ai-models.ts`, `src/main/ai-models.ts`)**: 기존 `lama`/`ormbg`와 동일한 온디맨드 경로(`esdnet.onnx`, SHA-256·정확한 바이트·허용 호스트·원자적 교체·취소·삭제·유휴 90초 세션 해제). GitHub 사전 릴리스 URL(`models-esdnet-v1`)을 연결하고 `isAllowedModelUrl`은 `github.com/minipaper/photokkumi/releases/download/` 및 `release-assets.githubusercontent.com`·`objects.githubusercontent.com`만 좁게 허용합니다.
- **비파괴 편집·합성 순서(`src/shared/scene.ts`, `src/renderer/ai-compose.ts`, `src/renderer/export.ts`)**:
  `원본(회전·수평) → AI 모아레 지우기 → AI 지우개 패치 → 보정 → AI 배경 제거 → 블러/모자이크/테이프 → 스티커 → 주석 → 글자 → 워터마크 → 프레임`.
  - 원본 해상도 출력(화면 프리뷰 캡처 금지), 원본 파일 불변, `MAX_AI_LAYER_PIXELS(48,000,000)` 한도 준수, 한 번의 undo(`Ctrl+Z`)와 90° 회전(`turnScene`) 지원.
- **UI(`src/renderer/AiPanel.tsx`, `src/renderer/EditorCanvas.tsx`)**: `AI > 모아레` 서브탭에 `처리 방식`(`기본` 1024px / `정밀` 원해상도 1:1+2단계)과 `적용 범위`(`전체` / `영역 지정` 드래그·초기화·`Esc` 취소), 타일 진행률 및 `취소` 버튼을 제공합니다(좁은 창 `760×580`에서 넘침·글자 잘림 없음 검증).

## 6. 검증 기록

- 타입·린트·빌드: `npm run typecheck`, `npm run lint`, `npm run build` 통과(macOS arm64).
- 단위 테스트(`npm test`): 57개 파일 **497개 통과** (`tests/ai-edit.test.ts` 15개: YCbCr 색 보정의 파랑→보라 억제 + 회색 명도 물결 보존 회귀, 고해상도 블록 축소 블러, `planDemoireCoarseSize`, 단일 패스 32px 올림 회귀, `planDemoireRegion`·`blendDemoireRegion` 경계 페더링 및 알파 보존, `extractSubRgba`, `Scene.demoire` undo/redo·90° 회전·`sessionAiLayers`).
- 오프라인 Electron E2E(`npx playwright test tests/e2e/ai-tools.spec.ts tests/e2e/frame.spec.ts tests/e2e/layout.spec.ts`): **5개 통과** — 전체 `기본` 실행·색상 보존·줄무늬 감쇠, `영역 지정` 드래그·선택 영역 내부 감쇠 + 외부 픽셀 100% 원본 동일성·초기화·`Ctrl+Z` 되돌리기·원본 SHA-256 불변, `760×580`/`1024×768`/`1180×820` 레이아웃 및 라디오 버튼 넘침·잘림 0 확인.
- 실제 아이폰 키오스크·모니터 사진 3종 시각 검증(로컬 scratch, 저장소 미커밋, `esdnet.onnx` + 번들된 `src/shared/ai-edit.ts` + `onnxruntime-web/wasm`): 3종 모두 모기장 격자·회색 명도 물결 제거, 타일 경계 이음매 없음, 파랑/흰색 색감 유지, 영역 바깥 `exteriorDiffs=0` 확인(`photo1_samsung` 7타일 58.4s, `photo2_kiosk` 2타일 14.1s, `photo3_cafe` 7타일 59.7s).
- Windows 실제 설치본 수동 검증은 대기 상태입니다.
