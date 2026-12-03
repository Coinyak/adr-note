# 설치본 검증

Windows에서만 문제가 생기면 **설치 → 첫 창 → 문제 기능 → 재실행** 중 어디까지 성공했는지부터 확인한다. 빌드한 커밋과 시험한 파일을 먼저 맞춰야 이전 설치본을 고친 것으로 오인하는 일을 피할 수 있다.

## Windows에서 재현하는 순서

1. **파일 식별.** Windows 버전·아키텍처, 설치 파일명과 출처(릴리스 태그 또는 빌드 실행 링크), 소스 커밋, 신규 설치인지 업그레이드인지 적는다. 같은 버전을 여러 번 빌드했다면 PowerShell에서 `Get-FileHash -LiteralPath '다운로드한 설치 파일 경로' -Algorithm SHA256`으로 시험한 파일을 식별한다.
2. **최초 설치.** 개발 도구나 기존 ADR Note 설정에 의존하는지 확인하려면 깨끗한 Windows x64 VM에서 해당 EXE 또는 MSI를 설치한다. 지원되는 PC에서는 Windows Sandbox도 쓸 수 있다. 시작 메뉴에서 앱을 열어 문서 목록이 나타나는지 확인하고 실행 중인 `adr-note.exe` 경로와 제품 버전을 본다. 설치 단계에서 멈추면 설치 종료 코드, 창이 뜨기 전에 종료되면 같은 시각 Windows 이벤트 뷰어의 응용 프로그램 오류 코드와 오류 모듈을 기록한다. 창만 비면 WebView2 런타임 버전도 기록한다. [Microsoft Learn의 Windows Sandbox 안내](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/)
3. **문제가 난 조작.** 설치 앱에서 합성 문서를 만들고 문제의 버튼을 직접 누른다. 예를 들어 Windows CLI 첨삭 문제라면 한글·여러 줄 입력으로 응답, 본문·표 제안과 적용 결과를 본다. AI 검증은 사용한 제공자·모델과 모의 응답 또는 실제 응답 여부를 적는다. 저장 문제라면 앱을 완전히 종료하고 다시 열어 문서와 설정을 확인한다.
4. **업그레이드.** 별도 시험 환경에서 사용자가 쓰던 버전을 먼저 설치한다. 합성 문서와 설정을 저장하고 앱을 닫은 뒤 같은 형식의 후보 설치 파일로 갱신한다. 버전이 바뀌었는지, 기존 문서를 다시 열어 내용과 설정을 읽고 수정·저장할 수 있는지 확인한다. Sandbox를 쓰면 한 세션 안에서 두 버전을 차례로 설치한다. 창을 닫으면 시험 환경이 초기화된다.

기능 하나를 수정할 때는 영향받는 조작과 환경을 고른다. 두 형식으로 Windows 설치본을 배포할 때는 EXE와 MSI 각각의 신규 설치·업그레이드 결과를 남긴다. 기본 빌드와 배포는 Windows 전용으로 운영하며, macOS 빌드와 검증은 별도 요청 시(`workflow_dispatch`의 `build_macos=true`)에만 진행한다.

## CI 결과 읽기

| 경로 | 실행 결과로 확인할 수 있는 범위 |
| --- | --- |
| [호스팅 CI](../../.github/workflows/ci-release.yml) | `test-and-lint`는 Linux의 프런트엔드·Rust 검사다. `build-installers`는 기본으로 Windows 설치 파일(EXE·MSI)만 빌드해 macOS 러너 비용을 쓰지 않는다. macOS(arm64·Keychain) 빌드는 `workflow_dispatch`에서 `build_macos=true`를 켠 경우에만 `build-macos-installer`로 실행한다. `windows-installed-app`은 만들어진 **동일 파일**로 EXE·MSI 각각 신규 설치와 0.1.0 업그레이드를 실행한다. 업그레이드에서는 표식 파일과 0.1.0 UI에서 저장한 합성 문서·설정의 보존을 확인한다. 후보 버전에서 그 문서를 고쳐 저장한 뒤 앱을 다시 열어 수정본을 확인한다. |
| [Windows 설치 앱 스크립트](../../.github/adr-windows-smoke.mjs) | WebView2에서 앱의 첫 화면, 설정, 모의 제공자 응답과 CLI 입력·취소를 확인한다. 신규 설치 검사는 합성 문서·설정의 재실행 보존도 확인한다. 신규 EXE 경로는 [공식 CLI 검사](../../.github/adr-windows-official-runtime.mjs)로 실제 Codex 다운로드와 버전 실행도 확인한다. 계정으로 첨삭해 표를 적용하는 흐름에는 해당 설치본에서의 별도 결과가 필요하다. |
| [self-hosted 개인 배포](../../.github/workflows/personal-release-selfhosted.yml) | EXE·MSI를 빌드하고 업데이터 서명과 버전을 확인해 게시한다. 설치와 첫 실행은 이 워크플로에 없다. 이 경로를 썼다면 배포 파일로 직접 확인한 항목과 남은 항목을 기록한다. |

CI가 러너 한도 등으로 시작하지 못했으면 실행 링크와 건너뛴 검사를 적는다. 설치 확인이 필요한 작업은 같은 파일로 위 절차를 수행하거나 ‘Windows 설치본 미검증’으로 인계한다. PR에는 환자 정보나 키가 없는 합성 결과와 오류 코드만 남긴다.

다음 자동화 개선 후보는 self-hosted 빌드와 게시 사이에 격리된 Windows 설치 검사를 두는 것이다. 빌드한 파일을 그대로 전달해 첫 창과 합성 문서 재열기를 확인하고, 통과한 파일만 게시하면 개인 배포에서도 이 검사가 빠지는 일을 막을 수 있다.

신규 EXE·MSI 설치 검사는 테스트 작업 공간의 SQLite에서 다른 연결이 쓰기 잠금을 잡은 상태로 문서를 저장한다. 편집 내용이 화면에 남고 저장 실패가 표시되는지 확인한다. 잠금을 풀고 `다시 저장`을 누른 다음 설치 앱을 재실행해 복구한 본문을 확인한다.
