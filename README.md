<p align="center">
  <img src="public/mascot/icon.svg" width="76" alt="ADR Note 아이콘" />
</p>

<h1 align="center">ADR Note</h1>

<p align="center">
  임상 약사를 위한 <strong>약물유해반응(ADR) 작성 · 첨삭 · 리뷰 데스크톱 워크스페이스</strong> (macOS · Windows)
</p>

<p align="center">
  <code>Tauri v2</code> · <code>React</code> · <code>TypeScript</code> · <code>Rust</code> · <code>SQLite</code>
</p>

## 작업 및 안전 흐름

- **작업 흐름** — ① 쓰기(차트·초안 작성) → ② 첨삭(애매한 의심약 확인 질문 · 루비 제안) → ③ 리뷰(임상 점수 계산 · 문헌 감사 · 최종 검토)
- **안전·환각 방지 흐름** — 로컬 저장(`.adr-note`, 외부 DB 0건) → 클라우드 전송 시 PHI 자동 마스킹 & 사용자 확인 모달 → Rust 결정론적 알고리즘 · PMID/DOI 서지 DB 감사 → 사용자 승인 후 문서 반영

## 주요 기능

- **3단계 A4 워크스페이스**: 직접 타이핑, 한글 IME 안전 루비 치환·원복, 드래그-투-채팅 인용
- **첨삭 흐름**: 애매한 의심약 후보에 대한 개별 확인 질문, 근거가 충돌할 때 표 제안을 보류하는 검토 절차
- **KAERS / ICH E2B(R3) 공식 서식**: 7개 핵심 표, 분리 날짜 입력, 수치형 `용량 | 횟수 | 투여간격`, 공식 선택 항목, 로컬 SQLite MedDRA 인덱스 검색 · 동의어 매핑 · 2단계 `MedDRA 표준 용어` 카드(`한글(숫자)` 표기) 및 사용자 `llt.asc` 임포트 지원
- **결정론적 Rust 임상·안전 코어**: WHO-UMC · 한국형 알고리즘 v2.0 · Naranjo · CTCAE/SAE 계산(ANC `< 500/uL` · 입원 연장 등 객관적 중대성 가드, 이상반응별 쌍별 인과성 일관성), KOPS·ISMP 금지약어 경고
- **실시간 문헌 조회 및 서지 감사**: 약학정보원 · 식약처 · FDA DailyMed 조회와 LiverTox 등 간독성 문헌 근거 참조, PubMed / Crossref / OpenAlex 기반 PMID·DOI 자동 감사(`fabricated` / `mismatch` 탐지)
- **멀티 LLM 연결**: 구독 CLI 브릿지(ChatGPT · Claude · Google Antigravity(`agy`, 이미지 첨부 지원) · 레거시 Gemini), 공식 API 키(OpenAI · Anthropic · Google Gemini · OpenRouter · Custom OpenAI-Compatible), Ollama 로컬·클라우드. API 키는 OS Keychain / Windows DPAPI로 보호하고, 클라우드 전송 시 PHI를 자동 마스킹하며 이미지 첨부 시에는 전송 전 확인·검정 박스 가리기 모달을 거칩니다.
- **로컬 저장 및 작업 규칙**: `.adr-note/` + SQLite 저장, 자유 규칙 · LLM Wiki

## 설치 및 개발 실행

### Windows 설치

1. GitHub [Releases](https://github.com/Coinyak/adr-note/releases)에서 최신 `personal-v<버전>` 릴리스의 `ADR Note_<버전>_x64-setup.exe`를 내려받아 실행합니다. MSI가 필요하면 같은 릴리스의 `ADR Note_<버전>_x64_en-US.msi`를 사용합니다.
2. "Windows의 PC 보호" 경고가 표시되면 **추가 정보 → 실행**을 선택합니다. 개인용 빌드는 게시자 인증서가 없어 이 경고가 정상이며, 업데이트 파일은 Tauri 업데이트 서명으로 검증합니다.
3. 자동 업데이트는 선택 사항입니다. 앱의 **설정 → 자세한 설정 → 업데이트**에서 GitHub 토큰을 연결하면 새 `personal-v*` 릴리스를 확인할 수 있고, 연결하지 않아도 나머지 기능은 동작합니다.

### AI 연결 안내

- **Google Antigravity CLI (`agy`)**:
  - Windows PowerShell: `irm https://antigravity.google/cli/install.ps1 | iex`
  - macOS / Linux: `curl -fsSL https://antigravity.google/cli/install.sh | bash`
  - 설치 후 터미널에서 `agy`를 실행해 Google 계정으로 로그인한 뒤, 앱 **채팅 하단 모델 선택 메뉴 → 모델 관리…**(또는 **설정 → 자세한 설정 → AI · 모델**)에서 **Google Antigravity CLI**의 **연결**을 누르면 설치 여부와 사용 가능한 모델 목록을 불러옵니다.
- **구 `gemini` CLI 참고**: 개인 Google 계정의 구 `gemini` CLI OAuth 로그인은 지원이 종료되었습니다. 개인 Google 구독은 **Antigravity CLI (`agy`)**, API 키 연동은 **Google Gemini API**를 사용해 주세요.
- **기타 AI 제공자**: ChatGPT(`codex`) · Claude(`claude`) 구독 CLI, **Ollama 로컬**(완전 오프라인 · PHI 무마스킹) / Ollama Cloud, 공식 API 키(OpenAI · Anthropic · Google Gemini · OpenRouter · 사내 OpenAI 호환 API)를 지원합니다.

### 개발 실행

Node.js 22와 Rust stable을 사용합니다. 저장소 루트에서 잠금 파일에 기록된 의존성을 설치합니다.

```bash
npm ci
npm run verify -- frontend
npm run verify -- rust
npm run tauri dev
```

Windows에서는 `npm run verify -- rust`가 표준 러너 설정을 적용합니다.

## 출처 및 고지

- **임상 기준·서식**: WHO-UMC, 한국형 알고리즘 v2.0, Naranjo, NCI CTCAE, KAERS / ICH E2B(R3), KOPS · ISMP
- **외부 조회 출처**: 약학정보원(`health.kr`), 식품의약품안전처, FDA DailyMed, NIH LiverTox, PubMed / Crossref / OpenAlex. 외부 사이트의 정책·구조 변경에 따라 조회가 제한될 수 있습니다.
- **MedDRA**: MedDRA 용어 파일(`llt.asc`)은 본 저장소에 포함되지 않으며, 정식 라이선스를 보유한 사용자가 직접 임포트하여 사용합니다.
- **임상 면책**: 이 앱은 임상 약사의 ADR 보고서 작성을 보조하는 도구입니다. 최종 임상 판단과 KAERS 제출 책임은 사용자에게 있습니다.

## 개발 문서

- [개발 위키](docs/development-wiki/index.md)
- [릴리스 만들기](docs/development-wiki/release.md)
