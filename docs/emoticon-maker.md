# 이모티콘 만들기 (2026-11-29)

사용자 요청: 블로그 본문에 넣을 캐릭터+문구 이모티콘을 사진 얼굴 가림용 스티커 라이브러리와 섞이지 않게 별도 모드와 별도 캐릭터 풀로 분리.

## 결정

- **툴바 6번째 모드 탭 `이모티콘 만들기`**(760px 좁은 폭에서는 짧은 라벨 `이모티콘`). 760×580 창에서 모든 6개 모드의 툴바가 가로 넘침·줄바꿈 없이 들어맞는다.
- **기존 `캐릭터 문구` 이동·이관**: `스티커 만들기`는 `블로그 문구`와 `구분선`만 남기고 `캐릭터 문구`를 `이모티콘 만들기`로 옮겼다.
  - 이전 `pk.makerExtra`의 `mode: 'caption'`은 `스티커 만들기`에서 안전하게 `sticker`로 내려앉고, `pk.makerMine`의 이전 `caption` 항목은 오류 없이 제외된다.
  - `이모티콘 만들기` 첫 실행 시 `pk.emoticon`이 없으면 이전 `pk.makerExtra.caption`의 문구·글꼴·말풍선·테두리·위치 설정을 이관하되, 사진 라이브러리 UUID였던 `asset`은 비우고 첫 기본 프리셋으로 연다.
- **기본 캐릭터 프리셋(읽기 전용)**:
  - 작성자(minipaper)가 AI 도구(Gemini·ChatGPT)를 활용해 제작한 가족 캐릭터 179장(엄마 고양이 79·아들 양 18·아빠 너구리 23·엄마+아들 16·엄마+아빠 12·세 식구 합동 31, 2026-11-30 동기화)을 사용자 승인 아래 앱에 번들(`src/renderer/public/emoticons/` + `manifest.json`, `schemaVersion: 1`). 오픈소스 라이선스는 적용되지 않으며, 포토꾸미로 만든 이모티콘의 블로그·SNS 게시(개인·수익 블로그 포함)는 자유롭게 허용하되 캐릭터 그림 파일 자체의 추출·재배포·판매·이모티콘 마켓 등록·AI 학습 사용은 금지한다(`src/renderer/public/emoticons/LICENSE.md`).
  - 총 번들 용량: **16.75 MiB (17,568,026 bytes)** (최대 변 420px 알파 PNG).
  - 시트 원본(`public/sheets/`), `my-character/`, `pilot/`, 타 작가 유료 샘플(`sample_emoticon.png`)은 포함하지 않는다.
  - `app://bundle/emoticons/` 경로에서 `.json`/`.png`/`.webp`만 허용한다(`src/main/security.ts`).
- **2단 카테고리 필터(캐릭터 + 주제)**:
  - 1행 캐릭터 칩: `전체` · `엄마 고양이`(`cat`) · `아들 양`(`lamb`) · `아빠 너구리`(`raccoon`) · `엄마+아들`(`cat-lamb`) · `엄마+아빠`(`cat-raccoon`) · `세 식구 합동`(`family`) · `내 캐릭터`.
  - 2행 주제 칩: `전체 주제` · `범용` · `먹방` · `음식요리` · `리뷰` · `공부` · `육아` · `일상`. 현재 캐릭터 필터에서 0개인 주제 칩은 숨기고, 각 칩에 개수를 표시한다.
  - 각 카드에 주제 배지와 툴팁(`이름 (캐릭터 · 주제)`)을 표시한다.
- **내 캐릭터(사용자 풀, 사진 스티커와 완전 분리)**:
  - `userData/emoticons/<uuid>.png` + `userData/emoticons.json`(`schemaVersion: 2`, 임시 파일 쓰기→`sync`→`rename` 원자적 저장, SHA-256 중복 제거, 손상 시 기존 파일 보존).
  - 이전 `schemaVersion: 1` manifest는 로드 시 자동으로 `character: 'other'`(`기타`), `theme: '범용'` 기본값으로 이관된다.
  - `그림 가져오기`(`PictureImport`) UI로 추가할 때 캐릭터 분류(`기타` 포함 7종, 기본 `기타`)와 주제(7종, 기본 `범용`)를 고를 수 있고, 추가 후에도 카드의 `✎` 버튼으로 이름·캐릭터·주제를 편집할 수 있다.
  - 전용 IPC(`emoticons:list`, `emoticons:add`, `emoticons:update`, `emoticons:read`, `emoticons:delete`)는 sender·UUID·허용 enum·PNG 재인코딩·400만 화소 한도를 검증하며 renderer에서 경로를 받지 않는다.
  - `내 캐릭터`에 넣은 그림은 사진 스티커 라이브러리에 나타나지 않고, 사진 스티커 라이브러리의 스티커도 이모티콘 풀에 나타나지 않는다.
- **편집·출력**:
  - 기존 문구 렌더러(`renderCaption`)를 재사용: 문구(4줄·한 줄 20자, 프리셋 선택 시 비어 있거나 바꾸지 않은 상태면 `defaultCaption` 자동 채움, `글자` 탭에 `suggestedCaptions` 빠른 칩 제공), 앱 내장 글꼴, 말풍선 5종, 흰 칼선 테두리, 기울기 ±20°, 미리보기 드래그·방향키 이동, 편집 캔버스 400/600/800px.
  - 상단 툴바에 **출력 크기** 선택 한 줄 배치: 프리셋 `100 · 120 · 160 · 240 · 400 · 600 px`(정사각형) + 직접 입력(`40~800 px`, 유한 정수 검증·클램핑). 기본값 `120 px`, `pk.emoticonOutputSize`에 저장해 재실행 시 유지.
  - 편집·미리보기는 큰 캔버스를 그대로 유지하고, 저장·복사 시에만 큰 캔버스에서 합성한 뒤 프리멀티플라이 알파 면적 평균 리샘플링(`resampleRgbaPremul`)으로 축소해 100px 전후에서도 글자·외곽선이 선명하고 투명 경계에 어두운 테두리가 생기지 않는다. 160px 미만일 때는 짧은 문구 권장 안내를 표시한다.
  - 탭 4개(`캐릭터`·`글자`·`배치`·`내 이모티콘`)로 나누어 `캐릭터` 탭에서는 썸네일 그리드만 스크롤하고 이중 스크롤바를 만들지 않는다.
  - 출력은 **PNG로 저장**(출력 폴더, 충돌 시 `_1` 등 번호, `Ctrl+S`)과 **클립보드 복사**(`copyImage`) 모두 동일한 출력 크기 PNG를 사용하며 사진 라이브러리 추가 버튼은 두지 않는다.

## 향후 기본 이모티콘 갱신 방법

원본 프로젝트에 새 캐릭터 낱장을 추가한 뒤 아래 스크립트를 다시 실행하면 `src/renderer/public/emoticons/`와 `manifest.json`이 재생성된다(런타임 의존성 없음, 개발 도구 `pngjs`·`jpeg-js` 사용).

```sh
# 기본 경로(../emoticon-generator/public/stickers) 사용
npm run emoticons:sync

# 다른 폴더 지정
npm run emoticons:sync -- /path/to/emoticon-generator/public/stickers
```

- 직접 들어 있는 `.png`/`.jpg`/`.jpeg`만 읽으며 `sample_emoticon.*`와 하위 폴더는 건너뛴다.
- 확장자가 아닌 픽셀 내용(가장자리 50% 이상이 불투명한 흰색 계열)으로 배경 제거 필요 여부를 판단해 `src/shared/picture-import.ts`의 `cutout` + `trimTransparent`로 투명화하고, 이미 투명한 PNG는 그대로 여백만 잘라 긴 변 ≤420px로 축소해 저장한다(`LICENSE.md`는 유지).
- 형제 경로 `../../src/data/stickers.ts`가 있으면 한국어 제목·캐릭터(`cat`·`lamb`·`raccoon`·`cat-lamb`·`cat-raccoon`·`family`)·주제(`범용`·`먹방`·`음식요리`·`리뷰`·`공부`·`육아`·`일상`)·기본/추천 문구를 가져오고, 없으면 파일명(`cat-`, `lamb-`, `raccoon-`, `cat-lamb-`, `cat-raccoon-`, `family-` 및 테마 접두사)에서 자동 유도한다.

## 제한

- 내 캐릭터는 최대 100개·총 256 MiB, 개별 PNG는 최대 400만 화소·한 변 8,192px, 한 번에 최대 40조각 추가.
- 내 이모티콘(최근 저장 디자인)은 최대 30개(`localStorage`의 `pk.emoticonMine`), 마지막 편집 상태는 `pk.emoticon`에 저장.
- 기본 프리셋은 읽기 전용이며 앱에서 삭제·편집할 수 없다.

## 미검증 (Windows)

- 실제 Windows 10/11(맑은 고딕·DPI 배율)에서 760×580 6탭 툴바 폭, 클립보드 투명 PNG의 네이버 블로그 에디터 붙여넣기, 내 캐릭터 저장·재실행 및 NSIS 설치본 번들 로딩은 Windows 확인 대기.
