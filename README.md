# ADR Note

임상 약사를 위한 **약물유해반응(ADR) 작성 · 첨삭 · 리뷰 데스크톱 워크스페이스** (macOS · Windows)

## 주요 기능
- **3단계 A4 워크스페이스 (`① 쓰기 → ② 첨삭 → ③ 리뷰`)**: 직접 타이핑, 루비 제안 치환·원복(한글 IME 안전), 드래그-투-채팅 인용
- **KAERS / ICH E2B(R3) 공식 서식 지원**: 7개 핵심 표, 분리 날짜 입력(`YYYY-MM-DD`), 수치형 `용량 | 횟수 | 투여간격`, 공식 `<select>`(`투여 조치`, `재투여 여부`, `회복여부`, `중대성`), `한글(숫자)` MedDRA 표기(사용자 `llt.asc` `$` 구분자 임포트 지원)
- **결정론적 임상 · 안전 코어 (Rust)**: WHO-UMC · 한국형 알고리즘 v2.0 · Naranjo · CTCAE/SAE 계산, KOPS·ISMP 금지약어 실시간 경고, 실시간 약학정보원(`health.kr`) → 식약처 → FDA DailyMed/LiverTox 조회
- **멀티 LLM 연결**:
  - **구독 CLI 브릿지**: ChatGPT(`codex`), Claude(`claude`), Gemini(`gemini`)
  - **공식 API 키**: OpenAI · Anthropic · Google Gemini · OpenRouter · Custom OpenAI-Compatible (OS Keychain/Credential Manager 암호화 보관 + 클라우드 전송 시 PHI 자동 마스킹)
  - **Ollama**: 로컬(`127.0.0.1:11434`) 및 Ollama Cloud 구독(`https://ollama.com/api`)
- **자유 규칙 · 3단 사례 학습 · LLM Wiki**: 자연어 작성 규칙과 로컬 `.adr-note/` 저장으로 환자정보 외부 DB 저장 0건 & AI 토큰 절감

## 개발 위키

작업을 이어받을 때는 [개발 위키](docs/development-wiki/index.md)에서 현재 동작, 회귀 확인 절차, 인수인계 방법을 확인합니다.

## 개발 실행
```bash
npm install
npm test
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri dev
```
