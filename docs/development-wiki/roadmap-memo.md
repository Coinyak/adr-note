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

## 2. 향후 검토 후보 (평가 보조 도구 본질에 부합)

1. **검토의견·문헌 인용 환각 감사 (`medsci-skills` `verify-refs` 방식)**
   - 검토의견·채팅에 포함된 PMID/DOI/문헌 인용을 PubMed·CrossRef 등으로 대조해 `OK / MISMATCH / UNVERIFIED / FABRICATED` 상태만 표시(원문 자동 수정 없음).
   - `lit/mod.rs`의 PubMed 검색 쿼리에 이상반응명(`reaction_hint`)을 결합해 문헌 적중률 개선.
2. **오프라인 PHI 비식별화 강화 (`medsci-skills` `deidentify` 방식)**
   - `src-tauri/src/clinical/phi.rs`의 로컬 정규식 패턴(병록번호 자릿수 변형, 생년월일·연락처·이메일·보고자 실명 등) 보강 및 외부 LLM 전송 전 마스킹 대상 확인 UI 검토.
3. **문헌 선조회 멀티스텝 리뷰 하네스 (`revfactory/harness` 파이프라인 방식)**
   - `추출(표·사실) → 병렬 조회(허가사항·문헌·규칙 평가) → 근거 기반 검토의견 작성 → 객관적 검수(원문 없는 추론·날짜 역전·등급 불일치 점검)` 순서로 환각 감소.
4. **사례 검색 초성 보조 (실험, 2026-12-12)**
   - `src/utils/caseSearchExperiment.ts`의 `compareCaseSearch`가 기존 부분 일치 결과를 유지한 채, 한글 질의의 초성 형태가 문서 검색 문자열에 포함되는 항목을 추가한다.
   - 합성 목록에서 `ㄷㄷㄹㄱ`은 `두드러기` 문서 2건을, `ㅂㅈ`은 `발진` 문서 1건을 추가했다. 기존 `발진`·`두드러기` 부분 일치 결과와 입력 순서는 그대로였다. 한 글자 초성과 비한글 질의는 기존과 동일하게 동작한다.
   - 채택 보류: 실제 문서 제목·약물명에서 초성 검색의 유용성, 오탐·성능, HomeLibrary 연결과 결과 구간 표시는 별도 결정이 필요하다. 합성 사례의 제목 `비`와 짧은 라벨 `지`가 필드 경계에서 `ㅂㅈ`으로 이어져 일반 질의 `발진`에도 추가 결과가 나오는 오탐을 확인했고, 테스트로 고정했다. 실험 코드는 `HomeLibrary`에 연결하지 않았다.
5. **KAERS / ICH E2B(R3) 보고 완성도 감사 (`medsci-skills` `check-reporting` 방식)**
   - 제출 전 누락·부분 기재 항목을 `PRESENT / PARTIAL / MISSING` 및 원문 근거 위치와 함께 점검 카드로 안내.
   - *(참고: 위 1·3번 항목은 2026-12-01 PR #22, 2번 항목은 PR #25로 `main`에 반영되었다. 5번 항목은 2026-12-10 PR #82에서 KAERS 공식 선택값 정규화·연도 보존·E2B 부분 날짜를 반영했으나, 제출 전 완성도 감사 카드(`PRESENT / PARTIAL / MISSING`) 자체는 아직 구현되지 않았다. PR #27의 상태는 이 메모 작성 시점에 다시 확인하지 않았다.)*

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
