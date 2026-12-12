# ADR Note 근거 선조회 리뷰 및 인용 감사 스펙

2026-12-01 제안 · 기준 커밋 `6ddc3e2` · Phase 1~3 구현 완료

ADR Note의 본질(“개별 ADR 사례 평가를 돕는 객관적 보조 도구”)과 현행 코드 점검 결과를 기준으로, **① 문헌 조회 정확도 개선**, **② 근거 선조회 리뷰 파이프라인**, **③ 검토의견·채팅 인용 환각 감사(Audit-only)**를 가장 먼저 구현할 1순위 작업으로 정의한다. 누적 통계 대시보드와 개인 스타일 자동 학습은 [보류 메모](../../development-wiki/roadmap-memo.md)에 따라 범위에서 제외한다.

---

## 1. 왜 이 작업을 1순위로 선정했는가

보류 항목을 제외한 후보 4건의 우선순위 비교는 다음과 같다.

| 우선순위 | 작업 후보 | 참고 출처 | 임상적 효과 | 선정 이유 |
| --- | --- | --- | --- | --- |
| **1순위 (이번 스펙)** | **근거 선조회 리뷰 · 문헌 검색 정교화 · 인용 감사** | `revfactory/harness` 파이프라인 + `medsci-skills` `verify-refs` | 매우 높음 | 현행 코드의 실제 조회 누락 결함과 "AI가 문헌을 보지 못하고 리뷰하는 구조"를 함께 해소 |
| **2순위** | **오프라인 PHI 비식별화 패턴 확장 + 전송 전 확인** | `medsci-skills` `deidentify` | 높음 | `phi.rs`에 기본 마스킹이 이미 동작 중이므로 1순위 완료 후 보강 |
| **3순위** | **KAERS / ICH E2B(R3) 보고 완성도 감사 카드** | `medsci-skills` `check-reporting` | 중간~높음 | 빈칸 조회·인과성 체크리스트가 이미 있어 기존 `evalChecklist.ts` 위에 확장 가능 |
| **4순위** | **작업별 모델 티어 라우팅** | `revfactory/harness` Sane Model Policy | 중간 | 현재 사용자가 모델·추론 강도를 직접 고를 수 있어 급하지 않음 |

### 현재 코드 점검에서 확인된 3가지 구체 결함·병목

1. **영문 성분명 탈락으로 인한 OpenFDA·PubMed 조회 누락**
   - [App.tsx](../../../src/App.tsx)의 `fetchEvidenceForCase`가 `s.drug.split(/[+(,]/)[0].trim()`으로 괄호 뒤를 잘라낸 뒤, `drug.split(/[(\s]/)[0].trim()`을 `genericEn`으로 전달한다.
   - 예컨대 표에 `"다잘렉스주 (daratumumab 1800mg)"`처럼 기록되어 있으면 `drug`가 `"다잘렉스주"`가 되어 `genericEn`도 한글 `"다잘렉스주"`로 전달된다.
   - [lit/mod.rs](../../../src-tauri/src/lit/mod.rs)는 `generic_en`에서 ASCII 영문 토큰(`^[a-z]+...`)만 추출하므로 `english_name`이 `None`이 되어 OpenFDA와 PubMed 조회가 아예 실행되지 않는다.
2. **PubMed 검색의 반응 힌트 미사용 및 단건 조회**
   - [lit/mod.rs](../../../src-tauri/src/lit/mod.rs)의 PubMed 쿼리가 `({en}[Title/Abstract]) AND adverse reaction`으로 고정되어 `reaction_hint`가 OpenFDA 문단 선택에만 쓰이고 PubMed 검색어에는 반영되지 않는다. 결과도 `retmax=2` 중 첫 1건 제목만 가져온다.
3. **후조회 리뷰 순서와 인용 검증 부재**
   - [App.tsx](../../../src/App.tsx)의 `runReview`가 AI 리뷰를 먼저 완료한 뒤 `fetchEvidenceForCase`를 실행한다. 따라서 AI는 실제 조회된 허가사항·문헌을 보지 못한 채 검토의견을 작성하고, 이후 조회된 문헌과 검토의견이 어긋날 수 있다.
   - 또한 AI 검토의견이나 채팅 응답에 PMID·DOI가 포함되더라도 실제 실존 문헌인지 검증하는 절차가 없다.

---

## 2. 목표와 유지할 원칙 (Non-Goals)

- **자동 수정 금지 (Audit-only 원칙)**: 인용 감사 결과(`mismatch`, `fabricated`)나 문헌 근거를 이유로 사용자가 작성한 `detail`, `opinion`, 인용 문자열을 앱이 임의로 교체하거나 삭제하지 않는다.
- **기존 평가·안전 가드 보존**:
  - Rust/TS 규칙 평가 엔진([causality.rs](../../../src-tauri/src/clinical/causality.rs), [evalChecklist.ts](../../../src/domain/evalChecklist.ts))과 수동 잠금(`locked`) 항목 보존을 그대로 유지한다.
  - 다건 이상반응의 쌍별 평가 분리, `detail` 불변성, `reportSplit`/`symptomGroups` 확인 카드 수락 원칙([workspace.md](../../development-wiki/workspace.md))을 유지한다.
  - 리뷰 경합 방지 스냅샷(`computeReviewHash`, `evalSummary`, `pendingProposals`, `evidence`, `reviewRequestSeq`, `evaluationWorkSeq`)을 그대로 유지한다.
- **하위 호환성**: 기존 저장 문서 JSON에 신규 필드가 없어도 정상 열람·편집되어야 한다(신규 필드는 모두 optional).
- **제외 범위**: 개인 문체·판단 학습(`/harness:evolve`), 누적 통계 대시보드(`MediStat-EDA`/`KM`), 외부 유료 문헌 DB 연동은 포함하지 않는다.

---

## 3. Phase 1: 문헌 조회 정확도 수정 (영문 성분명 추출 + PubMed 반응 힌트)

### 3-1. 영문 성분명 추출기 (`extractEnglishGeneric`)
프런트엔드([App.tsx](../../../src/App.tsx) 또는 전용 유틸)에서 `SuspectRow`로부터 조회용 약물명과 영문 성분명을 분리한다.

1. `kpicQuery`가 비어 있지 않으면 국내 라벨 조회 키(`drugName`)로 우선 활용하고, 없으면 `s.drug`에서 첫 약물명을 사용한다.
2. `genericEn` 추출 우선순위:
   - **1순위**: `s.drug` 전체 문자열(예: `"다잘렉스주 (daratumumab 1800mg SC)"`)의 괄호 안이나 본문에서 영문 성분명 토큰을 추출한다. 용량·단위(`mg`, `mcg`, `g`, `ml`, `iu`, `%`)·제형/경로(`iv`, `sc`, `po`, `tab`, `cap`, `inj`)·영문 염명(`sodium`, `hydrochloride`, `hcl`, `sulfate`, `maleate`, `besylate`, `hydrate` 등)은 제거한다.
   - **2순위**: 영문 토큰이 없고 한글 약물명만 있는 경우(예: `"다잘렉스주"`, `"벨케이드주"`), [lit/mod.rs](../../../src-tauri/src/lit/mod.rs)의 `KPIC_MAP`과 일관된 내장 한글↔영문 성분명 매핑을 폴백으로 참조해 영문 성분명(`daratumumab`, `bortezomib` 등)을 복원한다.
3. 추출된 `genericEn`은 소문자 정규화 문자열로 `fetchLiteratureSafe`에 전달한다.

| 합성 입력(`s.drug`) | 국내 검색명(`drugName`) | 추출 `genericEn` | 기대 조회 결과 |
| --- | --- | --- | --- |
| `다잘렉스주 (daratumumab 1800mg SC)` | `다잘렉스주` | `daratumumab` | 약학정보원 + OpenFDA + PubMed 동시 조회 |
| `Acetaminophen 650mg PO` | `Acetaminophen` | `acetaminophen` | 의약품안전나라 + OpenFDA + PubMed 동시 조회 |
| `벨케이드주` | `벨케이드주` | `bortezomib` | 내장 매핑으로 OpenFDA + PubMed 조회 |
| `미지의신약정 10mg` | `미지의신약정` | `undefined` | 식약처/의약품안전나라만 조회(불필요한 영문 호출 0건) |

### 3-2. PubMed 반응 힌트 쿼리 개선 및 다건 요약 ([lit/mod.rs](../../../src-tauri/src/lit/mod.rs))
- `reaction_hint`가 존재하면 영문 토큰을 추출한다. 한글 이상반응만 있을 때는 핵심 ADR 용어 매핑 테이블(예: `주입관련반응` → `"infusion reaction"`, `아나필락시스` → `anaphylaxis`, `간독성` → `hepatotoxicity`, `발진` → `rash`, `호중구감소증` → `neutropenia`, `저혈당` → `hypoglycemia`, `횡문근융해` → `rhabdomyolysis` 등)로 영문 키워드를 보강한다.
- **1차 쿼리**:
  - 병용 상호작용 상대약(`partner`)이 있으면 `({en}[Title/Abstract]) AND ({other}[Title/Abstract]) AND ({reaction_or_interaction})`
  - 단일 약물이고 반응 힌트 영문 키워드(`rx`)가 있으면 `({en}[Title/Abstract]) AND ({rx}[Title/Abstract])`
- **폴백 쿼리**: 1차 `esearch` 결과가 `0건`이면 기존 일반 쿼리 `({en}[Title/Abstract]) AND adverse reaction`으로 1회 재검색한다.
- **결과 수 및 메타데이터**: `retmax=3`으로 조회하고 `esummary` 한 번에 배치 요청해 제목·저널 약칭·출판 연도·PMID를 받아 `LiteratureItem`으로 반환한다(표시는 최대 2~3건, 기존 우선순위 `식약처/KPIC → OpenFDA → PubMed` 유지).

### 3-3. 로컬 캐시 키 분리 ([commands.rs](../../../src-tauri/src/commands.rs))
- 현재 `label-v2:{drug_name}` 캐시는 `식약처/OpenFDA` 라벨 근거만 저장하도록 범위를 유지하거나 반응 힌트 키를 분리한다.
- 특정 이상반응(예: 간독성)으로 조회된 PubMed 결과가 같은 약물의 다른 이상반응(예: 발진) 캐시로 오용되지 않도록, 허가사항 라벨 캐시와 반응별 PubMed 결과를 섞지 않는다.

---

## 4. Phase 2: 근거 선조회 리뷰 파이프라인 (Evidence-First `runReview`)

### 4-1. 실행 분기 설계
`runReview`([App.tsx](../../../src/App.tsx))는 리뷰 시작 시점의 의심약 식별 여부에 따라 두 경로로 나눈다.

- **경로 A (의심약이 이미 식별된 경우 — 표의 `suspectRows` 또는 `getDerivedDrug(snap)` 존재)**:
  1. `fetchEvidenceForCase`를 **먼저** 실행해 식약처/약학정보원/OpenFDA/PubMed 근거를 수집한다.
  2. 수집된 근거를 `buildReportSystemPrompt`([chatPrompt.ts](../../../src/utils/chatPrompt.ts))의 `[조회된 공식 문헌 근거]` 블록으로 전달해 AI 리뷰를 실행한다.
  3. AI가 기존 표에 없던 새 의심약을 추가로 식별해 `suspectRows`가 늘어난 경우, **추가된 약물만 차집합으로** 문헌 조회해 `evidence`에 병합한다(이미 조회한 약물 재호출 금지).
  4. 규칙 평가 엔진(`evaluateCausalitySafe` / `buildPairEvalsForCase`)을 실행하고 결과를 반영한다.

- **경로 B (쓰기 원문만 있고 표·파생 의심약이 아직 비어 있는 경우)**:
  1. 빈 약물로 무의미한 조회를 하지 않고 기존처럼 AI 1차 리뷰를 실행해 표와 의심약을 추출한다.
  2. 추출된 의심약으로 `fetchEvidenceForCase`를 실행한 뒤 규칙 평가를 수행한다.

### 4-2. 프롬프트 주입 규칙 ([chatPrompt.ts](../../../src/utils/chatPrompt.ts))
- **확인된 본문과 미추출 링크 구분**:
  - `실시간 확인됨`, `외부 공신력 문헌`, `학술 문헌`, `캐시 조회`처럼 실제 인용문(`quote`)이 확보된 항목만 `quote`(최대 350자)·출처명·URL(또는 PMID)을 프롬프트에 넣는다.
  - `직접 링크 연결됨 (본문 미추출)` 항목은 본문 인용이 없음을 명시해 AI가 허가사항 문구를 지어내지 않도록 차단한다.
- **환각 방지 지침 추가**:
  - `"검토의견에 문헌·라벨·PMID/DOI를 인용할 때는 [조회된 공식 문헌 근거] 또는 사용자 [참고자료]에 실제 제공된 출처만 인용하고, 제공되지 않은 PMID·DOI·라벨 문구를 생성하지 않는다."`

### 4-3. 중단·실패·경합 및 UI 정직성
- **중단(`AbortController`)**: 선조회 단계에서 사용자가 중단하면 AI 호출로 넘어가지 않고 즉시 중단한다(후속 AI 호출 0건).
- **문헌 조회 실패/오프라인**: 문헌 조회가 실패하거나 타임아웃(8초)이 나도 기존과 동일하게 AI 리뷰와 로컬 규칙 평가를 계속 진행한다.
- **스냅샷 경합 방지**: 선조회 시작 전 잡은 `reviewSnapshotHash`, `evalSummary`, `pendingProposals`, `evidence`, `reviewRequestSeq`, `evaluationWorkSeq` 가드를 그대로 유지하고, 선조회 단계에서 갱신한 `working.evidence`는 리뷰 내부 계산값으로만 취급하되 외부에서 별도 문헌 갱신이 들어왔을 때는 기존처럼 덮어쓰기를 차단한다.
- **진행 카드·위키 동기화**: [LiveReviewFlow.tsx](../../../src/components/LiveReviewFlow.tsx)와 완료 요약 경과 시간은 실제 실행 순서(`문헌 조회 → AI → 규칙 판정` 또는 `AI → 문헌 조회 → 규칙 판정`)대로 정직하게 기록한다. Phase 2 구현 시 [workspace.md](../../development-wiki/workspace.md#L28)의 "이후 조회된 문헌이 앞선 AI 호출에 전달됐다고 설명하지 않는다" 문구도 변경된 동작에 맞춰 함께 갱신한다.

---

## 5. Phase 3: 검토의견·채팅 인용 환각 감사 (`audit_citations_cmd`, Audit-Only)

### 5-1. 데이터 모델 ([adr.ts](../../../src/types/adr.ts))
```ts
export type CitationAuditStatus = 'ok' | 'mismatch' | 'unverified' | 'fabricated';

export interface CitationAuditItem {
  /** 본문/검토의견에서 추출한 원문 식별자 (예: PMID:12345678, 10.1056/NEJMoa...) */
  raw: string;
  kind: 'pmid' | 'doi';
  normalizedId: string;
  status: CitationAuditStatus;
  /** PubMed/CrossRef에서 조회된 실제 제목·저널·연도 요약 */
  resolvedTitle?: string;
  resolvedYear?: string;
  url?: string;
  reason: string;
  checkedAt: string;
}
```
- `AdrCase`에 `citationAudits?: CitationAuditItem[];`를 optional 필드로 추가한다.

### 5-2. 결정론적 인용 추출 및 외부 API 검증 ([src-tauri/src/lit/audit.rs](../../../src-tauri/src/lit/mod.rs))
- **추출 대상(정규식, 비-LLM)**:
  - PMID: `PMID\s*[:#]?\s*(\d{5,9})` 및 `pubmed\.ncbi\.nlm\.nih\.gov/(\d{5,9})`
  - DOI: `10\.\d{4,9}/[-._;()/:A-Za-z0-9]+` (말미 문장부호 `.`, `,`, `)`, `;`, `]` 정리)
  - 중복 제거 후 최대 10건까지만 검사한다. 식별자가 **0건**이면 외부 네트워크 호출을 하지 않는다.
- **검증 API (타임아웃 8초, 기존 `ncbi_pubmed_api_key` 활용)**:
  - **PMID**: `eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id={pmid}&retmode=json`
  - **DOI**: `api.crossref.org/works/{doi}` (적절한 `User-Agent` 헤더 포함)
- **판정 기준**:

| 상태 | 판정 조건 | UI 배지 |
| --- | --- | --- |
| `fabricated` | PubMed `esummary`에 해당 PMID 레코드가 없거나 오류/삭제됨, 또는 CrossRef가 HTTP `404` 반환 | `미존재 (환각 의심)` |
| `unverified` | 타임아웃, 오프라인, HTTP `429`/`5xx`, 웹 preview 모드 등 확인 불가 | `확인 불가` |
| `mismatch` | 문헌은 실존하나 ① 사례 의심약(영문/한글명) 또는 핵심 반응 토큰이 제목·초록과 무관하거나 ② 인용 문맥에 병기된 출판 연도(`(2021)` 등)가 실제 연도와 2년 이상 차이 | `불일치` |
| `ok` | 문헌 실존 및 약물/연도 문맥 모순 없음 | `확인됨` |

### 5-3. 백엔드·브리지·UI 연결
- **Rust / Tauri**: `src-tauri/src/lit/audit.rs` 신설 → [commands.rs](../../../src-tauri/src/commands.rs)에 `audit_citations_cmd(text: String, expected_terms: Vec<String>)` 추가 → `src-tauri/src/lib.rs` invoke 핸들러 등록.
- **프런트엔드 브리지** ([tauriBridge.ts](../../../src/services/tauriBridge.ts)): `auditCitationsSafe` 추가(비-Tauri 환경에서는 `null` 반환해 웹 preview를 깨지 않음).
- **실행 시점**:
  - `runReview` 완료 시 검토의견(`opinion`)과 본문 인용에 식별자가 있으면 자동 감사 실행(실패해도 리뷰 결과를 막지 않음).
  - [RightPanel.tsx](../../../src/components/RightPanel.tsx)의 문헌 근거 카드 하단에 **`인용 다시 확인`** 수동 버튼 제공.
- **UI 표시** ([RightPanel.tsx](../../../src/components/RightPanel.tsx)):
  - 인용 식별자가 **1건 이상** 감지된 경우에만 문헌 근거 카드 하단에 **`검토의견 인용 확인 (감사 전용)`** 섹션을 노출한다(인용이 없는 일반 보고서 화면은 복잡도를 늘리지 않음).
  - 각 항목마다 원문 식별자, 상태 배지(`확인됨`/`불일치`/`확인 불가`/`미존재`), 실제 조회된 논문 제목·연도, 공식 PubMed/DOI 링크를 표시한다. **자동 교체 버튼은 두지 않는다.**

---

## 6. 구현 순서, 영향 파일, 합격 기준

의존성이 없는 순서대로 **3개의 작은 PR(Small CLs)**로 나누어 구현·검증한다.

| 단계 | 범위 | 주요 수정 파일 |
| --- | --- | --- |
| **PR 1 (Phase 1)** | 영문 성분명 추출 + PubMed 반응 힌트 쿼리 + 캐시 분리 | [App.tsx](../../../src/App.tsx), `src/utils/drugQuery.ts`(신설 가능), [lit/mod.rs](../../../src-tauri/src/lit/mod.rs), [commands.rs](../../../src-tauri/src/commands.rs) |
| **PR 2 (Phase 2)** | 근거 선조회 리뷰 파이프라인 + 프롬프트 근거 주입 + 위키 갱신 | [App.tsx](../../../src/App.tsx), [chatPrompt.ts](../../../src/utils/chatPrompt.ts), [workspace.md](../../development-wiki/workspace.md) |
| **PR 3 (Phase 3)** | 인용 환각 감사(`audit_citations_cmd`) + 감사 전용 카드 UI | `src-tauri/src/lit/audit.rs`, [lit/mod.rs](../../../src-tauri/src/lit/mod.rs), [commands.rs](../../../src-tauri/src/commands.rs), `src-tauri/src/lib.rs`, [adr.ts](../../../src/types/adr.ts), [tauriBridge.ts](../../../src/services/tauriBridge.ts), [App.tsx](../../../src/App.tsx), [RightPanel.tsx](../../../src/components/RightPanel.tsx) |

### 합격 기준 (합성 사례 검증 표)

모든 검증은 합성 비식별 사례로 수행한다.

| 검증 항목 | 합성 입력 및 조건 | 합격 기준 |
| --- | --- | --- |
| **영문 성분명 추출** | 의심약 `"다잘렉스주 (daratumumab 1800mg SC)"`, `"Acetaminophen 650mg"`, `"벨케이드주"` | `fetchLiteratureSafe`에 각각 `daratumumab`, `acetaminophen`, `bortezomib` 전달 |
| **PubMed 반응 힌트** | `genericEn="daratumumab"`, `reactionHint="주입관련반응"` / 결과 0건 폴백 케이스 | 1차 쿼리에 `"infusion reaction"` 포함, 0건일 때만 `adverse reaction` 폴백 1회 실행 |
| **선조회 리뷰 (경로 A)** | 의심약·이상반응이 채워진 합성 사례에서 `runReview` 실행 | `fetchLiteratureSafe`가 `sendLlmChatSafe`보다 먼저 호출되고 AI `systemPrompt`에 `[조회된 공식 문헌 근거]` 포함 |
| **빈 표 리뷰 (경로 B)** | 쓰기 원문만 있고 표가 비어 있는 새 사례에서 `runReview` 실행 | 선조회 호출 0건으로 AI 먼저 실행 후 추출된 약물로 1회 조회 |
| **선조회 중 중단·경합** | 문헌 조회 중 중단 클릭 / 리뷰 중 수동 `evalSummary` 변경 | 중단 시 AI 호출 0건, 스냅샷 불일치 시 늦은 리뷰 결과 덮어쓰기 0건 |
| **인용 감사 (Audit-only)** | 실존 PMID, 존재하지 않는 PMID(`99999999`), 타 약물 PMID, 인용 없는 의견 | 각각 `ok`, `fabricated`, `mismatch`, 외부 호출 0건으로 판정되고 `opinion` 문자열 무변경 |
| **CI/빌드 정합성** | PR 1·2·3 각각 머지 전 | `npm test`, `npm run build`, `cargo test --manifest-path src-tauri/Cargo.toml`, `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` 통과 |

---

## 7. 후속 작업 순서 (이번 스펙 이후)

1. **2순위 — 오프라인 PHI 비식별화 보강 ([phi.rs](../../../src-tauri/src/clinical/phi.rs))**: 병원별 6~10자리 병록번호, 생년월일·이메일·보고자 실명 패턴 보강 및 클라우드 LLM 전송 전 마스킹 대상 확인 UI.
2. **3순위 — KAERS / ICH E2B(R3) 보고 완성도 감사 ([evalChecklist.ts](../../../src/domain/evalChecklist.ts))**: 제출 전 필수·권고 항목별 `PRESENT / PARTIAL / MISSING` 상태와 원문 근거 위치 안내 카드.
