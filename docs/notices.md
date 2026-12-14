# 오픈소스 라이선스 · 이용 안내 · 스크린샷 출처

이 문서는 포토꾸미(PhotoKkumi)에 포함된 오픈소스 구성 요소의 라이선스 고지, 번들 에셋 이용 안내, 그리고 README 스크린샷에 사용된 무료 사진 출처를 정리합니다.

## 프로젝트 및 번들 에셋 이용 안내

- 프로젝트 코드의 오픈소스 라이선스는 아직 정하지 않았습니다. 공개 저장소라도 코드·이미지 재사용 허가를 뜻하지 않습니다.
- 앱에 기본으로 들어 있는 동물·꾸미기 스티커(`resources/default-stickers/`)는 AI 이미지 생성 도구로 제작했습니다.
- `이모티콘 만들기`에 내장된 가족 캐릭터 이모티콘 179종(`src/renderer/public/emoticons/`)은 작성자(minipaper)가 AI 도구(Gemini·ChatGPT)를 활용해 제작한 창작물입니다. 포토꾸미로 만든 이모티콘은 개인·수익 블로그와 SNS 글에 자유롭게 게시할 수 있지만, 캐릭터 그림 파일 자체를 추출해 재배포·판매하거나 이모티콘 마켓 등록·AI 학습에 사용하는 것은 금지합니다([이용 안내](../src/renderer/public/emoticons/LICENSE.md)).

## 내장 글꼴 (SIL Open Font License 1.1)

앱에 포함된 한글 글꼴 19종은 모두 [SIL Open Font License 1.1](https://openfontlicense.org)이며, 각 글꼴 폴더에 라이선스 원문을 함께 동봉했습니다.

- 프리텐다드(길형진), 수트(SUNN)
- 나눔고딕·나눔명조·나눔손글씨 펜·붓(네이버)
- 본고딕·본명조(Noto Sans/Serif KR, Google·Adobe)
- 고운돋움·고운바탕·동글(류양희)
- 검은고딕(Zess Type), 도현·주아(우아한형제들)
- 개구(The Gaegu Project Authors)
- 하이멜로디·감자꽃·푸어스토리·싱글데이(Google Fonts OFL)

세부 목록과 서브셋 처리 방법은 [text-overlay.md](./text-overlay.md)와 [clipboard-fonts.md](./clipboard-fonts.md)에 있습니다.

## 얼굴 자동 가리기 (MIT)

- OpenCV Zoo의 [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) 얼굴 감지 모델(MIT, Shiqi Yu)을 [ONNX Runtime Web](https://github.com/microsoft/onnxruntime)(MIT, Microsoft)으로 PC 내부에서 실행합니다.
- YuNet은 [WIDER FACE](http://shuoyang1213.me/WIDERFACE/) 데이터셋(비상업 연구 조건)으로 학습되었으며, 포토꾸미는 비상업 무료 앱으로 모델 가중치만 포함하고 데이터셋은 포함하지 않습니다. 라이선스 원문은 `src/renderer/public/models/`(설치본은 앱 번들의 `models/`)에 있습니다([face-blur.md](./face-blur.md)).

## 온디맨드 로컬 AI 모델 (Apache License 2.0)

AI 지우개, AI 배경 제거, 모아레 지우기 모델은 앱 설치 파일에 포함되지 않으며, 사용자가 해당 기능을 처음 사용할 때 1회 다운로드해 PC 내부에서 오프라인으로 실행합니다([ai-tools.md](./ai-tools.md), [demoire.md](./demoire.md)).

- **AI 지우개 (LaMa)**: [advimman/lama](https://github.com/advimman/lama) 기반 [Carve/LaMa-ONNX](https://huggingface.co/Carve/LaMa-ONNX) (`lama_fp32.onnx`, Apache License 2.0)
- **AI 배경 제거 (ORMBG)**: [schirrmacher/ormbg](https://huggingface.co/schirrmacher/ormbg) 기반 [onnx-community/ormbg-ONNX](https://huggingface.co/onnx-community/ormbg-ONNX) (`onnx/model_fp16.onnx`, Apache License 2.0)
- **모아레 지우기 (ESDNet)**: Yu et al., *Towards Efficient and Scale-Robust Ultra-High-Definition Image Demoiréing* (ECCV 2022, [CVMI-Lab/UHDM](https://github.com/CVMI-Lab/UHDM), 코드 Apache License 2.0) 기반 혼합 학습 가중치([ECCV2022/Screen_Image_Demoireing](https://huggingface.co/spaces/ECCV2022/Screen_Image_Demoireing) `mix.pth` → ONNX 변환본 `esdnet-mix-fp32.onnx`). 가중치 학습 데이터셋(UHDM·FHDMi·TIP2018·LCDMoire)의 이용 조건은 미확인 상태입니다.

## AI 변환: 이미지 생성 엔진과 모델 (MIT · Apache License 2.0)

AI 변환은 아래 실행 파일과 모델을 사용합니다. 앱 설치 파일에는 포함되지 않으며, 사용자가 AI 변환 화면에서 직접 내려받기를 눌렀을 때 각 공식 배포처에서 받아 이 PC에서만 실행합니다([ai-studio.md](./ai-studio.md)).

- **실행 엔진**: [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)(MIT, leejet) 공식 Windows x64 Vulkan 빌드 `master-1226-8dfbec8`. 함께 들어 있는 ggml·libwebp·libwebm·BoringSSL의 라이선스 원문은 내려받은 `engine` 폴더의 `*.txt`에 있습니다.
- **이미지 모델**: [FLUX.2 Klein 4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B)(Apache License 2.0, Black Forest Labs)의 VAE와 [GGUF Q4_0 변환본](https://huggingface.co/leejet/FLUX.2-klein-4B-GGUF)
- **문장 인코더**: [Qwen3-4B](https://huggingface.co/Qwen/Qwen3-4B)(Apache License 2.0, Alibaba Cloud Qwen 팀)의 [GGUF Q4_K_M 변환본](https://huggingface.co/unsloth/Qwen3-4B-GGUF)

## HEIC 사진 지원 (GNU LGPL 3.0)

- [libheif](https://github.com/strukturag/libheif) · [libde265](https://github.com/strukturag/libde265)(struktur AG)의 WebAssembly 빌드인 [libheif-js](https://github.com/catdad-experiments/libheif-js)를 사용합니다.
- 셋 다 [GNU LGPL 3.0](https://www.gnu.org/licenses/lgpl-3.0.html)이며, 설치 폴더의 `resources/app.asar.unpacked/node_modules/libheif-js/`에 라이선스 원문과 함께 분리 배치되어 다른 빌드로 교체할 수 있습니다([heic.md](./heic.md)).

## AI 변환 미리보기 그림 (`src/renderer/public/studio/*.webp`)

화풍·배경 고르기에 쓰는 192px 미리보기 37장은 아래 [Unsplash License](https://unsplash.com/license) 사진을 이 앱과 같은 엔진·모델·프롬프트(FLUX.2 Klein 4B, Apache-2.0)로 변환해 만들었습니다. 사람이 나오지 않는 사진만 썼고 원본 사진 파일은 저장소에 포함하지 않습니다.

- 화풍 15장: 체리 팬케이크 `photo-1624462966542-73575ac06d69`
- 배경 22장: 갈색 유리병 `photo-1608571423902-eed4a5ad8108`

## README · 랜딩 페이지 스크린샷 샘플 사진 출처 (Unsplash License)

`docs/images/*.png` 스크린샷(`illust.png`·`product-studio.png`는 Windows 실제 앱 화면, `demoire.png`·`demoire-before.png`·`demoire-after.png`는 직접 그린 가상 키오스크 예시 화면에 실제 `esdnet.onnx` 모아레 지우기를 적용한 결과)은 [Unsplash License](https://unsplash.com/license)(상업·비상업 무료) 사진들을 `scripts/readme-shots.mjs` 실행 시 임시로 불러와 앱 화면과 결과물(`thumb-result.png`, `eraser-before.png`, `eraser-after.png`)만 캡처해 README와 GitHub Pages 소개 페이지에서 함께 사용합니다(원본 사진 파일은 저장소에 포함하지 않음).

- 공원 커플 사진: `photo-1763739906424-757c3635e3e9` (Phuong Nguyen, Unsplash)
- 거리 주차 차량 사진: `photo-1763268265028-1631360c07dd` (Unsplash)
- 카페 내부 사진: `photo-1520209268518-aec60b8bb5ca` (Unsplash)
- 해변 노을 사진: `photo-1507525428034-b723cf961d3e` (Sean Oulashin, Unsplash)
- 라떼 아트 사진: `photo-1534778101976-62847782c213` (Unsplash)
- 체리 팬케이크 사진: `photo-1624462966542-73575ac06d69` (Unsplash)
- 갈색 유리병 사진: `photo-1608571423902-eed4a5ad8108` (Unsplash)
- 티타임 플랫레이 사진: `photo-1596710629144-6f6abf933384` (Unsplash)
