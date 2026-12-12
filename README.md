<p align="center">
  <img src="public/mascot/icon.svg" width="76" alt="ADR Note 아이콘" />
</p>

<h1 align="center">ADR Note</h1>

<p align="center">
  임상 약사를 위한 <strong>약물유해반응(ADR) 작성 · 첨삭 · 리뷰 데스크톱 워크스페이스</strong> (macOS · Windows)
</p>

<p align="center">
  <a href="README.en.md">English</a> | <strong>한국어</strong>
</p>

<p align="center">
  <a href="https://github.com/Coinyak/adr-note/actions/workflows/ci-release.yml"><img src="https://github.com/Coinyak/adr-note/actions/workflows/ci-release.yml/badge.svg" alt="CI & Cross-Platform Release 상태" /></a>
  <a href="https://github.com/Coinyak/adr-note/commits/main"><img src="https://img.shields.io/github/last-commit/Coinyak/adr-note/main" alt="마지막 커밋" /></a>
  <a href="https://github.com/Coinyak/adr-note/releases"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey" alt="지원 플랫폼: macOS, Windows" /></a>
</p>

<p align="center">
  <code>Tauri v2</code> · <code>React</code> · <code>TypeScript</code> · <code>Rust</code> · <code>SQLite</code>
</p>

> ⚠️ **임상 면책** — ADR Note는 의료기기가 아니며, 임상 의사결정 지원 도구도 아닙니다. 약물 정보 제공과 ADR 보고서 작성을 보조할 뿐, 최종 임상 판단과 KAERS 제출 책임은 약사·의료진에게 있습니다. 실제 환자 진료에 단독으로 사용하지 마세요.

> **스크린샷 준비 중입니다.** 첫 스크린샷은 합성 데이터로만 찍어 이 자리에 넣습니다. 실제 환자 기록은 스크린샷에 절대 사용하지 않습니다.

## ADR Note란

임상 약사가 약물유해반응(ADR) 보고서를 쓰고, 다듬고, 검토하는 데스크톱 앱입니다. 차트·초안을 작성하고(① 쓰기), 애매한 의심약을 확인 질문으로 좁히며(② 첨삭), 공식 기준에 따라 인과성을 계산하고 문헌을 감사합니다(③ 리뷰).

- **3단계 A4 워크스페이스**: 직접 타이핑, 한글 IME 안전 루비 치환·원복, 드래그-투-채팅 인용
- **첨삭 흐름**: 애매한 의심약 후보에 대한 개별 확인 질문, 근거가 충돌할 때 표 제안을 보류하는 검토 절차
- **KAERS / ICH E2B(R3) 공식 서식**: 7개 핵심 표, 분리 날짜 입력, 수치형 `용량 | 횟수 | 투여간격`, 공식 선택 항목, 로컬 SQLite MedDRA 인덱스 검색 · 동의어 매핑 · 2단계 `MedDRA 표준 용어` 카드(`한글(숫자)` 표기) 및 사용자 `llt.asc` 임포트 지원
- **결정론적 Rust 임상·안전 코어**: WHO-UMC · 한국형 알고리즘 v2.0 · Naranjo · CTCAE v6.0 / SAE 계산(ANC `< 500/uL` · 입원 연장 등 객관적 중대성 가드, 이상반응별 쌍별 인과성 일관성), KOPS·ISMP 금지약어 경고
- **실시간 문헌 조회 및 서지 감사**: 약학정보원 · 식약처 · FDA DailyMed 조회와 LiverTox 등 간독성 문헌 근거 참조, PubMed / Crossref / OpenAlex 기반 PMID·DOI 자동 감사(`fabricated` / `mismatch` 탐지)
- **멀티 LLM 연결**: 구독 CLI 브릿지(ChatGPT · Claude · Google Antigravity(`agy`, 이미지 첨부 지원) · 레거시 Gemini), 공식 API 키(OpenAI · Anthropic · Google Gemini · OpenRouter · Custom OpenAI-Compatible), Ollama 로컬·클라우드. API 키는 OS Keychain / Windows DPAPI로 보호하고, 클라우드 전송 시 PHI를 자동 마스킹하며 이미지 첨부 시에는 전송 전 확인·검정 박스 가리기 모달을 거칩니다. 작업 중에는 A4 상단 배너에 실제 전송 중인 제공자·모델·추론 강도를 표시하고, 제공자 전환이나 재시도가 일어나면 해당 작업의 표시만 갱신합니다.
- **로컬 저장 및 작업 규칙**: `.adr-note/` + SQLite 저장, 자유 규칙 · LLM Wiki

### 무엇을 하지 않는가

- ADR Note는 환자 진료·처방 결정을 대신하지 않습니다. 인과성 등급은 참고용 보조 계산이며, 최종 판단은 사용자가 합니다.
- 병원 전체 ADR을 관리하는 메인 시스템이 아닙니다. 개별 사례 평가를 돕는 보조 도구입니다.
- MedDRA 용어 파일(`llt.asc`)을 내장하지 않습니다. 정식 라이선스를 보유한 사용자가 직접 임포트합니다.

### 현재 상태

0.x 초기 개발 단계입니다. SemVer 0.y.z에서는 API와 데이터 형식이 릴리스 사이에 바뀔 수 있습니다. 업그레이드 전에는 작업 폴더(`.adr-note/`)를 백업하세요. 변경 내용은 [CHANGELOG.md](CHANGELOG.md)에서 확인합니다.

## 다운로드 · 설치

설치 파일은 [GitHub Releases](https://github.com/Coinyak/adr-note/releases)에서 받습니다. 버전별 파일명은 릴리스마다 바뀌므로, 이 문서에는 파일명을 적지 않습니다. 릴리스 페이지에서 최신 릴리스의 Assets를 확인하세요.

| 운영체제 | 설치 파일 | 요구 사항 |
| --- | --- | --- |
| Windows 10 / 11 (x64) | NSIS `.exe` 또는 MSI | WebView2는 설치 파일에 오프라인 설치 모드로 포함되어 있습니다 |
| macOS 13.1 이상 (Apple Silicon) | `.dmg` | 릴리스마다 제공되지 않을 수 있습니다. 없을 때는 Releases 페이지를 확인하세요 |

### Windows 설치

1. [Releases](https://github.com/Coinyak/adr-note/releases)에서 최신 릴리스의 설치 파일(`.exe` 또는 `.msi`)을 내려받아 실행합니다.
2. "Windows의 PC 보호" 경고가 표시되면 **추가 정보 → 실행**을 선택합니다. 개인용 빌드는 게시자 인증서가 없어 이 경고가 정상이며, 업데이트 파일은 Tauri 업데이트 서명으로 검증합니다.
3. 자동 업데이트는 선택 사항입니다. 앱의 **설정 → 자세한 설정 → 업데이트**에서 GitHub 토큰을 연결하면 새 `personal-v*` 릴리스를 확인할 수 있고, 연결하지 않아도 나머지 기능은 동작합니다.

### macOS 설치

1. [Releases](https://github.com/Coinyak/adr-note/releases)에서 `.dmg`를 내려받아 실행합니다.
2. 설치 파일이 공증되지 않았으면 macOS가 실행을 막을 수 있습니다. 이 경우 Finder에서 앱을 우클릭한 뒤 **열기**를 선택하세요.

## 빠른 시작

1. 앱을 설치하고 처음 실행하면 간편 설정 카드가 나타납니다. AI 연결 없이도 문서 목록과 편집 화면을 먼저 열 수 있습니다.
2. **① 쓰기**에서 보고서 제목과 본문을 씁니다. 환자 정보·표·검토의견은 **② 첨삭** 단계부터 표시됩니다.
3. **② 첨삭**에서 확인 질문에 답하고 글 위 제안을 적용합니다. 적용하기 전까지 쓰기 원문은 그대로 보존됩니다.
4. **③ 리뷰**에서 인과성·문헌 검토 결과를 확인하고, 검토의견을 문서에 반영합니다.

데이터는 로컬에 저장됩니다. 기본 작업 폴더는 `Documents/ADR_Workspace/.adr-note/`이며, 기존 `.adr-note` 워크스페이스가 있으면 그것을 우선 사용합니다. 백업은 이 폴더를 통째로 복사하면 됩니다.

## 사용법

첨삭 확인 질문에 `판단 좀 해줘`·`이 질문은 네가 판단해줘`·`이 질문 어떻게 답해야 해?`·`지침을 보고 판단해줘`처럼 AI에게 판단이나 답변 방법을 맡기면 답변으로 저장하지 않고 현재 보고서 근거로 읽기 전용 평가를 한 번 실행합니다. `담당의가 평가함`처럼 확인한 내용은 답변 칸에 입력합니다. 일반 채팅의 `앞으로 합성약 A 복용 시간을 기록해줘`·`이 환자의 발진 사진도 앞으로 기록해줘` 같은 임상·현재 환자 지시는 공통 작성 규칙으로 저장하지 않습니다. `앞으로 모든 보고서는 존댓말로 해줘`처럼 모든 보고서 범위의 문체 변경을 명시한 경우만 공통 규칙으로 저장합니다. 보고서 한정 규칙도 `앞으로 모든 보고서에도 그렇게 해줘`처럼 모든 보고서 범위를 명시할 때만 전역으로 승격하며, `이 환자에게는 앞으로도 그렇게 해줘`나 `모든 보고서에는 적용하지 말고 이 환자에게만 그렇게 해줘`·`모든 보고서에는 똑같이 적용하지 말고 이 환자에게만 그렇게 해줘`·`이 환자에게만 그렇게 해줘. 모든 보고서에 적용하라는 뜻은 아니야.`처럼 전역 범위가 없거나 부정된 요청은 승격하지 않습니다. 범위·참조·동사가 서로 다른 절에 있으면 합쳐서 승격하지 않습니다. 한 입력에 현재 환자 지시와 새 전역 규칙이 함께 있으면 환자 한정 지시는 분리하고, 적용 범위가 같은 문장·연결절은 함께 저장합니다. `이 환자에게만 합성약 B 복용 여부를 기록해줘. 앞으로 모든 보고서는 존댓말로 작성해줘.`는 두 절의 순서와 무관하게 `앞으로 모든 보고서는 존댓말로 작성해줘.`만 공통 규칙이 되고, `앞으로 모든 보고서는 존댓말로 작성해줘. 앞으로 모든 보고서에서 환자 이름은 제외해줘.`와 `앞으로 모든 보고서에서 환자 이름은 쓰지 말고 등록번호도 제외해줘.`는 두 문장·연결절을 모두 보존합니다. 반대로 `앞으로 모든 보고서에서 환자 이름은 쓰지 말고 이 환자의 발진 사진은 이번에만 첨부해줘.`처럼 연결어 뒤가 현재 환자·이번 요청에 한정되면 연결어 앞까지만 저장합니다. `이번에만 존댓말로 써줘.`·`이번 요청에만 존댓말로 써줘.`처럼 단독 일회성 문체 지시는 공통 규칙으로 저장하지 않으며, 같은 입력에 `앞으로 모든 보고서는 존댓말로 작성해줘.`가 함께 있으면 그 전역 규칙 절만 저장합니다. `앞으로 모든 보고서에서 환자 이름은 제외해줘`처럼 모든 보고서에 적용할 제외 규칙은 새 공통 규칙으로 저장합니다. 대체원인 질문에 `병용약 B 없음`이라고 답한 뒤 B가 표에 추가되면 다시 확인하지만, B를 복용했으나 원인에서 배제했다고 답했거나 `병용약 B와 발진은 관련 없음`처럼 관계만 부정한 경우에는 구조화 선택값이 `none`이어도 무관한 병용약이 추가되면 완료 상태를 유지합니다. 중대성을 선택하지 않은 새 이상반응 행은 리뷰 요약에 `SAE 미확인`으로 표시됩니다.

MedDRA 코드를 조회한 뒤 같은 대화에서 `오심은?`, `구역 찾아봐`처럼 용어만 이어 물으면 직전 조회 맥락을 이어받아 새 용어를 로컬 DB에서 다시 조회합니다. `고마워`, `본문 요약해줘`, `앞으로 모든 보고서는 존댓말로 해줘`, `이전 답변 다시 보여줘`는 MedDRA 검색 없이 각자의 일반 채팅·규칙 경로로 처리하고, `구역 메드라 코드, 오심 메드라 코드 알려줘`처럼 명시적으로 요청하면 직전 대화와 무관하게 두 검색어를 모두 조회합니다. 새 대화, 다른 보고서, 이전 메시지 편집, 주제가 바뀐 질문에는 앞선 조회를 상속하지 않습니다. `왜 조회가 안 되지?`는 실제 실행 기록을 근거로 검색어 없음, 검색 후 0건, DB 미등록, 결과 있음을 구분합니다.

핵심 흐름은 **쓰기 → 첨삭 → 리뷰**입니다. 합성 예시로 흐름을 확인하면 다음과 같습니다.

1. **쓰기**: 합성 기록을 씁니다. 예: "합성약 A 투여 후 발진이 나타남."
2. **첨삭**: AI가 "합성약 A가 의심약이 맞나요?" 같은 확인 질문을 카드로 묻습니다. 답하면 표 제안에 반영됩니다.
3. **리뷰**: WHO-UMC · 한국형 · Naranjo · CTCAE 등급이 쌍별(의심약 × 이상반응)로 계산되고, 문헌 근거와 PMID·DOI 감사가 함께 표시됩니다.

자세한 동작과 유지할 조건은 [개발 위키](docs/development-wiki/index.md)의 [현재 동작과 유지할 조건](docs/development-wiki/workspace.md)에서 확인합니다.

## 개인정보 · 데이터

- **로컬 저장**: 보고서와 설정은 로컬 SQLite(`.adr-note/`)에만 저장합니다. 외부 데이터베이스는 사용하지 않습니다.
- **API 키**: OS Keychain(macOS) / Windows DPAPI에 보호되어 저장합니다. 평문 파일로 옮기지 않습니다.
- **클라우드 전송 전 마스킹**: 클라우드 제공자로 보내기 전에 환자·보고자 성명, 주민·외국인등록번호, 병록/차트번호, 라벨이 붙은 생년월일, 연락처, 이메일 등을 로컬에서 가명 토큰으로 치환하고, 응답에서 복원합니다. 케이스에 입력된 등록번호·생년월일·주소·연락처·보고자 값도 수동 추가 단어와 구분해 함께 가리며, 붙어 있거나 겹치는 등록번호는 긴 값부터 전부 가리고 빈 주소는 다음 줄을 삼키지 않습니다. 이미 가려진 주소 뒤에 남은 동·호수도 추가로 가리되 다음 투약량·용량 필드는 보존합니다. `전화국로`·`Telegraph Road`·`휴대리`처럼 주소 안에 들어간 단어는 전화·휴대 라벨로 오인하지 않고, 긴 주소의 끝과 여러 줄 주소의 두 번째 줄까지 가리며 전각 숫자는 원문 표기로 복원합니다. 기존 마스킹 토큰과 프롬프트 구분자 내부는 건드리지 않고, 같은 값의 투약일·용량·문헌 번호는 보존합니다. 전송 전 확인 모달에서 실제 수신처와 치환 대상을 직접 확인할 수 있습니다. 확인창이 켜져 있으면 Ollama 로컬 호출이 실패해 외부 AI로 전환해야 할 때도 실제 수신처를 확인한 뒤 전송하며, 같은 수신처·모델의 재시도는 확인을 반복하지 않고 모델이 바뀌면 다시 확인합니다.
- **외부로 나가는 것**: 사용자가 선택한 AI 제공자로의 요청(마스킹 후), 약물명·이상반응명만으로 하는 문헌 조회(허가사항·PubMed 등), 선택 사항인 GitHub 업데이트 확인뿐입니다. 환자 식별 정보는 문헌 조회에 보내지 않습니다.
- **사용 통계**: 사용 통계(텔레메트리)는 수집하지 않습니다.

## AI 연결 안내

- **Google Antigravity CLI (`agy`)**:
  - Windows PowerShell: `irm https://antigravity.google/cli/install.ps1 | iex`
  - macOS / Linux: `curl -fsSL https://antigravity.google/cli/install.sh | bash`
  - 설치 후 터미널에서 `agy`를 실행해 Google 계정으로 로그인한 뒤, 앱 **채팅 하단 모델 선택 메뉴 → 모델 관리…**(또는 **설정 → 자세한 설정 → AI · 모델**)에서 **Google Antigravity CLI**의 **연결**을 누르면 설치 여부와 사용 가능한 모델 목록을 불러옵니다.
- **구 `gemini` CLI 참고**: 개인 Google 계정의 구 `gemini` CLI OAuth 로그인은 지원이 종료되었습니다. 개인 Google 구독은 **Antigravity CLI (`agy`)**, API 키 연동은 **Google Gemini API**를 사용해 주세요.
- **기타 AI 제공자**: ChatGPT(`codex`) · Claude(`claude`) 구독 CLI, **Ollama 로컬**(완전 오프라인 · PHI 무마스킹) / Ollama Cloud, 공식 API 키(OpenAI · Anthropic · Google Gemini · OpenRouter · 사내 OpenAI 호환 API)를 지원합니다.

## 개발

Node.js 22와 Rust stable을 사용합니다. 저장소 루트에서 잠금 파일에 기록된 의존성을 설치합니다.

```bash
npm ci
npm run verify -- frontend
npm run verify -- rust
npm run tauri dev
```

Windows에서는 `npm run verify -- rust`가 표준 러너 설정을 적용합니다. 기여 방법과 릴리스 절차는 [CONTRIBUTING.md](CONTRIBUTING.md)를 참고하세요.

## 문제 해결

- **Windows에서 "PC 보호" 경고가 뜹니다** — 개인용 빌드는 게시자 인증서가 없습니다. **추가 정보 → 실행**을 선택하세요.
- **macOS에서 앱이 열리지 않습니다** — 공증되지 않은 설치 파일은 Gatekeeper가 막을 수 있습니다. Finder에서 우클릭 → **열기**로 실행하세요.
- **업데이트를 확인하지 못합니다** — **설정 → 자세한 설정 → 업데이트**에서 GitHub 토큰을 연결했는지 확인하세요. 토큰이 만료되면 다시 연결합니다.
- **AI 연결이 안 됩니다** — **설정 → 자세한 설정 → AI · 모델**에서 해당 제공자의 연결 상태를 확인하세요. 구 `gemini` CLI 로그인은 지원이 종료되었습니다. Antigravity CLI(`agy`)나 Google Gemini API를 사용하세요.
- **이전 버전으로 되돌리고 싶습니다** — 업그레이드 전 백업한 `.adr-note/` 폴더를 복원하세요. 데이터베이스 마이그레이션은 되돌리지 않으므로, 업그레이드 전 백업이 없으면 되돌리기가 어려울 수 있습니다.

## 변경이력 · 릴리스

- [CHANGELOG.md](CHANGELOG.md) — 버전별 변경 내용을 사람이 읽을 수 있게 정리한 기록입니다.
- [GitHub Releases](https://github.com/Coinyak/adr-note/releases) — 설치 파일과 릴리스 노트입니다.

## 로드맵 · 알려진 한계

- 0.x 단계라 데이터 형식과 기능이 바뀔 수 있습니다. 업그레이드 전 백업이 필요합니다.
- macOS 설치 파일은 릴리스마다 제공되지 않을 수 있습니다.
- Windows 전체 Rust 테스트는 실행 환경 문제로 로컬에서 돌리기 어려울 때가 있습니다. 자세한 내용은 [CHANGELOG.md](CHANGELOG.md)와 [이전 버전의 변경과 검증 기록](docs/development-wiki/verification-history.md)을 참고하세요.
- 보류한 아이디어와 향후 검토 후보는 [외부 아이디어 검토 및 보류 메모](docs/development-wiki/roadmap-memo.md)에 있습니다.

## 기여 · 도움 · 라이선스

- 기여 방법: [CONTRIBUTING.md](CONTRIBUTING.md)를 참고하세요. 1인 프로젝트라 외부 기여는 Issues로 먼저 논의해 주세요.
- 도움이 필요하면 [Issues](https://github.com/Coinyak/adr-note/issues)에 남겨 주세요.
- **라이선스 미정** — LICENSE 파일이 아직 없습니다. 라이선스가 정해지면 이 절과 저장소 루트를 함께 갱신합니다.

## 출처 및 고지

- **임상 기준·서식**: WHO-UMC, 한국형 알고리즘 v2.0, Naranjo, NCI CTCAE v6.0, KAERS / ICH E2B(R3), KOPS · ISMP
- **외부 조회 출처**: 약학정보원(`health.kr`), 식품의약품안전처, FDA DailyMed, NIH LiverTox, PubMed / Crossref / OpenAlex. 외부 사이트의 정책·구조 변경에 따라 조회가 제한될 수 있습니다.
- **MedDRA**: MedDRA 용어 파일(`llt.asc`)은 본 저장소에 포함되지 않으며, 정식 라이선스를 보유한 사용자가 직접 임포트하여 사용합니다.
- **임상 면책**: 이 앱은 임상 약사의 ADR 보고서 작성을 보조하는 도구입니다. 최종 임상 판단과 KAERS 제출 책임은 사용자에게 있습니다.
