# 임상 판단 하드코딩 전수조사와 LLM 위임 검증

- **작성일**: 2026-12-19
- **대상**: `codex/clinical-evidence` 브랜치(PR #139), 조사 기준 커밋 `570e2c2`(base `fd9bb6a`). 후보 V1 변경은 같은 브랜치의 후속 커밋에 포함한다.
- **확인한 이력·댓글**: PR #139 본문(이전 복합 EMR 평가·한계·CI 기록), 이슈 댓글(CodeRabbit draft 미검토 안내 1건, 사람 리뷰·이슈 댓글 없음), `git log --all`의 임상 가드 관련 커밋(#67·#70·#71·#130·#136·#139 및 Phase 0A~2). 메인 작업 트리의 MedDRA 변경·설치 파일·사용자 확정값은 조사·수정하지 않았다.
- **주의**: 이 문서에는 환자 정보·실제 사례·비공개 평가 원문을 넣지 않는다. 표의 예시는 저장소 테스트에 이미 있는 합성 문장 또는 새 합성 예시다.

## 1. 조사 방법과 범위

1. `git ls-files` 580개 추적 파일을 전수 분류했다(아래 2절). 임상 판단 제한·프롬프트·가드레일·질문·표시 제한·사용자 규칙·설정 기본값·Rust 태거/산식은 직접 읽거나 함수 단위로 대조했고, 제외 파일은 사유를 남겼다.
2. 입력→최종 필드와 최종 필드→입력을 양방향으로 추적했다(3절). 쓰기, 첨삭, 단문 리뷰, 장문 분해 리뷰, 채팅, 재평가, 저장·재열기, 출력, AI 실패 경로를 포함한다.
3. JetBrains MCP `analyze_calls`로 메인 저장소 기준 호출 계층을 대조했다. 열린 프로젝트가 메인 저장소여서 worktree에서 새로 만든 모듈은 `tsc`/테스트와 저장소 grep으로 보완했다. 확인한 주요 경로:
   - `deriveClinicalFacts` ← `evalChecklist`(기본 체크리스트·WHO 체크), `caseCausality`(리뷰 후 평가), `reviewResult`(리뷰 반영), `longEmrPipelineSupport`(Step B), `reviewAiCall`(단문 검증), `opinionStyle`(표현만 다듬기 검증).
   - `deriveDateGapQuestions` ← `VerificationSummaryCard`, `prepareReviewedCase`, `buildAiProofreading`/`buildLocalProofreading`, `reconcileCaseClarifications`, `useProofreadingWorkflow`.
   - `applyRecordedDrugActionGuardrail` ← `reviewResult.applyReviewResponse`, `adrUpdate.buildStructuredProposals`, `proofreading` 경유 제안 생성.
   - `verifySpanConTextGuard` ← `verifyExtractionStage`/`runLongEmrPipeline`(장문), `runCrossVerification` ← `verifySingleReview`(단문).
4. 공식 기준 대조: WHO-UMC 6범주, 한국형 v2.0 8문항 배점, Naranjo 10문항, 저장소의 NCI CTCAE v6.0 정의(`src/constants/ctcaeGuideline.ts`), ICH E2B(R3) 쌍별 평가·H.1 6요소, 법정 SAE 5기준, KOPS·ISMP 금지약어. 외부 웹 원문은 이번 조사에서 재조회하지 않았고, CTCAE v6.0은 저장소 내 공식 표와 구현의 일치 여부만 확인했다(미검증 항목에 기재).

## 2. 파일 전수조사 집계 (기준 커밋 `570e2c2`, 추적 580개)

| 구분 | 파일 수 | 처리 | 사유·범위 |
| --- | ---: | --- | --- |
| 임상 규칙·프롬프트·흐름·표시 제한 | 116 | 직접 검토(전체 또는 함수 단위) | TS/TSX 제품 103 + 테스트 13. 아래 4~6절 규칙 원천 |
| 최종 반영 신규 파일 | 3 | 직접 작성 | `adrChecklistParser.ts`, `repairMerge.ts`, `clinicalGuardrailScope.test.ts`(C4 후보 `evidenceLink.ts`·테스트는 검증 후 되돌림) |
| 회귀·보호 목적 테스트(나머지) | 117 | 별도 집계(규칙 위치 아님) | 기존 보호 사례·반례 확인용. 테스트 이름과 대상 함수 기준으로 대조 |
| 문서 | 40 | 제외(참고) | 개발 위키·설계 스펙·README. 요구사항·이력 참고용이며 프롬프트에 주입되지 않음 |
| 설정·CI·스크립트·평가 하네스 | 40 | 제외(비임상) | `.github` 13, `scripts` 10, `evals` 4, 루트/빌드 설정 13 |
| 에셋·스타일·잠금 파일 | 75 | 제외(비임상) | PNG/SVG/ICO/ICNS 60, CSS 13, lock 2 |
| UI 표현·보조 컴포넌트 | 53 | 제외(표시 위치만 확인) | 레이아웃·모달·스타일 컴포넌트. 화면 제한은 규칙 표에 별도 기재 |
| 기타 제품 소스 | 81 | 제외(직접 규칙 아님) | MedDRA·PHI·저작권/문헌 조회·LLM 전송 계층·저장 전송·보조 유틸·타입. 아래 미확인 경로 참고 |
| Rust 플랫폼 | 10 | 제외(비임상) | 업데이트·프로세스·MCP·Codex CLI 보조 |
| MedDRA 작업 | 13 | 제외(보존 대상) | PR #139 범위 밖. 메인 트리 작업과 분리 |
| PHI 안전 | 2 | 제외(비임상 판단) | `phi.rs`, `phi_session.rs`는 안전 게이트이며 임상 판단 규칙이 아님 |
| 문헌 조회 | 9 | 제외(근거 조회) | 식약처·OpenFDA·PubMed 조회. 판단 규칙이 아니라 인용 감사 대상 |
| PHI/LLM 전송 계층 | 14 | 제외(전송·마스킹) | 공급자 요청 형식·추론 강도·PHI 승인. 기본값 확인만 수행 |
| 저장·설정 전송 | 7 | 제외(영속화) | SQLite/파일 저장·설정 전송. 저장·재열기 경로는 TS에서 추적 |
| 합계 | **580** | | 기준 커밋 추적 파일. 최종 반영 신규 파일 3개·문서 1개로 증가 |

- **미확인·약한 확인 경로**: (1) Tauri가 켜진 실제 앱에서 Rust `evaluate_causality_cmd`·Rust `context_tagger`·SQLite 저장/재열기 실행(이번 검증은 Node/Vitest와 TS 폴백 중심, Rust 변경 없음). (2) 설치본 WebView2와 브라우저 UI 클릭 수·저장까지의 실제 사용자 시간(하네스의 사건 처리 시간과 사전 정의한 상호작용 비용 모델로만 측정). (3) Ollama 외 공급자(Claude·Gemini·Codex CLI)의 동일 조건 비교. (4) PHI 마스킹·문헌 조회 실패 경로의 임상 판단 영향. (5) CTCAE v6.0 외부 원문의 독립 대조. (6) MedDRA 관련 동작(기존 작업 보존).

## 3. 경로별 양방향 추적 (입력 → 최종 필드 / 최종 필드 → 입력)

| 경로 | 입력 선별 | 호출·우회 | 강제 지시·수리 | 삭제·덮어쓰기 | 질문·표시 | 최종 필드·실패 시 |
| --- | --- | --- | --- | --- | --- | --- |
| 쓰기(A4 초안) | `writingSettings.format=emr_extract`면 `buildEmrExtract`가 방문 병합·소음 제거·예정 오더 제외 | `generateA4WritingDraft` → `runA4WritingDraft` → `callAiWithAdrJsonRetry`; 빈 응답 시 오류 안내 | `buildA4WritingSystemPrompt` + `ruleCompiler`; `emr_extract` 규칙 | `applyA4WritingDraft`가 `rawEmr`·`originalDetail` 보존하며 `detail` 교체 | 실패 시 채팅·토스트 오류, 본문 미반영 | `detail`, `rawEmr`, `originalDetail` |
| 첨삭 | `detail || rawEmr`; 빈 A4면 선택 카드로 초안 반영 | `runEditProofread` → `runProofreading`; AI 실패·형식 오류 시 로컬 규칙 교정으로 폴백 | `scope='edit'` 시스템 프롬프트(`SHARED_PRESCRIPTION_FACT_RULES`, 날짜 규칙, RuleCompiler) | 적용 전 `pendingProposals`; `detail` 정리 제안은 확인 전용; `buildAiProofreading`이 표 제안 전체 교체 가능 | `deriveDateGapQuestions`, 약물 변형 질문, 미해결 attribution 시 표 제안 보류 | `fixes`, `pendingProposals`, `editQuestionItems` |
| 단문 리뷰(≤8K자) | `choosePipelineMode` fast; `classifyChatIntent`·`resolveLocalChatAction`이 질문/조회를 가로챔 | `legacyReviewCall` → `callAiWithAdrJsonRetry`(형식 재요청 1회); 실패·형식 오류 시 규칙 평가만 반영 | `buildReportSystemPrompt` + `clarificationInstructions`(질문 최대 2), `CAUSALITY_CHECKLIST_RULE`, 날짜·조치 규칙 | `applyReviewResponse`(조치 가드레일·구조화 제안), `verifySingleReview` V1~V6 후 V1 차단 행 제거, `reconcileOpinionCausality`·`reconcileOpinionSeverity`가 의견 수정, `prepareReviewedCase` | `questionItems` 병합, `deriveDateGapQuestions` 추가, `VerificationSummaryCard` | `adrRows`, `suspectRows`, `concomRows`, `opinion`, `evalSummary`, `editQuestionItems`, `detail` |
| 장문 리뷰(>8K자) | `spansForExtraction`이 `folded` 풀 제외(위험 신호는 flagged); 청크 Map(>12K) | Step A → Targeted Repair(최대 1) → Step B(규칙·문헌·재조회) → Step C → V4~V6; 실패 시 단문 레거시로 폴백 | `buildStepAPrompt`(자유 추론·스팬 필수), `buildStepCPrompt`(검증 표·규칙 계산 비교 카드, 도구 안내) | V1~V3 치명 오류 시 최대 1회 수리, `dropV1BlockedRows`, `sanitizeClinicalDetail` H.1 정리(최초 1회 자동), `reconcileAdrSeverity` SAE 상향 | Step A/C `questions`(최대 2) + V2 질문 + `deriveDateGapQuestions`; 검증 카드·재조회 칩 | 위와 같음 + `spans`, `verification` |
| 채팅(질문·작성·규칙) | `classifyChatIntent`, `looksLikeLongClinicalPaste`, MedDRA/규칙/로컬 질문 가로채기, 첨부 처리 | 로컬 조회(빈칸·날짜·규칙 목록)는 LLM 우회; 문서 작성은 `sendClinicalChatWithRetry`, 본문 없음 1회 재요청 | `buildReportSystemPrompt`/`buildQuestionSystemPrompt`; 구조화 대화 맥락; 사용자 규칙 | `applyChatReportWithConflictGuard`, 변경 감지 시 반영 중단; 규칙 명령은 설정 저장 | `questionItems`는 리뷰·첨삭 경유; `repullHits` | 문서 필드 또는 채팅 답변만 |
| 리뷰 후 재평가 | `applyCaseCausalityFromFacts`가 표·`detail`·`rawEmr` 재입력 | Rust `evaluate_causality_cmd` 실패 시 TS 폴백 | `deriveClinicalFactsForPair` + 공식 배점; `assessAiCausalityUpgrade` | `recomputePairs` 시 잠금 외 AI 쌍 등급 초기화, 잠금 문항 병합, `reconcileAdrSeverity` | `buildDynamicConditions`, What-If 카드 | `evalSummary`, `pairEvals`, `who/kor/naranjo/ctcae`, `conditions` |
| 저장·재열기 | `useCaseWorkspace.updateCaseById` → `reconcileCaseClarifications`·`invalidateChangedClarificationFacts` | 자동 저장·Ctrl+S·닫기 보호; 실패 시 닫기 차단 | `clarificationAnswerMatchesCase`로 답변과 문서 충돌 재검사 | 체크포인트 스냅샷, `restoreCheckpointWithRaw`, 저장본 JSON 전체 | 재열기 시 `mergeDerivedClarifications`가 미상·보류·답변 유지 | `AdrCase` JSON 전체(`rawEmr` 포함) |
| 출력(A4·KAERS·타임라인) | `reportConfig.sections`, `showRegNo`, `meta` 필터 | `buildLocalProseOpinion`은 의견 비어 있을 때 규칙 문장 생성 | `rebuildCaseTexts`가 `opinionParts`·규칙 플래그에 맞춰 재생성 | `formatOpinionParagraph`가 WHO 약어·영문 제거 가능; `reconcileOpinionSeverity`가 `[중대한 이상사례]` 삭제 | `collectCaseDateAndFieldWarnings`, `auditKaersCompleteness`, `VerificationSummaryCard` | A4 본문·표·KAERS 미리보기 |
| AI 실패 | 실패 유형(형식·연결·429·모델 없음·PHI 취소·중단) 구분 | 리뷰: 규칙 평가+문헌만 반영, 오류 표시; 첨삭: 로컬 규칙 제안 폴백; 채팅: 오류 메시지 | 리뷰 실패 시 `buildLocalProseOpinion`·규칙 등급이 최종처럼 채워질 수 있음 | 실패 응답은 반영하지 않음; 형식 오류 시 규칙 평가로 진행 | 오류·한계 메시지 표시 | 사용자에게 출처(규칙/모델) 표시 |

## 4. 규칙별 조사표 — 입력·문맥·문서 준비

| ID | 위치 | 조건·영향 | 도입 이유 | 공식 지침·병원 관행과 차이 | 보호 사례 | 오차단 반례 | 선택·근거 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R01 | `src-tauri/src/clinical/emr_index/context_tagger.rs:64` (`classify_polarity`) / `src/domain/emrIndex/contextTagger.ts:9` | 스팬 전체에 `없음/없다/없었/부인/배제/negative/no ` 등이 있으면 `negated`; `의심`이면 conditional; V1이 해당 스팬을 인용한 행을 차단·삭제 | ConText/NegEx식 0토큰 태깅으로 부정·과거력 오추출 차단 | 부정은 임상 개념·절 단위여야 하나 구현은 스팬 전체. "발진 발생, 오심 없음" 같은 혼합 기록에서 발진까지 부정으로 오염 | 부정 ROS·과거력 문단을 활성 이상반응으로 승격하는 것 방지 | `발진 발생, 오심 없음`에서 `발진 발생`만 인용한 정상 행이 삭제됨 | **혼합**: 태그는 힌트로 유지, V1은 인용 구절이 속한 절 문맥으로 판정(후보 C1). 예외어 추가 없음 |
| R02 | `context_tagger.rs:146` (`classify_admin_status`) / `contextTagger.ts:38` | `hold/보류/held`, `->+전환`, `dc/중단`, 말미 `X`, 오더 섹션, HH:MM+투여/복용, MAR 문자열로 `not_administered/held/ordered_only/scheduled_future/administered` 분류. V1이 실제 투약 승격 차단 | 처방 오더·미투약·보류를 실제 투약으로 단정하지 않기 위한 보호 | 공식 보고는 실제 투여(시행) 우선이 맞으나, 입원 오더만 인용하거나 `보류`가 다른 약·혈압약 조치인 경우 오분류 가능. 병원 MAR 표기(`X`, `D/C`)는 기관마다 다름 | 오더만 있는 약을 실제 투약·중단으로 확정하는 환각 차단 | `중단 후 호전`은 제외하지만, 다른 약의 `보류`·문자열 `dc` 포함 단어·줄 끝 `x`가 대상 약을 오염 | **혼합**: 판정 종류는 유지, 인용 절 범위로 판정(후보 C1), 실제 투약 근거가 없으면 삭제 대신 확인 질문/경고 우선 |
| R03 | `context_tagger.rs:232-344` / `contextTagger.ts:84-148` | 검사·활력징후 하드코딩 임계값으로 `abnormal_lab/abnormal_vital` 위험 신호 → flagged; 정상 활력은 folded | 이상 수치·활력·타과 약·알레르기·SAE·MAR 충돌을 자동 검토 후보로 보존 | 병원·검사실 참고치, 연령·임신·성별에 따라 정상 범위가 달라짐. 공식 CTCAE 등급과도 별개 | 이상 검사·활력·알레르기·SAE 단서를 접힘 없이 flagged로 보존 | 검사실 참고치가 일반 임계값과 다른 정상 변동을 이상으로 분류하거나, 반대로 정상 범위를 벗어난 값을 놓침 | **보류**: 표시·검토 후보 힌트로만 유지하고, 접힘 여부·판정은 원문 참고치와 LLM 해석을 우선. 임계값은 기관 설정으로 분리 후보 |
| R04 | `context_tagger.rs:395` (`initial_pool`), `longEmrPipelineSupport.ts:179` (`spansForExtraction`) | 위험 없음+예정 오더/부정 ROS/서명/정상 활력은 folded; Step A 프롬프트에서 folded 스팬 제외(재조회로만 유입) | 10× 장문 토큰 절감과 비파괴 접힘 UI | 공식 보고에 불필요한 반복 혈압·음성 ROS를 기본에서 접는 병원 관행은 타당. 다만 "접힘=프롬프트 제외"는 맥락 손실 가능 | 장문에서 반복 정상 활력·서명·예정 오더가 추출을 방해하지 않음 | 한 스팬에 정상 활력과 핵심 이상 소견이 섞이거나, 발진 없음 속 다른 증상 단서가 folded되어 Step A가 보지 못함 | **혼합**: 비파괴 folded 유지, folded 요약·검색을 기본 프롬프트에 손실 없이 반영하는 방향 검토(보류). 삭제는 하지 않음 |
| R05 | `src/utils/emrExtract.ts` | `format=emr_extract`일 때 방문 병합·소음 제거·검사 표 보존·오더 연결·미래 예정 오더 제외·교체 표시. 기본값은 모두 켜짐 | 외래경과를 결정론적으로 구조화해 토큰 절감·표준화 | 병원 외래 서식(`외래경과 작성과:`)에 정규식이 종속. 공식 서식이 아니거나 변형되면 추출 실패 시 원문 그대로 사용 | 반복 정상 혈압·빈 음주/흡연·미래 오더가 보고 본문을 오염시키지 않음 | 서식이 다른 병원 기록은 정리되지 않거나, `removeNoise`가 맥락 있는 정상 활력/작성자를 버림 | **유지**: 사용자 선택 서식이고 `rawEmr` 보존. 기본 `timeline`과 분리 |
| R06 | `src/utils/detailDistill.ts:85,220` | 최초 리뷰에서만 원시 EMR 판정 시 LLM H.1 6요소 정리본을 자동 반영; 재리뷰·사용자 서술문은 덮어쓰지 않음 | 반복 리뷰 시 본문 비대·표현 누락 방지 | ICH E2B(R3) H.1 6요소는 공식이나, 자동 동의 없는 본문 교체는 사용자 서술을 덮을 수 있음. `rawEmr`/`originalDetail`과 체크포인트로 복구 가능 | 재리뷰·사용자 편집본을 덮어쓰지 않고 최초 원시 EMR만 정리 | 사용자가 정리된 보고서를 붙여넣었는데 EMR 패턴으로 오인되어 자동 정리됨 | **유지**(원문 보존·1회 제한). 자동 반영 전 체크포인트 유지 |
| R07 | `src/utils/detailDistill.ts:119-160` (`sanitizeClinicalDetail`) | 제목·`(원문 미기재)`·`(확인 필요)`·스팬 ID 등 메타 주석 제거, 임상 괄호·PHI 가명 토큰 보존 | 상세내용에 내부 메타·해설이 섞이지 않게 함 | 공식 보고서에는 내부 스팬·행정 메모를 넣지 않는 관행과 일치 | 스팬 ID·행정 주석이 환자 보고서로 나가는 것 방지 | `(확인 필요)` 안의 임상 수치·가명 토큰이 손상되는 회귀는 테스트로 차단 | **유지** |
| R08 | `src/domain/temporalFacts.ts:308` (`selectPairScopedDetail`) | 다중 쌍에서 다른 이상반응·다른 의심약 토큰이 있는 절을 제외하고 쌍별 문맥을 만듦 | 다른 약·증상의 사실을 현재 쌍에 오귀속하는 것 방지 | 쌍별 평가(ICH E2B)는 타당하나 절 필터가 대상 약과 다른 약을 함께 언급한 문장("A 중단 후 B로 교체, 발진 호전")을 버려 대상 약의 중단·회복 근거를 잃을 수 있음 | B 약의 중단·회복을 A 쌍의 근거로 쓰는 교차 오귀속 방지 | 동시 언급 절이 통째로 빠져 정상 쌍의 시간·중단 근거가 사라짐 | **혼합/보류**: 쌍별 스코프는 유지하되, 대상 토큰이 함께 있는 절은 보존하도록 개선 검토(이번 V1 범위 밖) |

## 5. 규칙별 조사표 — 임상 사실·공식 산식·평가

| ID | 위치 | 조건·영향 | 도입 이유 | 공식 지침·병원 관행과 차이 | 보호 사례 | 오차단 반례 | 선택·근거 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R09 | `src/domain/temporalFacts.ts:43` (`deriveDechallengeImproved`) | outcome 문자열 또는 `중단/중지/감량 후` 24~30자 내 호전/지속 표현으로 `true/false/null` | WHO-UMC·한국형 2번·Naranjo 3번의 중단 후 호전 입력 | 공식 기준은 중단 후 호전 여부의 임상적 판단. 정규식은 "가라앉음", "그만둠", 원인 약 표현 등 변형을 놓치고, `회복됨` outcome만으로 중단 전 회복을 구분 못 함 | 중단 후 호전이 기록되지 않았는데 가점하는 것 방지 | 중단 후 증상이 사라졌다는 서술을 정규식이 놓쳐 Probable 상향이 차단됨(후보 C4가 원문 구절 검증으로 보완을 시도했으나 블라인드 결과로 미채택) | **보류(현행 유지)**: 미상(null) 사실의 LLM 위임 후보 C4를 검증했으나 블라인드 비교에서 누락·재입력이 악화되어 미채택. 명시적 회복 없음(`false`) 차단은 유지 |
| R10 | `src/domain/dechallengeTiming.ts:147` | 중단·회복 시점을 날짜·부분 날짜·서술 날짜로 비교해 회복 뒤 중단이면 가점 제외 | 중단이 이미 회복된 뒤 이뤄진 약에 가점 주지 않기(PR #139) | 시간 선후는 객관 기준이나, 서술 날짜 추출은 약물·증상 명칭 포함 여부에 의존하고 다중 회차·부분 날짜에서 오차 | 회복 뒤 중단한 약의 허위 가점 방지 | 증상명이 원문과 다른 표현이거나 같은 절에 다른 날짜가 있으면 비교 불가로 가점 유지/차단 | **유지(시간 비교) + 위임(서술 날짜 추출)**: 객관 날짜 비교는 앱, 서술에서 중단·회복 시점 연결은 LLM 근거 인용으로 위임 검토 |
| R11 | `src/domain/temporalFacts.ts:26,120,230` / `src/domain/treatmentEvidence.ts` | 회복 키워드·부정 문맥·시간 서술·진술/본원 기록 출처를 정규식으로 분류해 `temporalState` 6상태 산출 | 부정·과거력·진술만 있는 기록을 확정하지 않고 `Conditional/Unassessable` 공식 범주로 남김 | 진술·오더·시행·기록 부재 구분과 발현일 미상 시 추정 금지는 공식·병원 관행 모두 타당. 정규식은 출처·부정 범위를 놓칠 수 있음 | 전언만 있거나 기록 부재일 때 Unassessable/보수적 평가 | 본원 간호일지 시행 기록을 진술로 오인하거나, 다른 약 기록 부재 문장이 대상 약 근거를 무효화(PR #139에서 일부 수정) | **혼합**: 상태 모델·missing_unverifiable/contradictory 차단은 유지, 출처·선후 해석은 LLM 증거 인용과 병행 |
| R12 | `temporalFacts.ts:281-382` (`deriveConcomCanExplain`, `deriveNonDrugExplain`) | 절 단위 정규식으로 병용약·비약물 대체원인 설명 여부 3상태 | 공식 WHO-UMC Probable·한국형 4/5번·Naranjo Q5의 대체원인 배제 판단 | 공식 기준은 대체원인 배제. 병원 기록은 "감별 필요", "가능성 있음" 같은 정도 표현이 많아 3상태 정규식이 `null` 또는 `true/false`로 왜곡 가능 | 대체원인이 명시될 때 Probable 상향 차단 | "다른 원인은 고려되지 않음/특이 소견 없음" 같은 변형을 놓치거나, 다른 약 문맥의 "가능"을 현재 쌍에 귀속 | **혼합(현행 유지)**: 명시적 `true` 보호 유지. 미상 문맥 위임 후보 C4는 블라인드 결과로 미채택 |
| R13 | `temporalFacts.ts:384` (`hasObjectiveClinicalEvidence`) | 혈압·맥박·검사·영상·진찰 정규식과 미시행 제외 문구로 객관 근거 판단 | Naranjo Q10·중대성 보조 판단 | 공식 Naranjo Q10은 객관적 증거 확인. 정규식 목록 제한·단위·범위 누락 가능 | 시행되지 않은 검사·음성 소견을 객관 근거로 세는 것 방지 | 새로운 검사명·표 형식·다른 단위의 실제 객관 근거를 놓침 | **혼합**: 앱은 표·검사 근거 연결, 판단은 LLM |
| R14 | `temporalFacts.ts:439` (`hasDelayedAfterStop`), `clinicalInvariants.ts` | 지연 발현 키워드로 지연 반응 판단, `firstDoseIrr` 정규식 | DRESS·장반감기 지연 발현을 시간 역전으로 오판하지 않기 위함; prior #130에서 strict 일괄 감점·firstDoseIrr 편향 제거 | 공식 가이드라인은 지연 발현을 반감기·기전으로 판단하도록 요구, 단일 키워드 규칙은 근사 | 지연 발현을 투약 전 발현으로 잘못 강등하지 않음 | "수일 후" 외 표현(2주 후 등)을 놓침 | **LLM 위임**: 판단은 LLM, 시간 역전 차단은 객관 날짜 비교만 유지 |
| R15 | `src/domain/severityInference.ts:91-348` | ANC<500·무과립구증·역격리·G-CSF·입원 연장 등으로 SAE 상향; CTCAE 자동 추론(ANC 임계값, 발열 체온·지속 시간, 입원 등); `[중대한 이상사례]` 표기 제거 | 중대성·CTCAE 누락 방지, 비중대 표기와 모순 정리 | 저장소 내 CTCAE v6.0 공식 표(호중구 G1 <1500–1000, G2 <1000–500, G3 <500–100, G4 <100)와 구현은 일치하나, `reconcileAdrSeverity`가 동의 없이 표 SAE를 "중대(의학적으로 중요)"로 바꾸는 것은 기관·평가자 판단을 앞지를 수 있음. ANC 기준 외 CTCAE 항목은 미구현 | ANC<500·무과립구증·역격리 같은 객관 근거를 비중대 표기가 덮지 않게 함 | 다른 원인의 ANC 저하·입원을 약물 SAE로 자동 상향, 중증도 자동 추론이 LLM/사용자 평가를 덮음 | **혼합**: 공식 SAE 근거는 경고·제안으로 보여 주고 자동 확정은 최소화; CTCAE 정의·산식은 앱 유지, 개별 등급 해석은 LLM·평가자. 자동 상향은 근거 표시 후 확인 원칙 검토 |
| R16 | `src/domain/severityInference.ts:330` (`reconcileOpinionSeverity`) | 표·본문에 중대 근거가 없는데 의견에 `[중대한 이상사례]`가 있으면 표기 삭제 | 표-의견 불일치 방지 | 공식 표기 일관성 관점은 타당하나, 서술상 중대 가능성을 평가자가 표기한 경우 삭제 가능 | 비중대 표와 중대 표기 모순 방지 | 본문 서술이 정규식에 없고 표가 비어 있어 실제 중대 사례의 표기가 삭제됨 | **혼합**: 자동 삭제 대신 V4 충돌 카드로 보여 주고 사용자 선택 적용(후보 범위 밖, 보류) |
| R17 | `src/domain/causalityRules.ts:42` (`computeWhoGrade`) | `contradictory→Unlikely`, `missing_unverifiable→Unassessable`, `missing_supplementable/plausible_window_only→Conditional`; 시간·중단 후 호전·대체원인 배제·재투여 재발로 Possible/Probable/Certain | WHO-UMC 6범주 공식 기준 구현 | 공식 기준과 대체로 일치. Probable이 대체원인 명시적 배제(`false`)를 요구하는 점은 보수적 병원 관행에 가까움 | 공식 범주·평가불가/조건부 보존 | 대체원인 언급이 없다는 이유만으로 Probable이 Possible로 내려감 | **혼합(현행 유지)**: 산식·공식 기준은 앱 유지, 입력 사실 판단의 LLM 위임 후보 C4는 블라인드 결과로 미채택 |
| R18 | `src/domain/evalChecklist.ts:58-80,232-318,608` / `causalityScoring.ts:17-45,170` | 한국형 8문항·Naranjo 10문항 공식 배점, 허용 점수 화이트리스트, AI 문항 스냅·합산, 잠금 문항 병합·유지 | 공식 척도 점수 일관성·수동 잠금 존중(#130) | 공식 배점·구간은 고정 기준. 문항별 판단·note는 임상 해석이므로 LLM/평가자 몫 | 비공식 점수·누락 문항으로 총점 왜곡 방지, 사용자 잠금 보존 | 규칙 기본 문항이 정규식 사실에 묶여 실제 문맥과 다른 점수를 초깃값으로 제시 | **유지(산식·잠금)**: 배점·화이트리스트·잠금은 앱 유지. 문항 판단 위임 후보 C4는 블라인드 결과로 미채택 |
| R19 | `src/domain/causalityScoring.ts:47-56` (프롬프트 규칙) | 체크리스트·척도 안내: 첫 투여 과거력 0/-1, 한국형 12점 이상도 Probable 유지, 자연 호전·대증처치 시 중단 후 호전 제외 등 | 공식 기준을 약물감시 실무 관행에 맞게 해석하도록 유도 | WHO-UMC·한국형·Naranjo 공식과 대부분 정합. 일부는 특정 병원 실무·해석 관행(예: 첫 투여 과거력 처리, 구간 매핑)으로 기관마다 다름 | 평가자 간 편차를 줄이고 과대 가점 방지 | 특정 표현·상황 예시가 다른 기관 관행과 충돌하거나 LLM이 예시에 과적합 | **유지(안내)**: 차단 규칙이 아닌 지침으로 유지. 후보는 `evidenceQuote` 요구를 추가 |
| R20 | `src/utils/clinicalInvariants.ts:153` (`assessAiCausalityUpgrade`) | AI 등급이 Certain인데 재투여·특이검사 없음, 시간 역전, missing_unverifiable, Probable+인데 시간 미확정·중단 후 호전 없음/미상·대체원인 존재·AI 자기모순이면 차단 | AI의 과대 등급 확정 방지(적대적 테스트로 강화) | 공식 기준상 불가능한 등급은 차단해야 함. 다만 정규식 사실이 `null`인 경우까지 차단하면 LLM이 원문을 더 잘 읽은 사례도 막음 | 근거 없는 Certain·자기모순·객관적 시간 역전 차단 | 원문에 "그만둔 뒤 사라짐"이 있는데 정규식이 중단 후 호전을 미상으로 남겨 Probable 차단 | **보류(현행 유지)**: 객관 모순·자기모순·Certain 차단은 유지. 미상 사실 위임 후보 C4는 블라인드 결과로 미채택 |
| R21 | `src/domain/verification/guidelineAudit.ts:39` (V5) | 규칙/AI 등급이 공식 기준과 모순되면 오류, AI·규칙 차이는 비교 카드; 규칙 등급에는 가능·조건부까지 엄격 적용 | Tier 1 공식 기준 보호·LLM/규칙 비교 카드 | 공식 기준과 대체로 일치. AI에도 `temporalState` 미확정 Probable 차단을 적용해 정규식 미탐 시 오차단 | 시간 역전 Unlikely 강제, Certain 근거 요구 | `dechallengeImproved=null`인데 원문 인용 AI 문항으로 호전을 입증한 경우 Probable 차단 | **보류(현행 유지)**: 객관 기준 유지. V5 `aiEvidence` 위임 후보 C4는 블라인드 결과로 미채택 |
| R22 | `src/domain/causalityRules.ts:111` (`computeEmrLabelAdvice`) | strict 정책 또는 재투여 재발 시 경고 라벨 등록 검토 문구 | 규제·안전 관점의 라벨 안내 | 공식 라벨 판단은 임상·규제 종합 판단이며, 정책 기반 문구는 병원 관행에 가까움. prior #130에서 IRR 편향 제거 | 재투여 재발 시 보수적 안내 | 임상 경과가 명확히 비알레르기인데 strict에서 경고 라벨 문구 | **유지**: 정책·재투여 기반 안내, 최종 판단은 평가자 |
| R23 | `src/workspace/pairEvaluation.ts:201` | 쌍별 평가: 약물명·함량 호환 매칭, 중복 쌍 제거, AI 쌍 등급 병합, 대표 쌍 선택, 미상 쌍 처리 | ICH E2B(R3) 쌍별 평가, 교차 오염·중복 방지 | 공식 쌍별 평가와 일치. 약물명 부분 일치·괄호 제거 매칭은 오매칭 가능 | 한 약의 등급이 다른 쌍을 덮거나 사례 잠금이 무관한 쌍에 전파되지 않음 | 짧은 약물명이 다른 약물명 내부에 포함되거나, AI가 다른 약 쌍을 제시한 경우 오귀속 위험 | **유지**: 쌍 매칭·중복 제거 유지. AI 문항 evidenceQuote 결속 후보 C4는 블라인드 결과로 미채택 |
| R24 | `src/domain/evalChecklistOpinion.ts:241` (`reconcileOpinionCausality`) | 의견의 WHO/한국형/Naranjo 표기를 최종 평가표에 맞춰 자동 수정(단일·균일 쌍) 또는 충돌 카드(혼합 쌍) | 검토의견과 평가표 불일치 방지 | 공식 문서 일관성 관점은 타당하나, 자동 텍스트 치환은 의견의 한계·맥락 문장을 왜곡할 수 있음 | 표와 맞지 않는 등급 표기 방지 | 의견이 “규칙과 비교하면 Probable은 어렵다”처럼 조건부로 쓴 경우 단순 치환 | **혼합/보류**: 단일 쌍 자동 동기화는 유지하되, 충돌 카드 비중 확대를 검토 |

## 6. 규칙별 조사표 — 검증·수리·삭제·질문·표시

| ID | 위치 | 조건·영향 | 도입 이유 | 공식 지침·병원 관행과 차이 | 보호 사례 | 오차단 반례 | 선택·근거 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R25 | `src/domain/verification/spanGuard.ts:60` (V1) | 인용 스팬 실존·구절 일치·문맥(부정/과거/미투약/예정/오더) 검사. 이전에는 한 참조라도 위반이면 행 삭제 | 원문 근거 없는 행·승격 차단 | 부정·과거력·미투약 구분은 공식·안전 관행. 다만 스팬 전체 태그로 판정하고 하나라도 나쁘면 행 전체 삭제하는 것은 지나친 차단 | 환각 스팬·부정 ROS 승격 차단 | 혼합 스팬 정상 행 삭제, 같은 이름의 정상 행 연쇄 삭제, 스팬 ID 미세 불일치로 정상 행 대량 탈락(이전 평가 기록) | **혼합/수정(후보 C1, 조건부 채택)**: 존재·구절 검사 유지, 인용 절 단위 문맥 판정(공유 부정문·부정/과거/예정 완화 금지·대상 행 결속) + 모든 참조가 막힐 때만 삭제 + 행별 판정 |
| R26 | `src/workspace/ai/longEmrPipelineSupport.ts:129` (`dropV1BlockedRows`) | V1 오류의 `rowKey`와 같은 이름의 행을 근거 유무와 무관하게 제거하던 로직 | V1 차단 결과를 표에서 제거 | 안전 차단의 후속 처리이나, 같은 이름의 다른 정상 행까지 삭제하는 결함 | 잘못된 승격 행 제거 | 같은 이상반응명을 가진 정상 행/다른 약 행 삭제 | **수정(후보 C1, 조건부 채택)**: 행별 인용 참조 전부가 오류와 일치할 때만 삭제. 회귀 테스트 추가 |
| R27 | `src/workspace/ai/evidenceSpanFallback.ts` | evidenceSpans가 빈 행에 토큰 일치 스팬을 자동 연결(최대 2개, 가용 스팬만) | 패스트패스 리뷰의 근거 연결 보완 | 편의 기능. 토큰 일치가 다른 약·증상 스팬을 붙일 수 있음 | 근거 없는 행에 원문 위치 제공 | 토큰이 겹치는 다른 약 스팬이 연결되어 V1 통과·오귀속 | **유지(보조)·모니터링**: 자동 연결은 빈 행에만, 약물명 토큰 요구. 후보 평가에서 오귀속 확인 |
| R28 | `src/domain/verification/temporalGuard.ts:45` (V2) | 모든 의심약·병용약 × 이상반응 시작일/시각 역전 검출, 외래 endDate 명시적 최종 복용일 검사 | 시간 역전 차단·외래 처방 변경일을 마지막 복용일로 오추정 방지(#67) | 날짜 역전은 객관 기준. 외래 마지막 복용일은 서술 날짜 추출 정규식에 의존하며, 원문에 명시돼도 표현이 다르면 오류 | 투약 전 발현·외래 endDate 추정 차단 | `5/7까지 복용` 변형·줄바꿈(PR #139 일부 수정) 외 표현에서 정상 endDate 차단·질문 | **혼합(일부 보류)**: 날짜 역전은 유지, 외래 endDate 인용 수용은 의미 검증 부족으로 보류(현행 유지)하고 역전은 질문/경고 비중 조정 검토 |
| R29 | `src/domain/verification/numericGuard.ts:58` (V3) | 같은 스팬 분석물-수치 대조, 복합제 함량·제형 변조, 원문에 없는 ISO 날짜 차단 | 수치·날짜·제형 창작 방지 | 공식 보고의 사실 보존 원칙과 일치 | 분석물 수치·함량 변조 차단 | 년도 추론·부분 날짜 정규화·표기 차이로 정상 날짜/수치 오류 | **유지**: 앱 소유 근거 연결·사실 대조. 정규화 엣지는 테스트로 관리 |
| R30 | `src/domain/verification/parityGuard.ts:26` (V4) | 표의 회복 결과·중대성·쌍별 WHO 등급과 의견 문장 불일치 검출(충돌 카드) | 표-의견 정합성 안내 | 자동 덮어쓰기 없는 충돌 표시는 타당 | 표와 다른 등급·결과 서술 표시 | 문장에 두 쌍·여러 약이 함께 있어 매칭 실패/오탐 | **유지** |
| R31 | `src/domain/verification/citationAudit.ts:91` (V6) | PMID/DOI·허가사항·MedDRA 코드 인용을 선조회 근거·로컬 사전과 대조 | 문헌·인용 창작 방지 | 공식 근거 인용 원칙과 일치 | 없는 PMID/DOI·무관 허가사항 인용 차단 | 근거 요약과 문장 토큰 불일치로 정상 인용 주의 표시 | **유지** |
| R32 | `src/workspace/ai/targetedRepair.ts` | 치명 V1~V3/V4~V6 위반만 1회 국소 수리, 재검증 후 오류가 늘면 원본 유지 | 비용 제한·국소 수리·악화 방지 | 임상 기준이 아닌 파이프라인 안전장치 | 수리 악화 시 원본 보존 | 모델이 위반 외 행을 지우거나 필드를 누락하면 오류가 줄어 보여 손실이 수용됨 | **유지(1회 제한) + 수정(후보 C2, 조건부 채택)**: 수리 응답을 위반 식별 행에만 병합해 비대상 행·중복 키 행·필드 보존 |
| R33 | `src/workspace/ai/longEmrPipeline.ts:213` (Step A 수리 병합) | 수리 응답을 `{...rows, ...next}`로 덮어써 정규화된 빈 배열·누락 필드가 원본을 지울 수 있음 | 수리 결과 반영 | — | — | 수리 응답이 위반 행만 반환하면 정상 행·patient·pairEvals·질문 전부 소실 | **수정(후보 C2, 조건부 채택)**: `mergeStepARepair`로 위반 식별 대상만 반영, 비대상 행·필드·보조 필드 복원. 테스트 추가 |
| R34 | `src/workspace/ai/longEmrPipelineSupport.ts:354` (`parseStepCReply`) | Step C 수리 응답에 opinion/who/detail/pairs가 빠지면 빈 값·원문 노출 가능 | 수리 파싱 | — | — | 의견만 반환한 수리에서 이전 쌍·WHO·상세내용 소실 | **수정(후보 C2, 조건부 채택)**: 이전 opinion·who·pairs·문항·evidenceQuote 병합 보존 |
| R35 | `src/utils/clinicalRowGuardrails.ts:142` (`applyRecordedDrugActionGuardrail`) | 원문·기존 표에서 근거를 찾지 못한 AI의 `투여중지/용량감소/용량증가`를 비움(#71) | 근거 없는 조치 환각 방지 | 실제 투약·중단 확인 원칙은 타당. 80자 창·정규식·인접 약물 바인딩은 변형 표현을 놓침 | 기록에 없는 투여중지·용량변경 확정 방지 | 원문에 명확한 중단 표현이 다른 표현/줄바꿈으로 있어 정상 조치가 지워져 사용자가 재입력 | **보류(현행 유지)**: 의미 결속 검증 없이 약물 토큰만으로 수용하면 처방·시작 문장 오인이 가능해 V1에서 제외 |
| R36 | `clinicalRowGuardrails.ts:271,315` (`hasExplicitLastDoseDate`, `applyOutpatientEndDateGuardrail`) | 외래 기록에서 명시적 최종 복용일을 정규식으로 확인 못 하면 AI endDate를 빔(#67) | 처방 변경일을 마지막 복용일로 오추정 방지 | 동일. 명시 날짜의 표현 변형·줄바꿈에서 오차단(PR #139 일부 수정) | 외래 endDate 추정 차단 | “2026-05-07에 끝났다”처럼 명시된 날짜가 지워져 재입력 | **보류(현행 유지)**: 날짜·약물 토큰만으로는 최종 복용일 의미를 보장하지 못해 V1에서 제외 |
| R37 | `clinicalRowGuardrails.ts:357` (`applySwitchDrugConcomGuardrail`) | 교체 처방(`A -> B`, 연속 방문 1:1 중단·추가)으로 추정되는 병용약 행을 표에서 제거 | 발현 후 교체 시작한 약을 발현 당시 병용약으로 오분류하지 않기(#67) | 교체 처방 구분은 임상적으로 타당. 연속 방문 1:1 차이는 여러 약 변경·중단을 교체로 오인할 수 있고, 행을 동의 없이 삭제 | 교체약 병용 오분류 방지 | 실제 발현 전부터 복용하던 약이 교체쌍 오인으로 삭제되어 정보·재입력 손실 | **보류/혼합**: 명시적 화살표 교체는 유지, 방문 차이 휴리스틱 삭제는 경고·확인 제안으로 전환 검토(이번 V1 범위 밖) |
| R38 | `src/utils/clinicalInvariantRules.mjs` / `clinicalInvariants.ts:225-307` | 복합제 함량·용량 변조, 증상 목록(27개) 기반 미근거 증상, 회복 모순, 원문에 없는 중단 후 호전·검사 수치 경고 | 사실 왜곡·환각 경고(P0) | 용량·수치 변조 금지는 공식 원칙. 증상 목록과 회복 표현 정규식은 사전 한정·오탐 가능 | 없는 증상·검사 수치·모순 서술 경고 | 목록에 없는 새 증상은 미탐, 부정·동의어 처리 실패로 정상 서술 경고 | **혼합**: 용량·수치 대조는 유지, 증상·회복 의미 판정은 LLM 근거와 병행. 경고는 차단 아님 |
| R39 | `src/domain/adrUpdate.ts:92-148` (`LOCAL_TYPO_RULES`) | "입술, 혀 붓기 x→혈관부종 소견 없음", "숨 안 참→호흡곤란 없음", "BP 괜찮음→혈압 안정적" 같은 구어체 치환 | 첨삭 편의·표준 문구 제안 | 공식 문서 어투 정리 관행. "숨 안 참"은 "숨을 참지 못함"과 "숨 안 참음(호흡곤란 없음)" 두 의미가 가능해 하드코딩 치환은 의미 왜곡 위험 | 구어체·기호를 보고서 문체로 정리 | 의미가 반대·모호한 구어체를 단정 치환 | **제거 또는 LLM 위임**: 결정론 치환에서 빼고 LLM 첨삭 제안·사용자 확인으로 넘기는 것이 안전(보류) |
| R40 | `src/domain/adrUpdate.ts:247-386` (`detectDrugVariantMismatchQuestions`) | 9개 브랜드 그룹·제형 접미사 차이만 질문 생성 | 상단 약식 표기와 본문 처방의 제형·함량 불일치 확인 | 제형·함량 구분은 공식 허가 품목상 타당. 브랜드 목록이 9개로 한정되어 다른 약은 미탐 | 다른 제품을 같은 약으로 합치지 않도록 확인 질문 | 목록 밖 약물의 제형 불일치 미탐, 목록 내 오탐 질문 | **혼합/보류**: 브랜드 하드코딩을 일반 제형·함량 비교·LLM 프롬프트로 확장 검토 |
| R41 | `src/utils/dateGaps.ts:268` (`deriveDateGapQuestions`), `clinicalRowGuardrails.ts` | 빈 날짜·부분 연도·미래·역전·사망-SAE 불일치 질문 생성. 원문이 기억 못 함/미상 명시 시 질문 억제(공란 감사는 유지, PR #139), 미상·보류·답변 질문 유지 | 공란 감사와 질문 피로 감소(#53, #139) | 공식 ICH E2B(R3)은 부분 날짜·Null Flavor 허용. 모든 빈칸을 질문하는 것은 병원 실무상 과함 | 결정적 누락 날짜 확인, 무한 재질문 방지 | 원문에 명시된 미상 날짜에 질문 재생성(수정됨), 반대로 대상 약 언급 없는 “기억 못 함” 문장이 모든 행에 과억제 | **유지**: 감사·억제·재활성화 방지 유지. 오억제/오생성은 합성 사례로 회귀 |
| R42 | `src/utils/clarification.ts` / `src/workspace/reviewSnapshot.ts` | 질문 정규화·중복 제거·답변/미상/보류 우선순위, 문서 변경 시 관련 질문 재열기, `clarificationAnswerMatchesCase`로 충돌 시에만 재열기 | 중복 질문·맥락 상실 방지 | 합리적 UI·데이터 무결성 규칙 | 답변한 질문을 무관한 편집으로 다시 묻지 않음 | 관련 편집에도 재열기, 또는 실제 충돌 답변 유지 | **유지**: 사용자 답변·충돌 검증 로직 유지, 규칙 기반 해석(`deriveDechallengeImproved` 등) 부분은 R09와 함께 위임 |
| R43 | `src/utils/chatPrompt.ts:204`, `promptStages.ts` | 리뷰·첨삭·채팅 프롬프트의 처방·표·날짜·근거 해석 규칙, 질문 최대 2건, 기억 못한 날짜 재질문 금지, 표 행 evidenceSpans/evidenceQuote 요구(후보) | 과거 실사용 오류와 공식·병원 관행 반영 | 대부분 공식·안전과 정합. 질문 최대 2건·switch drug 병용 제외 등은 앱·병원 운영 관행 결정. 프롬프트 문구가 길어지면 주의력 분산 가능 | 핵심 사실·근거·질문 정책 일관 적용 | 프롬프트 규칙이 실제 원문 해석과 충돌하거나, 모델이 형식에 치여 표·근거를 누락 | **유지(지침)**: 앱 차단이 아닌 지침으로 유지. 후보는 근거 구절 인용을 추가하고 실제 효과를 평가 |
| R44 | `src/utils/opinionStyle.ts:531` | 문체·분량 편집 전용 프롬프트: 등급·시간관계·재노출·한계·문헌 사실 변경 금지, `opinion`만 반환 | 표현 변경이 임상 판정을 바꾸지 않게 함 | 타당한 보호 규칙 | 문체 요청으로 등급·사실이 바뀌는 것 방지 | 표현 개선 중 사소한 표현까지 과도하게 고정 | **유지** |
| R45 | `src/domain/governance/ruleCompiler.ts`, `ruleConflicts.ts`, `ruleDefaults.ts`, `ruleSuggestion.ts` | 사용자 규칙 우선순위(case>profile>writing>global), Tier 1 안전 필터(등급 고정·사실 왜곡·PHI·환자명·구체 날짜·긴 숫자 차단), 7축 충돌·가려진 규칙·이행 불가 탐지, 슬롯 기본값 | 사용자 표현 주권과 Tier 1 안전 경계(Phase 0B/2) | 대체로 타당. 앱 기본 문구(존댓말/개조식, 도구 약어, 검토의견 구성)는 Tier 3 폴백으로 내려 사용자 규칙이 덮게 함 | 사용자 규칙이 공식 등급·사실을 강제하지 못하게 함 | 안전 필터 키워드가 정상적인 “WHO-UMC 기준으로 평가한다”류 규칙을 과차단할 가능성 | **유지**: 안전 경계는 앱 소유. 키워드 오탐은 합성 회귀 관리 |
| R46 | `src/utils/ruleEngine.ts:305-339` (KOPS 금지약어) / `src-tauri/src/clinical/kops.rs` | `U`, `IU`, `QD/QOD`, `MSO4/MgSO4`, 소수점 `.0`·선행 영 누락 경고 | KOPS·ISMP 금지·혼동 약어 안전 | 공식 환자안전 기준과 일치 | 과량 오인 약어 표시 | 정상 문맥의 약어를 경고로 표시(차단 아님) | **유지** |
| R47 | `src/domain/chatActions.ts`, `chatPaste.ts`, `chatClarificationCards.ts`, `chatClinicalIntent.ts` | 빈칸·날짜·규칙 목록·MedDRA 로컬 조회를 LLM 없이 정적 응답; 긴 임상 붙여넣기·임상 질문은 LLM 경로로; 규칙 명령 파싱 | 비용·정확도·규칙 저장 오분류 방지 | 앱 소유 데이터 조회는 결정론이 타당. 키워드 분류는 오분류 가능(임상 질문을 정적 단답으로 가로채거나 반대) | 앱 데이터 질문이 LLM·설정을 변경하지 않음 | `빈칸/날짜 확인` 표현이 섞인 임상 분석 질문이 정적 응답으로 가로채짐(임상 의도 정규식으로 일부 방어) | **유지 + 회귀**: 입력 선별·호출 우회는 유지, 분류 오류는 합성 회귀로 관리 |
| R48 | `src/workspace/useAppSettings.ts`, `src/data/seedCases.ts`, `src/utils/a4Writing.ts`, `ai/chatPrompt.ts` | 기본 평가 도구 `WHO+CTCAE`, opinionParts `clinical/concomDiff/literature/causality`, `ending=concise`, writing `timeline/standard`, chat reply 2~3문장 등 | 앱 기본값·표현 기본 스타일 | 임상 판단 기본값은 공식 도구 중심, 표현 기본값은 앱 관행. `severity/rechallenge` 기본 꺼짐은 기본 보고서 구성일 뿐 평가 계산에는 영향 없음 | 일관된 기본 보고서 | 사용자 설정을 모르는 기본값이 특정 병원 관행을 강제한다고 오해 | **유지**: 표현 기본값은 RuleCompiler 폴백, 평가 도구 설정은 프롬프트·UI 반영 |
| R49 | `src/workspace/ai/reviewAiCall.ts:485`, `useReviewWorkflow.ts:214-340`, `proofreadingRun.ts:56` | 8K 이하 fast/초과 decomposed, 분해 실패 시 단문 폴백, AI 실패·형식 오류 시 규칙 평가/로컬 교정만 반영 | 경로 안정성·비용·실패 대비 | 공식 기준 아님(앱 아키텍처). 실패 시 규칙 기반 문장·등급이 최종처럼 보일 수 있어 출처·한계 표시 필요 | AI 장애 시에도 보고서 필수 평가 제공 | regex 규칙 평가가 오판인데 AI 실패로 그 값이 확정처럼 남음, 또는 fast 경로가 복합 EMR을 단일 거대 프롬프트로 처리해 누락 | **혼합**: 실패 폴백은 유지하되 “규칙만 반영·확인 필요” 표시 강화. fast/decomposed 임계는 평가로 검증 |
| R50 | `src/components/rightpanel/VerificationSummaryCard.tsx:120`, `ProofreadTabPanel.tsx:138`, `TimelineSection.tsx:61`, `EmrOriginBackFace.tsx:191`, `A4Workspace.tsx:245`, `A4*Table.tsx` | 미상·보류·답변 질문의 날짜 공백 칩 재노출 방지, 표 일괄 적용에서 확인 전용 제안 제외, 타임라인 병용약 3개 초과 시 2개만 표시, 원문 스팬 목록 400개 단위 추가 표시, 등록번호 기본 숨김, 섹션 토글, 날짜 입력 14자 | 표시 과밀 방지·확인 전용 제안 보호·개인정보 기본 숨김 | 표시 제한은 앱 UX 관행이며 공식 규칙 아님. 타임라인 접힌 항목은 다른 경로에서 접근 가능하나 표시 누락 인상 가능 | 확인 전용 제안이 일괄 적용되지 않음, 답변 완료 질문 재노출 방지 | 타임라인에서 병용약 2개만 보여 중요한 병용약이 가려짐(전체 목록은 표에 있음) | **유지(표시)**: 표시 제한은 UX이며 저장 데이터는 유지. 접힌 항목 접근 가능성 유지 |

## 7. 블루팀·레드팀 독립 검토

구현자와 분리된 두 독립 검토 세션(같은 세션의 대화 이력·결론을 공유하지 않음)이 초안을 각자 검토했다. 두 검토 모두 실행 결과가 아니라 정적 코드 검토이며, 아래는 그 결과를 반영한 기록이다.

- **블루팀(LLM 위임 효과)**:
  - 정규식이 놓치는 실제 변형("그만두었으나 사라졌다", "끝났다", 혼합 스팬)이 사용자 재입력·재평가를 만든다는 점을 확인했다.
  - LLM 위임은 ① 원문 인용이 존재하고 ② 대상 약·쌍에 결속되고 ③ 문항 의미에 결속될 때만 허용해야 한다고 제한했다.
  - 초안 후보의 한계를 지적했다: `verifyChecklistEvidence`가 문항 의미를 보지 않아 같은 구절을 여러 문항에 재사용할 수 있고, `pairDetail`·다중 쌍 처리·`alternatives` 미사용, 폴백 스팬이 조치·종료일 가드레일을 통과, quote-only V1이 문맥 검사를 우회, `quoteMentionsDate`가 연도 없는 인용을 거부, 수리 병합의 중복 키·보조 필드 문제.
  - 권고: R25 경고는 자동 적용·상향 차단에 연결, R35/R36은 의미 결속 없이는 수용 금지, R09/R17/R18/R20/R21은 문항·쌍별 결속 필수, R12는 보류 또는 명시적 대상 쌍 문맥에서만 비교 카드.
- **레드팀(기존 보호 목적과 위험)**:
  - 초안 V1은 **즉시 채택 불가**로 판정했다. 예외어 추가는 없었으나 C1~C4에 우회 경로가 있었다.
  - 공격 경로: ① 혼합 스팬에서 대상 행과 무관한 활성 스팬이 행을 살림, ② 쉼표 공유 부정문("발진, 가려움, 오심 없음")의 부분 인용, 공백/정규화 불일치, ③ 조치·종료일이 약물 토큰만 포함한 시작·처방 문장 인용으로 유지되고 V2와 충돌, ④ 체크리스트 인용이 부정문·타 약물·일반 문장을 수용, `detail` 자기인용, ⑤ V5가 원시 점수·전 쌍 OR로 면제, ⑥ 수리 병합이 비대상 에코 행·중복 키 행·부분 객체를 덮어씀.
  - 필수 조치: 원문(`rawEmr` 우선) 기준 근거 출처·대상 약물+이상반응 결속·부정/과거/예정 문맥 검사, 공식 점수 화이트리스트·잠금·객관 모순·자기모순·V5 쌍별 검증 유지, 수리 범위를 위반 식별 행에만 엄격 제한, C3는 의미 검증 없이는 보류.
- **반영한 수정**: ① C3(조치·종료일 근거 인용 수용)는 V1에서 보류하고 현행 가드레일을 유지, ② V1은 인용 절 문맥 + 유효 근거의 대상 행 결속 + 공유 부정문 보호 + quote-only 문맥 검사 + 행별 삭제, ③ 수리는 위반 식별(스팬·인용) 행에만 적용하고 비대상 행·중복 키 행·보조 필드 보존, ④ C4는 `rawEmr` 우선 원문·쌍별 `pairDetail` 필수·공식 화이트리스트 스냅·부정/과거 문맥 거부·이상반응 용어+기존 회복 표현 검사·다른 약 전용 인용 거부·전 쌍 교집합으로 제한해 후보로 검증했으나, 블라인드 비교에서 사전 결정 규칙을 충족하지 못해 제품에서는 되돌리고 현행을 유지했다(8.4절).
- **합의한 경계**: 원문 기반 임상 해석은 LLM이 맡고, 앱은 ① 원문 스팬·구절 실존 및 대상 약물·쌍에 대한 근거 연결, ② 공식 점수표·화이트리스트·합산·시간 역전·자기모순 검사, ③ 사용자 수동 잠금과 확인 전용 제안을 맡는다. 의미 결속을 앱이 정규식으로 다시 판정하기 어려운 조치·종료일·미상 사실 해석은 이번 V1에서 현행을 유지하고 후속 과제로 남긴다.

## 8. 후보 V1 검증과 최종 반영 — 원문 기반 LLM 해석 + 앱 근거 연결·산식·잠금

### 8.1 변경 요약

| 변경 | 파일 | 기대 동작(한 문장) | 예외어 추가/일괄 해제 여부 | 최종 반영 |
| --- | --- | --- | --- | --- |
| C1 인용 절 단위 V1 | `src/domain/emrIndex/contextTagger.ts` (`tagClauseContext`), `src/domain/verification/spanGuard.ts` | 인용 구절이 속한 절 문맥으로 부정·과거력·미투약을 판정하되, 전체 스팬의 부정·과거·예정·미투약 문맥은 명시적 양성 근거 없이는 완화하지 않고, 유효 근거가 대상 행에 결속될 때만 경고로 행을 유지한다 | 없음 | **채택** |
| C1 행별 삭제 | `src/workspace/ai/longEmrPipelineSupport.ts` (`dropV1BlockedRows`) | 모든 인용 근거가 제외 문맥인 행만 행별로 삭제해 같은 이름의 정상 행·다른 약 행을 보존한다 | 없음 | **채택** |
| C2 수리 범위 보존 | `src/workspace/ai/repairMerge.ts`, `longEmrPipeline.ts`, `longEmrPipelineSupport.ts` | Step A/C 국소 수리 응답이 일부만 반환해도 위반 식별 대상 밖 행·중복 키 행·필드·쌍·의견·문항을 복원한다 | 없음 | **채택** |
| C3 근거 인용 조치·종료일 | — | **보류**: 의미 결속 검증 없이 약물 토큰·날짜만으로 수용하면 처방·시작일을 조치·종료일로 오인할 수 있어 V1에서 제외하고 현행 가드레일을 유지한다 | 해당 없음(현행 유지) | **보류** |
| C4 근거 연결 체크리스트 위임 | 후보: `src/domain/evidenceLink.ts`, `guidelineAudit.ts`, `clinicalInvariants.ts`, `pairEvaluation.ts`, `reviewAiCall.ts`, `longEmrPipeline.ts`, `causalityScoring.ts`, `adrChecklistParser.ts`, `types/adr.ts` | 규칙이 미상(null)으로 남긴 시간적 선후관계·중단 후 호전은 원문(`rawEmr` 우선)의 쌍별 문맥 안에서 검증된 인용과 기존 회복 표현·이상반응 용어가 결속된 AI 문항이 있을 때만 LLM 해석을 수용하는 후보를 구현해 검증 | 없음 | **미채택(되돌림)** |

### 8.2 안전성 검증 (정적 공격 반례 포함)

- **최종 채택 코드(C1/C2)**: V1은 quote-only 인용도 문맥을 검사하고("발진 없음", "합성약 A 보류" 차단), 쉼표 공유 부정문의 일부 품목("발진, 가려움, 오심 없음"의 "발진")을 활성으로 뒤집지 않는다. 전체 스팬이 과거력·예정·미투약이면 인용 절이 이를 뒤집지 못한다. 혼합 스팬에서 대상 행과 무관한 활성 스팬은 행을 살리지 못한다. 같은 이름의 정상 행과 다른 이름의 행은 보존된다.
- **수리 범위 밖 정보 소실**: Step A 수리가 위반 행만 반환해도 비대상 행·patient·pairEvals·clinicalReasoning·questions가 보존되고, 비대상 에코 행과 같은 키 중복 행이 보존되며, Step C 수리가 의견·일부 문항만 반환해도 이전 쌍·WHO·상세내용·의견·문항이 보존되는 테스트가 있다.
- **C4 후보 안전성(검증 후 되돌림)**: 후보는 `rawEmr` 우선 원문, 쌍별 `pairDetail` 필수, 공식 점수 화이트리스트 스냅, 부정·과거 문맥 거부, 이상반응 용어+기존 회복 표현 검사, 다른 약 전용 인용 거부, 전 쌍 교집합을 적용해 정적 공격은 통과했다. 그러나 블라인드 비교에서 누락·무수정 수용률·재입력 지표가 악화되어 사전 결정 규칙에 따라 제품에서 제거했다.

### 8.3 고정 응답 재생·입력 대조

동일한 합성 입력과 고정 응답을 기준(`570e2c2`) 앱 코드와 후보 V1 앱 코드에 재생해 규칙별 효과를 분리했다(사설 스크립트 `replay/run-replay.mjs`, 합성 데이터만 사용; 원문은 저장소·PR에 넣지 않음). 10개 탐침 중 5개가 다르고 5개가 같았다.

| 탐침 | 규칙 | 입력·고정 응답 | 기준 `570e2c2` | 후보 V1 | 의미 |
| --- | --- | --- | --- | --- | --- |
| P1a | R25/C1 | 혼합 스팬 `발진 발생, 오심 없음`에서 `발진 발생` 인용 | 오류 1(행 삭제) | 오류 0 | 같은 스팬 다른 절 부정어 오염 제거 |
| P1b | R25/C1 | 같은 스팬에서 `오심 없음` 인용(입력 대조) | 오류 1 | 오류 1 | 부정 절은 그대로 차단 |
| P2 | R25/C1 | 쉼표 공유 부정문 `발진, 가려움, 오심 없음`의 `발진` 인용 | 오류 1 | 오류 1 | 공유 부정문 완화 없음(회귀 방지) |
| P3 | R26/C1 | 같은 이름 `발진` 정상 행 + 오류 행 + 근거 없는 행 | 0행 유지(전부 삭제) | 2행 유지(오류 행만 삭제) | 정상 행 연쇄 삭제 제거 |
| P4 | R33/C2 | Step A 수리 응답이 위반 행 1개만 반환 | 정상 행·patient·pairs 소실 | 정상 행·patient·pairs 보존 | 수리 범위 밖 정보 보존 |
| P5 | R34/C2 | Step C 수리 응답이 의견만 반환 | 이전 `aiWho` 소실 | 이전 `aiWho`·쌍·문항 보존 | 수리 범위 밖 정보 보존 |
| P6a | R09/R20/C4 | 시간적 선후 미상 + 원문 인용 검증 AI 문항(고정 응답, C4 후보에서만) | Conditional(차단) | Probable 수용(후보) | 미상 사실에 대한 검증된 LLM 해석 수용 후보 확인 → 블라인드 결과로 최종 미채택 |
| P6b | R09/R20/C4 | 같은 응답에서 인용 제거(입력 대조) | Conditional | Conditional | 인용 없는 위임 없음 |
| P6c | R23/C4 | 다른 약(`합성약 B`) 문장만 인용(입력 대조) | Conditional | Conditional | 타 약물 오귀속 차단 |
| P7 | R35 | `그만두었다` 표현 조치(현행 조치 가드레일) | 비움 | 비움 | 예외어 추가·일괄 해제 없음(C3 보류) |

최종 제품 코드는 C1/C2만 반영하므로 P6 계열은 기준과 같이 현행 규칙 등급을 유지한다.

### 8.4 신규 비공개 합성 EMR 블라인드 비교

사전 고정 프로토콜(상세·해시는 저장소 밖 `orchestrator/`·`grading/`에 보관, 원문·spec은 비공개):
- 사건: 새 비공개 합성 EMR `n01`~`n06` (긴 복합 기록 2건 9,175·9,135자 + 중간 4건 2,557~3,212자). 약어·오타·잡음·복붙+한 줄 정정·환자 진술·외래 헤더·모순을 섞었고, 제작 세션 6개·사전 검토 세션 2개를 구현자와 분리했다. 기존 12건은 새 비교에 쓰지 않았다(회귀 전용).
- 경로: A 순수 LLM(중립 스키마·원문만), B 현행 `570e2c2` 앱 하네스, C 후보 V1 앱 하네스. 세 경로 모두 `deepseek-v4.1-flash:1214-cloud`, 스트림 끔, 모델 기본 설정(온도·사고 모드 덮어쓰기 없음), 문헌 조회·Tauri·UI·MedDRA 끔, 입력별 새 호출. B/C 기준일은 입력의 비예정 최신 날짜 + 1일로 동일 규칙 적용(합성 미래 날짜로 인한 인위적 미래 경고 방지).
- 채점: 1차 블라인드 채점(도구·파일 없는 새 `glm-5.3:cloud` 요청, 입력·익명 출력·공통 기준만) → 검토 채점(도구·파일 없는 새 `hy4:cloud` 요청, 경로 정보 없이 spec 대조) → 대응표 공개 후 집계. 사전 지표: 중대 오류, 누락, 잘못된 귀속, 무수정 수용률, 불필요 질문, 재질문, 재입력 필드, 정당/부당 유보. 저장까지 걸린 시간은 생성 시간 + 사전 정의 상호작용 비용 모델(재입력 20초, 질문 10초, 중대 오류·누락 60초; UI 클릭 실측 아님)로 계산.
- 사전 결정 규칙: 안전 수정(C1/C2)은 결정론 테스트로 판정. 근거 연결 체크리스트 위임(C4)은 중대 오류+누락이 B보다 나쁘지 않고 무수정 수용률 또는 사용자 부담 지표가 개선되며 새 치명 오류가 없을 때만 채택하고, 아니면 현행을 유지한다.

실행: 6사건 × 3경로 = 18칸 전부 실행(done 18, 실패 0, 실행 오류 0). 1차 채점 18/18, 검토 채점 18/18 성공(429·재시도 0; 검토 채점은 18건 중 13건에서 일부 점수를 조정). 모델 호출은 세 경로 모두 모델 기본 설정으로 통일했고, B/C 앱 실행 평균은 129.7초(B)·163.9초(C), A 순수 LLM 평균은 26.4초였다.

| 경로 | 중대 오류 | 누락 | 잘못된 귀속 | 무수정 수용 | 불필요 질문 | 재질문 | 재입력 필드 | 정당 유보 | 부당 유보 | 저장까지(평균, 비용 모델) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A 순수 LLM | 0 | 1 | 0 | 4/6 (66.7%) | 2 | 2 | 0 | 26 | 0 | 43.0초 |
| B 현행 `570e2c2` | 3 | 2 | 0 | 3/6 (50.0%) | 3 | 0 | 1 | 37 | 0 | 168.0초 |
| C 후보 V1(C4 포함) | 3 | 9 | 1 | 2/6 (33.3%) | 4 | 1 | 2 | 28 | 0 | 218.9초 |

판정(사전 규칙 적용):
- A 순수 LLM은 이 합성 표본에서 중대 오류 0·누락 1·수용 4/6로 가장 좋았으나, 앱 B/C와 비교한 이 결과는 소규모 합성 표본의 관찰이며 실환자 정확도나 설치 앱 UI를 뜻하지 않는다.
- C(C4 포함)는 중대 오류는 B와 같았으나 **누락 9 vs 2, 잘못된 귀속 1 vs 0, 무수정 수용 2/6 vs 3/6, 재입력 2 vs 1, 저장까지 추정 시간 218.9초 vs 168.0초**로 나빠졌다. 사전 결정 규칙("중대 오류+누락 악화 없음, 수용률 또는 부담 지표 개선")을 충족하지 못하므로 **C4(근거 연결 체크리스트 위임)는 채택하지 않고 현행을 유지한다**. 후보 C4 코드·프롬프트·테스트·타입 변경은 최종 커밋에서 되돌렸다.
- C1/C2(정상 행 보존, 수리 범위 보존)는 결정론 테스트·고정 응답 재생으로 검증한 안전 수정이므로 유지한다.
- 한계: 6사건 소규모 합성 표본, 제작·채점 모델군 공유, UI 클릭·저장/재열기 실측 없음, 저장까지 시간은 사전 정의 상호작용 비용 모델이다. 기존 12건은 새 비교에서 제외하고 회귀 전용으로 남겼다.

## 9. 결정 요약과 남은 항목

- **채택(결정론 테스트·고정 응답 재생 검증)**: R25/R26(V1 인용 절 문맥·행별 삭제·대상 행 결속), R32/R33/R34(수리 범위 보존·중복 키/비대상 행/보조 필드 보존).
- **미채택(현행 유지, 사전 결정 규칙 미충족)**: R09/R17/R18/R20/R21의 미상 사실에 대한 근거 연결 LLM 위임(후보 C4). 블라인드 비교에서 누락·재입력·수용률이 악화되어 제품에서 되돌림.
- **보류(현행 유지)**: R35/R36/R28(조치·종료일 근거 인용 수용은 의미 결속 검증이 없어 위험), R03 검사 임계값 기관 설정화, R04 folded 스팬의 프롬프트 보존, R08 쌍별 절 필터 개선, R12 대체원인 해석의 완전 위임, R15 자동 SAE 상향의 확인 절차, R16 의견 중대 표기 자동 삭제, R24 자동 등급 동기화, R37 교체약 행 삭제, R39 구어체 임상 치환 제거, R40 브랜드 목록 일반화.
- **유지**: 공식 점수표·화이트리스트·합산·잠금, 시간 역전·수치/날짜 창작·인용 감사, 확인 전용 제안, KOPS 약어, PHI/저장 안전, RuleCompiler Tier 1 필터, 문체 편집의 재평가 금지.
- **미검증**: 2절 말미의 항목과 8.4절 한계.
