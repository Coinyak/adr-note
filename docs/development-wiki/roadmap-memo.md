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
4. **KAERS / ICH E2B(R3) 보고 완성도 감사 (`medsci-skills` `check-reporting` 방식)**
   - 제출 전 누락·부분 기재 항목을 `PRESENT / PARTIAL / MISSING` 및 원문 근거 위치와 함께 점검 카드로 안내.
