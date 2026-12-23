# 외부 아이디어 검토 및 보류 메모

외부 저장소(`revfactory/harness`, `Aperivue/medsci-skills`, `JeonKH81/MediStat-EDA`·`MediStat-KM`·`docgpt.ai.kr`) 검토 중 ADR Note의 현재 역할("개별 ADR 사례 평가를 돕는 객관적 보조 도구")에 비추어 보류한 항목과 향후 검토 후보를 기록한다.

## 1. 보류 항목 (Deferred)

### 1-1. 누적 ADR 코호트 단일 HTML 대시보드 (`MediStat-EDA` · `MediStat-KM` 계열)
- **내용**: `HomeLibrary`에 저장된 보고서들을 모아 KPI·결측 진단·Table 1·TTO(발현 시간) 생존 곡선을 단일 HTML 리포트로 생성하는 기능.
- **보류 사유**:
  - 현재 ADR Note는 병원 내 모든 ADR 평가를 전담하는 메인 시스템이 아니라 개별 사례 평가를 돕는 보조 수단이다.
  - 앱 내부 문서만 집계해 통계를 내면 병원 전체 데이터와 어긋난 표본 선택 편향이 생기고, 통계를 맞추기 위해 모든 사례를 수작업으로 이중 입력해야 하는 부담이 커진다.
- **재검토 조건**: 병원 전체 ADR 평가 데이터가 ADR Note에 축적되거나, EMR·KAERS 내보내기 파일(CSV/Excel)을 별도 수작업 없이 그대로 불러와 분석하는 워크플로가 필요해질 때.

### 1-2. 사용자 수정 이력 기반 스타일·판단 자동 학습 (`revfactory/harness` `/harness:evolve` 계열)
- **내용**: 사용자가 고친 첨삭·인과성 수정 내역(Delta)을 학습해 작성 규칙이나 평가 성향을 자동으로 제안·개인화하는 기능.
- **보류 사유**:
  - 약물이상반응 인과성 평가에서는 개인 스타일 최적화보다 공식 기준(WHO-UMC·한국형·Naranjo·KAERS·ICH E2B(R3)) 준수와 평가자 간 객관성·일관성이 우선이다.
  - AI가 특정 평가자의 과거 수정 습관을 따라가면 객관적 제2검토자 역할을 잃고 기존 편향이나 맹점을 증폭할 위험이 있다.
- **유지 원칙**:
  - 임상 판단과 인과성 평가는 공식 기준·허가사항·문헌 근거에만 기반한다.
  - 문체·어미·기관 양식 등 표면 서식 규칙만 기존처럼 사용자가 명시적으로 켜고 끄는 `customRules`와 평가 프로필로 투명하게 관리한다.

### 1-3. 과거 작성 예시의 로컬용·외부용 분리 (H13 C1)
- **내용**: `pathBCases`의 과거 사례 예시(제목·EMR·상세·평가 앞부분)가 외부 AI 리포트 프롬프트에 포함된다. 현재 사례의 구조화 식별값으로는 과거 사례 속 이름·주소를 모두 가릴 수 없다.
- **현재 동작**: 제목·EMR·상세·평가에 서로 다른 합성 표식을 넣어 쓰기·첨삭·리뷰 프롬프트에 네 필드가 모두 남는 것을 `chatPrompt.test.ts`로 특성화했다. 읽기 전용 분기에는 네 필드가 모두 들어가지 않는다. 현재 사례에 같은 값이 없으면 Rust `mask_phi_with_terms`를 거친 뒤에도 표식이 남는 것을 `phi.rs` 단위 테스트로 확인했다.
- **보류 사유**: 예시 원문을 빼거나 문체 요약으로 바꾸면 기존 학습 기능의 동작이 바뀐다. 저장된 예시를 어떻게 처리할지와 로컬·외부 경로를 함께 정해야 한다.
- **재검토 조건**: 과거 예시를 외부 모델에 보내지 않는 정책이 승인되거나, 예시 저장 시점의 마스킹·요약 방식이 정해질 때.

### 1-4. 확신도 순 정렬과 수정률 기록 (PR #168 제안의 3단계)
- **내용**: 리뷰의 확인 필요 항목을 AI의 확신도가 낮은 순서로 정렬하고, 확신도 구간별로 평가자가 실제로 고친 비율을 기록해 기준을 조정하는 기능.
- **보류 사유**: 현재 주로 쓰는 모델은 확신도 신호(logprobs)를 돌려주지 않는다. 쓸 신호가 없는 상태에서 기록용 저장 형식부터 만들면 쓰이지 않는 코드가 된다. 같은 제안의 원칙인 ‘뜻을 추측해 확정하지 않고 확인으로 넘기기’는 #167·#171·#172에서 표 값, 근거 확인, 원문 전달에 반영했다.
- **유지 원칙**: 도입하더라도 확신도는 볼 순서를 정하는 데만 쓴다. 자동 확정, 자동 상향, 자동 기각에 쓰지 않고, 모델이 스스로 적은 확신도 숫자는 쓰지 않는다.
- **재검토 조건**: 주로 쓰는 모델이나 제공자가 선택지별 확률을 돌려줄 때.

## 2. 향후 검토 후보 (평가 보조 도구 본질에 부합)

1. **검토의견·문헌 인용 환각 감사 (`medsci-skills` `verify-refs` 방식)**
   - 검토의견·채팅에 포함된 PMID/DOI/문헌 인용을 PubMed·CrossRef 등으로 대조해 `OK / MISMATCH / UNVERIFIED / FABRICATED` 상태만 표시(원문 자동 수정 없음).
   - `lit/mod.rs`의 PubMed 검색 쿼리에 이상반응명(`reaction_hint`)을 결합해 문헌 적중률 개선.
2. **오프라인 PHI 비식별화 강화 (`medsci-skills` `deidentify` 방식)**
   - `src-tauri/src/clinical/phi.rs`의 로컬 정규식 패턴(병록번호 자릿수 변형, 생년월일·연락처·이메일·보고자 실명 등) 보강 및 외부 LLM 전송 전 마스킹 대상 확인 UI 검토.
3. **문헌 선조회 멀티스텝 리뷰 하네스 (`revfactory/harness` 파이프라인 방식)**
   - `추출(표·사실) → 병렬 조회(허가사항·문헌·규칙 평가) → 근거 기반 검토의견 작성 → 객관적 검수(원문 없는 추론·날짜 역전·등급 불일치 점검)` 순서로 환각 감소.
4. **KAERS / ICH E2B(R3) 보고 완성도 감사 (`medsci-skills` `check-reporting` 방식)**
   - 제출 전 누락·부분 기재 항목을 `PRESENT / PARTIAL / MISSING` 및 원문 근거 위치와 함께 점검 카드로 안내.
   - *(참고: 위 1·3번 항목은 2026-12-01 PR #22, 2번 항목은 PR #25로 `main`에 반영되었다. 4번 항목은 2026-12-10 PR #82에서 KAERS 공식 선택값 정규화·연도 보존·E2B 부분 날짜를 반영했으나, 제출 전 완성도 감사 카드(`PRESENT / PARTIAL / MISSING`) 자체는 아직 구현되지 않았다. PR #27의 상태는 이 메모 작성 시점에 다시 확인하지 않았다.)*

## 3. 참고 GitHub 저장소 및 비공개 아카이브

- **비공개 자동 동기화 아카이브**: https://github.com/Coinyak/clinical-ai-references (`Coinyak` 계정, Private)
  - GitHub Actions(`Sync Reference Repos`, 매일 06:00 KST / 수동 `workflow_dispatch`)가 공개 상태인 원본 저장소를 확인해 `repos/<폴더>`와 `sync-status.json`·`README.md`를 자동 갱신한다.
  - 특정 원본 저장소가 비공개로 전환되거나 삭제되면 동기화 스크립트(`scripts/sync-repos.mjs`)가 기존 스냅샷을 삭제하지 않고 `preserved (upstream unavailable)` 상태로 보존한다(전환 이후의 신규 커밋은 권한이 없어 수집되지 않는다).
- **관련 공식 사이트**: https://docgpt.ai.kr (DocGPT)

| 폴더 (`repos/`) | 원본 저장소 (Star 등록) | 작성자 | 초기 동기화 커밋 (2026-12-02) | 비고 |
| --- | --- | --- | --- | --- |
| `harness` | https://github.com/revfactory/harness | 황민호 | `92d9f1b` | 메타 스킬 기반 멀티 에이전트 하네스 패턴 |
| `medsci-skills` | https://github.com/Aperivue/medsci-skills | 남유진 | `b336bb8` | 의학 연구 에이전트 스킬 (`verify-refs`, `deidentify`, `check-reporting` 등) |
| `clinical-research-harness` | https://github.com/JeonKH81/clinical-research-harness | 전기현 | `17d5219` | 임상 연구자용 Phase 0–6 AI 파이프라인 (공개 전환 확인) |
| `MediStat-KM` | https://github.com/JeonKH81/MediStat-KM | 전기현 | `d480929` | NEJM 스타일 Kaplan-Meier 생존 분석 스킬 |
| `MediStat-EDA` | https://github.com/JeonKH81/MediStat-EDA | 전기현 | `27b8534` | 단일 HTML 임상 데이터 EDA 대시보드 스킬 |
