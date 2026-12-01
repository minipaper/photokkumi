# 아이폰 HEIC 사진 (0.1.11)

사용자 요청(2026-11-14): 아이폰 HEIC 사진이 열리지 않음. 크로미엄(Electron)에는 HEVC 이미지 해독기가 없고, Windows도 유료 HEVC 확장이 있어야 HEIC를 읽는다. 사용자가 다음을 골랐다.

- **해독기 앱 내장** — [libheif](https://github.com/strukturag/libheif)·[libde265](https://github.com/strukturag/libde265)(LGPL-3.0)의 WASM 빌드인 [libheif-js](https://github.com/catdad-experiments/libheif-js) 1.23.5(LGPL-3.0)를 고정 버전으로 넣는다. ffmpeg 방식은 ffmpeg가 없는 사용자가 못 쓰므로 고르지 않았다.
- **1,600만 화소 넘는 사진은 열 때 줄인다** — 요즘 폰 사진(예: 24MP 5712×4284, 21.4MP 4010×5346, 48MP 8064×6048)은 편집 작업용 한도(1,600만 화소·한 변 8,192px)를 넘는다. HEIC뿐 아니라 JPG/PNG도 **5,000만 화소·한 변 16,384px(파일 32MiB)**까지 받아 같은 비율로 1,600만 화소·한 변 8,192px 이하 작업용 사본을 만들어 연다(5712×4284 → 4618×3464, 5000×4000 → 4472×3577). 한 변 16,384px 상한은 48~50MP 폰 사진과 가로·세로 파노라마를 수용하면서도 단일 디코드 메모리(50MP × 4B ≈ 200MB)를 HEIC와 같은 수준으로 묶기 위한 값이다. 5,000만 화소 또는 한 변 16,384px 초과는 디코드 전에 거부한다.

## 큰 JPG·PNG 작업용 사본

- 1,600만 화소 이하·한 변 8,192px 이하인 일반 JPG/PNG는 기존과 동일하게 사본 없이 원본을 바로 읽는다.
- 한도를 넘는 JPG/PNG는 불러올 때 헤더만 확인해 최종 축소 크기(`fitPixels(..., 16_000_000, 8192)`)·`downscaled`·EXIF 메타데이터와 120px 썸네일만 빠르게 준비하고(EXIF IFD1 내장 JPEG 썸네일이 있으면 원본 풀 디코드를 생략하고, 없을 때만 `quality: 'good'`으로 빠르게 축소), 16MP 작업용 사본 변환은 **해당 사진을 실제로 열거나(`read`) 백그라운드 미리 불러오기(`prefetch`)할 때** 수행한다.
- 실제 변환 시 `nativeImage`로 디코드해 `fitPixels(..., 16_000_000, 8192)` 크기로 고품질 리샘플(`quality: 'best'`)한 뒤, `nativeImage`가 무시하는 EXIF 방향(1~8)을 축소된 비트맵에 **한 번만** 적용(`orientBitmap`)해 EXIF 태그 없는 사본을 `userData/converted/`에 저장한다. 따라서 썸네일과 렌더러(`imageOrientation: 'from-image'`)가 중복 회전하지 않는다.
- 투명 픽셀이 있는 PNG는 PNG 사본으로 알파를 보존하고, 그 외(JPG 및 불투명 PNG)는 원본 ICC 프로필(JPEG APP2 `ICC_PROFILE`·PNG `iCCP`)을 유지한 **JPEG 품질 95** 사본으로 만든다.
- 촬영 시각·카메라 등 EXIF 정보(`readExif`)는 원본 파일에서 읽으므로 촬영순 정렬·EXIF 프레임이 그대로 동작한다. 원본 파일은 읽기 전용이며, `read()` 시 원본 SHA-256을 재확인하고 캐시 사본이 유실되었으면 원본에서 다시 만든다. 축소된 사진이 있으면 상태 줄에 `큰 사진 N장 1,600만 화소로 축소`를 표시한다.

## 동작

- `.heic`/`.heif`를 열기 창·폴더·끌어 놓기에서 받는다. 확장자가 아니라 `ftyp` 상자의 HEVC 브랜드(`heic`·`heix`·`heim`·`heis`·`hevc`·`hevx`)로 판별한다. AVIF 등 다른 HEIF는 받지 않는다.
- main 프로세스가 **재사용 HEIC 워커 풀(`HeicWorkerPool`)**로 처리한다(`src/main/heic-worker.ts`, `src/main/heic.ts`).
  - **검사 레인(최대 4개 병렬, 유휴 15초 후 종료)**: `inspectHeic`로 헤더 크기·알파 여부와 **HEIF 내장 썸네일**(`_heif_image_handle_get_thumbnail`)만 가볍게 읽어 50~100장 배치 불러오기를 빠르게 끝낸다. 내장 썸네일이 있는 HEIC는 불러올 때 풀 HEVC 디코드를 미루고 `read()` 또는 다음 사진 `prefetch()` 시점에 변환한다.
  - **풀 디코드 레인(최대 2개 병렬, 유휴 10초 후 종료)**: 내장 썸네일이 없는 HEIC나 실제 열기/프리페치 시 본 이미지를 해독한다. 1,200만 화소 초과 디코드 후에는 해당 워커를 즉시 재시작(종료)해 큰 WASM 힙 메모리를 OS에 돌려준다. 해독 전 해상도가 5,000만 화소·한 변 16,384px를 넘으면 거부하고, 2분이 지나면 중단한다.
  - 내장 썸네일이 없어 불러올 때 풀 디코드한 HEIC는 변환 직후 `nativeImage`에서 120px 썸네일을 바로 생성해 이중 디코드를 피한다.
- 대량 사진 불러오기(`PhotoStore.add`)는 동시성 4 제한으로 병렬 처리하되 원래 파일 순서를 보존하고, 현재 사진을 편집하는 동안 다음 1~2장을 `photo:prefetch`로 백그라운드 변환한다(진행 중 `read()`가 겹치면 같은 변환 작업에 합류해 중복 변환 방지).
- libheif가 `irot`/`imir` 회전·뒤집기를 적용한 주 이미지를 BGRA로 받아 nativeImage로 줄이고 **JPEG 품질 95**로 바꾼다. 투명 HEIC는 PNG로 바꾼다.
- HEIC에 든 ICC 프로필(아이폰은 Display P3)을 JPEG의 APP2 `ICC_PROFILE`로 옮긴다. 그래서 편집기(크로미엄)가 아이폰 JPG처럼 sRGB로 색 변환해 그리고, 저장 결과의 색이 사진 앱에서 보던 것과 같다. 프로필을 옮기지 않으면 색이 바랜다.
- 변환본은 `userData/converted/<uuid>.jpg`에 두고 사진 전환 때 다시 해독하지 않는다. 목록에서 빼면 지우고(변환 도중 제거된 경우에도 완료 직후 즉시 삭제), 앱 시작·종료 때 폴더째 지운다(단일 인스턴스). 원본은 읽기만 하며, 열 때마다 원본 SHA-256을 다시 확인한다. 변환본이 없어졌으면 원본에서 다시 만든다.
- 여러 장을 열 때 하단 상태줄에 `사진 불러오는 중… n/전체`를 보여 준다(`photo:progress`).
- 저장 이름은 원본 이름을 따른다(`IMG_0001.HEIC` → `IMG_0001_kkumi.jpg/png`). 결과에는 EXIF·위치 정보가 들어가지 않는다.

## 라이선스 처리 (LGPL-3.0)

- `libheif-js`는 main 번들에 합치지 않고 `node_modules` 그대로 두며, 설치 폴더의 `resources/app.asar.unpacked/node_modules/libheif-js/`에 **asar 밖 일반 파일**로 풀어 둔다(`asarUnpack`). 사용자가 같은 인터페이스의 다른 빌드로 바꿔 넣을 수 있다.
- LGPL 원문(`LICENSE`)이 같은 폴더에 함께 들어간다. README에 고지와 소스 위치를 적었다.
- 쓰지 않는 asm.js·별도 wasm·mjs 사본은 패키지에서 뺐다(약 6MB). 설치 폴더 증가는 약 2.1MB.
- HEVC에는 특허 풀이 있다. 무료 배포 앱에서 흔히 쓰는 해독기지만 위험이 0은 아니라고 사용자에게 알리고 내장을 결정했다.

## 검증

- 단위 `tests/heic.test.ts` 7개: 브랜드 판별(AVIF 거부), 화소 한도 맞춤, ICC APP2 조각(65,519바이트 분할), libheif 해독 BGRA·P3 프로필·2,400만 화소, PhotoStore 변환본 캐시·진행률·실패 제외·캐시 분실 재변환·제거, `inspectHeic` 헤더·내장 HEIF 썸네일(회전 포함), 내장 썸네일 HEIC 지연 변환·프리페치.
- 단위 `tests/large-photo.test.ts` 6개: 50MP 입력 한도·EXIF 방향 비트맵·ICC 추출, 16MP 초과 지연 변환·캐시 적중·캐시 분실 재변환·원본 SHA-256 검증, `prefetch` 백그라운드 변환·진행 중 `read()` 중복 방지·제거 시 캐시 정리, JPEG EXIF IFD1 내장 썸네일 추출·회전/비율 판별.
- E2E `HEIC: …`, `HEIC 내장 썸네일: …`, `큰 사진(JPG·PNG): …`: 합성 HEIC(sRGB 96×64, Display P3 96×64, 5712×4284, 내장 썸네일 포함 회전 480×640)와 큰 JPG·PNG를 열어 저장·지연 변환·`photo:prefetch` IPC 검증·캐시 정리 확인.
- 픽스처는 합성 단색 사분면 HEIC(`tests/fixtures/quad-*.heic`)뿐이다. 사용자의 아이폰 사진은 저장소에 넣지 않았다.
- 남은 확인: 실제 Windows에서 50장 이상 고화질 폰 사진·HEIC 대량 불러오기 체감 속도와 메모리.
