# 개발 중 검증

코드를 고치기 전에 [현재 동작과 유지할 조건](workspace.md)에서 영향받는 사용자 조작과 기대 결과를 찾는다. `workspace.md` 전체를 읽는 대신 `npm run verify -- context <area> [keyword...]`로 짧은 첫 화면(현재 SHA·작업본 상태·관련 단계·첫 검사)을 먼저 확인하고, 원문 전체가 필요하면 `--full`을 붙인다. 표에 행을 추가하면 `scripts/areas.mjs`의 영역에도 연결한다. 연결하지 않으면 `scripts/quality-check.mjs`가 실패한다. 같은 입력으로 변경 전후를 확인하고, 결함을 수정할 때는 기존 코드에서 실패하는 테스트를 먼저 확보한다.

## 로컬에서 실행

Node.js 22와 Rust 개발 환경을 준비한다. 처음 한 번과 잠금 파일이 바뀐 뒤에는 `npm ci`를 실행한다. Playwright에 사용할 Chromium은 `npx playwright install chromium`으로 준비한다.

| 명령 | 확인 범위 |
| --- | --- |
| `npm run verify -- context writing` | 쓰기 영역의 짧은 첫 화면(기준 SHA·작업본 상태·중심 행·나머지 제목·영역 기본 검사)을 출력한다. 검사는 실행하지 않는다. |
| `npm run verify -- context --full writing` | 쓰기 영역에 연결된 위키 행 원문과 전체 대상 테스트 목록을 그대로 출력한다. |
| `npm run verify -- context algorithm 함량` | 리뷰 값이 어느 단계에서 바뀌는지 관련 소스와 테스트를 찾는다. [알고리즘 재현 방법](algorithm.md)도 참고한다. |
| `npm run inspect:prompts` | 합성 입력으로 현재 트리의 지시문을 조립한다. `-- pairs`는 원본 관찰, `-- pairs-policy`는 여섯 조건을 모두 검사한다. 모델 호출은 없다. |
| `npm run verify -- context review KAERS` | 제목·구절·복수 키워드 일치와 위키의 직접 연결을 우선한다. 여러 검색어 중 한 글자는 결합 구절로만 찾는다. 다른 영역의 관련 후보와 영역 기본 검사를 구분한다. 전체 원문은 `--full`로 확인한다. |
| `npm run verify -- quick writing` | 쓰기 관련 테스트, 타입, 린트 및 코드 경계. 다른 기능은 `npm run verify -- help`에서 찾는다. |
| `npm run verify -- frontend` | 버전 일치, 프런트엔드 린트·코드 경계·파일 크기 가드레일·미사용 코드·Tauri 커맨드 대조·전체 테스트·빌드 |
| `npm run verify -- ui` | 격리된 Chromium에서 합성 문서 조작, 화면 크기별 배치, 스크린샷 |
| `npm run verify -- rust` | Rust 테스트와 Clippy |
| `npm run verify -- all` | 프런트엔드, 브라우저, Rust 전체 검사 |
| `npm run test:coverage` | 도메인(`src/domain/`) 순수 계산의 실측 커버리지와 하한(문장 78·분기 70·함수 78·줄 82)을 확인한다. |
| `node --test scripts/quality-check.mjs` | `CLAUDE.md` 포인터, 스킬 동기화, 타이머, 주석, 파일 크기, Windows 무콘솔, Tauri 커맨드 대조 정적 가드레일의 위반/허용 단위 테스트 |

Windows x64에서 Rust 테스트는 각 실행 파일을 임시 폴더에 복사해 Common Controls v6 매니페스트와 격리된 홈을 적용한다. 실행에 실패하면 해당 임시 경로를 출력한다. 이 설정은 설치 앱 실행과 Clippy에 적용하지 않는다. PowerShell과 Git Bash 모두 저장소 루트에서 `npm run verify`를 사용한다. Node/Cargo가 PATH에 없으면 `%LOCALAPPDATA%\Programs\nodejs`와 `%USERPROFILE%\.cargo\bin`을 PATH에 추가한다.

`tsx`는 설치돼 있지 않고, 이 저장소의 import에는 확장자가 없어 Node로 `.ts` 파일을 바로 실행하면 실패한다. TypeScript 함수를 잠깐 확인할 때는 임시 테스트를 만들어 `npx vitest run <파일>`로 실행한다. 출력이 긴 테스트나 CI 로그는 파일로 저장하고 전체 건수와 실패한 부분만 출력한다. 검색 결과를 앞부분만 볼 때도 전체 건수를 함께 확인한다.

문서 수정·삭제·저장은 문서 작업 공간의 액션을 사용한다. 프런트엔드 경계 검사에서 다른 모듈의 저장 브리지 직접 접근과, 별칭·네임스페이스·재수출을 거친 범용 `tauriInvoke('save_case_cmd'|'delete_case_cmd'|'load_cases_cmd')` 우회를 막는다. 브리지 안의 `const call = tauriInvoke` 같은 별칭 변수와 상수로 분리한 문서 명령, 코어 모듈의 `export * as`·동적 import도 위반으로 잡고, 타입 전용 재수출과 기본 import는 오류 없이 허용한다. `src/services/tauri/save.ts` 밖의 문서 명령 호출은 위반으로 보고, 환경 확인·타입 전용 import·다른 서비스 호출은 허용한다.
작업 공간 모듈에는 화면 컴포넌트나 앱 진입점을 가져오지 않는다. 계산과 데이터 모듈에서 작업 공간과 서비스로의 실행 의존성도 검사한다.

정적 가드레일은 같은 실수를 자연어 지침보다 먼저 막는다. `CLAUDE.md`는 `@AGENTS.md` 한 줄만 두고, `AGENTS.md`는 `.agents/skills`의 스킬을 빠짐없이 연결하며, `.agents/skills`와 `.claude/skills`의 파일 목록·내용·frontmatter가 다르면 실패한다. `setTimeout`·`setInterval`·`requestAnimationFrame`은 `src/utils/timing.ts`의 `delay()`, 네트워크 타임아웃(`medicalSources.ts`), 자동저장(`useCaseWorkspace.ts`), 디바운스·제공자 점검(`useAppSettings.ts`), 전용 훅(`useTransientValue.ts`, `useElapsedSeconds.ts`) 경로 밖에서 직접 호출할 수 없다. `A4WritingNotes.tsx`의 레이아웃 rAF 2건은 파일별 래칫 상한으로 고정하며, 타이머가 줄면 상한도 낮춘다. 라이선스·JSDoc·지시어가 아닌 변명성 주석이나 주석 처리한 코드도 실패한다. Windows 하위 프로세스 가드레일(`checkRustWindowsConsole`)은 `main.rs`의 `windows_subsystem = "windows"`, `background_process.rs`의 `CREATE_NO_WINDOW`·`Stdio::null()/piped()`·`CreationFlags`, 그리고 그 밖의 `.rs` 파일에서 직접 `Command::new`·`CommandWrap::from|with_new`·`.creation_flags(`·`Stdio::inherit`·`CREATE_NEW_CONSOLE`·`DETACHED_PROCESS`를 호출하지 않음을 검사한다. 규칙을 바꾸면 `scripts/quality-check.mjs`에 위반·허용 사례를 함께 둔다.

### 미사용 코드와 Tauri 커맨드

`npm run verify -- frontend`는 [Knip](https://knip.dev)으로 가져다 쓰는 곳이 없는 파일·export·타입·npm 의존성과 해석되지 않는 import를 찾으면 실패한다. `npx knip`으로 이 검사만 실행할 수 있다. 같은 파일 안에서만 쓰는 export는 보고하지 않는다.

- 보고된 항목은 동적 호출, 기존 저장 파일 호환, 실패 시 대체 경로에 필요한지 확인한 뒤 지운다. 명령줄이나 외부 도구가 직접 실행하는 파일이면 `knip.json`의 `entry`에 추가한다. 검사를 통과하려고 예외를 넓히지 않는다.
- 테스트에서만 쓰는 제품 코드는 실패시키지 않는다. `npx knip --production --include files,exports`로 목록을 보고 제품에서 빠진 연결인지, 지울 코드인지 따로 판단한다.
- Knip은 Rust와 TypeScript 사이의 커맨드 이름을 보지 못한다. `scripts/tauri-commands.mjs`가 `src-tauri/src/lib.rs`의 `generate_handler![...]`와 `src/services/tauri/`의 `tauriInvoke('...')`를 양방향으로 비교한다. 이름이 틀렸거나 쓰지 않는 커맨드가 남으면 `quick`과 `frontend`가 실패한다. 커맨드 이름은 문자열 리터럴로 넘긴다.
- `@tauri-apps/plugin-dialog`·`plugin-opener` npm 패키지는 가져오는 코드가 없어 두지 않는다. Rust 플러그인은 유지한다. `tauri-plugin-opener`가 주입하는 스크립트가 `target="_blank"` 링크를 외부 브라우저로 연다.

## 변경 영역별 테스트

변경한 파일에 해당하는 테스트를 먼저 고르고, 같은 입력으로 변경 전후를 확인한다.

| 수정 파일 | 우선 테스트 | 확인할 불변 조건 |
| --- | --- | --- |
| `src/App.tsx`, `src/components/A4Workspace.tsx`, `src/components/a4/A4OpinionStyleEditor.tsx`, `src/components/RightPanel.tsx`, `src/components/ChatPane.tsx`, `src/styles/app.css`·`chat.css`·`a4.css`·`modals.css` | `workspace.writing.test.tsx`, `workspace.review.test.tsx`, `workspace.chat.test.tsx` | 1단계 쓰기 원문과 2·3단계 첨삭본 분리, 제안 적용 전 원문 보존, 리뷰의 본문 무변경, 좁은 폭 줄바꿈 |
| `src/components/OnboardingWizard.tsx`, `src/components/modals/SettingsModal.tsx`, `src/components/modals/settings/` | `workspace.review.test.tsx`, `workspace.chat.test.tsx`, `settingsModal.test.tsx` | AI 연결 여부와 무관하게 설정이 간편 설정 카드를 열기, 탭 전환 초안·저장/적용·포커스 복원·IME Esc·모달 종료 후 Ollama Cloud 키 동기화 |
| `src/components/PatientInfoSets.tsx` | `workspace.persistence.test.tsx` | 세트 선택 시 접힌 오른쪽 패널 열기, 기존 입력값 보존, 등록번호 입력 가능 |
| `src/domain/adrUpdate.ts`, `src/constants/kaers.ts` | `adrUpdate.test.ts`, `confirmProposals.test.ts` | `YYYY-MM` 허용, `YYYY-MM-DD` 자리표시 정규화, KAERS 옵션 정규화, 분리·증상 묶기 수동 적용 |
| `src/domain/verification/`, `src/workspace/proposalNumericGuard.ts` | `realAnswerReplay.test.ts`, `numericDosing.test.ts`, `numericGuardTableValues.test.ts`, `numericTableRows.test.ts`, `clinicalGolden.test.ts` (`npm run verify -- quick review`) | 실제 모델 답변 66개를 보류하거나 행을 잃지 않음, 평가자가 표에 적은 값 보존, 일부러 넣은 틀린 값을 잡는 수 유지. 규칙을 더하거나 빼기 전후에 돌려 비교하고, 통과시키려고 답변이나 기준 수를 바꾸지 않는다 |
| `src/domain/timeline.ts`, `src/components/modals/TimelineModal.tsx`, `src/components/rightpanel/TimelineSection.tsx` | `timeline.test.ts`, `adrUpdate.test.ts`, `workspace.review.test.tsx` (`npm run verify -- quick timeline`) | 타임라인 동시 투여 묶음·시각 보완·`회복됨` 구분, [화면 회귀 비교](#화면-회귀-비교) |
| `src/domain/evalChecklist.ts`, `src/domain/causalityScoring.ts`, `src/workspace/caseCausality.ts`, `src/components/PairEvalDetail.tsx` | `evalChecklist.test.ts`, `pairEval.test.ts`, `caseCausality.test.ts`, `checklistOfficialScores.test.ts` | 4개 판정 카드 단일 대표값, 의심약–이상반응 쌍별 등급 유지, 혼합 사례 중대 보고, 확인하지 못한 근거로 AI 문항 점수를 올리지 않음 |
| `src/domain/chatActions.ts`, `src/utils/chatPrompt.ts` | `chatActions.test.ts`, `workspace.writing.test.tsx`, `workspace.review.test.tsx`, `workspace.chat.test.tsx`, `workspace.persistence.test.tsx` | 선택 카드 3옵션 순서, 확정 전 호출 0건, 읽기 전용 조회 호출 0건, 메시지 편집 분기 |

| `src/domain/meddraTable.ts`·`meddraSources.ts`·`meddraRequest.ts`·`meddraEvidence.ts`, `src/workspace/meddra*.ts`, `src/workspace/ai/chatMeddraBranch.ts`·`reviewMeddraApply.ts`, `src/components/meddra/*`, `src/styles/meddra.css`·`meddraReview.css` | `meddraTable.test.ts`, `meddraContextLookup.test.ts`, `meddraChatFlow.test.ts`, `meddraLltTable.test.tsx`, `meddraReviewTerms.test.ts`, `meddraReviewPanel.test.tsx`, `meddraReviewCollapse.test.tsx`, `meddraReviewWorkflow.test.ts`, `meddraLookup.test.ts`, `meddraChatBoundary.test.ts`, `meddraTopicRouting.test.ts`, `meddraMultiCode.test.ts`, `meddraConfirmationRegression.test.ts`, `reviewTabsSafety.test.tsx`, `kaersAndAdrMeddra.test.tsx`, `tests/browser/meddra.spec.ts`·`meddraReviewCollapse.spec.ts` | 원문 보존·한영 LLT 표·복사 문자열/제외 건수·동일 한글명 비자동 확정·한 언어 DB 미등록·#138 문맥 해석과 spanId 인용 검증·리뷰 그룹/역할/재열기·접힌 상태에서 확인 필요 용어 표시·탭/복사 AI 미호출 |
| `src/utils/ruleEngine.ts` | `ruleEngine.test.ts` | 로컬 규칙 평가와 한국형/WHO-UMC/Naranjo/CTCAE 계산 |
| `src/services/tauri/ai.ts`, `src/utils/llmModels.ts` | `llmFallback.test.ts`, `llmModels.test.ts` | 429/5xx 폴백, 400/401 및 사용자 중단 시 재시도 중지 |
| `src/components/AppUpdate.tsx` | `appUpdate.test.tsx` | 업데이트 전 문서·설정 저장, 저장 실패·AI 작업 중 설치 보류 |
| `src-tauri/src/**` | `cargo test`, `cargo clippy` | HTTP 연결 제한 10초, 스트리밍 진행 이벤트, 문헌 라벨 성분 매칭. 데스크톱 경계 변경 시 `adr-release-handoff`도 확인 |

브라우저 결과는 `.artifacts/browser/`에 남긴다. `npm run verify -- ui`는 테스트별 trace를 항상 보관하고, 문서 저장·복구, 쓰기·첨삭·리뷰, 채팅 제안 적용·되돌리기 등 핵심 흐름의 스크린샷도 같은 폴더에 남긴다. 웹 모드 저장·복구는 합성 브리지 폴백으로 확인하며 실제 SQLite 저장은 설치본에서 확인한다. 스크린샷과 trace에 합성 데이터만 있는지 확인한 다음 PR에서 결과를 공유한다. 실제 AI 로그인, SQLite에 저장한 문서 재열기, 설치 및 업그레이드는 [설치본 검증](desktop-verification.md)의 해당 환경에서 확인한다.

### 화면 회귀 비교

필수 브라우저 CI는 Ubuntu 24.04와 저장소에 고정된 Playwright Chromium에서 1024px·1440px의 세로 및 가로 타임라인을 기준 이미지와 자동 비교한다. 첫 기준은 [0.1.13 배포 검증 캡처](https://github.com/Coinyak/adr-note/actions/runs/47084206649)의 합성 사례다. 브라우저 아티팩트에서 현재 화면과 실패 시 생성되는 차이 이미지를 볼 수 있다. Windows 로컬에서는 같은 사용자 조작과 구조 검사를 실행하고 새로운 캡처를 남긴다. 세로 타임라인은 찍기 전에 정수 위치로 맞춘다. 위쪽 카드의 높이가 바뀔 때마다 소수점 반올림으로 1px이 달라져 기준 이미지를 다시 만들던 일을 막기 위해서다.

의도한 화면 변경이면 CI와 동일한 Ubuntu·한글 글꼴·Chromium 환경에서 `ADR_VISUAL_SNAPSHOTS=1 npx playwright test tests/browser/timeline.spec.ts --update-snapshots=changed`를 실행한다. 변경 전후 이미지를 검토하고 같은 PR에 기준 이미지를 넣는다. 평소 검사에서 기준 이미지를 자동 갱신하지 않는다.

세로 차트는 날짜 제목을 하루에 한 번 표시하며 그 아래에는 개별 시각을 둔다. 가로 차트가 하루의 시각을 표시하는 경우 공통 날짜를 차트 위에 둔다. 여러 날이 섞인 합성 기록, 날짜 미상 기록과 옛 저장본의 시각 보완도 브라우저에서 확인한다.

## CI 속도와 버전 고정

- **Windows Rust 캐시:** `main` 푸시마다 [windows-rust-cache.yml](../../.github/workflows/windows-rust-cache.yml)이 맞는 캐시가 없을 때만 외부 의존성을 컴파일해 저장하고 PR의 `build-installers`는 읽기만 한다. 이어진 병합이 저장 전에 취소하지 않도록 CI와 분리했다. PR이 저장한 캐시는 다른 PR에서 쓸 수 없기 때문이다. `Cargo.lock`·`Cargo.toml`의 의존성이나 Rust 버전이 바뀐 PR은 병합될 때까지 느릴 수 있다. 서명 빌드와 수동 빌드에는 캐시를 쓰지 않는다.
- **Rust 버전:** [ci-release.yml](../../.github/workflows/ci-release.yml)과 windows-rust-cache.yml의 `RUST_VERSION`으로 CI에서만 고정한다. 올릴 때는 별도 PR에서 두 값을 함께 바꾸고 새 clippy 경고를 확인한다.
- **외부 액션:** 전체 커밋 SHA로 고정하고 뒤에 버전을 주석으로 적는다. 올릴 때는 릴리스 노트를 확인하고 SHA와 주석을 함께 바꾼다. [검사](../../.github/adr-windows-release-check.mjs)가 태그 참조와 서명 빌드의 캐시 사용을 막는다.

## 파일 크기 가드레일

파일이 다시 비대해지지 않도록 `scripts/file-size-guard.mjs`가 실제 기준 Git 트리와 현재 파일의 물리적 줄 수를 비교한다. 아래 숫자는 2026-12-14 이 작업에서 제안한 기본값이며, 저장소에 이미 합의된 값이 아니다. 기준을 바꾸려면 정책 표와 테스트를 같은 PR에서 갱신하고 PR 본문에 근거를 남긴다.

| 종류 | 분리 검토 경고 | 일반 상한 |
| --- | ---: | ---: |
| 앱 TS·TSX, 도메인, 훅, Rust 제품 코드, 직접 작성한 JS·MJS 검사 스크립트 (`src/`, `src-tauri/src/`, `scripts/`, `.github/`의 해당 확장자) | 500 | 600 |
| 타입 전용 파일(`src/types/`, `*.d.ts`, `*.types.ts`), CSS | 500 | 800 |
| 단위·통합·브라우저·Rust 전용 테스트 파일(`src/__tests__/`, `tests/`, `*.test.*`, `*.spec.*`, `scripts/quality-check.mjs`) | 500 | 800 |

- 빈 줄과 주석을 포함한 물리적 줄 수를 센다. LF·CRLF와 마지막 개행 유무는 같은 결과를 내고 빈 파일은 0줄이다. `scripts/file-size-guard.mjs`의 `countPhysicalLines()`가 유일한 계산기다.
- 대상 루트는 `src/`, `src-tauri/src/`, `tests/`, `scripts/`, `.github/`다. 생성물·의존성·빌드 결과(`src-tauri/gen/`, `node_modules/`, `dist/`, `coverage/`, `.artifacts/`, `windows-release-*` 등)만 좁게 제외하며 일반 소스나 테스트 디렉터리를 통째로 예외 처리하지 않는다.
- 일반 상한보다 이미 큰 파일은 **기준 트리의 실제 줄 수**가 상한이 된다. 예: 기준 1,520줄이면 1,521줄은 실패하고 1,450줄은 통과한다. 그 뒤 기준 브랜치가 1,450줄이 되면 1,451줄부터 실패한다. 580줄로 줄어든 제품 파일에는 다시 일반 상한 600줄이 적용된다. 파일별로 판단하며 다른 파일의 감소로 상쇄하지 않는다.
- 새 파일과 상한 이하 파일은 일반 상한을 넘으면 실패한다. 경고선(500줄) 이상이면서 새로 생기거나 커진 파일은 분리 검토 안내만 출력하고, 경고선을 넘었다는 이유만으로 실패시키지 않는다.
- 순수 이동은 증가 없이 허용한다. 이름을 바꾸면서 늘리거나, 큰 파일을 복제해 새 경로에서 상한을 다시 받는 것은 실패한다. 같은 파일을 더 작은 상한의 종류로 옮겨 상한을 늘리는 것도 막는다. 미추적 새 소스도 검사한다.
- 기준 상한을 별도 허용 목록에 적지 않고 기준 Git 트리에서 계산한다. 기준이 필요한데 이력이 없으면 조용히 건너뛰지 않고 `git fetch origin <base>` 같은 해결 명령과 함께 실패한다.
- `npm run verify -- frontend`와 `npm run verify -- quick <area>`의 정적 검사가 같은 검사기를 실행한다. `node scripts/quality-check.mjs`는 합성 임시 Git 저장소에서 상한・ratchet・이동・복사・CRLF・미추적・제외 경로・CLI 종료 코드를 검증한다.
- PR 변경량은 실제 merge-base → head로 비교한다. `node scripts/file-size-guard.mjs --base <target> --head <sha> --mode pr-head`를 쓰면 merge-base를 자동으로 구한다. 병합 결과는 대상 브랜치의 정확한 base SHA → GitHub의 테스트 병합 결과로 비교하며, CI는 `ADR_SIZE_BASE_SHA`와 체크아웃된 병합 트리로 `--mode merge-result`를 실행한다. PR head와 병합 결과 중 하나만 통과한 상태를 완료로 부르지 않는다.
- 실패 출력에는 경로·종류·기준 SHA·기존 줄 수·현재 줄 수·증가분·허용 상한·분리 지침이 나온다. 예외 주석, 기준 자동 상향, 무관한 코드 삭제, 줄 합치기, `part1`/`part2`나 범용 `utils`로의 단순 이동으로 통과시키지 않는다. 새 책임은 상태·화면·도메인 판단·저장·외부 호출 경계로 나누고, PR 본문 표에 기준/변경 후 줄 수와 분리한 책임을 적는다.

## PR과 인수인계

모든 PR은 공통 검사를 실행한다. `main` 대상 PR의 `adr-quality`는 프런트엔드·Rust·브라우저와 Windows의 EXE·MSI 신규 설치·업그레이드 작업이 모두 성공한 뒤 통과한다. 변경을 추가한 뒤에는 최신 커밋의 결과를 다시 확인한다.

PR에는 같은 경로의 기존 동작을 무엇으로 확인했는지, 실행한 명령·커밋·OS, CI 실행 링크, 확인이 남은 항목을 적는다. 에이전트도 이 절차를 공유한다. 환자 정보, 실제 EMR, API 키는 재현과 산출물에 사용하지 않는다.

### 작업 지표

GitHub CLI가 연결된 저장소에서 `npm run metrics -- 2026-12-03`을 실행한다. 입력 날짜는 UTC 기준이며 명령은 그날 00:00 이후 `main`에 병합된 PR 수와 아래 지표를 출력한다. `npm run metrics -- 2026-12-10 2026-12-17`처럼 시작일과 종료일을 넣으면 해당 기간과 바로 앞의 같은 길이 기간을 나란히 출력한다. 시작일 00:00은 포함하고 종료일 00:00은 제외한다. 미래 날짜는 실제 관측이 끝난 기간을 뜻하지 않는다.

| 지표 | 집계 기준 |
| --- | --- |
| 병합까지 걸린 시간 | PR 생성부터 병합까지의 경과 시간 중앙값. 실제 작업 시간이나 CI 실행 시간과 별개다. |
| 재작업 | 리뷰나 검증에서 발견된 문제로 구현 또는 설계를 의미 있게 다시 작업한 PR에 `quality:rework`를 붙인다. 라벨 수와 전체 병합 PR 대비 비율을 집계한다. |
| 회귀 수정 | 이전 버전에서 됐던 조작이 깨졌음을 재현하고 고친 PR에 `quality:regression`을 붙인다. 수정 PR의 비율이며 사용자에게 발생한 전체 회귀 건수를 의미하지 않는다. |

라벨은 조회 시점에 PR에 붙은 상태다. 라벨이 없는 PR이 분류되었는지 알 수 없으므로 라벨 비율은 분류 완료율이나 실제 사건 발생률이 아니다. PR을 닫기 전에 두 라벨의 해당 여부를 검토하고, 해당하면 붙인다. 빠진 라벨이나 사후 변경은 과거 집계도 바꾼다. 과거 PR에는 두 라벨을 소급 입력하지 않았으므로 라벨 비율 비교는 도입 이후 표본부터 시작한다. 각 기간의 표본 크기와 관측 기간을 함께 기록하고, 표본이 작거나 분류가 불완전하면 추세로 단정하지 않는다. 이 명령은 자동 기록이나 정기 실행을 만들지 않는다.
