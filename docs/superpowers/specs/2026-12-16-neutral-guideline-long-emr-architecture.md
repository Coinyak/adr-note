# ADR Note 중립 가이드라인 · 비파괴 초장문 EMR · 추론/검증 분리 아키텍처 설계

- **작성일**: 2026-12-16
- **기준 버전**: v0.1.31 (`b0db40b`)
- **상태**: 설계 스펙 (Phase 0A~2 구현 기준선 · 앱 프롬프트나 임상 판단에 주입하지 않음)

> 모든 예시와 검증 사례에는 합성·추상 데이터만 사용하며, 실제 환자 정보(PHI), 외부 테스트 케이스 원문·검토본, API 키를 포함하지 않는다.

---

## 1. 핵심 교훈 메모 (실험·감사로 검증된 6대 설계 원칙)

블랙박스 실사용 비교, 레드팀/블루팀 코드베이스 전수 감사, 프롬프트·규칙 없이 EMR 원문만으로 수행한 블라인드 WHO-UMC 평가 대조, 장문 임상 NLP·약물감시 문헌 조사를 종합해 도출한 핵심 교훈이다.

1. **교훈 1 — "족쇄(Cage)"가 아닌 "외골격(Exoskeleton)"으로 설계하라**
   - 현재 코드에서는 취약한 정규식으로 사전 추측한 인과성 값을 `"이 값과 반대로 서술하지 말 것"`으로 LLM에 강제 앵커링한다. 그 결과 현대 LLM이 원문 문맥으로 충분히 해독할 수 있는 고차원 임상 단서(지질·검사치 추이를 통한 복약 순응도 추론, 정규 오더 미투약 표기와 간호일지 투약 중 기록의 맥락, 동시 지속 투여 수액의 내부 대조군 역할, 오타 문맥 해석, 반복 중단과 노세보 효과 감별 등)까지 규칙 엔진의 보수적 오판에 묶여 망가진다.
   - 앞으로 **규칙 엔진은 LLM의 추론을 입막음하는 사전 족쇄가 아니라, 사후 독립 검증기(Independent Verifier)**로 동작해야 한다. 둘의 판정이 다르면 일괄 덮어쓰기 대신 **LLM 추론(근거 스팬)과 공식 규칙 산출(미충족 기준)을 병렬로 띄워 평가자가 확정**하게 한다.
2. **교훈 2 — 임상 추론 패스와 구조화·스타일 패스를 분리하라 (Prompt De-bloating)**
   - 단일 프롬프트에 수백 줄 시스템 지시, 15개 필드 Giant JSON 스키마, 스타일 제약, 사전 규칙 복종 지시를 한꺼번에 넣으면 LLM의 주의력이 형식 맞추기에 소진되어 원문 말미의 핵심 경과를 놓치거나, 경량(Flash급) 모델에서 표와 본문 서술이 정면 모순되는 현상이 발생한다.
   - **Step A(순수 임상 추출·추론 + 원문 스팬 인용)**와 **Step C(선조회 공식 문헌·규칙 검증·사용자 스타일 기반 검토의견 합성)**를 분리해 지능과 일관성을 동시에 확보한다.
3. **교훈 3 — 평가 시 공식 가이드라인 최우선(Tier 1) & 주관 비하드코딩(Zero Hardcoded Subjectivity)**
   - 특정 실무 스타일("타과 경과·음성 ROS 삭제", "검토의견 2~4문장 300자 고정", "미평가 설명 생략", "외래 발현일 미상 시 `Possible` 일괄 완화")을 앱 코어에 하드코딩하면 WHO-UMC·ICH E2B(R3)·법정 SAE 기준을 위반하고 평가 편향을 고착화한다.
   - 코어는 **공식 가이드라인 원형 구현과 원문 사실 보존(Tier 1)**만 소유하고, 무엇을 덜어낼지·분량·줄바꿈·말투·표시 항목은 **사용자 설정 계층(Tier 3: 쓰기 설정 · 평가 방식 · 공통/임시 규칙)**에 100% 위임한다.
4. **교훈 4 — 10× 초장문 EMR(80K~200K+자) 비파괴적 보존 및 가역적 복구**
   - 수십 페이지 EMR을 페이지별·단계별로 손실 요약해 원문을 덮어쓰면, 뒤늦게 "그 타과 약물·과거 알레르기·투약 상충 기록이 필요했는데" 하고 깨달아도 원문으로 되돌아갈 수 없다.
   - 원문은 불변 저장소에 100% 보존하고, 보고서는 **가역적 뷰(`Active / Flagged / Folded`) + FTS5/구조 트리 기반 온디맨드 재조회(`On-Demand Re-pull`)**로 운용한다.
5. **교훈 5 — 생(Raw) LLM의 한계 = ADR Note의 본질적 가치**
   - 프롬프트 없는 최상위 LLM도 실시간 식약처·OpenFDA·PubMed·MedDRA 검증 부재, 경계 사례의 재현 가능한 공식 척도 점수표·감사 추적 부재, 100K~200K자 초장문에서의 중간 누락과 원문 오프셋 역추적 부재, 오프라인 PHI 비식별화 부재, 경량·사내 모델에서의 높은 오류율이라는 한계가 있다. ADR Note는 **추론을 억누르지 않으면서 이 5가지 공백을 구조적으로 채워주는 플랫폼**이어야 한다.
6. **교훈 6 — v0.1.31 코드베이스 실측 결함 체크리스트**
   - **설정 충돌·편향**:
     - `A4 AI 작성`([a4Writing.ts](../../../src/utils/a4Writing.ts))이 `WritingSettings`만 읽고 `평가 방식·공통 규칙·임시 규칙`을 무시하며, 반대로 채팅 쓰기·첨삭([chatPrompt.ts](../../../src/utils/chatPrompt.ts))은 `WritingSettings`를 무시하는 이원화.
     - [chatPrompt.ts](../../../src/utils/chatPrompt.ts#L459-L551)가 `reportConfig.evalTools`와 `reportConfig.opinionParts`를 읽지 않고 CTCAE 미평가 서술·3종 척도를 무조건 강제(로컬 생성기 [ruleEngine.ts](../../../src/utils/ruleEngine.ts#L181-L250)와 이중 잣대).
     - [ruleApplication.ts](../../../src/utils/ruleApplication.ts#L167-L198)에서 `caseRules`(임시 규칙)가 `profile`과 동일 우선순위(`priority: 2`)로 묶이고, `profile.criteria`는 `getUnsafeRuleReason` 안전 필터를 우회.
     - [chatPrompt.ts](../../../src/utils/chatPrompt.ts#L510)의 "판정 도구 약어 없이" 코어 하드코딩이 후처리 동기화([evalChecklistOpinion.ts](../../../src/domain/evalChecklistOpinion.ts#L112-L182))의 `WHO-UMC`/`한국형`/`Naranjo` 접두사 탐색을 스스로 무력화.
   - **가이드라인 구현 결함**:
     - [evalChecklist.ts](../../../src/domain/evalChecklist.ts#L405-L408) 및 `L600-601`, `L638`이 `outcome === '알 수 없음'`이라는 이유만으로 서술 시간관계 검사까지 건너뛰고 `temporalOk = null`로 강제 강등(`outcome`과 시간 선후관계의 억지 결합).
     - [causality.rs](../../../src-tauri/src/clinical/causality.rs#L243-L264)와 [evalChecklist.ts](../../../src/domain/evalChecklist.ts#L1468-L1485)에 WHO-UMC `Conditional/Unclassified` 분기 누락.
     - [causality.rs](../../../src-tauri/src/clinical/causality.rs#L150-L166)에서 `temporal_ok == None`일 때 Naranjo·한국형 `0점(모름)` 계산과 사용자가 수동 잠금(`locked`)한 문항까지 무시하고 일괄 `Unassessable`로 덮어씀.
     - 코어 내 데모 사례 분기([evalChecklist.ts](../../../src/domain/evalChecklist.ts#L915-L946)), `strict && delayed_after_stop` 일괄 감점([causality.rs](../../../src-tauri/src/clinical/causality.rs#L254)), 1차 주입반응 편향(`first_dose_irr`) 잔존.
   - **비가역 축약·Split-Brain**:
     - [A4Workspace.tsx](../../../src/components/A4Workspace.tsx) 본문에 직접 붙여넣고 `AI 작성`을 적용할 때 `rawEmr`이 비어 있고 [applyA4WritingDraft](../../../src/utils/a4Writing.ts#L112-L126)가 `originalDetail`까지 축약본으로 덮어써 원문 영구 유실.
     - [emrExtract.ts](../../../src/utils/emrExtract.ts)가 단일 병원 외래 포맷에 종속되고, `Assessment(A])` 섹션 전체 누락, 혈압 블록 무조건 삭제, 접두사 일치 기반 과거 소견 무음 탈락, 미래 예정 오더 필터 미구현.
     - [chatPrompt.ts](../../../src/utils/chatPrompt.ts#L385-L391)와 [evalChecklist.ts](../../../src/domain/evalChecklist.ts#L570-L676)가 본문이 채워지면 `rawEmr`을 무시해 리뷰 AI·규칙 엔진과 후처리 가드레일 간 Split-Brain 발생.
   - **10× 스케일 붕괴**:
     - [proofreadingRun.ts](../../../src/workspace/proofreadingRun.ts#L45-L47) + `chatPrompt.ts`에서 `rawEmr`과 `detail`을 `systemPrompt`·`userPrompt`에 2~3중 중복 전송.
     - [cli_stdin.rs](../../../src-tauri/src/llm/cli_stdin.rs#L11-L23) Windows 네이티브 `ClaudeCli`/`GeminiCli` `argv` 32KB 상한 크래시, [providers.rs](../../../src-tauri/src/llm/request/providers.rs#L152-L174) Ollama `num_ctx` 무상한 OOM.
     - [clarification.ts](../../../src/workspace/clarification.ts#L138-L145)의 `O(N^2)` 문장 diff 프리징, [useCaseWorkspace.ts](../../../src/workspace/useCaseWorkspace.ts#L118-L142) 체크포인트별 거대 `rawEmr` 중복 저장, [phi.rs](../../../src-tauri/src/clinical/phi.rs) 다중 패스 가명 토큰 불일치.
   - **검증·실사용 결함**:
     - [clinicalInvariants.ts](../../../src/utils/clinicalInvariants.ts#L219-L231) 분석물명·수치 독립 검사 우회, [dateGaps.ts](../../../src/utils/dateGaps.ts#L171-L185) 다중 쌍 시간 역전 미탐, `concomRows` 시간 역전 검증 부재.
     - 식약처 단일제 대신 복합제 오매칭 및 `&nbsp;` HTML 엔티티 노출([lookup.rs](../../../src-tauri/src/lit/lookup.rs) / [mod.rs](../../../src-tauri/src/lit/mod.rs)), Antigravity `--effort` 미지원 모델 호출 오류, Windows CLI 콘솔 팝업, `② 첨삭 > 정리본 적용` 무응답, `AI 작성 실패` 배지 오표시.

---

## 2. 공신력 있는 논문 · 오픈소스 기반 기술 채택 기준

1M 토큰 컨텍스트 모델이라도 장문 입력을 통째로 한 번에 처리하면 구조적으로 정확도가 떨어진다. 본 설계는 검증된 연구와 오픈소스 패러다임을 ADR Note의 **로컬-우선(PHI 안전)** 데스크톱 환경(Rust + SQLite)에 맞게 번역해 채택한다.

| 분류 | 공신력 있는 연구 / 오픈소스 | 핵심 메커니즘 | ADR Note 채택 방식 |
| --- | --- | --- | --- |
| **장문 한계 실증** | **Lost in the Middle** *(Liu et al., TACL 2024)* · **Context Rot** *(Chroma Research)* · **Longitudinal Clinical Summarization** *(arXiv Jan 2025)* | 입력 길이 증가 시 중간부 정보 망각(U자 곡선), 규칙 준수력 비선형 하락, 시간 선후 추론 실패 | 10× EMR 단일 대형 프롬프트(15필드 JSON) 폐기, 청크 분류 + 추론/표현 분리 + 결정론적 시간/스팬 검증 도입 |
| **출처 매핑 추출** | **LangExtract** *(Google, Apache-2.0)* | 추출 엔티티를 원문의 정확한 문자 오프셋(`char_start..end`)에 매핑 및 다중 패스 추출 | 모든 표 행·문단에 `spanId` 근거 부착, 클릭 시 원문 오프셋 점프 및 환각 검증 |
| **비파괴 구조 탐색** | **PageIndex** *(VectifyAI, MIT)* · **RAPTOR** *(ICLR 2024)* · **Contextual Retrieval** *(Anthropic, 2024)* | 원문 리프 청크를 삭제하지 않고 목차 트리(TOC)·문맥 프리앰블·희소/전문 검색으로 탐색 | 외부 벡터 DB 없이 SQLite `emr_spans` 트리 + `FTS5 trigram` 인덱스로 접힌 원문 즉시 탐색·복구 |
| **에이전트형 장문 처리** | **Recursive Language Models (RLMs)** *(arXiv 2025/2026)* | 초장문 원문을 프롬프트 밖의 외부 환경으로 두고 필요한 조각만 프로그래밍 방식으로 검색·분해 호출 | 로컬 SQLite 원문 풀을 외부 환경으로 두고 채팅/리뷰 질문 시 `On-Demand Re-pull`로 필요 스팬만 주입 |
| **임상 문맥 태깅** | **medspaCy / ConText / NegEx** *(Wendy Chapman et al., 오픈소스)* | LLM 호출 전 결정론적으로 부정(`negated`), 과거력(`historical`), 가정/예정(`uncertain`/`scheduled`), 경험자(`family`) 태깅 | Rust 로컬 태거(`context_tagger.rs`)로 음성 ROS·과거력·예정 오더·MAR 미투약(`X`)을 0토큰으로 사전 태깅 |
| **환각 검증·교정** | **Chain-of-Verification (CoVe)** *(Meta AI, ACL 2024)* · **OpenFActScore** · **Med-HEAL** *(2026)* · **CREOLA** *(Nature Sci Rep 2025)* | 초안/추출 결과를 독립 검증 질문·원자 사실로 분해해 원문 스팬 대조(Self-Critique) 후 불일치 항목만 국소 수리 | 추출 직후 결정론적 6종 검증기(V1~V6) 실행 및 위반 항목만 1회 `Targeted Repair` 호출 |
| **약물감시 표준** | **WHO-UMC** · **ICH E2B(R3)** (`E.i.4` Null Flavor `UNK`/`ASKU`, `G.k.9.i`, `H.1`/`H.4`) | 결측 발현일은 임의 추정·완화 대신 Null Flavor와 공식 범주(`Conditional`/`Unassessable`)로 구분하고 인간 전문가가 최종 확정 | Tier 1 가이드라인 불변 계층, 민감도(What-If) 안내, 수동 잠금(`locked`) 존중 |

> **로컬-우선(PHI 안전) 원칙**: ADR Note는 의료 데이터를 다루므로 외부 클라우드 벡터 DB나 외부 임베딩 API에 의존하지 않는다. 모든 원문 인덱싱·구조 트리·전문 검색(`FTS5 trigram`)·임상 문맥 태깅은 사용자 PC의 Rust + SQLite 안에서 0 클라우드 전송으로 완료한다.

---

## 3. 3-계층 중립 거버넌스 아키텍처 (Tier 1 / Tier 2 / Tier 3)

```text
+-----------------------------------------------------------------------------+
| TIER 1: 불변 공식 가이드라인 · 사실 · 안전 코어 (App Core / Immutable)         |
|  - 원문 사실 불변성 (Span Grounding, 수치/날짜/용량/부정/과거력/미투약 보존)    |
|  - 공식 평가 척도 원형 구현: WHO-UMC(6범주), 한국형 v2.0, Naranjo,            |
|    ICH E2B(R3) 쌍별 구조, NCI CTCAE v6.0, 법정 SAE 5기준                     |
|  - 결정론적 교차검증(V1~V6), 공식 문헌 인용 감사, 오프라인 PHI 마스킹          |
|  - 금지: 특정 평가자/기관의 문체·분량·추출범위·임의 등급 완화/가중치 하드코딩     |
+-----------------------------------------------------------------------------+
| TIER 2: 중립 평가 판단 보조 (Guideline-Faithful Advisory, No Bias)          |
|  - LLM 자유 추론 vs 공식 규칙 계산의 사후 독립 비교 (사전 강제 앵커링 폐기)     |
|  - 공식 기준 미충족 사유 명시 & 경계 사례 민감도(What-If) 매트릭스             |
|  - 구조화 확인 질문(Clarification Slots) & 사용자 수동 잠금(Locked) 존중       |
+-----------------------------------------------------------------------------+
| TIER 3: 사용자 표현 · 추출 주권 계층 (RuleCompiler / Zero Hardcode)          |
|  - 3개 직교 설정 축: [축 A 추출·정리] / [축 B 평가 관점·도구] / [축 C 표현·서식] |
|  - 단일 우선순위: Tier1 > 임시 규칙 > 평가 방식 프로필 > 쓰기 설정 > 공통 규칙   |
|  - 슬롯 컴파일: 사용자가 지정한 슬롯의 앱 기본 문구는 프롬프트에서 완전 제거      |
+-----------------------------------------------------------------------------+
```

### 3-1. Tier 1: 공식 가이드라인 정밀화 (주관 완화 없이 왜곡 제거)

1. **`TemporalEvidenceState` 정밀 모델링** ([causality.rs](../../../src-tauri/src/clinical/causality.rs), [clinical.ts](../../../src/services/tauri/clinical.ts), 하위 호환 optional 필드):
   ```ts
   export type TemporalEvidenceState =
     | 'plausible_dated'        // 투약 시작일 <= 발현일(또는 HH:MM) 명시 확인
     | 'plausible_narrative'    // 원문 스팬에 투여 후 발현 명시 (spanId 근거 필수)
     | 'plausible_window_only'  // 처방/투여 시작 이후 외래·추적에서 증상 확인, 정확한 발현일 미기재
     | 'contradictory'          // 투약 전 발현 명확 -> WHO-UMC Unlikely
     | 'missing_supplementable' // 추가 차트/질의로 확인 가능 -> WHO-UMC Conditional
     | 'missing_unverifiable';  // 타원 전언·기록 부재로 보완 불가 -> WHO-UMC Unassessable
   ```
   - `unknownOnsetOutcome` 억지 결합([evalChecklist.ts](../../../src/domain/evalChecklist.ts#L405-L408))을 제거해 **시간적 선후관계(`temporalOk`)와 최종 회복 결과(`outcome`)를 독립 변수로 복원**한다.
   - `missing_supplementable` → **WHO-UMC `Conditional/Unclassified (평가곤란)`** 범주를 복원한다.
   - `plausible_window_only`는 임의로 `Probable`로 승격하지 않고, 공식 기준에 따라 `Conditional` 또는 `Possible (발현일 미기재 한계 명시)` 후보와 **기준 충족 조건(What-If)**을 함께 제시한다.
2. **한국형 v2.0 & Naranjo 공식 0점 원칙 및 `locked` 최우선 존중**:
   - `temporal_ok == None`이어도 공식 알고리즘의 `모름(0점)` 합산 `rawScore`를 보존하고, `dataSufficiency: 'sufficient' | 'partial_temporal_gap' | 'insufficient'` 상태를 분리 표시한다.
   - 사용자가 특정 평가 문항을 수동 수정해 잠금(`locked: true`)한 경우, `insufficient_info`가 잠긴 문항 판정을 덮어쓰지 않도록 수정한다.
3. **코어 내 특정 사례·과잉 편향 제거 및 SSOT 단일화**:
   - `evalChecklist.ts`의 데모 ID 분기(`c1`)를 시드 데이터 영역으로 분리하고, `causality.rs`의 `strict && delayed_after_stop` 일괄 강등·특정 주입반응(`first_dose_irr`) 전용 하드코딩을 중립 원칙(확인 질문·감별 안내)으로 전환한다.
   - `causality.rs`와 `assessAiCausalityUpgrade`([clinicalInvariants.ts](../../../src/utils/clinicalInvariants.ts))가 동일한 판정 규칙(SSOT)을 공유하고, `reconcileOpinionCausality`([evalChecklistOpinion.ts](../../../src/domain/evalChecklistOpinion.ts))의 무조건 정규식 덮어쓰기를 **다중 쌍 매핑 기반 불일치 경고·선택 적용**으로 전환한다.

### 3-2. Tier 2: 사전 족쇄 폐기 → 사후 독립 비교 (Exoskeleton)

- 리뷰 AI 프롬프트에서 `"[규칙 엔진 사전 확인 — 이 값과 반대로 서술하지 말 것]"` 지시를 제거한다.
- **대신 LLM은 원문 스팬과 선조회 공식 문헌을 근거로 제약 없이 임상 추론**을 수행하고, 응답 직후 로컬 공식 규칙 엔진이 **독립 계산값과 미충족 기준(예: 발현일 미상, 대체원인 미배제, 전처치 마스킹 등)**을 산출한다.
- 둘의 등급이 일치하면 그대로 확정하고, 불일치하면 **비교 카드(`[LLM 추론 + 인용 스팬]` vs `[공식 규칙 계산 + 미충족 기준]` + 민감도 What-If)**를 제시해 평가자가 1클릭으로 선택·잠금하게 한다.

### 3-3. Tier 3: 단일 `RuleCompiler` & 직교 설정 주권

현재 분산된 `a4Writing.ts`, `chatPrompt.ts`, `ruleApplication.ts`의 규칙 조립을 **신규 도메인 모듈 `src/domain/governance/ruleCompiler.ts`**로 통합한다.

- **3개의 직교 설정 축**:
  - **축 A (`ExtractionPolicy`, `WritingSettings` 확장)**: 추출 범위(`core_adr_focused` | `balanced` | `comprehensive_raw`), 서식(`timeline` | `prose` | `emr_extract` | `custom`), 분량, 기본 접힘/표시 블록 정책. `A4 AI 작성`·`채팅 쓰기`·`② 첨삭(revisedDetail)` 3경로 모두에 일관 적용.
  - **축 B (`EvaluationCriteria`, `EvaluationProfile`)**: `evalTools`(WHO/한국형/Naranjo/CTCAE), `opinionParts` 6종(AI 리뷰 프롬프트에도 100% 반영), 평가 기준 및 확인 질문 관점.
  - **축 C (`PresentationRules`)**: 종결 어미, 문장/글자 수, 줄바꿈/개조식/줄글, 도구 약어 표기 여부, 특정 항목 본문 생략.
- **6단계 우선순위 & 슬롯 컴파일**:
  1. `P0` Tier 1 원문 사실 불변성 & PHI 안전
  2. `P1` Tier 1 공식 가이드라인 기준 & 교차검증 (등급 고정/사실 왜곡 지시 자동 차단)
  3. `P2` 이번 보고서 임시 규칙 (`caseRules` — 기존 `profile`과 동순위 버그 수정)
  4. `P3` 활성 평가 방식 프로필 (`EvaluationProfile`: `criteria` + `styleRules` + `opinionParts` + `ending`)
  5. `P4` 쓰기 설정 (`WritingSettings`: 추출 범위·서식·분량·추가 지시)
  6. `P5` 공통 작성 규칙 (`ReportConfig.customRules`) → `P6` 앱 기본 폴백
  - **슬롯 컴파일 원칙**: `structure`, `toneEnding`, `length`, `toolMention`, `opinionSections`, `extractionScope`, `languageStyle` 각 슬롯에 `P2~P5` 사용자 값이 존재하면, **해당 슬롯의 앱 기본 문구("줄글로 쓴다", "도구 약어 생략", "CTCAE 미평가 설명" 등)를 프롬프트에 아예 방출하지 않고 중복 주입도 제거**한다.
- **7축 충돌 탐지 확장**: 기존 2축(길이·어미)에서 `tone_ending`, `length_bound`, `format_layout`, `extraction_scope`, `terminology_lang`, `section_inclusion`, `tier1_safety` 7축으로 확장하고, **`profile.criteria`에도 `tier1_safety` 필터(등급 강제 고정 차단, 임상 확인 기준은 허용)**를 적용한다.

---

## 4. 10× 초장문 EMR 비파괴적 구조화 · 추출 · 복구 아키텍처

> 핵심 원칙: **원문은 불변 DB(`emr_sources`), 보고서는 가역적 뷰(Active / Flagged / Folded)**. 어떤 추출·정리도 원문 블록을 삭제하지 않는다.

### 4-1. SQLite 스키마 확장 (`src-tauri/src/storage/emr_store.rs`)

기존 `cases`, `causality_pairs`, `literature_cache`, `meddra_llt` 테이블을 유지하고 5개 테이블을 추가한다(`rusqlite` `bundled`의 FTS5 `trigram` 활용).

```sql
CREATE TABLE IF NOT EXISTS emr_sources (
    source_id     TEXT PRIMARY KEY,
    case_id       TEXT NOT NULL,
    raw_text      TEXT NOT NULL,
    char_len      INTEGER NOT NULL,
    doc_count     INTEGER NOT NULL,
    span_count    INTEGER NOT NULL,
    indexed_at    TEXT NOT NULL,
    parser_ver    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_emr_sources_case ON emr_sources(case_id);

CREATE TABLE IF NOT EXISTS emr_spans (
    span_id       TEXT NOT NULL,
    source_id     TEXT NOT NULL,
    case_id       TEXT NOT NULL,
    seq           INTEGER NOT NULL,
    parent_id     TEXT,
    node_level    INTEGER NOT NULL,
    doc_type      TEXT NOT NULL,
    event_date    TEXT,
    event_time    TEXT,
    dept          TEXT,
    section_kind  TEXT NOT NULL,
    char_start    INTEGER NOT NULL,
    char_end      INTEGER NOT NULL,
    line_start    INTEGER NOT NULL,
    line_end      INTEGER NOT NULL,
    raw_excerpt   TEXT NOT NULL,
    PRIMARY KEY (source_id, span_id)
);
CREATE INDEX IF NOT EXISTS idx_emr_spans_case_date ON emr_spans(case_id, event_date, seq);

CREATE TABLE IF NOT EXISTS emr_span_annotations (
    source_id     TEXT NOT NULL,
    span_id       TEXT NOT NULL,
    polarity      TEXT NOT NULL,
    temporality   TEXT NOT NULL,
    admin_status  TEXT,
    experiencer   TEXT NOT NULL,
    entities_json TEXT NOT NULL,
    risk_signals  TEXT NOT NULL,
    PRIMARY KEY (source_id, span_id)
);

CREATE VIRTUAL TABLE IF NOT EXISTS emr_spans_fts USING fts5(
    source_id UNINDEXED,
    span_id   UNINDEXED,
    case_id   UNINDEXED,
    dept,
    section_kind,
    raw_excerpt,
    tokenize = 'trigram'
);

CREATE TABLE IF NOT EXISTS emr_curation_state (
    case_id       TEXT NOT NULL,
    source_id     TEXT NOT NULL,
    span_id       TEXT NOT NULL,
    pool          TEXT NOT NULL,
    reason_code   TEXT NOT NULL,
    reason_label  TEXT NOT NULL,
    promoted_by   TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    PRIMARY KEY (case_id, source_id, span_id)
);
```

- `AdrCase` ([adr.ts](../../../src/types/adr.ts))에 하위 호환 optional 필드 `emrSourceId?: string`, `emrStats?: EmrIndexStats`를 추가한다.
- **`CaseCheckpoint.snapshot`** 저장 시 `emrSourceId`가 있으면 체크포인트마다 거대 `rawEmr` 문자열을 복제하지 않고 `emrSourceId`만 참조한다.
- [A4Workspace.tsx](../../../src/components/A4Workspace.tsx)에서 직접 EMR을 붙여넣고 `AI 작성`·`정리본 적용`을 실행할 때도 **직전 원문이 자동으로 `emr_sources` 및 `rawEmr`에 보존**되어 원문 증발을 막는다.

### 4-2. Rust 로컬 전처리기 & ConText/NegEx/MAR 태거 (`src-tauri/src/clinical/emr_index/`)

1. **`segmenter.rs` (범용 무손실 세그멘터 + PageIndex 목차 트리)**:
   - 외래경과·입원경과·초진·퇴원요약·응급실 기록·간호일지/MAR·협진 회신·시계열 검사표·정규/추가 오더 경계를 범용 파싱한다.
   - **무손실 불변식**: `concat(leaf_spans) === raw_text`. `Assessment(A])` 섹션이나 비날짜 Plan 줄도 절대 버리지 않는다.
   - 200K자 원문도 LLM 탐색용 2~3KB짜리 **PageIndex 계층 목차 트리**로 요약 가능하다.
2. **`context_tagger.rs` (0토큰 결정론적 임상 태거)**:
   - `polarity`: `affirmed | negated | uncertain | conditional` (한·영 음성 ROS `-`, `부인`, `배제`, `no`, `denies`, `r/o`).
   - `temporality`: `current | historical | scheduled_future | unknown` (`P]`, `PHx`, `s/p`, 과거 연도 vs `검사희망일`, `예약일`, `시행 예정`, 기준일 이후 미래 오더).
   - `admin_status`: `administered | not_administered | held | ordered_only | switched | discontinued` (MAR `X`/`Hold`/`DC` vs `HH:MM` 투약 완료 vs 실제 복용 기록 없는 외래 오더).
   - **`risk_signals` 자동 `Flagged` 승격**: 타과 신규·변경 처방약(`other_dept_rx`), 과거 약물 알레르기/아나필락시스력(`allergy_hx`), 참고치 이탈 이상 검사치 및 **이상 활력징후**(`abnormal_lab`/`abnormal_vital` — 정상 반복 혈압만 `Folded`), SAE 단서(`sae_cue`), 처방-MAR 불일치(`mar_conflict`)는 **절대 자동 폐기하지 않고 `Flagged` 풀에 보존**한다.

### 4-3. 비가역 축약 방지 워크플로우 ("Active + Flagged + Folded + Re-pull")

```mermaid
flowchart TD
    RAW["초장문 원문 EMR (80K~200K+자) -> emr_sources 불변 저장"] --> P0
    P0["Pass 0: 로컬 Rust 인덱서 (0 토큰 · PHI 안전): 무손실 스팬 분절 + PageIndex 트리 + FTS5 + ConText/MAR 태깅"] --> POOL
    POOL{"초기 비파괴 풀 분류 (삭제 없음)"}
    POOL -->|"핵심 이상반응 · 의심약 · 직접 경과"| ACT["Active 풀 (본문·표 합성 대상)"]
    POOL -->|"타과 신규약 · 과거 알레르기 · 이상치 · MAR 상충 · SAE 단서"| FLG["Flagged 풀 (검토 후보 · 1클릭 편입)"]
    POOL -->|"정상 반복 활력 · 음성 ROS · 서명 · 미래 예정 오더"| FLD["Folded 풀 (접힘 보관 · FTS5 검색 가능)"]
    ACT --> P1["Pass 1 (장문 12K자 초과 시): 태그 청크 병렬 분류 (CasePhiSession 가명 일관성 유지)"]
    FLG --> P1
    P1 --> P2["Pass 2: 추론/표현 분리 리뷰 (Step A 추출 -> V1~V3 -> Step B 문헌/규칙 -> Step C 합성 -> V4~V6)"]
    FLD -.->|"원문 풀 드로어 검색/1클릭 편입 또는 채팅·리뷰 FTS5 On-Demand Re-pull"| P2
```

- **다중 패스 PHI 세션 일관성 (`src-tauri/src/clinical/phi_session.rs`)**: `AppState`에 케이스 단위 메모리 전용 `CasePhiSession`을 두어 Pass 1 청크, Pass 2 합성, Pass 3 Re-pull, 채팅 간 동일한 `[PATIENT_n]`/`[REPORTER_n]` 가명 토큰 매핑을 유지한다(디스크 미저장, 케이스 종료 시 폐기).

---

## 5. 추론/표현 분리 파이프라인 & 6종 결정론적 교차검증(V1~V6)

기존 15개 필드를 한 번에 생성하는 Giant JSON 호출([chatPrompt.ts](../../../src/utils/chatPrompt.ts#L536))을 3단계로 분해해 **상위 모델의 지능을 해방하고 경량(Flash급) 모델의 오류를 차단**한다. (8,000자 이하 짧은 단일 사례는 Pass 1 청크 분류를 건너뛰는 패스트패스 적용.)

1. **Step A — 순수 임상 추출·추론 (자유 추론 + 소형 JSON + `evidenceSpans` 필수)**
   - 입력: `Active`(+선택된 `Flagged`) 태그 부착 스팬 + `ExtractionPolicy`.
   - 출력: `patient`, `adrRows`, `suspectRows`, `concomRows`, `clinicalReasoning`(원인·대체원인·MAR·중단 해석), `questions`. 모든 표 행에 `evidenceSpans: [{ spanId, quote }]`를 필수로 포함한다.
   - 직후 **V1 + V2 + V3** 실행. 치명 위반 항목만 지적해 **최대 1회 `Targeted Repair`** 호출.
2. **Step B — 공식 외부 근거 병렬 선조회 + 로컬 공식 규칙 계산 (0 LLM 호출)**
   - 검증된 표 기반으로 식약처(단일제·함량·성분 우선 매칭 + `&nbsp;` HTML 엔티티 디코딩)·OpenFDA·DailyMed·PubMed 병렬 조회, 로컬 MedDRA 매핑, `evaluate_causality_cmd`(WHO-UMC 6범주·한국형·Naranjo·CTCAE·SAE·민감도 What-If) 실행.
3. **Step C — 사용자 스타일 검토의견 합성 (`RuleCompiler` 적용)**
   - 입력: **검증 완료된 표 + 선조회 공식 문헌 + Tier 2 비교 컨텍스트 + `Active` 핵심 스팬 + `RuleCompiler` 출력(Tier 3)**. 2026-12-25 변경: Pass 1의 청크 요약을 시각순 사건표로 바꾸어 Step A와 Step C에 준다. 원문이 상한(`wholeSourceMaxCharsFor`: 클라우드 AI 60,000자, 로컬 Ollama 모델과 사용자 지정 서버 32,000자) 이하이면 사건표를 한 번에 만들고 Step C에 원문도 함께 준다. 더 길면 12,000자씩 나눠 사건을 찾고 Step C에는 재조회한 구간만 준다. 사건은 AI가 찾고 앱은 인용 확인과 정렬만 하며, 사건표로 등급을 바꾸지 않는다.
   - 직후 **V4 + V5 + V6** 실행.

| 검증기 | 검사 내용 | 위반 시 동작 |
| --- | --- | --- |
| **V1. Span & ConText Guard** | ① 인용 `spanId` 실존 ② `adrRows`가 `negated`/`historical` 스팬만 인용 ③ `suspectRows`/`concomRows`가 `not_administered`/`held`/`scheduled_future` 스팬을 실제 투약으로 승격 | 표 자동 반영 차단 + 원인 스팬 안내 배지 표시 |
| **V2. Full Temporal Guard** | ① `suspectRows`·`concomRows` 전체 × `adrRows` 날짜·시각(`HH:MM`) 비교 ② 다중 쌍 사례 시간 역전 탐지 ③ 발현 후 첫 투여 약물의 병용약 혼입 ④ 외래 `ordered_only` 처방일의 `endDate` 오추정 | 시간 역전 약물 격리 + 확인 질문 자동 생성 |
| **V3. Numeric & Formulation Guard** | ① **동일 스팬 내** 분석물명+수치 쌍 대조(주요 혈액·간·신·근육·활력징후 전 항목) ② 복합제 함량·제형 접미사 변조 검사 ③ 원문·답변 부재 날짜 창작 검사 | 수치/날짜/함량 변조 차단 + 1회 `Targeted Repair` 트리거 |
| **V4. Table ↔ Detail ↔ Opinion Parity** | ① `opinion` 언급 약물·중대성·결과와 표 일치 ② 다중 쌍 약물-반응 근접 매칭으로 `opinion` ↔ `pairEvals` 등급 불일치 검출 | 자동 덮어쓰기 대신 정확한 충돌 쌍·문장 하이라이트 |
| **V5. Tier 1 Guideline Audit** | ① 공식 기준 위반(시간 역전인데 `Possible` 이상, 호전 미상인데 `Probable` 등) 차단 ② LLM vs 규칙 엔진 불일치 시 민감도 비교 카드 생성 | Tier 1 위반 차단, 경계 해석 차이는 평가자 선택 카드로 표출 |
| **V6. Literature & Citation Audit** | ① 선조회 `evidence`에 없는 PMID/DOI/허가사항 창작 차단 ② `audit_citations_cmd` 실존·연도·약물 검증 | `확인됨 / 불일치 / 확인 불가 / 미존재` 배지 표시 |

---

## 6. 파일 크기 가드레일 전략 · JetBrains 활용 규칙 & PR 단위 로드맵

### 6-1. 파일 크기 가드레일 기준선 & 분리 원칙

[개발 중 검증](../../development-wiki/quality-workflow.md#파일-크기-가드레일)의 `scripts/file-size-guard.mjs` 규칙에 따라 **일반 상한 초과 파일은 단 1줄도 늘리지 않고 줄어든 크기를 다음 기준**으로 삼으며, 상한 임박 파일은 신규 책임을 형제 모듈(목표 450줄 이하, 일반 상한 TS/Rust 600줄·타입 800줄·테스트 800줄)로 분리한다.

| 상태 | 파일 | 현재 물리 줄 수 | 변경 전략 |
| --- | --- | ---: | --- |
| **래칫 잠금** *(증가 금지)* | `src/domain/evalChecklist.ts` | 1,508 | 신규 로직 추가 금지. `temporalFacts.ts` / `severityInference.ts` 등으로 순차 분리해 줄 수 축소 |
| **래칫 잠금** *(증가 금지)* | `src-tauri/src/clinical/phi.rs` | 1,543 | 기존 파일 증가 금지. `CasePhiSession`은 `src-tauri/src/clinical/phi_session.rs`로 분리 |
| **래칫 잠금** *(증가 금지)* | `src-tauri/src/lit/mod.rs` · `lookup.rs` | 1,299 · 654 | HTML 정제·식약처 단일제 매칭 보조 함수는 `src-tauri/src/lit/mfds_match.rs`로 분리해 감소 |
| **상한 임박** *(분리 필수)* | `src/types/adr.ts` | 778 | 타입 상한(800줄) 임박 → 신규 타입은 `src/types/governance.ts`, `src/types/emrIndex.ts`로 분리하고 re-export 최소화 |
| **상한 임박** *(분리 필수)* | `src/utils/chatPrompt.ts` | 550 | `RuleCompiler`·슬롯 컴파일·분해 파이프라인 프롬프트는 `src/domain/governance/ruleCompiler.ts`, `src/utils/promptStages.ts`로 분리 |
| **상한 임박** *(분리 필수)* | `src-tauri/src/llm/request/providers.rs` · `causality.rs` | 530 · 523 | `--effort` 분기·`num_ctx` 상한 헬퍼 분리, `TemporalEvidenceState` 보조 로직은 `causality_temporal.rs`로 분리 |
| **경고선 근접** | `src/workspace/useCaseWorkspace.ts` | 486 | `emrSourceId` 연동·체크포인트 경량화는 `src/workspace/emrSourceBridge.ts`로 분리 |

### 6-2. JetBrains 도구 활용 규칙

- 로컬에 설치된 WebStorm / `migrated-settings_jetbrains` MCP가 현재 세션에 연결된 경우, 각 Phase 리팩터링 전후에 다음 도구를 적극 사용한다:
  - 심볼·호출부 추적: `get_symbol_info`, `analyze_calls`, `search_symbol`
  - 안전한 파일·심볼 분리(파일 크기 축소 시): `rename_refactoring`, `apply_patch`, `optimize_imports`, `reformat_file`
  - 정적 진단 게이트: `get_file_problems`, `lint_files`
- MCP 서버가 미연결된 경우(예: WebStorm 미실행)에는 기존 저장소 검증 스크립트(`npm run verify -- frontend`, `npm run verify -- rust`)로 동일 정적 검사를 대체 실행한다.

### 6-3. PR 단위 단계별 로드맵 (Phase 0A → 0B → 0C → 1 → 2)

| Phase | 핵심 목표 | 주요 신설 모듈 (각 ≤500L) & 수정 경계 | 완료 기준 (DoD) |
| --- | --- | --- | --- |
| **Phase 0A**<br>*(기반·실사용 핫픽스)* | 10× 안전장치 + 실사용 즉시 버그 수정 | `src-tauri/src/lit/mfds_match.rs`(신규), `cli_stdin.rs`, `providers.rs`, `cli_progress.rs`, `proofreadingRun.ts`, `clarification.ts`, `A4Workspace.tsx`, `a4Writing.ts`, `chatPrompt.ts` | ① Windows CLI stdin·Ollama `num_ctx` 상한·`agy.exe` 무콘솔 팝업 억제<br>② 미지원 `--effort` 모델 분기·`AI 작성 실패` 배지 수정<br>③ 식약처 단일제 우선 매칭 + `&nbsp;` 디코딩<br>④ `proofreadingRun` 중복 전송 제거 + `A4Workspace` 직접 붙여넣기 원문(`rawEmr`) 보존 + `정리본 적용` 무응답 수정 + `O(N)` diff 경량화 |
| **Phase 0B**<br>*(Tier 3 중립 거버넌스)* | `RuleCompiler` 단일화 & 설정 충돌 해소 | `src/domain/governance/ruleCompiler.ts`(신규), `src/domain/governance/ruleConflicts.ts`(신규), `src/types/governance.ts`(신규), `ruleApplication.ts`, `a4Writing.ts`, `chatPrompt.ts`, `useProofreadingWorkflow.ts` | ① `caseRules > profile > writingSettings > customRules > fallback` 6단계 적용<br>② `evalTools`/`opinionParts` AI 리뷰 100% 반영<br>③ 코어 하드코딩 문구(줄글·약어생략·미평가강제)를 폴백 슬롯으로 내림<br>④ 7축 충돌 탐지 + `profile.criteria` 등급 고정 차단 |
| **Phase 0C**<br>*(Tier 1 가이드라인 & V2~V4)* | 공식 가이드라인 복원 + Exoskeleton 검증 | `src/domain/verification/crossVerify.ts`(신규), `src-tauri/src/clinical/causality_temporal.rs`(신규), `evalChecklist.ts`(분리 축소), `evalChecklistOpinion.ts`, `clinicalInvariants.ts`, `dateGaps.ts`, `reviewCausalityGuard.ts` | ① `unknownOnsetOutcome` 억지 결합 제거 + WHO-UMC `Conditional` 복원<br>② 한국형/Naranjo 0점 계산 & 수동 `locked` 존중<br>③ 사전 강제 앵커링 해제 → 사후 비교 카드 + What-If 민감도<br>④ 동일 스팬 수치 대조(V3)·다중 쌍 및 병용약 시간 역전(V2)·표↔의견 정합성(V4) 가동 |
| **Phase 1**<br>*(비파괴 원문 DB · 복구 UI · V1)* | 원문 무손실 인덱싱 & 가역적 복원 UI | `src-tauri/src/storage/emr_store.rs`(신규), `src-tauri/src/clinical/emr_index/`(`mod.rs`, `segmenter.rs`, `context_tagger.rs` 신규), `src/types/emrIndex.ts`(신규), `src/components/emr/EmrSourceDrawer.tsx`(신규), `src/utils/emrExtract.ts` | ① SQLite `emr_sources`/`emr_spans`/`emr_spans_fts`/`emr_curation_state` + 체크포인트 `rawEmr` 분리<br>② `concat(spans) === raw_text` 무손실 불변식 & ConText/MAR 태깅<br>③ `원문 풀 (활성/검토후보/접힘)` FTS5 검색 + 1클릭 편입/접기 + `[S0041]` 점프<br>④ `V1 Span & ConText Guard` 가동 |
| **Phase 2**<br>*(10× 다중 패스 · Re-pull)* | 초장문 분해 파이프라인 & 온디맨드 재조회 | `src-tauri/src/clinical/phi_session.rs`(신규), `src/workspace/ai/longEmrPipeline.ts`(신규), `src/workspace/ai/targetedRepair.ts`(신규), `src/workspace/ai/emrRepull.ts`(신규), `src/utils/promptStages.ts`(신규) | ① `CasePhiSession` 다중 패스 동일 가명 토큰 일관성<br>② >12K자 청크 Map + Step A/B/C 분해 리뷰 + 1회 `Targeted Repair`<br>③ 채팅·리뷰 FTS5/PageIndex `On-Demand Re-pull` 구현 |

---

## 7. 5대 설계 불변식 & 검증 기준

### 7-1. 5대 설계 불변식 (Design Invariants)
1. **Zero Data Loss**: `concat(emr_spans) === emr_sources.raw_text` — 어떤 추출·정리도 원문 블록을 삭제하지 않으며 `Active / Flagged / Folded` 뷰 상태만 전환한다.
2. **Tier 1 Supremacy**: 어떠한 사용자 규칙·프로필·AI 응답도 원문 사실, 공식 척도(WHO-UMC·한국형·Naranjo·CTCAE v6.0·SAE·E2B), PHI 안전을 침범할 수 없다.
3. **Zero Hardcoded Subjectivity**: 표현·분량·추출 범위·서식 기본값은 `RuleCompiler` 최하위 폴백 슬롯으로만 존재하며, 사용자 설정이 지정되면 앱 기본 문구는 프롬프트에서 완전히 제거된다.
4. **No Ungrounded Promotion**: `NEGATED`, `NOT_ADMINISTERED`, `SCHEDULED_FUTURE`, `HISTORICAL` 스팬은 결정론적 검증기(`V1~V4`)를 통과하지 못하면 활성 이상반응/의심약/객관적 증거로 승격되지 않는다.
5. **Reversible Anywhere**: `① 쓰기`·`② 첨삭`·`③ 리뷰`·`채팅` 어느 단계에서든 평가자와 AI는 접힌 원문 블록을 검색·재조회(`Re-pull`)·1클릭 복원할 수 있다.

### 7-2. PR별 필수 검증 기준
- **프론트엔드·가드레일**: `npm run verify -- frontend`, `npm run test:coverage`, `node --test scripts/quality-check.mjs`, `node scripts/check-docs.mjs`
- **Rust / 데스크톱**: `npm run verify -- rust` (`cargo test`, `cargo clippy`), Windows 무콘솔 스모크 확인
- **브라우저 UI 회귀**: `npm run verify -- ui`
- **차세대 합성 회귀 하네스 (`evals/`)**: 모든 검증은 저장소 내 **합성 비PHI 데이터**만 사용하며, Phase 1~2 완료 시 ① 100K+자 다중 문서 무손실 오프셋 ② 음성 ROS·예정 오더·MAR 미투약 오추출 차단 ③ 7축 설정 주권(규칙 우선순위 & 코어 비덮어쓰기) ④ `Folded → Re-pull → Promote` 가역성 ⑤ 분해 파이프라인 경량 모델 정확도를 자동 회귀 테스트로 고정한다.
