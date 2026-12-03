# ADR Note

임상 약사를 위한 **약물유해반응(ADR) 작성 · 첨삭 · 리뷰 데스크톱 워크스페이스** (macOS · Windows)

## 주요 기능
- **3단계 A4 워크스페이스 (`① 쓰기 → ② 첨삭 → ③ 리뷰`)**: 직접 타이핑, 루비 제안 치환·원복(한글 IME 안전), 드래그-투-채팅 인용
- **KAERS / ICH E2B(R3) 공식 서식 지원**: 7개 핵심 표, 분리 날짜 입력(`YYYY-MM-DD`), 수치형 `용량 | 횟수 | 투여간격`, 공식 `<select>`(`투여 조치`, `재투여 여부`, `회복여부`, `중대성`), `한글(숫자)` MedDRA 표기(사용자 `llt.asc` `$` 구분자 임포트 지원)
- **결정론적 임상 · 안전 코어 (Rust)**: WHO-UMC · 한국형 알고리즘 v2.0 · Naranjo · CTCAE/SAE 계산, KOPS·ISMP 금지약어 실시간 경고, 실시간 약학정보원(`health.kr`) → 식약처 → FDA DailyMed/LiverTox 조회
- **멀티 LLM 연결**:
  - **구독 CLI 브릿지**: ChatGPT(`codex`), Claude(`claude`), Gemini(`gemini`)
  - **공식 API 키**: OpenAI · Anthropic · Google Gemini · OpenRouter · Custom OpenAI-Compatible (macOS 신규 설치 Keychain / Windows DPAPI 보관 + 클라우드 전송 시 PHI 자동 마스킹)
  - **Ollama**: 로컬(`127.0.0.1:11434`) 및 Ollama Cloud 구독(`https://ollama.com/api`)
- **자유 규칙 · 3단 사례 학습 · LLM Wiki**: 자연어 작성 규칙과 로컬 `.adr-note/` 저장으로 환자정보 외부 DB 저장 0건 & AI 토큰 절감

## 개발 위키

작업을 이어받을 때는 [개발 위키](docs/development-wiki/index.md)에서 현재 동작, 회귀 확인 절차, 인수인계 방법을 확인합니다.

## 개발 실행

CI와 같은 환경을 재현할 때는 Node.js 22와 Rust stable을 사용합니다. 저장소 루트에서 잠금 파일에 기록된 프런트엔드 의존성을 설치합니다.

```bash
npm ci
npm run verify -- frontend
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri dev
```

## 설치와 배포

- Windows x64와 Apple Silicon Mac(macOS 13.1 이상)을 대상으로 합니다. Windows 설치 파일에는 오프라인 WebView2 설치 구성요소가 포함됩니다.
- macOS 신규 설치는 API 키를 Keychain에 저장합니다. 기존 평문 API 키 파일은 구버전 앱과의 충돌로 데이터가 손실되지 않도록 그대로 유지하며 설정에 안내합니다. 기존 키의 안전한 Keychain 이전은 아직 제공하지 않습니다. Windows API 키는 현재 사용자 DPAPI로 보호합니다. Codex CLI의 ChatGPT 로그인은 해당 CLI의 기존 인증을 사용합니다.

### Windows에서 설치하기

1. GitHub의 [Releases](https://github.com/Coinyak/adr-note/releases)에서 최신 `personal-v<버전>` 릴리스를 엽니다. 저장소가 비공개이므로 접근 권한이 있는 계정으로 로그인해야 합니다.
2. `ADR Note_<버전>_x64-setup.exe`를 내려받아 실행합니다. MSI가 필요하면 같은 릴리스의 `ADR Note_<버전>_x64_en-US.msi`를 사용합니다.
3. "Windows의 PC 보호" 경고가 표시되면 **추가 정보 → 실행**을 선택합니다. 개인용 빌드는 게시자 인증서가 없어 이 경고가 정상이며, 업데이트 파일은 Tauri 업데이트 서명으로 검증합니다.
4. 앱에서 **설정 → 자세한 설정 → 업데이트**를 열고, 이 저장소의 Contents 읽기 권한만 가진 GitHub fine-grained 토큰을 연결합니다. 토큰은 Windows DPAPI로 보호되어 저장됩니다. 연결하지 않아도 나머지 기능은 동작하고 업데이트 확인만 비활성화됩니다.
5. 이후 앱이 새 `personal-v*` 릴리스를 확인합니다. 설치 전에 열린 문서와 설정을 저장하고, 저장이 실패하거나 AI 작업이 진행 중이면 설치하지 않습니다.

### 릴리스 만들기

- 태그 릴리스는 서명 및 공증에 필요한 GitHub Actions 비밀값이 없으면 실패하며, Windows 설치·실행 검증을 마친 동일한 설치 파일만 릴리스 초안에 올립니다. 태그와 앱 버전은 같아야 합니다. Windows 설치 시험은 최초 설치와 0.1.0에서의 업그레이드를 각각 확인합니다. 업그레이드 시험은 기존 초안의 체크섬 고정 설치 파일을 사용하므로 해당 기준 파일을 보존해야 합니다.
- macOS 서명에는 `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`가 필요합니다. Windows 서명에는 Base64 PFX의 `WINDOWS_CERTIFICATE`와 `WINDOWS_CERTIFICATE_PASSWORD`가 필요합니다. 인증서와 비밀번호를 소스 코드에 넣지 마세요.
- 개인용 Windows 업데이트 릴리스에는 Actions secret `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`와 Actions variable `ADR_UPDATER_PUBLIC_KEY`가 필요합니다. 공개키가 앱 빌드에 포함되므로 키를 바꾸면 기존 설치본은 새 릴리스를 검증할 수 없습니다. 서명 키는 Windows 게시자 인증서와 별개입니다.
- MCP 등록은 설정을 저장하는 기능이며 실제 클라이언트 연결 성공을 보장하지 않습니다. 앱을 이동하거나 작업 폴더를 바꾸면 클라이언트 설정을 다시 등록하고 확인하세요. macOS에서 임시 격리 경로로 실행 중이면 앱을 응용 프로그램 폴더로 옮긴 후 등록해야 합니다.

### GitHub Actions 무료 한도가 없을 때

호스팅 러너의 무료 사용량이 소진된 달에는 Windows PC를 self-hosted 러너로 등록해 같은 서명 빌드를 무료로 실행할 수 있습니다. 이 경로는 `.github/workflows/personal-release-selfhosted.yml`을 사용합니다.

1. Windows PC의 관리자 PowerShell에서 빌드 도구를 설치합니다.
```powershell
winget install OpenJS.NodeJS.LTS Rustlang.Rustup Git.Git GitHub.cli
winget install Microsoft.VisualStudio.2022.BuildTools --override "--wait --quiet --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```
2. GitHub 저장소의 **Settings → Actions → Runners → New self-hosted runner**에서 Windows를 선택하고, 화면에 표시되는 명령으로 러너를 내려받아 등록합니다. 등록 토큰은 화면에만 표시되므로 저장소에 커밋하지 않습니다.
3. 서비스로 등록해 두면 로그인 여부와 무관하게 실행됩니다. 관리자 PowerShell에서 러너 폴더로 이동해 `.\svc.cmd install` 후 `.\svc.cmd start`를 실행합니다.
4. Actions 탭에서 **Personal release (self-hosted Windows)** 워크플로를 `main` 브랜치로 실행합니다. 빌드, 서명·버전 검증, 게시가 차례로 진행됩니다. 이 경로의 신규 설치와 업그레이드는 게시 파일로 별도 확인합니다. [설치본 검증 절차](docs/development-wiki/desktop-verification.md)
5. 완료되면 `personal-v<버전>` 릴리스에 설치 파일 2개와 서명 2개가 게시됩니다. 이전 실행이 중단됐다면 남은 초안이나 태그를 정리하고 다시 실행합니다.

self-hosted 러너는 저장소의 워크플로 코드를 그 PC에서 실행합니다. 이 비공개 저장소 전용으로만 등록하고 공개 저장소에는 연결하지 않습니다.

