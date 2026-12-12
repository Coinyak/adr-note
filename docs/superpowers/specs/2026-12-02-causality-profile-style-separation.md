# ADR Note 인과성 계산 · 평가 방식 저장/적용 · 표현/근거 분리 설계 (1·2단계)

- **작성일**: 2026-12-02
- **기준 버전**: v0.1.11 (`f1a2b49`)
- **범위**: 1단계(임상 계산·입력·평가 방식·파싱 결함 수정) 및 2단계(표현만 다듬기 vs 근거 재평가 분리, 규칙 직접 수정·범위 선택·미리보기·되돌리기) 통합 설계. (3단계 후보는 수정 diff 기반 AI 규칙 자동 제안과 Promptfoo 회귀 하네스 도입 여부를 2단계 검증 후 결정한다.)

> 모든 예시와 검증 사례에는 합성 데이터만 사용하며, 실제 환자 정보(PHI), EMR 원문, API 키를 포함하지 않는다.

---

## 1. 배경과 핵심 원칙

1. **문체/분량 수정과 임상 근거 재평가의 분리**:
   - 어미나 문장 수만 바꿀 때 전체 리뷰(`runReview`)를 다시 실행하면 표, 약물별 인과성 등급, 불확실성 표현까지 모델 변동성에 의해 흔들릴 수 있다.
   - 따라서 **1단계**에서 먼저 임상 계산·입력 전달·프로필 저장/적용·파서/로컬 요약 결함을 바로잡고, **2단계**에서 `표현만 다듬기`와 `근거 다시 평가하기`를 실행 경로와 UI 수준에서 완전히 분리한다.
2. **임상 객관성 유지**:
   - 특정 사례에서 고친 인과성 등급을 다음 환자에게 자동 적용하거나 학습하지 않는다([보류 메모](../../development-wiki/roadmap-memo.md)).
   - 규칙으로 저장하는 대상은 **표현 규칙**(어미·문장 수·분량·줄바꿈 등)과 평가 방식의 **검토 질문·기준(`criteria`)**에 한정한다.

---

## 2. 1단계 설계 (임상 계산 · 입력 · 프로필 · 파서)

### 2-1. 중단(Dechallenge)과 호전(Improvement) 3상태 분리 및 Rust/TS 점수 일치
- **문제**: 기존 [evalChecklist.ts](../../../src/domain/evalChecklist.ts)는 약물 중단(`투여중지`/`용량감소` 등)만 확인되면 이상반응 회복 여부(`outcome`)가 `'모름'`이거나 비어 있어도 `dechallengeImproved: true`로 처리해 WHO-UMC `Probable`, 한국형 `+3`, Naranjo `+1`을 부여했다. 또한 TS 로컬 대체 계산([App.tsx](../../../src/App.tsx)의 `evaluateFactsLocalFallback`)이 `dechallengeImproved === false`일 때 한국형 `-2`점을 반영하지 않았다.
- **설계**:
  1. `deriveDechallengeImproved(hasStopped, outcome, detail)`를 3상태(`true | false | null`)로 분리한다.
     - `hasStopped === false` → `null`
     - `outcome`이 `'모름'`·`'미상'`·`'불명'`·`'알 수 없음'` 등 명시적 미상 → 반드시 `null` (`false`로 내리지 않음)
     - `outcome`이 `'회복됨'`·`'회복중'`·`'호전'`(부정어 제외) → `true`
     - `outcome`이 `'회복되지 않음'`·`'미회복'`·`'호전 없음'`·`'지속'`·`'악화'` → `false`
     - `outcome`이 `'후유증 남음'`·`'사망'` → `null`
     - `outcome`이 빈 문자열일 때는 `detail`의 중단 후 호전/비호전/미상 문구만 보수적으로 판별하고, 근거가 없으면 `null`을 반환한다.
  2. `action === '알 수 없음'`일 때는 본문의 일반 `'중단'` 단어만으로 `hasStopped = true`를 추정하지 않는다.
  3. `evaluateFactsLocalFallback`을 [evalChecklist.ts](../../../src/domain/evalChecklist.ts)로 단일화하고 `buildDefaultKorItems` / `buildDefaultNaranjoItems` 합계를 그대로 사용해 Rust [causality.rs](../../../src-tauri/src/clinical/causality.rs)와 100% 일치시킨다(`dechallengeImproved === false` → 한국형 `-2`, `null` → `0`, `true` → `+3`; WHO-UMC는 `true`일 때만 `Probable` 이상 가능, `false`/`null`은 `Possible`).
  4. WHO-UMC 세부 항목(`buildDefaultWhoChecks`)에서도 `dechallengeImproved === false`이면 `['no', '투여 중단 후 호전 없음 확인']`으로 표시한다.

### 2-2. 리뷰 입력 12,000자 통일, 단일 전송, 절단 범위 안내
- **문제**: [chatPrompt.ts](../../../src/utils/chatPrompt.ts)에서 `scope === 'review'`의 본문이 1,800자로 잘려 채팅 리뷰에서 후반부(퇴원요약 등)가 누락되었고, 버튼 리뷰(`runReview`)는 `userPrompt`에 `detail` 전체를 한 번 더 붙여 본문이 중복 전송되었다.
- **설계**:
  - `MAX_PROMPT_DETAIL_CHARS = 12000` 상수로 쓰기·첨삭·리뷰(`caseBlock`)의 본문/EMR 원문 상한을 12,000자로 통일한다.
  - 버튼 리뷰의 기본 `userPrompt`에서는 본문 중복 첨부를 제거하고 짧은 지시문만 보내, 채팅 리뷰와 버튼 리뷰가 **동일한 본문을 1회만** 전송하도록 맞춘다.
  - 본문(또는 포함되는 `rawEmr`)이 12,000자를 넘으면 프롬프트와 사용자 진행/결과 안내에 생략된 문자 범위(예: `12,001~14,500자(2,500자) 생략`)를 명시한다.

### 2-3. 평가 방식 ‘저장만’ vs ‘저장 후 적용’ 분리 및 기준 스냅샷 격리
- **문제**:
  - `수정 저장` 시 `evaluationProfiles`만 갱신되어 `ending`·`evalTools`는 이전 값이 남는데, `chatPrompt.ts`는 `activeEvaluationProfileId`로 저장된 `criteria`를 직접 읽어 새 기준과 옛 어미가 섞였다.
  - 편집창의 `적용` 버튼은 `profileId: null`을 넘겨 활성 평가 방식 연결을 끊고 `criteria`를 잃어버렸다.
- **설계**:
  - `ReportConfig`에 현재 적용 중인 기준 스냅샷 `activeEvaluationCriteria`와 `activeEvaluationProfileName`을 둔다.
  - 편집 섹션(`기존 방식 수정`)의 버튼을 **`저장만`**과 **`저장 후 적용`**으로 명확히 구분한다.
    - **`저장만`**: `evaluationProfiles` 목록만 갱신한다. 현재 적용 중인 `policy`, `activeEvaluationCriteria`, `activeEvaluationProfileName`, `ending`, `evalTools`, `opinionParts`, 현재 문서 텍스트·평가는 전혀 바꾸지 않는다. 목록 카드에 `적용 중`과 함께 `수정됨 · 미적용` 배지를 표시할 수 있다.
    - **`저장 후 적용`**: 편집 내용을 프로필에 저장한 뒤 `profileId`를 유지한 채 `policy`, `activeEvaluationCriteria`, `activeEvaluationProfileName`, `ending`, `evalTools`, `opinionParts`를 한 번에 적용하고 문서를 재계산한다.
    - 목록의 **`적용`** 버튼도 `profileId`, `profileName`, `criteria`를 함께 넘겨 동일 경로로 동기화한다.

### 2-4. 로컬 검토의견 ‘핵심만’ 판정 문장 보존 및 코드 펜스 복구
- **문제**: [ruleEngine.ts](../../../src/utils/ruleEngine.ts)의 `shortSummary`가 `segs.slice(0, 2)`로 앞 2문장만 남겨 마지막 인과성 등급 문장을 잘랐다. 또한 [adrUpdate.ts](../../../src/domain/adrUpdate.ts)의 `parseAdrUpdateResponse`가 닫는 펜스(```` ``` ````) 오타 시 유효한 JSON 전체를 버렸다.
- **설계**:
  - `shortSummary`가 활성화되고 문장 조각이 3개 이상이면 첫 문장과 마지막(판정) 문장(`[segs[0], segs[segs.length - 1]]`)을 유지한다.
  - `parseAdrUpdateResponse`는 정규 펜스 매칭 실패 시 여는 펜스(```` ```adr-update ```` / ```` ```json ````) 뒤 첫 `{`부터 문자열·이스케이프 상태를 추적하는 균형 중괄호 스캐너로 JSON을 복구한다.

---

## 3. 2단계 설계 (표현만 다듬기 vs 근거 재평가 분리 · 규칙 직접 수정/적용)

### 3-1. 두 작업 경로의 엄격한 분리
| 구분 | 표현만 다듬기 (Style-Only Polish) | 근거 다시 평가하기 (Full Review) |
| --- | --- | --- |
| 목적 | 문체, 어미, 문장 수, 분량, 날짜/시각 줄바꿈 정리 | 표 추출/수정, 문헌 조회, 인과성 판정, 검토의견 전체 검토 |
| 수정 허용 대상 | `opinion`(또는 규칙 대상 텍스트) 표현만 | `adrRows`, `suspectRows`, `concomRows`, `evalSummary`, `pairEvals`, `opinion`, `evidence` |
| 표 · 등급 · 근거 | **불변(Immutable)** — 로컬 계산 및 표 재호출 없음 | AI + 로컬 규칙 + 문헌 조회로 재평가 |
| 결정적 규칙 검사 | 줄바꿈·글자 수·문장 수 상한은 로컬 검증/경고 우선 | AI 지시에 포함 |
| 불변성 가드 | 표·등급과 무관하게 `opinion` 내 기존 등급(`Possible`/`Certain` 등) 승격·강등, 불확실성(`미상`, `확인 불가`, `배제하기 어렵`) 삭제, 근거 없는 단정 추가 시 적용 차단/경고 | 해당 없음 (근거 자체를 재평가) |

### 3-2. 규칙 직접 수정 · 범위 선택 · 변경 전후 미리보기 · 되돌리기 UI 흐름
1. **진입점**: 섹션 `4. 검토의견` 영역에서 사용자가 검토의견을 직접 수정하거나 인라인 `표현만 다듬기 · 규칙 저장` 도구를 연다(설정 모달 왕복 없이 같은 문서 화면에서 동작).
2. **규칙 입력과 범위 선택**:
   - 사용자가 원하는 표현 규칙(예: `"검토의견의 마지막 문장을 '평가합니다.'로 끝냅니다."`)을 직접 적거나 편집한다.
   - 적용 범위를 선택한다:
     - **이번 문서만**: 해당 문서의 `reportScopedRules`에만 임시 저장
     - **현재 평가 방식**: `EvaluationProfile.styleRules`에 저장(저장만/저장 후 적용 원칙 준수)
     - **모든 문서**: `ReportConfig.customRules`에 공통 규칙으로 저장
3. **변경 전후 미리보기 & 불변성 검증**:
   - 전체 리뷰(`runReview`)를 다시 돌리지 않고, 고정된 현재 표·쌍별 등급·불확실성 목록을 컨텍스트로 삼아 `opinion`만 재작성한 **변경 전 vs 변경 후** 비교 뷰를 보여준다.
   - 불변성 검사(약물별 등급 유지, `미상`/불확실성 표현 유지, 문장 수·글자 수 확인) 통과 여부를 함께 표시한다.
4. **적용 및 1클릭 되돌리기**:
   - `적용`을 누르면 `opinion`과 선택한 범위의 규칙을 반영하고, 직전 `opinion`과 직전 규칙 스냅샷을 undo 버퍼에 보관해 바로 `되돌리기`로 원복할 수 있게 한다.

### 3-3. 2단계 검증 시나리오 및 3단계 확장 방향
- **2단계 검증**: 합성 사례(오구멘틴/록소프로펜/세파졸린)에서 어미·문장 수 규칙만 바꿨을 때 ① 전체 리뷰 미호출, ② 표·쌍별 등급·불확실성(`미상`, 대체원인 배제 한계) 보존, ③ 범위별 저장 및 되돌리기 동작을 Vitest로 검증한다.

---

## 4. 3단계 설계 (수정 차이 기반 규칙 후보 제안 + Promptfoo/합성 사례 회귀 평가)

### 4-1. 수정 차이 기반 규칙 후보 제안 (`src/utils/ruleSuggestion.ts`)
- **원칙**: 과거 환자의 인과성 등급을 다음 환자에게 자동 학습·고정하지 않으며([roadmap-memo.md](../../development-wiki/roadmap-memo.md)), 일반화 가능한 **표현 규칙(`style`)** 과 **평가 확인 질문(`criteria`)** 후보만 추출한다.
- **결정론적 + 온디맨드 AI 2계층 추출**:
  - `이 표현을 규칙으로 저장`을 누르면 먼저 `extractDeterministicRuleSuggestions`가 종결 어미, 문장 수, 분량 상한, 줄바꿈, 동시 중단/재투여/호전 미상 구분 질문 후보를 로컬에서 즉시 생성해 칩으로 띄운다.
  - 사용자가 원할 때만 `AI로 규칙 후보 제안`을 눌러 `buildRuleSuggestionPrompt` → `parseRuleSuggestionsResponse`로 추가 후보를 받는다.
- **안전 필터(`isUnsafeGradeLockRule`, `filterUnsafeRuleSuggestions`)**:
  - 특정 약물·증상에 `Certain`/`Probable`/`확실함`/`상당함` 등 인과성 등급을 항상/고정 판정하라는 규칙, 환자명·등록번호·구체적 날짜가 포함된 규칙은 자동 차단한다.
- **저장 및 1클릭 되돌리기**:
  - `style` 후보는 `이번 문서만` / `현재 평가 방식(styleRules)` / `모든 문서(customRules)`에, `criteria` 후보는 `현재 평가 방식(EvaluationProfile.criteria + activeEvaluationCriteria)` 또는 `모든 문서`에 저장하고 `되돌리기`로 검토의견과 규칙을 함께 원복한다.

### 4-2. Promptfoo + 합성 회귀 평가 하네스 (`evals/`)
- **합성 픽스처([synthetic-cases.json](../../../evals/fixtures/synthetic-cases.json))**: 실제 PHI·EMR·API 키 없이 두 불변식을 검증한다.
  - **불변식 1 (`assertStyleInvariance`)**: 어투·문장 수 규칙 적용 시 임상 사실, 약물별 등급, 불확실성(`미상`/`미시행`)이 유지되는지(및 등급 승격/불확실성 삭제 음수 사례를 차단하는지) 확인한다.
  - **불변식 2 (`assertEvidenceSensitivity`)**: `중단 후 호전 미상`, `중단 후 호전 없음`, `재투여 양성(재발)`에 따라 로컬 계산(`deriveClinicalFacts` · `evaluateFactsLocalFallback`)과 모델 판정이 적절히 이동하는지 확인한다.
- **실행 경로**: API 키 없는 로컬·CI 회귀는 `npm test -- src/__tests__/evalHarness.test.ts`로 실행하고, 실모델 점검은 `npx promptfoo@latest eval -c evals/promptfoo.yaml`로 수동 실행한다.
