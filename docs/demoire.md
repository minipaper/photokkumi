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

## 4. 앱 통합 요약

- **모델 관리(`src/shared/ai-models.ts`, `src/main/ai-models.ts`)**: 기존 `lama`/`ormbg`와 동일한 온디맨드 경로(`esdnet.onnx`, SHA-256·정확한 바이트·허용 호스트·원자적 교체·취소·삭제·유휴 90초 세션 해제). GitHub 사전 릴리스 URL(`models-esdnet-v1`)을 연결하고 `isAllowedModelUrl`은 `github.com/minipaper/photokkumi/releases/download/` 및 `release-assets.githubusercontent.com`·`objects.githubusercontent.com`만 좁게 허용합니다.
- **비파괴 편집·합성 순서(`src/shared/scene.ts`, `src/renderer/ai-compose.ts`, `src/renderer/export.ts`)**:
  `원본(회전·수평) → AI 모아레 지우기 → AI 지우개 패치 → 보정 → AI 배경 제거 → 블러/모자이크/테이프 → 스티커 → 주석 → 글자 → 워터마크 → 프레임`.
  - 원본 해상도 출력(화면 프리뷰 캡처 금지), 원본 파일 불변, `MAX_AI_LAYER_PIXELS(48,000,000)` 한도 준수, 한 번의 undo(`Ctrl+Z`)와 90° 회전(`turnScene`) 지원.
- **UI(`src/renderer/AiPanel.tsx`)**: 기존 AI 패널 세그먼트에 `모아레` 서브탭 추가, 작업 크기(`기본` 1024px / `세밀` 1536px — 버튼에는 짧은 이름만, px는 툴팁. 0.1.31: Windows 글꼴에서 패널 밖으로 넘치던 문제 수정, e2e가 넘침·글자 잘림 검사), 타일 진행률 및 `취소` 버튼 제공.

## 5. 검증 기록

- 단위 테스트: `tests/ai-models.test.ts` (`esdnet` ID·진행률 검증), `tests/ai-edit.test.ts` (`planDemoireWorkSize`, `planDemoireTiles`, 32px 패딩·크롭 왕복, `blendDemoireTiles` 코사인 겹침 블렌딩, `applyDemoireColorFix` 색 보정·줄무늬 억제, `applyDemoireResidual` 고해상도 글자 획 보존, `Scene.demoire` undo/redo·90° 회전·`sessionAiLayers`).
- 오프라인 Electron E2E: `tests/e2e/ai-tools.spec.ts` (동적 H/W 합성 ONNX로 다운로드 → `모아레 지우기` → PNG 저장 픽셀의 줄무늬 감쇠·배경색 보존 검증 → `Ctrl+Z` 되돌리기 → 원본 SHA-256 불변).
- 레이아웃 회귀: `tests/e2e/frame.spec.ts` (`760×580` 최소 창에서 AI 패널 포함 탭 오버플로 없음 확인).
- Windows 실제 설치본 수동 검증은 대기 상태입니다.
