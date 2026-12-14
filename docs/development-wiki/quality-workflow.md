# 개발 중 검증

코드를 고치기 전에 [현재 동작과 유지할 조건](workspace.md)에서 영향받는 사용자 조작과 기대 결과를 찾는다. 같은 입력으로 변경 전후를 확인하고, 결함을 수정할 때는 기존 코드에서 실패하는 테스트를 먼저 확보한다.

## 로컬에서 실행

Node.js 22와 Rust 개발 환경을 준비한다. 처음 한 번과 잠금 파일이 바뀐 뒤에는 `npm ci`를 실행한다. Playwright에 사용할 Chromium은 `npx playwright install chromium`으로 준비한다.

| 명령 | 확인 범위 |
| --- | --- |
| `npm run verify -- quick writing` | 쓰기 관련 테스트, 타입, 린트 및 코드 경계. 다른 기능은 `npm run verify -- help`에서 찾는다. |
| `npm run verify -- frontend` | 버전 일치, 프런트엔드 린트·코드 경계·전체 테스트·빌드 |
| `npm run verify -- ui` | 격리된 Chromium에서 합성 문서 조작, 화면 크기별 배치, 스크린샷 |
| `npm run verify -- rust` | Rust 테스트와 Clippy |
| `npm run verify -- all` | 프런트엔드, 브라우저, Rust 전체 검사 |
| `npm run test:coverage` | 도메인(`src/domain/`) 순수 계산의 실측 커버리지와 하한(문장 78·분기 70·함수 78·줄 82)을 확인한다. |
| `node --test scripts/quality-check.mjs` | `CLAUDE.md` 포인터, 스킬 동기화, 타이머, 주석, Windows 무콘솔 정적 가드레일의 위반/허용 단위 테스트 |

Windows x64에서 Rust 테스트는 각 실행 파일을 임시 폴더에 복사해 Common Controls v6 매니페스트와 격리된 홈을 적용한다. 실행에 실패하면 해당 임시 경로를 출력한다. 이 설정은 설치 앱 실행과 Clippy에 적용하지 않는다. PowerShell과 Git Bash 모두 저장소 루트에서 `npm run verify`를 사용한다. Node/Cargo가 PATH에 없으면 `%LOCALAPPDATA%\Programs\nodejs`와 `%USERPROFILE%\.cargo\bin`을 PATH에 추가한다.

문서 수정·삭제·저장은 문서 작업 공간의 액션을 사용한다. 프런트엔드 경계 검사에서 다른 모듈의 저장 브리지 직접 접근과, 별칭·네임스페이스·재수출을 거친 범용 `tauriInvoke('save_case_cmd'|'delete_case_cmd'|'load_cases_cmd')` 우회를 막는다. 브리지 안의 `const call = tauriInvoke` 같은 별칭 변수와 상수로 분리한 문서 명령, 코어 모듈의 `export * as`·동적 import도 위반으로 잡고, 타입 전용 재수출과 기본 import는 오류 없이 허용한다. `src/services/tauri/save.ts` 밖의 문서 명령 호출은 위반으로 보고, 환경 확인·타입 전용 import·다른 서비스 호출은 허용한다.
작업 공간 모듈에는 화면 컴포넌트나 앱 진입점을 가져오지 않는다. 계산과 데이터 모듈에서 작업 공간과 서비스로의 실행 의존성도 검사한다.

정적 가드레일은 같은 실수를 자연어 지침보다 먼저 막는다. `CLAUDE.md`는 `@AGENTS.md` 한 줄만 두고, `.agents/skills`와 `.claude/skills`의 파일 목록·내용·frontmatter가 다르면 실패한다. `setTimeout`·`setInterval`·`requestAnimationFrame`은 `src/utils/timing.ts`의 `delay()`, 네트워크 타임아웃(`medicalSources.ts`), 자동저장(`useCaseWorkspace.ts`), 디바운스·제공자 점검(`useAppSettings.ts`), 전용 훅(`useTransientValue.ts`, `useElapsedSeconds.ts`) 경로 밖에서 직접 호출할 수 없다. `A4WritingNotes.tsx`의 레이아웃 rAF 2건은 파일별 래칫 상한으로 고정하며, 타이머가 줄면 상한도 낮춘다. 라이선스·JSDoc·지시어가 아닌 변명성 주석이나 주석 처리한 코드도 실패한다. Windows 하위 프로세스 가드레일(`checkRustWindowsConsole`)은 `main.rs`의 `windows_subsystem = "windows"`, `background_process.rs`의 `CREATE_NO_WINDOW`·`Stdio::null()/piped()`·`CreationFlags`, 그리고 그 밖의 `.rs` 파일에서 직접 `Command::new`·`CommandWrap::from|with_new`·`.creation_flags(`·`Stdio::inherit`·`CREATE_NEW_CONSOLE`·`DETACHED_PROCESS`를 호출하지 않음을 검사한다. 규칙을 바꾸면 `scripts/quality-check.mjs`에 위반·허용 사례를 함께 둔다.

## 변경 영역별 테스트

변경한 파일에 해당하는 테스트를 먼저 고르고, 같은 입력으로 변경 전후를 확인한다.

| 수정 파일 | 우선 테스트 | 확인할 불변 조건 |
| --- | --- | --- |
| `src/App.tsx`, `src/components/A4Workspace.tsx`, `src/components/a4/A4OpinionStyleEditor.tsx`, `src/components/RightPanel.tsx`, `src/components/ChatPane.tsx`, `src/styles/app.css`·`chat.css`·`a4.css`·`modals.css` | `workspace.writing.test.tsx`, `workspace.review.test.tsx`, `workspace.chat.test.tsx` | 1단계 쓰기 원문과 2·3단계 첨삭본 분리, 제안 적용 전 원문 보존, 리뷰의 본문 무변경, 좁은 폭 줄바꿈 |
| `src/components/OnboardingWizard.tsx`, `src/components/modals/SettingsModal.tsx`, `src/components/modals/settings/` | `workspace.review.test.tsx`, `workspace.chat.test.tsx`, `settingsModal.test.tsx` | AI 연결 여부와 무관하게 설정이 간편 설정 카드를 열기, 탭 전환 초안·저장/적용·포커스 복원·IME Esc·모달 종료 후 Ollama Cloud 키 동기화 |
| `src/components/PatientInfoSets.tsx` | `workspace.persistence.test.tsx` | 세트 선택 시 접힌 오른쪽 패널 열기, 기존 입력값 보존, 등록번호 입력 가능 |
| `src/domain/adrUpdate.ts`, `src/constants/kaers.ts` | `adrUpdate.test.ts`, `confirmProposals.test.ts` | `YYYY-MM` 허용, `YYYY-MM-DD` 자리표시 정규화, KAERS 옵션 정규화, 분리·증상 묶기 수동 적용 |
| `src/domain/timeline.ts`, `src/components/modals/TimelineModal.tsx`, `src/components/rightpanel/TimelineSection.tsx` | `timeline.test.ts`, `adrUpdate.test.ts`, `workspace.review.test.tsx` (`npm run verify -- quick timeline`) | 타임라인 동시 투여 묶음·시각 보완·`회복됨` 구분, [화면 회귀 비교](#화면-회귀-비교) |
| `src/domain/evalChecklist.ts`, `src/workspace/caseCausality.ts`, `src/components/PairEvalDetail.tsx` | `evalChecklist.test.ts`, `pairEval.test.ts`, `caseCausality.test.ts` | 4개 판정 카드 단일 대표값, 의심약–이상반응 쌍별 등급 유지, 혼합 사례 중대 보고 |
| `src/domain/chatActions.ts`, `src/utils/chatPrompt.ts` | `chatActions.test.ts`, `workspace.writing.test.tsx`, `workspace.review.test.tsx`, `workspace.chat.test.tsx`, `workspace.persistence.test.tsx` | 선택 카드 3옵션 순서, 확정 전 호출 0건, 읽기 전용 조회 호출 0건, 메시지 편집 분기 |

| `src/utils/ruleEngine.ts` | `ruleEngine.test.ts` | 로컬 규칙 평가와 한국형/WHO-UMC/Naranjo/CTCAE 계산 |
| `src/services/tauri/ai.ts`, `src/utils/llmModels.ts` | `llmFallback.test.ts`, `llmModels.test.ts` | 429/5xx 폴백, 400/401 및 사용자 중단 시 재시도 중지 |
| `src/components/AppUpdate.tsx` | `appUpdate.test.tsx` | 업데이트 전 문서·설정 저장, 저장 실패·AI 작업 중 설치 보류 |
| `src-tauri/src/**` | `cargo test`, `cargo clippy` | HTTP 연결 제한 10초, 스트리밍 진행 이벤트, 문헌 라벨 성분 매칭. 데스크톱 경계 변경 시 `adr-release-handoff`도 확인 |

브라우저 결과는 `.artifacts/browser/`에 남긴다. `npm run verify -- ui`는 테스트별 trace를 항상 보관하고, 문서 저장·복구, 쓰기·첨삭·리뷰, 채팅 제안 적용·되돌리기 등 핵심 흐름의 스크린샷도 같은 폴더에 남긴다. 웹 모드 저장·복구는 합성 브리지 폴백으로 확인하며 실제 SQLite 저장은 설치본에서 확인한다. 스크린샷과 trace에 합성 데이터만 있는지 확인한 다음 PR에서 결과를 공유한다. 실제 AI 로그인, SQLite에 저장한 문서 재열기, 설치 및 업그레이드는 [설치본 검증](desktop-verification.md)의 해당 환경에서 확인한다.

### 화면 회귀 비교

필수 브라우저 CI는 Ubuntu 24.04와 저장소에 고정된 Playwright Chromium에서 1024px·1440px의 세로 및 가로 타임라인을 기준 이미지와 자동 비교한다. 첫 기준은 [0.1.13 배포 검증 캡처](https://github.com/Coinyak/adr-note/actions/runs/47084206649)의 합성 사례다. 브라우저 아티팩트에서 현재 화면과 실패 시 생성되는 차이 이미지를 볼 수 있다. Windows 로컬에서는 같은 사용자 조작과 구조 검사를 실행하고 새로운 캡처를 남긴다.

의도한 화면 변경이면 CI와 동일한 Ubuntu·한글 글꼴·Chromium 환경에서 `ADR_VISUAL_SNAPSHOTS=1 npx playwright test tests/browser/timeline.spec.ts --update-snapshots=changed`를 실행한다. 변경 전후 이미지를 검토하고 같은 PR에 기준 이미지를 넣는다. 평소 검사에서 기준 이미지를 자동 갱신하지 않는다.

세로 차트는 날짜 제목을 하루에 한 번 표시하며 그 아래에는 개별 시각을 둔다. 가로 차트가 하루의 시각을 표시하는 경우 공통 날짜를 차트 위에 둔다. 여러 날이 섞인 합성 기록, 날짜 미상 기록과 옛 저장본의 시각 보완도 브라우저에서 확인한다.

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
