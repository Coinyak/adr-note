# ADR Note — 제품 설계 문서 (Design Document v1.0 Final)

- **작성일**: 2026-11-29
- **상태**: 사용자 승인 완료 · 구현 진행
- **기준 목업**: `mockup.html` (adr-study 저장소)
- **신규 독립 저장소**: `github.com/Coinyak/adr-note`

---

## 1. 의도 및 배경 (Intent & Why)

1인 임상 약사가 병원 실무에서 약물유해반응(ADR) 보고서를 작성·첨삭하고, 인과성(WHO-UMC · 한국형 알고리즘 v2.0 · Naranjo)과 중증도(CTCAE · 법정 SAE)를 판정한 뒤, 한국의약품안전관리원(KAERS / 의약품안전나라) 기준에 맞춰 보고하기까지의 과정을 하나의 데스크톱 워크스페이스로 통합한다.

### 왜 설치형 데스크톱 앱인가?
1. **환자 개인정보(PHI) 보호**: EMR 경과기록, 환자명(이니셜)·등록번호·투약력이 외부 클라우드 DB에 저장되지 않고 사용자의 PC 지정 폴더에만 남는다.
2. **서버 비용 · 트래픽 한도 0**: 별도 중계 서버나 호스팅 한도 없이 로컬 PC에서 직접 실행된다.
3. **인터넷 연결 환경에서의 실시간 문헌 검색**: 폐쇄망이 아니므로 앱 내부에서 약학정보원(`health.kr`), 식약처 의약품안전나라(`nedrug.mfds.go.kr`), FDA DailyMed, NIH LiverTox, PubMed를 직접 조회한다.
4. **멀티 AI 연결(이음오피스형 구독 + 직접 API + Ollama 로컬·클라우드 구독)**: 기존 ChatGPT/Claude/Gemini 구독 CLI 브릿지뿐만 아니라, OpenAI·Anthropic·Gemini·OpenRouter **공식 API 키**, **로컬 Ollama(`127.0.0.1:11434`)**, **Ollama Cloud 구독(`https://ollama.com/api` · `OLLAMA_API_KEY`)**까지 한 화면에서 자유롭게 선택·전환한다.

---

## 2. 목표 · 비목표 · 반목표 (Goals / Non-Goals / Anti-Goals)

### Goals (목표)
- **3단계 직관형 워크플로우**: `① 쓰기 → ② 첨삭 → ③ 리뷰` 단계 전환 및 모든 단계에서 A4 본문 직접 수정·드래그-투-채팅 인용 지원.
- **KAERS / ICH E2B(R3) 정합성**:
  - 7개 섹션 A4 구성(`1. 환자 정보`, `2. 이상반응`, `3. 상세내용`, `4. 검토의견`, `5. 의심의약품`, `6. 병용의약품`, `7. 참고 문헌`).
  - 분리 날짜 입력(`발현일`/`종료일`, `시작일`/`종료일`, `YYYY-MM-DD` 마스크, `시`/`종` 약칭 금지) 및 KAERS 수치형 용법(`용량 | 횟수 | 투여간격(일)`).
  - 공식 코드 선택지 `<select>`: `회복여부`(E.i.7 6종), `중대성`(E.i.3.2 7종), `투여 조치`(G.k.8 6종), `재투여 여부`(G.k.9.i.4 5종).
  - MedDRA 표기: `한글(숫자)` 형식만 노출(회색 `MedDRA ...` 보조 라벨 비노출), 사용자 보유 공식 `llt.asc`(`$` 구분자, `llt_currency='Y'` Current만 필터링)/CSV FTS5 임포터를 **v1.0**부터 제공.
  - DB 스키마는 초기부터 `(case_id, suspect_drug_id, adr_id)` 단위 인과성 쌍(`causality_pairs`)을 저장하고 UI는 대표 요약 + 확장 상세를 표시.
- **약학정보원 우선 실시간 문헌 인용**: 약학정보원 직접 상세 URL 1순위 → 식약처 의약품안전나라(`nedrug` / 선택 `data.go.kr` Open API) → FDA DailyMed / NIH LiverTox / PubMed 순으로 원문 문장과 링크 연결.
- **높은 자유도의 AI 지시 체계**: 자연어 자유 규칙(`.adr-note/style_rules.md`), 경로 B 3단 사례 학습(`.adr-note/path_b_cases.json`), LLM Wiki 목차(`.adr-note/wiki/index.md`).
- **macOS + Windows 동시 지원**: 단일 Tauri v2 코드베이스 + GitHub Actions 자동 빌드.

### Non-Goals (v1 범위 제외)
- 다중 사용자 협업용 클라우드 DB 및 웹 호스팅.
- 병원 EMR 직접 연동(HL7/FHIR) 및 의약품안전나라 웹사이트 자동 로그인/제출 매크로.
- 모바일 앱.

### Anti-Goals (절대 하지 않을 것)
- **환각 금지**: 존재하지 않는 문헌 URL이나 추측성 MedDRA 8자리 숫자 코드를 생성하지 않는다. LLM은 조회된 라벨 텍스트/후보 LLT 목록 안에서만 인용·선택한다.
- **비공식 웹 쿠키 스크래핑 금지**: 공식 CLI·공식 API·Ollama(로컬/클라우드)·MCP만 사용한다.
- **UI 내 이모지 · 개발자/오픈소스 내부 용어 노출 금지** 및 **한글 IME 조합 깨짐 방지**.

---

## 3. 제약 조건 (Constraints)
1. **지원 OS**: macOS (arm64/x64) 및 Windows 10/11 (x64). 최종 사용자 PC에 Python 설치 불요.
2. **보안 & PHI 가명화**:
   - 모든 API 키(`OpenAI`, `Anthropic`, `Gemini`, `OpenRouter`, `Ollama Cloud`, `data.go.kr`)는 평문 저장 금지 → OS 안전 저장소(macOS Keychain / Windows Credential Manager, Rust `keyring`)에 저장.
   - **PHI 자동 마스킹 프록시(기본 ON)**: 클라우드 LLM/API 및 클라우드 Ollama 호출 전 성명·등록번호(`\d{4}-\d{4}`)를 `[PATIENT_1]`·`[REG_1]`로 자동 치환하고 응답 수신 시 로컬에서 복원한다(로컬 Ollama `127.0.0.1`은 마스킹 생략 가능).
   - 동기화 폴더(.adr-note) 사용 시 JSON 스냅샷 백업 및 단일 실행 안내를 제공한다.

---

## 4. 고려한 접근 방식과 선택 이유 (Approaches)
- **안 A**: 개인용 웹 앱 — 맥/윈도우 자동 동기화가 강점이나 서버 한도·PHI 외부 저장·구독 CLI 연동 불가.
- **안 B (선정)**: **설치형 데스크톱 앱 (Tauri v2 + React/TypeScript + Rust + SQLite)** — 서버 한도 0원, PHI 로컬 보관, 인터넷 통한 약학정보원/FDA 직접 조회, 구독 CLI + API 키 + Ollama(로컬/클라우드) + MCP 모두 지원.
- **안 C**: 웹 우선 후 데스크톱 전환 — 초기 구독 연동 불가 및 이중 작업 발생.

---

## 5. 핵심 기술 사양 (Builder Check 확정 포함)

### 5.1 이음형 멀티 LLM · API · Ollama 통합 라우터 (`src-tauri/src/llm/`)
단일 `LlmRequest { step, prompt, images, system_context, allow_phi_mask }` 계약으로 아래 4계층 프로바이더를 통합한다:
1. **구독 CLI 브릿지**: 로컬 `codex` (ChatGPT Plus/Pro), `claude` (Claude Pro/Max), `gemini` CLI를 **비대화형 · 파일/셸 도구 비활성 샌드박스 플래그**로 실행(stdin 전달, GUI `PATH` 보정). 설치/로그인 진단 제공.
2. **직접 API 키**: OpenAI (`chat/completions`), Anthropic (`v1/messages`), Google Gemini (`generateContent`), OpenRouter, 사용자 지정 OpenAI-compatible Endpoint (Vision base64 이미지 직접 전달 지원).
3. **Ollama 로컬 + Ollama Cloud 구독**:
   - **Ollama Local**: `http://127.0.0.1:11434/api/tags` 모델 자동 탐색 및 `/api/chat` 호출 (PHI 완전 로컬 처리).
   - **Ollama Cloud 구독**: `https://ollama.com/api/chat` (또는 `/v1/chat/completions`) + OS Keyring에 저장된 `OLLAMA_API_KEY` Bearer 인증, 모델 직접 입력/목록 선택(`gemma4:31b`, `qwen3` 등) 지원.
4. **자동 분배(`auto`) 규칙**: 설정된 가용 프로바이더 중 ① 이미지 첨부 시 Vision 지원 API/로컬 Vision 모델 우선 → ② 텍스트 작성/리뷰 시 활성 구독 CLI → Ollama Cloud → API 키 → Ollama Local 순.

### 5.2 2-Pass LLM 추출 & 결정론적 임상 코어 (`src-tauri/src/clinical/`)
1. **LLM ↔ Rust 경계**:
   - **Pass 1 (LLM 추출, 온라인)**: EMR 원문/A4 본문에서 구조화 JSON(`ClinicalFacts`: 투약/발현 시각, 검사 수치 배수, Dechallenge/Rechallenge 근거, 대체 원인 단서, 한국어 맞춤법 교정 후보) 추출.
   - **Pass 2 (Rust 결정론적 채점, 오프라인 가능)**: `ClinicalFacts` + KAERS 표 + 사용자 수동 수정(`locked: true`)을 합산해 최종 등급·점수·민감도 조건·KOPS 금지약어를 결정론적으로 산출. (`재검토 실행` 시 오프라인이면 Rust 채점만 즉시 재계산하며 사용자 수동 수정 항목은 절대 덮어쓰지 않음.)
2. **한국형 알고리즘 v2.0 (2009) 정확 배점표**:
   - 1) 시간적 선후관계: 합당 `+3` / 모순 `-3` / 정보없음 `0`
   - 2) 감량 또는 중단: 호전 `+3` / 무관 `-2` / 미시행·모름 `0`
   - 3) 이상사례 과거력: 예 `+1` / 아니오 `-1` / 정보없음 `0`
   - 4) 병용약물: 단독 설명 불가 또는 상호작용 `+2` / 단독 설명 가능 `-3` / 설명없음·모름 `0`
   - 5) 비약물요인: 설명 안됨 `+1` / 설명됨 `-1` / 정보없음 `0`
   - 6) 약물 알려진 정보: 허가사항 반영 `+3` / 증례보고 `+2` / 알려진 바 없음 `0`
   - 7) 재투여: 동일 이상사례 재발 `+3` / 재발 안됨 `-2` / 미시행·모름 `0`
   - 8) 특이적 검사: 양성 `+3` / 음성 `-1` / 결과모름·미시행 `0`
   - **판정 구간**: `≥12` 확실함(Certain), `6~11` 상당히 확실함(Probable), `2~5` 가능함(Possible), `≤1` 가능성 적음(Unlikely).
   - **정책 프리셋(`clinical` / `strict` / `academic`)**: `strict`는 비특정 병용약 경합·지연성 중단 판정을 보수적으로 감점 처리해 WHO/한국형 등급을 하향(`Probable → Possible`)하고 EMR 영구 금기 기준을 엄격화함.
3. **MedDRA(`한글(숫자)`) & 표준 사전**:
   - 빈출 공개 ADR/적응증 기본 매핑 + 사용자 보유 공식 MedDRA `llt.asc`(`$` 구분, UTF-8 BOM 제거, `llt_currency='Y'`) / CSV를 SQLite FTS5로 v1.0에서 즉시 임포트.
   - 표준 의학용어(KOSTOM·KCD-9·식약처·EMR 약어) 경량 큐레이션 팩(~50~1,500개 고빈도 약어) + KOPS 금지약어(`U`, `IU`, `QD`, `QOD`, `MSO4`, `MgSO4`, `.0`, 선행 `.5`) 정규식 오프라인 검출.
4. **실시간 문헌 조회 (`src-tauri/src/lit/`)**:
   - verified 약학정보원(`health.kr/drug/{code}` / `drug-info/ingredient/{id}`) 직접 상세 URL 매핑 + HTML 안전 파싱 + 식약처(`nedrug.mfds.go.kr` / 선택 `data.go.kr` `serviceKey` `NB_DOC_DATA` 이상반응 섹션 1,500자 슬라이싱) + OpenFDA/DailyMed/LiverTox INN 브리지(염/수화물 제거). 조회된 원문 안에서만 verbatim 인용을 선택하며 30일 SQLite 캐시 보관.

### 5.3 로컬 `.adr-note/` 데이터 구조 & MCP (`src-tauri/src/storage/`, `mcp/`)
- `adr-note.sqlite`: `cases`, `adr_rows`, `suspect_rows`, `concom_rows`, `causality_pairs(case_id, drug_id, adr_id)`, `literature_cache`, `meddra_llt` FTS5.
- 파일: `style_rules.md`, `path_b_cases.json`, `dictionary.json`, `wiki/index.md`, `wiki/pages/*.md`.
- 공용 MCP 등록 도우미(`mcp/mod.rs`): `.bak` 백업 후 Claude Desktop / ChatGPT Codex / Antigravity / Cursor 설정 등록 및 검증.

### 5.4 빌드 & CI/CD
- `.github/workflows/ci-release.yml`: PR/push 시 `cargo test` · `cargo clippy` · `vitest` · `vite build` 검증 + 릴리즈/수동 실행 시 macOS + Windows 설치파일 동시 빌드.
