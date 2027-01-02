# 작업과 인수인계

수정 전에는 현재 브랜치, 커밋, 작업 중인 변경을 확인한다. `npm run verify -- context <영역> [키워드...]`(전체 원문은 `--full`)로 [유지할 조건](workspace.md)에서 이번 변경과 같은 함수·화면·저장 데이터를 쓰는 항목과 교차 경계를 골라 아래처럼 확인한다.

쌍 귀속 [자동 검사](../../scripts/dev-context-checks.mjs)는 여섯 요청과 전체 판정 `report.ok`를 요구한다.

### 첨삭 속도를 바꿀 때의 예

`135a3e8`에서 첨삭 프롬프트를 줄이면서 제목·환자 정보·약물·이상반응 표 제안이 빠졌고, `7b56689`에서 복원했다. 맞춤법 제안 하나가 나타나는지만 보면 이 회귀를 놓친다.

1. **수정 전** — 띄어쓰기 오류와 의심약·병용약·이상반응이 명시된 합성 글을 쓴다. 같은 입력으로 첨삭 소요 시간, 제안 종류, 적용 전 본문과 표를 확인한다. 속도가 목표면 제공자·모델·추론 설정도 남긴다.
2. **수정 후** — 같은 입력으로 다시 첨삭한다. 본문 교정과 표 제안이 함께 나오고, ‘모두 적용’ 후 세 표에 값이 들어가며, ‘쓰기’로 돌아가면 원문이 보이는지 확인한다. AI 응답을 고정한 테스트는 프롬프트가 필드를 요청하는지와 UI가 응답을 적용하는지를 함께 검사한다. 실제 응답 속도는 설치 앱에서 따로 잰다. [첨삭 통합 테스트](../../src/__tests__/workspace.writing.test.tsx)
3. **리뷰 전** — 변경 diff에서 빠진 필드·버튼·저장값과 삭제되거나 약해진 테스트 단언을 살핀다. 기존 테스트가 보고된 결함을 놓쳤다면 그 결함에서 실패하고 수정 뒤 통과하는 예를 같은 변경에 넣는다. 독립적으로 되돌릴 수 있는 기능 변경과 무관한 정리는 분리한다. [Google Engineering Practices의 Small CLs](https://google.github.io/eng-practices/review/developer/small-cls.html)

### 화면에서 증상을 찾을 때

| 증상 | 먼저 확인할 것 |
| --- | --- |
| 없앤 ‘의견 반영’ 배지가 다시 보임 | 현재 소스의 문구, 문제를 다시 들여온 diff, 실행 중인 앱 경로와 빌드 버전을 확인한다. 이 사례에서는 후속 UI 변경이 배지를 되살렸다. 시험 빌드를 다시 열고 같은 판정 행에서 확인한다. |
| ‘글 위 제안’이 보이지 않음 | 현재 단계와 스위치, 편집 중인지, 본문 교정 건수, 제안 원문이 본문에 남아 있는지 확인한다. 표 제안 건수는 글 위 표시 건수와 다르다. 제안 위치가 화면 아래일 수 있으므로 본문 끝까지 확인한다. |
| 긴 값이 오른쪽에서 잘림 | 짧은 기본값으로 판단하지 않는다. 긴 한글·영문 혼합 입력과 가장 긴 선택값을 준비하고, 양쪽 패널이 열린 좁은 문서 영역에서 실제 줄바꿈, 행 높이, 마지막 필드까지 확인한다. WHO-UMC 근거 창도 긴 사유로 검사한다. |
| 변경이 빌드됐다는데 화면은 그대로임 | 로컬 빌드, 실행 중 앱, GitHub의 PR 커밋을 각각 확인한다. 빌드 성공과 앱에서 화면까지 확인한 결과를 구분한다. |

프런트엔드를 고쳤으면 `npm test`, `npm run build`를 실행한다. Rust 또는 Tauri 경계를 바꿨으면 `cargo test --manifest-path src-tauri/Cargo.toml`, `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`도 실행한다. UI 수정은 브라우저 또는 앱에서 사용자와 같은 경로로 열어 확인하고, WebView 또는 실제 AI 연결이 필요한 동작을 확인하지 못했으면 그 범위를 적는다.

PR은 [저장소 양식](../../.github/pull_request_template.md)에 맞춰 쓴다. 데스크톱 경계가 바뀌면 [설치본 검증](desktop-verification.md)에서 해당 환경과 결과를 가져온다. 문서만 고친 경우에는 설명을 대조한 소스와 링크 확인 결과로 충분하다. 리뷰를 요청한 경우 CodeRabbit과 Copilot이 남긴 지적을 현재 코드와 대조하고, 반영한 변경은 다시 검증한다. 리뷰 요청이나 봇의 접수 메시지만으로 리뷰가 끝났다고 기록하지 않는다. 머지 후에는 PR이 실제로 머지됐는지와 대상 브랜치를 확인한다.

다음 작업으로 넘길 기록은 관련 위키 문장 또는 PR에 함께 남긴다. 넓은 검토가 끝나 구현으로 넘어가거나 다음 PR을 시작할 때는 새 세션을 권한다. 여러 세션에 걸친 작업이면 아래 형식으로 짧게 정리한다.

- 기준 커밋 또는 PR
- 확정한 동작, 유지할 기존 동작, 확인할 코드(`파일:줄`)
- 수정할 파일의 범위. 호출 경로와 관련 테스트를 읽는 것은 제한하지 않는다
- 실행한 검증과 결과
- 미검증 항목과 재현 방법

실행 로그를 모두 옮기기보다 달라진 결정과 재현 가능한 확인 절차를 갱신한다. 예전 결정을 바꾼 경우 최신 동작과 근거가 한곳에 오도록 기존 항목을 수정한다.

## AI 리뷰 평가 방향

**2026-12-29 기준의 작업 가설과 방법이다.** 앱의 목표는 [목표와 열린 질문](goal.md)에 있으며 사용자만 바꾼다. 여기 적은 방법은 바뀔 수 있다. 새 사용자 결정, 실제 사용에서 얻은 근거, 반례나 더 나은 설계가 있으면 아래 방향을 재검토한다. 변경할 때는 날짜, 바뀐 판단, 이유와 기존 결과의 비교 가능성을 간단히 남긴다. 과거 기록을 유지하기 위해 더 나은 방법을 포기할 필요는 없다.

현재 목표는 모델이 이미 잘한 판단을 보존하고, 부족한 판단은 ADR Note가 얼마나 보완할 수 있는지 확인하는 것이다. 사용자가 원문에서 다시 확인해야 하는 사실과 보고서를 완성하기 위해 고쳐야 하는 부분이 줄어야 한다.

- **AI와 앱의 역할** — AI가 임상적 추론과 의견 초안을 맡는다. 앱은 원문 근거, 날짜, 계산, 명확한 모순을 확인한다. 해석이 갈리면 양쪽 근거와 불확실성을 남긴다. 사례별 약명·표현에 맞춘 정규식이나 예외 목록으로 결론을 강제하지 않는다.
- **모델 선정 이유** — 현재는 GPT-OSS 20B도 포함해 제한된 자원에서 쓰려는 모델의 약점을 앱이 어디까지 보완하는지 살핀다. 모델과 시험 비중은 목적과 비용에 따라 조정할 수 있다. 특정 모델의 단발성 실패로 공통 규칙을 바꾸거나 다른 모델의 개선을 폐기하지 않는다. 어느 모델이든 재현되는 중대한 훼손은 별도로 조사한다. 클라우드 결과만으로 로컬 실행 품질이나 자원 소모를 추정하지 않는다.
- **비교 방법** — 같은 모델·사례에서 모델 단독 대비 앱 전체 효과, 앱의 최초 답변 대비 최종 결과, 변경 전후 효과를 구분한다. 단독 실행 자료가 없으면 관측한 단계의 변화만 보고한다. 현재 장문 경로에서는 최초 추출 단계의 표와 최초 의견 단계의 판단을 각 기준으로 삼는다. 타임라인 단계에는 표나 의견을 요구하지 않는다.
- **효과와 부작용** — 모델별로 처음 틀린 항목 중 바로잡은 비율, 처음 맞은 항목 중 훼손한 비율, 최종 오류 중 경고 없이 남은 비율과 수정 부담을 보고한다. 경고만 뜬 오류는 수정으로 세지 않는다. 미기록·비적용·판정 보류를 구분하고 확인할 자료가 없으면 통과로 세지 않는다. 모델 간 단순 평균이나 종합점수로 중대한 오류를 가리지 않는다.
- **판정과 재검토** — 원문에서 확인되는 사실과 임상적 해석을 분리한다. 약사 사전 검토 없이 AI가 근거 대조와 반론 검토를 보조할 수 있다. 이견은 잠정 판단으로 남겨 사용자가 나중에 검토한다. 기술 검증과 임상 검증을 구분한다. 평가 점수를 위해 실제 사용성을 희생하지 않는다. 실험마다 비교 기준을 먼저 정하고, 기준을 바꾸면 가능한 한 양쪽을 같은 기준으로 다시 채점한다.
- **자료 관리** — 반복 사용한 사례는 개발·회귀용으로 두고 독립 검증 사례는 분리한다. 제품 변경과 평가기 변경은 분리해 관리하고, 평가기 전용 export·호출 단계 추적이 제품 빌드에 의존하지 않도록 유지한다. 비공개 원문·응답·파생 자료·실측 결과는 로컬에만 보관한다. 공개 예시는 독립적으로 만든 합성 자료를 쓴다.

### 향후 연구 후보 (미확정 가설 · 2026-12-30 기록)

아래 항목은 **확정된 구현 요구사항이 아닌 연구 가설**이며, 새로운 실험 근거와 사용자 결정에 따라 언제든 수정하거나 폐기할 수 있다.

1. 처방일과 실제 투여일 구분
2. 장문 EMR 원문과 사건표 간 정보 손실
3. 원문 출처와 해당 사건의 정확한 연결
4. 약물 중단 전후 호전과 치료 개입의 시간관계
5. WHO·한국형·Naranjo의 독립적인 판단 및 근거
6. AI가 정확히 추출한 사실과 최종 의견의 불일치
7. 최종 등급 확정 이후 검토의견 생성 구조
8. 구조화된 근거를 이용한 AI 추론 개선
9. 의견에서 등급을 추출해 구조화된 판단의 대체값으로 사용하는 현재 경로의 타당성 (`extractExplicitOpinionWhoKey`가 구조화된 WHO 등급이 없는 상황에서 과거 기록을 현재 판단으로 읽을 수 있는 한계 포함 — 0.1.45에도 존재했으며 0.1.46에서는 신규 자연어 규칙으로 해결하지 않음)
10. `opinionFix` 추가 호출의 비용 대비 실효성
11. 모델 단독 대비 ADR Note의 실제 판단 개선 효과
12. 취약 모델 보완 및 우수 모델 판단 보존

### 검토의견 동기화 최종 범위 및 단순화 결정 (2026-12-30 · 0.1.46 종료)

- **최종 허용 범위(allowlist · 0.1.46 종료 기준)**: (a) 앞선 비종결 줄·콜론 헤더나 들여쓰기에 매달리지 않은 독립된 줄·문장(`hasDetachedLineContext === false`), (b) 척도당 최대 1회 명시적 자척도 표기(`WHO-UMC`, 점수가 있는 `한국형`/`Naranjo`) + 빈 접두·글머리표·짧은 결론 도입부(`최종`, `종합`, `평가 결과`, `결론` 등) 또는 명확한 `[약물명] [연결자] [이상반응명]` 구조 헤더, (c) 척도 간 순수 구분자/병렬 연결부(`MULTI_SCALE_BRIDGE_RE`), 문장 끝까지 이어지는 단순 결론 어미(`TERMINAL_CONCLUSION_TAIL_RE`), (d) 완성된 평가표 및 내부 일치하는 한영 병기·순수 등급 괄호만 허용한다.
- **의도적 제외 범위(원문 보존·확인 전용)**: 비등급 괄호(출처·임상 메모·혼합 괄호 일체), 쉼표·세미콜론 뒤 자유서술, 들여쓰기·콜론 헤더 종속 다중 줄 문장, 출처 결합·과거·현재·인용·가정·부정·비교·설명문, 임상 판단 근거와 등급이 결합된 문장, 척도 간 등급 공유, 동일 척도 복수 등급 혼재, 귀속 불명 다중 쌍, 기존 한영 병기 불일치, 점수 없는 척도 등급 단독 표기, 공식 범위 밖 점수, 미완성·미산정 평가표.
- **단일 안전 기준 통합**: 수동 동기화(`canSafelySyncWhoMention`·`canSafelySyncScaleMention`), AI `opinionFix`(`findAutoReplaceableWhoMention` + `hasDetachedLineContext`), 동의어 정규화(`조건부`→`평가곤란`)가 모두 동일한 전체 문장 구조 검사(`isCleanSyncSentence`)를 사용한다.
- **사후 검증 오프셋 보정**: `opinionSyncVerify.ts`의 `mapEditRange`가 길이 증가·감소·동일·복수 편집 및 정렬된 `edits` 배열에서 편집 후 정확한 `[start, end)`를 계산해 독립 재파싱·바이트 보존·멱등성을 검증한다. 실패 시 원문을 유지한다.
- **불필요 코드 정리**: 자연어 블랙리스트·임의 명사구 허용 규칙·중복 재수출·비등급 괄호 점수 교체 분기·미사용 필드(`scoreStart`·`scoreEnd`·`gradeStart`·`gradeEnd`·`rawStart`·`rawEnd`·`isGradeLabel` 등)·미사용 래퍼를 제거했다.
- **유지한 경계 및 향후 재검토**: 기본 AI 프롬프트·사용자 기본값·저장 형식·평가기 전용 코드는 변경하지 않았다. 모델 구성과 평가 방법은 향후 사용자 결정과 실측 근거(예: AI가 구조화된 결론 위치를 직접 반환하는 설계)에 따라 재검토한다.

### 0.1.46 최종 제품 안정화 (PR #252 · 답변 상충 노출/정정 · K2/N3/N8 3채널 분리)

- **기준 PR**: `#252` (`feat/adr-0146-review-integrity`, base `main`, 이전 HEAD `3b459f86`)
- **확정한 동작과 확인할 코드**:
  1. K2/N3/N8 3채널 분리(`src/domain/dechallengeFacts.ts`, `src/domain/temporalFacts.ts`, `src/services/tauri/clinical.ts`, `src-tauri/src/clinical/causality.rs` `Option<Option<bool>>`), `outcome` 단독 호전 추정 제거, `S4` 제거 및 `S3` 비중단 특이 길항제 오탐 방지(`src/domain/gradeRecheckSignals.ts`).
  2. N3/N8 독립 근거 보존 + 평가자 답변 상충 노출·1클릭 정정(`src/domain/clinicalFactAuthority.ts` `resolveChecklistAnswerConflicts`, `src/workspace/pairScale.ts`, `src/workspace/pairEvaluation.ts`, `src/components/rightpanel/VerificationSummaryCard.tsx`, `src/components/PairEvalListItem.tsx`, `src/components/PairEvalDetail.tsx`, `src/components/modals/EvaluationModal.tsx`).
  3. 평가창 대표 쌍 체크리스트 동기화(`src/workspace/whoChoice.ts`) 및 인과성 영향 답변·평가창 수정 시 즉시 결정론적 재계산(`src/workspace/useClarificationAnswerActions.ts`, `src/App.tsx`).
  4. 모호한 답변 강제 귀속 차단(`src/workspace/clarificationApply.ts`, `src/workspace/reviewSnapshot.ts`), 장문 Step A 자유 지시 원문 전달·확정 답변 Step C 전달·`pathBCases` 리뷰 격리(`src/domain/governance/presentationScope.ts`, `src/workspace/ai/longEmrPipeline.ts`, `src/workspace/ai/decomposedReviewExecution.ts`, `src/utils/chatPrompt.ts`), `canAutoReplaceDetail()`/`decideDetailDistillAction()` 상세내용 보호(`src/utils/detailDistill.ts`, `src/workspace/reviewResult.ts`, `src/workspace/ai/useReviewWorkflow.ts`).
  5. 정리한 미사용 export: `src/domain/governance/ruleConflicts.ts` `PREFERENCE_CONTEXT_RE`, `src/domain/governance/ruleShadowing.ts` `hasExtraInstruction`.
- **실행한 검증과 결과**:
  - `npm run verify -- quick review` (49/49, 940/940), `quick writing` (4/4, 55/55), `frontend` (277/277, 3,858/3,858 + ESLint/tsc/file-size/Knip/quality/Vite build), `node --test scripts/quality-check.mjs` (49/49), `node scripts/check-docs.mjs` PASS.
  - `npm run verify -- ui`: 43/44 병렬 + `chatRuleCommands.spec.ts:162` 단독(`--workers=1`, 24.5s) PASS.
  - `npm run verify -- rust`: 단위 222/222(2 ignored), 통합 `causality_state_space` 5/5, Clippy `-D warnings` PASS.
  - JetBrains MCP `get_file_problems`: 수정 제품 파일 11개 ERROR 0건.
  - 개발용 Tauri WebView2 + 격리 SQLite: UI 실제 클릭·상충 노출·정정·K3 수정·재계산·저장·재시작·재열기 5개 대조군 및 PHI 확인 모달(`confirmPhiBeforeSend: true`) 검증 통과. 클라우드 3모델(`gemma4:31b-cloud` 단문, `gpt-oss:20b-cloud` 단문, `deepseek-v4.1-flash:1214-cloud` 장문 분해 `map`/`extract`/`opinion`) 각 1회 첫 시도 성공·`phiMasked: true`·`pathBCases` 격리·SQLite 재열기 일치 확인(단, 모델 자체의 감량/중단 N3=1 오답은 N3 문구 실험 C 미포함 범위로 기록).
- **미검증 항목**: `origin/gh-pages:index.html`은 `v0.1.45` 기준이며 병합·릴리스 전까지 게시 보류(K2/N3/N8 분리·상충 1클릭 정정·Step A 자유 지시 보존·상세내용 보호 반영 예정). 수동 서명 Windows 설치본 업그레이드 검증은 별도 릴리스 단계에서 확인(CI 설치본 결과는 PR #252 체크에서 확인).

### 0.1.46 후속 수정 (PR #252 · 복합제 `pre`/`post`/`preNoPlus` 분리 & 괄호 붙임 WHO 귀속)

- **기준 커밋**: `fd46042b0a4d5303f1a0c1034fe7e0bbc85f5d35` (`feat/adr-0146-review-integrity`)
- **변경 요약**:
  1. `src/utils/drugStructure.ts`(285줄 신규)로 구조 판독·동일성 비교를 분리하고 `src/utils/drugNameMatch.ts`(498줄 → 402줄)는 문장/접두 언급 범위와 집합 매칭을 담당. 단독 괄호 정렬(`extractParentheticalItems`), 미사용 `extractStrengthSet`, `compareStringSets`, `outsideDrugText`, `matchStrengthAt`, 중복 `new RegExp` 2곳, `opinionGradeContext.ts`의 중복 함량 정규식을 제거. `gradeRecheck.ts:17`이 참조하는 `pairEvaluation.ts`의 `resolveUniqueDrugMatch` 재수출은 유지.
  2. `isExactPairHeaderPrefix`가 `matchDrugPrefixInText`·`preferMoreSpecificDrug`를 재사용해 붙임 표기(`8mg(성분가)`)·전각 괄호·제형 뒤 조사(`tab의`)에서 정확한 대상만 경고·동기화하고 표보다 구체적인 자유서술(`합성약 A` vs `합성약 A 10mg`) 자동 교체를 차단.
  3. 정식 회귀 테스트 확장: `compoundDrugIdentity.test.ts` (`pre`/`post`/`preNoPlus` 전체 파이프라인, 중복·단일 괄호 위치·인라인 재정렬·Step C 6순열), `opinionWhoAttribution.test.ts` (띄움/붙임 24조건·승인 전후·타 척도 보존·특수 표기 8종).
- **검증 결과**: 독립 감사 5종 모두 종료 코드 `0`(`spaced 12/12`, `compact 12/12`, `Distinct product cases with failures []`, `sameTwo exact 1`, `X/Y parsed count 2`), `quick clinical` 25/25(354/354), `quick review` 62/62(1113/1113), `frontend` 288/288(4015/4015) + ESLint/tsc/Knip/파일크기/품질/Vite 빌드, `ui --workers=1` 44/44(병렬 43/44, `chatRuleCommands.spec.ts:162` timeout 기록), `rust` 222/222·통합 5/5·Clippy `-D warnings`, `quality-check` 50/50, `check-docs`, `git diff --check` 통과. Windows Tauri/WebView2 실앱(고정 응답 + `gemma4:31b-cloud` 16,451자 장문, 격리 SQLite·재기동·실제 KAERS 6~8 복사 버튼·2회 연속 복원 무변화·추가 호출 0회) 확인.
- **별도 관찰 · 미검증**: `gemma4:31b-cloud` 실앱 프록시(`ollamaLocal`)에서 합성 가명·등록번호(`박모의`/`0000-1111`)가 마스킹되지 않은 채 통과한 건을 별도 이슈 후보로 기록(본 PR 2결함 범위 밖). `README.md`/`README.en.md`는 내부 괄호·복합제 파싱 세부사항을 다루지 않아 변경 불필요. `origin/gh-pages:index.html`은 병합·릴리스 전까지 게시 보류(이번 2건 반영 여부 함께 확인).

### 0.1.46 Shift-Left 수정 (PR #252 · 복합제 묶음 보존 · WHO 4상태 귀속 선행 확정 · 독립 마스킹 검증)

- **기준 커밋**: `478978c085ac4ca8e380f1a4d1e3c9b8c6bdfc26` (`feat/adr-0146-review-integrity`)
- **최초 정보 손실 지점과 수정**:
  1. **복합제 분리 괄호·브랜드 접두 인라인**: `drugStructure.ts`의 `readDrugStructure`가 `pre`/`post`/`preNoPlus`/`postNoPlus`를 텍스트·괄호로 갈라 놓고, 브랜드 접두 인라인(`labelled`)은 첫 성분에 제품명이 붙은 채 정렬해 A+C 병합에서 2건으로 갈라졌다. → `canonicalBundle`(`post` 우선 결합)과 양방향 나머지 묶음 역검증(`isBrandPrefixedInlineReorder`, `compatible` 반환·전역 `drugIdentityKey` 분리 유지)으로 한 건 연결과 독립 기록 두 건 보존을 동시에 충족.
  2. **WHO 분모 조사·날짜 괄호·단일/동일등급 우회**: `buildStrengthSpans`가 분모 뒤 조사(`10mg/ml의`)를 소비하고, `extendDrugMention`이 표에 없는 검토일 괄호를 약물명에 포함하며, `reconcileOpinionCausality`·`namesOldGrade`·`buildSafeGradeOnlyReplacement`가 단일 쌍/동일 등급에서 귀속 검사를 우회했다. → `readDenominatorToken`, 순수 날짜 괄호 제외(자동 수리 미확대), `opinionPairAttribution.ts`(142줄) 분리 및 4상태 귀속(`pair`/`case_conclusion`/`other_drug`/`ambiguous`) 선행 확정으로 통합.
  3. **정규식 통합 및 제거 코드**: 공용 `WHITESPACE_RE`·`collapseSpaces`·`stripSpaces`·`isPlainNumber` 도입으로 `patterns-vs478`·`patterns-vsFD` 모두 추가 사용 **0건**(`/\s+/g` 9→1 vs `478978c0`, 8→1 vs `fd46042b`, `/^\d+(?:\.\d+)?$/` 2→0, `/\s+/` 1→0). 제거: `evalChecklistOpinion.ts`의 `collectSlicePlan`·`OwnerBucket`·미사용 `SentencePairAttribution` 재수출, `reconcileOpinionCausality`·`namesOldGrade`·`buildSafeGradeOnlyReplacement`의 단일/동일등급 우회. 유지: `matchDrugInSentence`(공개 호환·외부 감사 호출).
- **주요 파일 줄 수**: `drugStructure.ts` 285→397, `drugNameMatch.ts` 402→496, `opinionPairAttribution.ts` 0→142(신규), `evalChecklistOpinion.ts` 473→452, `opinionGradeContext.ts` 301→302, `gradeRecheckOpinion.ts` 218→218.
- **검증 결과**: `run-audits.ps1` **9/9 exit 0**, `quick clinical` 25/25(364/364), `quick review` 63/63(1,129/1,129), `frontend` 289/289(ESLint/`tsc`/Knip 0/파일크기/품질/Vite 빌드), `ui` 병렬 42/44(`chatRuleCommands.spec.ts:162`, `meddra.spec.ts:342` 경합) → `--workers=1` **44/44**, `quality-check` 50/50, `check-docs`, `git diff --check` 통과. 로컬 `rust`는 격리 `CARGO_TARGET_DIR` 빌드 중 `C:` 디스크 공간 부족(`os error 112`, 여유 4.02GB)으로 미검증 구분(본 커밋 `src-tauri/` 무변경, 원격 CI `test-and-lint`로 확인). Windows 실앱(고정 응답 `pre`/`post`/`labelled`/`preDiff`/`who_unit`/`date`/`recheck` + SQLite `mode=ro` + 재기동 + 실제 `#rightTabKaers` 6~8 복사 버튼), 청정 합성 9,290자 `gemma4:31b-cloud` 1회(`maxInFlight=1`, 3회 HTTP 200, SQLite 1쌍 `Possible`, 재열기·복사 추가 호출 0회).
- **독립 개인정보 마스킹 검증(별도 판정)**: `probe-transport-local.mjs` + `inspect-transport.cjs` 종료 코드 **2**(`RESIDUAL_UNLABELLED_NAME_LOCAL_ONLY`: 무라벨 가명 4/4 잔존, 라벨·`patientNames`·수동 추가어 0/4 잔존, 번호 0/4). 실앱 UI 8단계(`short_review`, `format_retry`, `map`, `extract`, `opinion`, `recheck`, `opinionFix`, 후속 채팅) 모두 명시·구조화·수동 지정 항목 잔존 0건, 취소·모델 전환 재확인 통과. **무라벨 자유문 이름 자동 인식은 미보장(열린 위험).**
- **문서 · Pages 영향**: `README.md`/`README.en.md`는 사용자 UI·설치 단계 변경이 없어 미변경. `origin/gh-pages:index.html`은 병합·릴리스 전 게시 보류(`L1117`, `L1263`, `L1372`, `L1409`, `L1521`, `L1559`, `L1730`, `L1874`, `L1953`, `L2070`, `L2119-L2120` 대조 완료).

### #252 통합 검토

- `d419f1b3` 기준. 저장된 CTCAE가 다르면 원답이 같아도 두 기록을 보존하고, 기존 답변과 호환되지 않는 무키 질문을 별도 ID로 유지한다. 평가창에서 선택한 대상이 사라지면 다시 열기 전까지 해당 척도 편집을 중지한다.
- 장문 색인 입력 순서와 Map 실행 여부를 검사한다. 처치별 결과와 미답변을 구분하며, 의견 대조는 공용 척도 요약과 전체 인용 범위를 사용한다.
- 재현은 `pairRecordPreservation`, `evalOwnershipIntegrityMatrix`, `clarification`, `pr252ReviewFixes`, `dechallengeFormattingInvariance`, `p01AnswerScoreAssembly` 테스트를 사용한다. 설치본과 실제 클립보드 확인은 별도다.

### 0.1.46 PR #252 무결성 게이트 마감 (①~④ 최초 손실 지점 수정 · ⑤ 진단 · 루프백 PHI 검사)

- **기준 커밋**: `896404ad0e0b50c7129206b6234476355a897c82` (`feat/adr-0146-review-integrity`)
- **사용자 조작과 최초 손실 지점**:
  1. **① 잠금 메모·AI 원답**: 복합제 독립 두 소유자의 `10⁹/L` vs `109/L`, `CO₂` vs `CO2`, `1 mL` vs `1 ML`, `pH` vs `PH`, 줄바꿈·부호·`µ`/`μ` 차이 및 동일 메모 두 소유자 → `pairRecordIdentity.ts` `normText`의 NFKC·소문자화, `checklistSignature`의 `item.note` 변환, `dedupePairEvalsWithScope`의 소유자 미구분 → 원문 `item.note` 비교, `pair.source` 서명 포함, 다중 표 소유자 `::owner:<canonical>` 분리(`pairEvaluation.ts`에서 `tableDrugs` 전달). 동일 소유자 반복은 계속 1건으로 정리.
  2. **② 확인 질문**: 별도 `key` 없는 `백혈구 10⁹/L 표기가 맞습니까?` 응답 후 `109/L` 재리뷰·동시 입력·선택지/대상 변경 → `clarification.ts` `clean`의 NFKC·소문자화와 `mergeClarificationQuestions`의 무조건 답변 승계 → `preserveText`/`cosmeticEnd` 분리 및 `canInheritClarificationAnswer` 추가. 문장 끝 구두점·이중 공백만 다른 동일 질문은 기존 답변 보존.
  3. **③ 장문 빈 연결**: Step A 빈 연결 1건 + Step C 상충 2건(`different`/`reversed`/`identical`) → `reviewReplySpans.ts` `buildReviewPairs`에서 빈 껍데기를 남기고 `canMergeStepCPair`를 이미 포함됨 판정으로 사용 → `hasStepCPairContent`·`stepCPairCovers`로 빈 연결은 실제 AI 판단이 있을 때 생략하고 상충 두 AI 판단(`source: 'ai'`, 편집 대상 모호) 보존.
  4. **④ 부분 응답·보완 조각**: `partial`/`partialReverse` 및 `ABC`/`BAC`/`ACB`·모호 조각 → `longEmrPipelineSupport.ts` `mergeStepCPairs`의 그리디 `findIndex` + `undefined` 이외 무조건 덮어쓰기 → exact 버킷별 순서 독립 병합과 `mergeCompatibleStepCPair`(빈 필드만 보완)·유일 소유자 보완(모호 시 미부착).
- **보존할 값과 허용된 변경**: 약물 구조 키·검색 정규화는 유지하고, 기록 축소·답변 승계·부분 병합에서만 원문·출처·소유권을 보존한다. 제품 정규식 추가·확장 0건.
- **가장 좁은 재현 명령**: `npx vitest run src/__tests__/pairRecordPreservation.test.ts src/__tests__/clarification.test.ts` (`scripts/areas.mjs` `review` 영역에 `clarification` 연결 완료).
- **⑤ 증상 우선 문장의 귀속 수정**:
  - **최소 재현**: 표 쌍 `합성정 하늘 8mg (성분나) — 발진: Possible`, 의견 `"발진과 가상약 바다 4mg의 인과성은 WHO-UMC Possible로 판단한다. 합성정 하늘 8mg (성분나)의 발진은 WHO-UMC Probable로 판단한다."` (문장 역순 동일).
  - **수정 전 관찰 결과**: `reconcileOpinionCausality`가 **`conflicts = 0`** 을 반환해 `합성정 하늘 8mg (성분나)`의 실제 `Probable` vs `Possible` 충돌을 숨긴다. 반면 어순만 약물 우선(`"가상약 바다 4mg의 발진은 WHO-UMC Possible로 판단한다. ..."`)으로 바꾸면 **`conflicts = 1` (`autoFixable: true`)** 로 정상 검출된다. 단일 타 약 문장은 `conflicts[].autoFixable: false`·원문 불변(`changed: false`)·타 약 수리 권한 0건이나 `opinion` 재호출과 `opinion_fix_incomplete`를 유발한다.
  - **수정 후**: 약물 매칭이 없고 척도 앞에 함량이 있으면 증상만으로 귀속하지 않는다. 두 문장 순서 모두 대상 충돌 1건, 타 약 단독 충돌 0건을 `opinionWhoAttribution.test.ts`에서 검증한다.
- **미검증·별도 차단**: 무라벨 자유문 이름 자동 마스킹은 미보장(별도 로컬 루프백 송신 점검 종료 코드 `2` 유지). UI 루프백 8단계 중 `recheck`·`opinionFix`는 미도달(단문 `gemma4:31b-cloud` 실모델에서는 `short_review` 외 단계 미도달). `origin/gh-pages:index.html`은 병합·릴리스 전까지 게시 보류.

### 0.1.46 PR #252 마무리 (독립 기록 보존 · WHO 귀속 통합 · 단일 패스 재사용)

- **기준 커밋**: `d5f0755ad7ebd2c92d1455f7573814c827bd8fff` (`feat/adr-0146-review-integrity`)
- **최초 손실 지점과 수정**:
  1. **Step C/단문 병합 및 기존 기록 재계산**: `mergeStepCPairs`·`buildReviewPairs`가 구조적 `exact`만으로 서로 다른 유효 판단(`Probable` vs `Unlikely`)을 덮었고, `resolveUniqueDrugMatch`·`matchDrugPairs`가 원표기(`canonical`) 우선 및 복수 표면 표기 비배정 없이 `matchedRows[0]`을 취했으며, `dedupePairEvals`가 `drugIdentityKey`만으로 독립 잠금·메모·원답 두 건을 1건으로 축소했다. → `pairRecordIdentity.ts`(222줄 신규: `evaluationWeight`, `detailWeight`, `checklistSignature`, `pairContentSignature`, `canMergeStepCPair`, `dedupePairEvalsWithScope`), `matchDrugPairs`/`resolveUniqueDrugMatch` 3단계(원표기 `canonical` → 구조 `exact` → `compatible`, 복수 표면 표기 비배정), `buildPairEvalsForCase`의 원표기 소유자 보호 및 복수 잠금 소유자 사이 모호 응답 표 밖 보존으로 분리. `createDrugStructureScope`로 단일 호출 내 구조 판독·행 탐색을 재사용(전역 캐시 없음).
  2. **WHO 오귀속 및 불필요 `opinionFix`**: `resolveSentencePairAttribution`이 약물만 맞거나 증상만 맞을 때 반대쪽 명시적 충돌을 무시하고 양쪽 미일치 문장을 총괄 결론으로 간주했고, `isDateOnlyModifierParen`이 `(성분가, 검토일 3월 5일)`을 날짜로 생략했으며, `namesOldGrade`와 `buildSafeGradeOnlyReplacement`가 총괄 치환 판정을 다르게 계산했다. → 단일 `parseOpinionScaleMentions` + `isAllowedIntroPrefix`/`hasTopicHeaderSuffix`/`hasExplicitUnmatchedSubject` 선행 확정, 순수 날짜 괄호 엄격화(자동 수리 권한 미확대), `resolveUnanimousCaseMove` 공유(잠금·미변경·제3 등급 잔류·서로 다른 출발 등급 시 보류)로 통합.
- **제거·통합 및 파일 줄 수**:
  - 제거: `pairEvaluation.ts` 중복 `evaluationWeight`/`detailWeight`·`/\s+/g`, `reviewReplySpans.ts` 미사용 `reviewPairKey`·`drugIdentityKey` import, `opinionGradeContext.ts` 인라인 정규식 2건 → 상수 호이스트, `gradeRecheckOpinion.ts` 이원 `unchangedGrades` 분기.
  - 주요 파일 줄 수(`d5f0755a` → 현재): `drugStructure.ts` 397→423, `drugNameMatch.ts` 496→530, `pairRecordIdentity.ts` 0→222(신규), `pairEvaluation.ts` 466→507, `offTablePairs.ts` 175→175, `longEmrPipelineSupport.ts` 518→526, `reviewReplySpans.ts` 375→402, `opinionGradeContext.ts` 302→316, `opinionPairAttribution.ts` 142→243, `gradeRecheckOpinion.ts` 218→229, `gradeRecheck.ts` 335→342. 회귀 테스트: `pairRecordPreservation.test.ts` 0→353(신규), `whoRecheckAttribution.test.ts` 227→405, `pr252ReviewFixes.test.tsx` 378→385, `scripts/areas.mjs` 213→213.
  - 변경량: 제품 `+674/-182`, 테스트·영역 등록 `+544/-3`.
- **성능(고유 약물 1·2·5·10·20개, 증상 1개, 약별 독립 잠금 1개, 워밍업 후 15회 중앙값)**:
  - `readDrugStructure` 호출 횟수: `10/32/170/640/2,480` → **`1/2/5/10/20`** (고유 입력당 1회).
  - `buildPairEvalsForCase` 중앙값(ms): `0.629/1.427/6.909/18.994/66.061` → `0.389/0.567/1.386/2.939/6.852`.
  - `applyCaseCausalityFromFacts` 중앙값(ms): `1.053/1.852/6.847/19.515/66.888` → `0.775/0.921/1.889/3.396/7.885`. (함수 단독 수치이며 앱 전체·AI 지연 수치 아님.)
- **검증 결과**:
  - `verify.mjs`(신규 증빙 `two-records.mjs` + `native.mjs` 실앱): **`problems: []` (exit 0)** (기준 12개 실패 모두 해소).
  - `patterns.cjs` vs `d5f0755a`·`478978c0`·`fd46042b`: **추가 정규식 0건** (전부 exit 0).
  - `run-audits.ps1`: **7/9 exit 0**. 실패 2건(`verify-fd.mjs` `sameTwo`, `check.mjs` `oneUnit`)은 동일 `pairs` 배열에 서로 다른 유효 등급(`Possible`/`Probable` vs `Unlikely`)을 넣고 기존 마지막 값 덮어쓰기(`length === 1`)를 기대하는 구 감사 단언과의 계약 충돌(옵션 A 확정: 서로 다른 유효 판단 보존 우선, 읽기 전용 감사 스크립트 미수정).
  - 저장소 검사: `quick clinical` 26/26(372/372) · `quick review` 64/64(1,148/1,148) · `frontend` 290/290(ESLint/`tsc`/Knip/파일크기/품질/Vite 빌드) · `ui` 병렬 43/44(`chatRuleCommands.spec.ts:162` 30s timeout) → `--workers=1` **44/44** · `rust`(격리 `E:\adr252-cargo-target`, 통과 후 삭제) 단위 222/222(2 ignored)·통합 5/5·Clippy `-D warnings` · `quality-check` 50/50 · `check-docs` · `git diff --check` 통과.
  - **실앱 고정 응답 E2E(격리 NTFS SQLite + Tauri/WebView2 + 앱 내 클립보드 가로채기)**: `표준↔엄격` 정책 전환(`llmCalls: 0`, 잠금 A/B·원답 A/B 보존), 실제 `자동 판정` 재리뷰(`llmCalls: 1`, 잠금 A/B 보존, A=`Probable`/`최초-원답A`, B=`Possible`/`재리뷰-원답B`), 분리 시나리오 `e2e_restore` 2회 연속 복원(1회차 A만 해제·B 및 양쪽 원답 보존, 2회차 `toastAfter2: []`·`identicalAfter2: true`·`llmCalls: 0`), 정상 종료 후 SQLite `mode=ro` 2건 확인, 재기동 후 실제 `#rightTabKaers` `탭 6~8 · 인과성 · 검토의견 복사` 2줄 출력(`llmCalls: 0`).
  - **개인정보 로컬 루프백 검증(별도 게이트 통과)**: `check-echo.mjs`(A→B→A 3/3 왕복 복원·격리, 잔존 0건, 대조군 통과) + `inspect-transport.cjs` **exit 2**(`RESIDUAL_UNLABELLED_NAME_LOCAL_ONLY`: 무라벨 가명 4/4 잔존 열린 위험, `label`·`structured`·`manual`·번호 0/4, 대조군 4/4) + 8단계 루프백(`short_review`, `format_retry`, `map`, `extract`, `opinion`, `recheck`, `opinionFix`, `followup_chat`) 8/8 `allOk: true`(단계별 농도·날짜 분리, 미해당 표기). 전송 취소·모델 전환 재확인은 `phiGateIntegration.test.ts` 통과로 확인.
  - **청정 합성 장문 실모델(`gemma4:31b-cloud`, 8,847자, PII·시험어 0개)**: 확인 모달 승인(`maskPhiForCloud`/`confirmPhiBeforeSend` 유지), 실제 `/api/chat` 3회 HTTP 200(3,880ms/7,845ms/8,791ms; 별도 GET `/api/tags` 폴링 3+3회 제외), SQLite `mode=ro` 1쌍 `Possible (가능함)`·의견 388자, 재기동 후 `/api/chat` 추가 호출 0회, KAERS 6~8 복사 1줄. `recheck`/`opinionFix`는 미도달.
- **문서 · Pages 영향**: `README.md`/`README.en.md`는 사용자 UI·설치 단계·설정 변경이 없어 미변경. `origin/gh-pages:index.html`은 병합·릴리스 전 게시 보류(`02. 원문에서 표와 검토의견까지` 그림·해설 및 Step C/재확인 설명에 "원표기 우선·독립 평가 2건 보존 및 단일 패스 구조 재사용", "총괄 치환 전 범위 동일 이동·명시 타 약 오귀속 차단" 문안 반영 후보 메모).
