# 개발 중 검증

코드를 고치기 전에 [현재 동작과 유지할 조건](workspace.md)에서 영향받는 사용자 조작과 기대 결과를 찾는다. 같은 입력으로 변경 전후를 확인하고, 결함을 수정할 때는 기존 코드에서 실패하는 테스트를 먼저 확보한다.

## 로컬에서 실행

Node.js 22와 Rust 개발 환경을 준비한다. 처음 한 번과 잠금 파일이 바뀐 뒤에는 `npm ci`를 실행한다. Playwright에 사용할 Chromium은 `npx playwright install chromium`으로 준비한다.

| 명령 | 확인 범위 |
| --- | --- |
| `npm run verify -- quick writing` | 쓰기 관련 테스트, 타입, 린트 및 코드 경계. 다른 기능은 `npm run verify -- help`에서 찾는다. |
| `npm run verify -- frontend` | 버전 일치, 프런트엔드 린트·코드 경계·전체 테스트·빌드 |
| `npm run verify -- ui` | 격리된 Chromium에서 합성 문서 조작, 화면 크기별 배치, 스크린샷 |
| `npm run verify -- rust` | Rust 테스트와 Clippy |
| `npm run verify -- all` | 프런트엔드, 브라우저, Rust 전체 검사 |

Windows x64에서 Rust 테스트는 각 실행 파일을 임시 폴더에 복사해 Common Controls v6 매니페스트와 격리된 홈을 적용한다. 실행에 실패하면 해당 임시 경로를 출력한다. 이 설정은 설치 앱 실행과 Clippy에 적용하지 않는다.

브라우저 결과는 `.artifacts/browser/`에 남긴다. 스크린샷에 합성 데이터만 있는지 확인한 다음 PR에서 결과를 공유한다. 실제 AI 로그인, SQLite에 저장한 문서 재열기, 설치 및 업그레이드는 [설치본 검증](desktop-verification.md)의 해당 환경에서 확인한다.

## PR과 인수인계

모든 PR은 공통 검사를 실행한다. `main` 대상 PR의 `adr-quality`는 프런트엔드·Rust·브라우저와 Windows의 EXE·MSI 신규 설치·업그레이드 작업이 모두 성공한 뒤 통과한다. 변경을 추가한 뒤에는 최신 커밋의 결과를 다시 확인한다.

PR에는 같은 경로의 기존 동작을 무엇으로 확인했는지, 실행한 명령·커밋·OS, CI 실행 링크, 확인이 남은 항목을 적는다. 에이전트도 이 절차를 공유한다. 환자 정보, 실제 EMR, API 키는 재현과 산출물에 사용하지 않는다.
